import { customProviderId, serviceBrand } from './service-catalog.js';
import type { AccountsService, CreateAccountCommand } from './accounts.js';
// tenancy-family: ledger
import type { Transaction } from 'kysely';
import { sqlstateOf, type DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import { createAuditWriter, type AccountCreatedAuditReference } from '../audit/service.js';
import { createOutboxWriter } from '../events/outbox.js';
import {
  beginConfigurationCommand,
  ConfigurationFailure,
  type ConfigurationCommand,
} from '../commands/configuration.js';
import { acquireLedgerWriteLock, allocateConfigurationVersion } from './journal.js';

export type StructureKind = 'service' | 'wallet' | 'wallet_reference' | 'service_provider';
export type ServiceInput = Omit<
  DatabaseSchema['financial_services'],
  'id' | 'financial_space_id' | 'version' | 'custom_provider_id'
>;
export type WalletInput = Omit<DatabaseSchema['wallets'], 'id' | 'financial_space_id' | 'version'>;
export type ReferenceInput = Omit<
  DatabaseSchema['wallet_references'],
  'id' | 'financial_space_id' | 'version'
>;
export type ProviderInput = Omit<
  DatabaseSchema['service_providers'],
  'id' | 'financial_space_id' | 'version'
>;
export type StructureInput =
  | { kind: 'service_provider'; value: ProviderInput }
  | { kind: 'service'; value: ServiceInput }
  | { kind: 'wallet'; value: WalletInput }
  | { kind: 'wallet_reference'; value: ReferenceInput };
const operation = {
  service: 'setService',
  service_provider: 'setCustomServiceProvider',
  wallet: 'setWallet',
  wallet_reference: 'setWalletReference',
} as const;

function validText(value: string, maximum = 80) {
  return (
    value.trim().length > 0 &&
    value.length <= maximum &&
    !value.includes('\u0000') &&
    !/[\p{Cs}]/u.test(value)
  );
}

export async function readStructure(
  trx: Transaction<DatabaseSchema>,
  space: string,
  kind: StructureKind,
  id: string,
) {
  const item =
    kind === 'service_provider'
      ? await trx
          .selectFrom('service_providers')
          .selectAll()
          .where('financial_space_id', '=', space)
          .where('id', '=', id)
          .executeTakeFirst()
      : kind === 'service'
        ? await trx
            .selectFrom('financial_services')
            .selectAll()
            .where('financial_space_id', '=', space)
            .where('id', '=', id)
            .executeTakeFirst()
        : kind === 'wallet'
          ? await trx
              .selectFrom('wallets')
              .selectAll()
              .where('financial_space_id', '=', space)
              .where('id', '=', id)
              .executeTakeFirst()
          : await trx
              .selectFrom('wallet_references')
              .selectAll()
              .where('financial_space_id', '=', space)
              .where('id', '=', id)
              .executeTakeFirst();
  if (!item) throw new ConfigurationFailure('not_found');
  return kind === 'service' && 'provider' in item && typeof item.provider === 'string'
    ? {
        ...item,
        ...(await serviceBrand(
          trx,
          space,
          item.provider,
          'custom_provider_id' in item && typeof item.custom_provider_id === 'string'
            ? item.custom_provider_id
            : null,
        )),
      }
    : item;
}

export async function listStructure(
  trx: Transaction<DatabaseSchema>,
  space: string,
  kind: StructureKind,
  page: { cursor?: string; limit: number },
) {
  const cursor = page.cursor ?? '00000000-0000-0000-0000-000000000000';
  const rows =
    kind === 'service_provider'
      ? await trx
          .selectFrom('service_providers')
          .selectAll()
          .where('financial_space_id', '=', space)
          .where('id', page.cursor === undefined ? '>=' : '>', cursor)
          .orderBy('id')
          .limit(page.limit + 1)
          .execute()
      : kind === 'service'
        ? await trx
            .selectFrom('financial_services')
            .selectAll()
            .where('financial_space_id', '=', space)
            .where('id', page.cursor === undefined ? '>=' : '>', cursor)
            .orderBy('id')
            .limit(page.limit + 1)
            .execute()
        : kind === 'wallet'
          ? await trx
              .selectFrom('wallets')
              .selectAll()
              .where('financial_space_id', '=', space)
              .where('id', page.cursor === undefined ? '>=' : '>', cursor)
              .orderBy('id')
              .limit(page.limit + 1)
              .execute()
          : await trx
              .selectFrom('wallet_references')
              .selectAll()
              .where('financial_space_id', '=', space)
              .where('id', page.cursor === undefined ? '>=' : '>', cursor)
              .orderBy('id')
              .limit(page.limit + 1)
              .execute();
  const items = await Promise.all(
    rows.slice(0, page.limit).map(async (item) =>
      kind === 'service' && 'provider' in item && typeof item.provider === 'string'
        ? {
            ...item,
            ...(await serviceBrand(
              trx,
              space,
              item.provider,
              'custom_provider_id' in item && typeof item.custom_provider_id === 'string'
                ? item.custom_provider_id
                : null,
            )),
          }
        : item,
    ),
  );
  return { items, next_cursor: rows.length > page.limit ? (items.at(-1)?.id ?? null) : null };
}

export async function activeParent(
  trx: Transaction<DatabaseSchema>,
  space: string,
  kind: 'service' | 'wallet',
  id: string,
) {
  const parent = await readStructure(trx, space, kind, id);
  if (parent.archived) throw new ConfigurationFailure('validation_failed');
  if (kind === 'wallet' && 'service_id' in parent && parent.service_id !== null)
    await activeParent(trx, space, 'service', parent.service_id);
  return parent;
}

async function appendStructureChange(
  trx: Transaction<DatabaseSchema>,
  command: ConfigurationCommand,
  kind: StructureKind,
  archived: boolean,
  correlationId: string,
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const reference = {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: command.id,
    resourceId: command.id,
    occurredAt: new Date(),
    correlationId,
    authentication,
  };
  await createAuditWriter().append(trx, { ...reference, kind: `${kind}.updated` });
  await createOutboxWriter().append(trx, { ...reference, kind: `${kind}.updated`, archived });
}

export async function setStructure(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember'>,
  command: ConfigurationCommand,
  input: StructureInput,
  authentication: AccountCreatedAuditReference['authentication'],
) {
  // Canonical field order makes object key ordering irrelevant to exact replay.
  const fields =
    input.kind === 'service_provider'
      ? [input.value.kind]
      : input.kind === 'service'
        ? [input.value.provider, input.value.kind]
        : input.kind === 'wallet'
          ? [input.value.service_id, input.value.kind]
          : [
              input.value.wallet_id,
              input.value.kind,
              input.value.network,
              input.value.address,
              input.value.last_four,
            ];
  const work = await beginConfigurationCommand(trx, spaces, command, operation[input.kind], [
    input.value.name,
    input.value.archived,
    ...fields,
  ]);
  if (work.replayed) return { resource_id: command.id };
  if (!validText(input.value.name)) throw new ConfigurationFailure('validation_failed');
  await acquireLedgerWriteLock(trx, command.financialSpaceId);
  let prior;
  try {
    prior = await readStructure(trx, command.financialSpaceId, input.kind, command.id);
  } catch (error) {
    if (!(error instanceof ConfigurationFailure) || error.code !== 'not_found') throw error;
  }
  if ((prior?.version ?? 0) !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  if (input.kind === 'wallet') {
    if (
      (['custodial', 'bank'].includes(input.value.kind) && input.value.service_id === null) ||
      (['self_custody', 'cash'].includes(input.value.kind) && input.value.service_id !== null)
    )
      throw new ConfigurationFailure('validation_failed');
    if (
      input.value.service_id !== null &&
      (!prior ||
        !('service_id' in prior) ||
        prior.service_id !== input.value.service_id ||
        (prior.archived && !input.value.archived))
    )
      await activeParent(trx, command.financialSpaceId, 'service', input.value.service_id);
    else if (input.value.service_id !== null)
      await readStructure(trx, command.financialSpaceId, 'service', input.value.service_id);
  }
  if (input.kind === 'wallet_reference') {
    const v = input.value;
    if (
      v.kind === 'address'
        ? v.network === null ||
          v.address === null ||
          !validText(v.address, 256) ||
          v.last_four !== null
        : v.network !== null ||
          v.address !== null ||
          (v.last_four !== null && !/^[0-9]{4}$/.test(v.last_four))
    )
      throw new ConfigurationFailure('validation_failed');
    if (
      !prior ||
      !('wallet_id' in prior) ||
      prior.wallet_id !== v.wallet_id ||
      (prior.archived && !v.archived)
    )
      await activeParent(trx, command.financialSpaceId, 'wallet', v.wallet_id);
    else await readStructure(trx, command.financialSpaceId, 'wallet', v.wallet_id);
  }
  let customId: string | null = null;
  if (input.kind === 'service') {
    // Existing free-form codes remain legacy until the instance selects a different provider.
    customId =
      prior && 'provider' in prior && prior.provider === input.value.provider
        ? 'custom_provider_id' in prior && typeof prior.custom_provider_id === 'string'
          ? prior.custom_provider_id
          : null
        : (customProviderId(input.value.provider) ?? null);
    if (customId) {
      const provider = await readStructure(
        trx,
        command.financialSpaceId,
        'service_provider',
        customId,
      );
      if (
        provider.archived &&
        (!prior ||
          !('provider' in prior) ||
          prior.provider !== input.value.provider ||
          (prior.archived && !input.value.archived))
      )
        throw new ConfigurationFailure('validation_failed');
    }
  }
  const common = {
    id: command.id,
    financial_space_id: command.financialSpaceId,
    version: command.expectedVersion + 1,
  };
  try {
    if (input.kind === 'service_provider') {
      if (prior)
        await trx
          .updateTable('service_providers')
          .set({ ...input.value, version: common.version })
          .where('financial_space_id', '=', command.financialSpaceId)
          .where('id', '=', command.id)
          .execute();
      else
        await trx
          .insertInto('service_providers')
          .values({ ...common, ...input.value })
          .execute();
    } else if (input.kind === 'service') {
      if (prior)
        await trx
          .updateTable('financial_services')
          .set({ ...input.value, custom_provider_id: customId, version: common.version })
          .where('financial_space_id', '=', command.financialSpaceId)
          .where('id', '=', command.id)
          .execute();
      else
        await trx
          .insertInto('financial_services')
          .values({ ...common, ...input.value, custom_provider_id: customId })
          .execute();
    } else if (input.kind === 'wallet') {
      if (prior)
        await trx
          .updateTable('wallets')
          .set({ ...input.value, version: common.version })
          .where('financial_space_id', '=', command.financialSpaceId)
          .where('id', '=', command.id)
          .execute();
      else
        await trx
          .insertInto('wallets')
          .values({ ...common, ...input.value })
          .execute();
    } else {
      if (prior)
        await trx
          .updateTable('wallet_references')
          .set({ ...input.value, version: common.version })
          .where('financial_space_id', '=', command.financialSpaceId)
          .where('id', '=', command.id)
          .execute();
      else
        await trx
          .insertInto('wallet_references')
          .values({ ...common, ...input.value })
          .execute();
    }
  } catch (error) {
    if (['23505', '23514'].includes(sqlstateOf(error) ?? ''))
      throw new ConfigurationFailure('validation_failed');
    throw error;
  }
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  await appendStructureChange(
    trx,
    command,
    input.kind,
    input.value.archived,
    reservation.correlationId,
    authentication,
  );
  return { resource_id: command.id };
}

export async function setAccountWallet(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember'>,
  command: ConfigurationCommand & { walletId: string | null },
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const work = await beginConfigurationCommand(trx, spaces, command, 'setAccountWallet', [
    command.walletId,
  ]);
  if (work.replayed) return { resource_id: command.id };
  await acquireLedgerWriteLock(trx, command.financialSpaceId);
  const account = await trx
    .selectFrom('accounts')
    .where('deleted_at', 'is', null)
    .select(['version', 'archived_at'])
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .where('visibility', '=', 'user')
    .executeTakeFirst();
  if (!account) throw new ConfigurationFailure('not_found');
  if (account.version !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  if (
    command.walletId !== null &&
    (await trx
      .selectFrom('account_owners')
      .select('person_id')
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('account_id', '=', command.id)
      .executeTakeFirst())
  )
    throw new ConfigurationFailure('validation_failed');
  if (command.walletId !== null)
    await activeParent(trx, command.financialSpaceId, 'wallet', command.walletId);
  try {
    await trx
      .updateTable('accounts')
      .set({
        wallet_id: command.walletId,
        ...(command.walletId !== null ? { service_id: null } : {}),
        version: account.version + 1,
        updated_at: new Date(),
      })
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('id', '=', command.id)
      .execute();
  } catch (error) {
    if (sqlstateOf(error) === '23505') throw new ConfigurationFailure('validation_failed');
    throw error;
  }
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  const reference = {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: command.id,
    resourceId: command.id,
    occurredAt: new Date(),
    correlationId: reservation.correlationId,
    authentication,
  };
  await allocateConfigurationVersion(trx, command.financialSpaceId, new Date());
  await createAuditWriter().append(trx, { ...reference, kind: 'account.wallet_updated' });
  await createOutboxWriter().append(trx, { ...reference, archived: account.archived_at !== null });
  return { resource_id: command.id };
}

export async function createWalletAccount(
  trx: Transaction<DatabaseSchema>,
  accounts: AccountsService,
  walletId: string,
  command: CreateAccountCommand,
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const created = await accounts.createInContext(trx, { ...command, walletId }, authentication);
  if (!created.ok) throw new ConfigurationFailure(created.failure.kind);
  return { account_id: created.result.accountId };
}

export async function lockActiveWallet(
  trx: Transaction<DatabaseSchema>,
  space: string,
  walletId: string,
) {
  await acquireLedgerWriteLock(trx, space);
  await activeParent(trx, space, 'wallet', walletId);
}
