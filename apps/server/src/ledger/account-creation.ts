// tenancy-family: ledger
import { randomUUID } from 'node:crypto';
import type { Named } from '@gdp-ts/core';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { AccountId, type UserId, type SpaceId } from '../lib/ids.js';
import {
  requireSpaceMembership,
  type UserIsSpaceMember,
} from '../access/proofs/user-is-space-member.js';
import type { AssetDefinitionField, AssetIdentity } from '../assets/service.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import { sha256, type MutationIdentity } from '../commands/results.js';
import { defaultAccountGroup, validAccountGroup } from './account-groups.js';
import { acquireLedgerWriteLock } from './journal.js';
import { activeParent, lockActiveWallet } from './structure.js';
import type {
  AccountField,
  AccountsServiceOptions,
  AccountAuthentication,
  CreateAccountCommand,
  CreateAccountOutcome,
} from './accounts.js';

export type AccountCreationOwners = Pick<
  AccountsServiceOptions,
  'assets' | 'mutations' | 'audit' | 'outbox'
>;
export type AccountCreationFields = Omit<CreateAccountCommand, 'actorId' | 'financialSpaceId'>;

function assetField(field: AssetDefinitionField): AccountField {
  return `asset_policy.asset.${field}`;
}

function mutationIdentity(command: CreateAccountCommand): MutationIdentity {
  return {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    operationId: command.walletId === undefined ? 'createAccount' : 'createWalletAccount',
    idempotencyKeyHash: sha256(command.idempotencyKey),
    requestDigest: sha256(
      JSON.stringify([
        1,
        command.financialSpaceId,
        command.name,
        command.accountType,
        command.accountingRole,
        command.assetPolicy.kind,
        'id' in command.assetPolicy.asset
          ? ['existing', command.assetPolicy.asset.id]
          : [
              'definition',
              command.assetPolicy.asset.code,
              command.assetPolicy.asset.kind,
              command.assetPolicy.asset.decimalPlaces,
              command.assetPolicy.asset.displayPrecision,
              command.assetPolicy.asset.network,
              command.assetPolicy.asset.contractAddress,
            ],
        ...(command.walletId === undefined ? [] : [command.walletId]),
        ...(command.serviceId === undefined ? [] : [['service', command.serviceId]]),
        ...(command.accountGroup === undefined ? [] : [command.accountGroup]),
      ]),
    ),
  };
}

function invalidAccountFields(command: CreateAccountCommand): AccountField[] {
  const invalid: AccountField[] = [];
  if (command.serviceId && command.walletId) invalid.push('service_id');
  if (command.name.trim().length === 0 || command.name.length > 80) {
    invalid.push('name');
  }
  if (command.accountType !== 'generic' && command.accountingRole !== 'asset') {
    invalid.push('accounting_role');
  }
  if (
    command.accountGroup !== undefined &&
    !validAccountGroup(command.accountGroup, command.accountingRole)
  )
    invalid.push('account_group');
  return invalid;
}

/** Ledger persistence owner: all identities come from the membership's named values. */
export async function createAccountWithMembership<U, S, T>(
  owners: AccountCreationOwners,
  actor: Named<U, UserId>,
  space: Named<S, SpaceId>,
  transaction: Named<T, Transaction<DatabaseSchema>>,
  fields: AccountCreationFields,
  authentication: AccountAuthentication,
  membership: UserIsSpaceMember<U, S, T>,
): Promise<CreateAccountOutcome> {
  const { actorId, financialSpaceId, trx } = requireSpaceMembership(
    membership,
    actor,
    space,
    transaction,
  );
  const { assets, mutations, audit, outbox } = owners;
  const command: CreateAccountCommand = {
    ...fields,
    actorId,
    financialSpaceId,
  };
  const identity = mutationIdentity(command);
  const existing = await mutations.find(trx, identity);
  if (existing.kind === 'conflict') {
    return { ok: false, failure: { kind: 'idempotency_conflict' } };
  }
  if (existing.kind === 'replay') {
    return { ok: true, result: { accountId: existing.resourceId } };
  }

  await mutations.acquireLock(trx, identity);

  // The request that held the lock may have committed while this one waited.
  // READ COMMITTED takes a fresh snapshot for this statement.
  const afterLock = await mutations.find(trx, identity);
  if (afterLock.kind === 'conflict') {
    return { ok: false, failure: { kind: 'idempotency_conflict' } };
  }
  if (afterLock.kind === 'replay') {
    return { ok: true, result: { accountId: afterLock.resourceId } };
  }

  const invalid = invalidAccountFields(command);
  if (invalid.length > 0) {
    return { ok: false, failure: { kind: 'validation_failed', fields: invalid } };
  }

  // Journal summaries include zero-balance accounts; creation must share their read lock.
  await acquireLedgerWriteLock(trx, command.financialSpaceId);
  if (command.walletId !== undefined)
    await lockActiveWallet(trx, command.financialSpaceId, command.walletId);
  if (command.serviceId !== undefined) {
    try {
      await activeParent(trx, command.financialSpaceId, 'service', command.serviceId);
    } catch (error) {
      if (error instanceof ConfigurationFailure) {
        if (error.code === 'not_found') return { ok: false, failure: { kind: 'not_found' } };
        if (error.code === 'validation_failed')
          return { ok: false, failure: { kind: 'validation_failed', fields: ['service_id'] } };
      }
      throw error;
    }
  }
  let asset: AssetIdentity;
  if ('id' in command.assetPolicy.asset) {
    const existingAsset = await assets.readAsset(trx, {
      financialSpaceId: command.financialSpaceId,
      id: command.assetPolicy.asset.id,
    });
    if (existingAsset === undefined) {
      return {
        ok: false,
        failure: { kind: 'validation_failed', fields: ['asset_policy.asset.id'] },
      };
    }
    asset = existingAsset;
  } else {
    const resolved = await assets.resolveAssetDefinition(trx, {
      financialSpaceId: command.financialSpaceId,
      definition: command.assetPolicy.asset,
    });
    if (!resolved.ok) {
      return {
        ok: false,
        failure: {
          kind: 'validation_failed',
          fields: resolved.failure.fields.map(assetField),
        },
      };
    }
    asset = resolved.asset;
  }

  if (command.walletId !== undefined) {
    const existingWalletAccount = await trx
      .selectFrom('accounts')
      .where('deleted_at', 'is', null)
      .select('id')
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('wallet_id', '=', command.walletId)
      .where('asset_id', '=', asset.id)
      .where('accounting_role', '=', command.accountingRole)
      .executeTakeFirst();
    if (existingWalletAccount) throw new ConfigurationFailure('validation_failed');
  }
  const accountId = AccountId(randomUUID());
  const reservation = await mutations.reserve(trx, identity, accountId);
  await trx
    .insertInto('accounts')
    .values({
      id: accountId,
      financial_space_id: command.financialSpaceId,
      name: command.name,
      account_type: command.accountType,
      accounting_role: command.accountingRole,
      account_group: command.accountGroup ?? defaultAccountGroup(command.accountingRole),
      asset_policy: command.assetPolicy.kind,
      asset_id: asset.id,
      wallet_id: command.walletId ?? null,
      service_id: command.serviceId ?? null,
    })
    .execute();

  const occurredAt = new Date();
  await audit.append(trx, {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: accountId,
    correlationId: reservation.correlationId,
    occurredAt,
    authentication,
  });
  await outbox.append(trx, {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    correlationId: reservation.correlationId,
    resourceId: accountId,
    occurredAt,
  });
  return { ok: true, result: { accountId } };
}
