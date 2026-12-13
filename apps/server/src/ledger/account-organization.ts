import { validAccountGroup, type AccountGroup } from './account-groups.js';
// tenancy-family: ledger
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import { createAuditWriter, type AccountCreatedAuditReference } from '../audit/service.js';
import { createOutboxWriter } from '../events/outbox.js';
import {
  beginConfigurationCommand,
  ConfigurationFailure,
  type ConfigurationCommand,
} from '../commands/configuration.js';
import { acquireLedgerWriteLock, allocateConfigurationVersion } from './journal.js';
import { readAccountEditability } from './account-editability.js';
import { activeParent, lockActiveWallet } from './structure.js';
import { type AssetDefinition, createAssetsService } from '../assets/service.js';
import type { AccountOpeningCommand, AccountOpeningsService, OpeningFailure } from './openings.js';

export class OpeningConfigurationFailure extends Error {
  constructor(readonly failure: OpeningFailure) {
    super(failure.kind);
  }
}

export async function setAccountOrganization(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember'>,
  command: ConfigurationCommand & {
    readonly accountGroup?: AccountGroup | undefined;
    readonly name: string;
    readonly groupName: string | null;
    readonly comment?: string | null | undefined;
    readonly favorite: boolean;
    readonly walletId?: string | null;
    readonly serviceId?: string | null;
    readonly assetId?: string;
    readonly asset?: AssetDefinition | { readonly id: string };
    readonly opening?: { readonly command: AccountOpeningCommand; readonly receipt: string };
  },
  authentication: AccountCreatedAuditReference['authentication'],
  openings?: Pick<AccountOpeningsService, 'commitInContext'>,
) {
  const work = await beginConfigurationCommand(trx, spaces, command, 'setAccountOrganization', [
    command.name,
    command.groupName,
    command.favorite,
    ...(command.accountGroup === undefined ? [] : [command.accountGroup]),
    ...(command.comment === undefined ? [] : [['comment', command.comment]]),
    ...(command.opening ? [['opening', command.opening.command]] : []),
    ...(command.walletId === undefined ? [] : [['wallet', command.walletId]]),
    ...(command.serviceId === undefined ? [] : [['service', command.serviceId]]),
    ...(command.assetId === undefined ? [] : [['asset', command.assetId]]),
    ...(command.asset === undefined ? [] : [['assetSelection', command.asset]]),
  ]);
  if (work.replayed) return { resource_id: command.id };
  const valid = (value: string) =>
    value.trim().length > 0 &&
    value.length <= 80 &&
    !value.includes('\u0000') &&
    !/[\p{Cs}]/u.test(value);
  if (
    !valid(command.name) ||
    (command.groupName !== null && !valid(command.groupName)) ||
    (command.comment != null &&
      (command.comment.length > 2000 ||
        command.comment.includes('\u0000') ||
        /[\p{Cs}]/u.test(command.comment)))
  )
    throw new ConfigurationFailure('validation_failed');
  await acquireLedgerWriteLock(trx, command.financialSpaceId);
  const prior = await trx
    .selectFrom('accounts')
    .select(['version', 'archived_at', 'accounting_role', 'wallet_id', 'service_id', 'asset_id'])
    .where('deleted_at', 'is', null)
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .where('visibility', '=', 'user')
    .forUpdate()
    .executeTakeFirst();
  if (!prior) throw new ConfigurationFailure('not_found');
  if (prior.version !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  if (
    command.accountGroup !== undefined &&
    !validAccountGroup(command.accountGroup, prior.accounting_role)
  )
    throw new ConfigurationFailure('validation_failed');
  if (command.walletId && command.serviceId) throw new ConfigurationFailure('validation_failed');
  // A non-null destination replaces the other parent. An explicit null only detaches its own parent.
  const walletId =
    command.walletId === undefined && !command.serviceId
      ? prior.wallet_id
      : (command.walletId ?? null);
  const serviceId =
    command.serviceId === undefined && !command.walletId
      ? prior.service_id
      : (command.serviceId ?? null);
  if (serviceId !== null && serviceId !== prior.service_id)
    await activeParent(trx, command.financialSpaceId, 'service', serviceId);
  if (command.asset && command.assetId) throw new ConfigurationFailure('validation_failed');
  let targetAsset = command.assetId ?? prior.asset_id;
  if (command.asset) {
    if ('id' in command.asset) targetAsset = command.asset.id;
    else {
      const eligibility = await readAccountEditability(trx, command.financialSpaceId, command.id);
      if (!eligibility.can_change_currency || command.opening)
        throw new ConfigurationFailure('validation_failed');
      const resolved = await createAssetsService().resolveAssetDefinition(trx, {
        financialSpaceId: command.financialSpaceId,
        definition: command.asset,
      });
      if (!resolved.ok) throw new ConfigurationFailure('validation_failed');
      targetAsset = resolved.asset.id;
    }
  }
  if (targetAsset !== prior.asset_id) {
    const eligibility = await readAccountEditability(trx, command.financialSpaceId, command.id);
    if (!eligibility.can_change_currency || command.opening)
      throw new ConfigurationFailure('validation_failed');
    if (
      !(await createAssetsService().readAsset(trx, {
        financialSpaceId: command.financialSpaceId,
        id: targetAsset,
      }))
    )
      throw new ConfigurationFailure('validation_failed');
  }
  if (walletId !== null && (walletId !== prior.wallet_id || targetAsset !== prior.asset_id)) {
    await lockActiveWallet(trx, command.financialSpaceId, walletId);
    const owners = await trx
      .selectFrom('account_owners')
      .select('person_id')
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('account_id', '=', command.id)
      .executeTakeFirst();
    if (walletId !== prior.wallet_id && owners) throw new ConfigurationFailure('validation_failed');
    const duplicate = await trx
      .selectFrom('accounts')
      .select('id')
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('wallet_id', '=', walletId)
      .where('asset_id', '=', targetAsset)
      .where('accounting_role', '=', prior.accounting_role)
      .where('id', '!=', command.id)
      .executeTakeFirst();
    if (duplicate) throw new ConfigurationFailure('validation_failed');
  }
  if (command.opening) {
    const outcome = await openings!.commitInContext(
      trx,
      {
        actorId: command.actorId,
        financialSpaceId: command.financialSpaceId,
        accountId: command.id,
        command: command.opening.command,
        receipt: command.opening.receipt,
        idempotencyKey: `${command.idempotencyKey}:opening`,
      },
      authentication,
    );
    if (!outcome.ok) throw new OpeningConfigurationFailure(outcome.failure);
  }
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  const occurredAt = new Date();
  await trx
    .updateTable('accounts')
    .set({
      ...(command.accountGroup === undefined ? {} : { account_group: command.accountGroup }),
      name: command.name,
      group_name: command.groupName,
      ...(command.comment === undefined ? {} : { comment: command.comment }),
      favorite: command.favorite,
      wallet_id: walletId,
      service_id: serviceId,
      asset_id: targetAsset,
      version: prior.version + 1,
      updated_at: occurredAt,
    })
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .execute();
  await allocateConfigurationVersion(trx, command.financialSpaceId, occurredAt);
  const reference = {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: command.id,
    resourceId: command.id,
    occurredAt,
    correlationId: reservation.correlationId,
    authentication,
  };
  await createAuditWriter().append(trx, { ...reference, kind: 'account.organization_updated' });
  await createOutboxWriter().append(trx, { ...reference, archived: prior.archived_at !== null });
  return { resource_id: command.id };
}
