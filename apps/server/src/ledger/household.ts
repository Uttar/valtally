// tenancy-family: ledger
import { type Transaction } from 'kysely';
import { sqlstateOf, type DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import {
  beginConfigurationCommand,
  ConfigurationFailure,
  type ConfigurationCommand,
} from '../commands/configuration.js';
import { createAuditWriter, type AccountCreatedAuditReference } from '../audit/service.js';
import { createOutboxWriter } from '../events/outbox.js';
import { acquireLedgerWriteLock, allocateConfigurationVersion } from './journal.js';
type Trx = Transaction<DatabaseSchema>;
type Authentication = AccountCreatedAuditReference['authentication'];
export interface PersonInput {
  name: string;
  archived: boolean;
}
export interface FieldInput extends PersonInput {
  applies_to: ('expense' | 'income' | 'transfer')[];
  options: { id: string; name: string; archived: boolean }[];
}
const text = (s: string) =>
  typeof s === 'string' &&
  s.trim().length > 0 &&
  s.length <= 80 &&
  !s.includes('\u0000') &&
  !/[\p{Cs}]/u.test(s);
async function event(
  trx: Trx,
  c: ConfigurationCommand,
  kind: 'person' | 'transaction_field' | 'account' | 'wallet',
  archived: boolean,
  correlationId: string,
  authentication: Authentication,
) {
  await allocateConfigurationVersion(trx, c.financialSpaceId, new Date());
  const ref = {
    financialSpaceId: c.financialSpaceId,
    actorId: c.actorId,
    targetId: c.id,
    resourceId: c.id,
    occurredAt: new Date(),
    correlationId,
    authentication,
  };
  await createAuditWriter().append(trx, {
    ...ref,
    kind: kind === 'account' ? 'account.organization_updated' : `${kind}.updated`,
  });
  await createOutboxWriter().append(trx, { ...ref, kind: `${kind}.updated`, archived });
}
/** Deliberately bounded household configuration, independent of login memberships. */
export async function listHousehold(trx: Trx, space: string) {
  const people = await trx
    .selectFrom('household_people')
    .select(['id', 'name', 'archived', 'version'])
    .where('financial_space_id', '=', space)
    .orderBy('id')
    .limit(200)
    .execute();
  const rows = await trx
    .selectFrom('transaction_fields')
    .select(['id', 'name', 'archived', 'version', 'kind', 'applies_to'])
    .where('financial_space_id', '=', space)
    .orderBy('id')
    .limit(64)
    .execute();
  const fields = [];
  for (const row of rows)
    fields.push({
      ...row,
      options: await trx
        .selectFrom('transaction_field_options')
        .select(['id', 'name', 'archived'])
        .where('financial_space_id', '=', space)
        .where('field_id', '=', row.id)
        .orderBy('id')
        .execute(),
    });
  return { people, fields };
}
export async function setPerson(
  trx: Trx,
  spaces: Pick<SpacesService, 'isMember'>,
  c: ConfigurationCommand,
  v: PersonInput,
  auth: Authentication,
) {
  try {
    const work = await beginConfigurationCommand(trx, spaces, c, 'setPerson', [v.name, v.archived]);
    if (work.replayed) return { resource_id: c.id };
    if (!text(v.name)) throw new ConfigurationFailure('validation_failed');
    await acquireLedgerWriteLock(trx, c.financialSpaceId);
    const prior = await trx
      .selectFrom('household_people')
      .selectAll()
      .where('financial_space_id', '=', c.financialSpaceId)
      .where('id', '=', c.id)
      .executeTakeFirst();
    if ((prior?.version ?? 0) !== c.expectedVersion)
      throw new ConfigurationFailure('precondition_failed');
    if (!prior) {
      const count = await countPeople(trx, c.financialSpaceId);
      if (Number(count.n) >= 200) throw new ConfigurationFailure('validation_failed');
      await trx
        .insertInto('household_people')
        .values({ id: c.id, financial_space_id: c.financialSpaceId, version: 1, ...v })
        .execute();
    } else
      await trx
        .updateTable('household_people')
        .set({ ...v, version: prior.version + 1 })
        .where('financial_space_id', '=', c.financialSpaceId)
        .where('id', '=', c.id)
        .execute();
    const result = await work.mutations.reserve(trx, work.identity, c.id);
    await event(trx, c, 'person', v.archived, result.correlationId, auth);
    return { resource_id: c.id };
  } catch (error) {
    if (['23505', '23514'].includes(sqlstateOf(error)))
      throw new ConfigurationFailure('validation_failed');
    throw error;
  }
}
export async function setTransactionField(
  trx: Trx,
  spaces: Pick<SpacesService, 'isMember'>,
  c: ConfigurationCommand,
  v: FieldInput,
  auth: Authentication,
) {
  try {
    const options = [...v.options].sort((a, b) => a.id.localeCompare(b.id));
    const kinds = [...v.applies_to].sort();
    const work = await beginConfigurationCommand(trx, spaces, c, 'setTransactionField', [
      v.name,
      v.archived,
      kinds,
      options.map((o) => [o.id, o.name, o.archived]),
    ]);
    if (work.replayed) return { resource_id: c.id };
    if (
      !text(v.name) ||
      !kinds.length ||
      kinds.length > 3 ||
      new Set(kinds).size !== kinds.length ||
      kinds.some((k) => !['expense', 'income', 'transfer'].includes(k)) ||
      !options.length ||
      options.length > 32 ||
      new Set(options.map((o) => o.id)).size !== options.length ||
      options.some((o) => !text(o.name))
    )
      throw new ConfigurationFailure('validation_failed');
    await acquireLedgerWriteLock(trx, c.financialSpaceId);
    const prior = await trx
      .selectFrom('transaction_fields')
      .selectAll()
      .where('financial_space_id', '=', c.financialSpaceId)
      .where('id', '=', c.id)
      .executeTakeFirst();
    if ((prior?.version ?? 0) !== c.expectedVersion)
      throw new ConfigurationFailure('precondition_failed');
    const old = await trx
      .selectFrom('transaction_field_options')
      .selectAll()
      .where('financial_space_id', '=', c.financialSpaceId)
      .where('field_id', '=', c.id)
      .execute();
    // Keeping used labels and applicability stable makes every revision independently meaningful.
    const used = await trx
      .selectFrom('journal_revision_fields')
      .select('option_id')
      .distinct()
      .where('financial_space_id', '=', c.financialSpaceId)
      .where('field_id', '=', c.id)
      .execute();
    if (
      old.some((o) => !options.some((n) => n.id === o.id)) ||
      (used.length &&
        (prior?.name !== v.name ||
          JSON.stringify([...prior.applies_to].sort()) !== JSON.stringify(kinds))) ||
      old.some(
        (o) =>
          used.some((u) => u.option_id === o.id) &&
          options.find((n) => n.id === o.id)?.name !== o.name,
      )
    )
      throw new ConfigurationFailure('validation_failed');
    const change = {
      name: v.name,
      archived: v.archived,
      applies_to: kinds,
      version: c.expectedVersion + 1,
    };
    if (prior)
      await trx
        .updateTable('transaction_fields')
        .set(change)
        .where('financial_space_id', '=', c.financialSpaceId)
        .where('id', '=', c.id)
        .execute();
    else {
      const count = await countFields(trx, c.financialSpaceId);
      if (Number(count.n) >= 64) throw new ConfigurationFailure('validation_failed');
      await trx
        .insertInto('transaction_fields')
        .values({
          ...change,
          id: c.id,
          financial_space_id: c.financialSpaceId,
          kind: 'single_choice',
        })
        .execute();
    }
    for (const o of options) {
      if (old.some((p) => p.id === o.id))
        await trx
          .updateTable('transaction_field_options')
          .set({ name: o.name, archived: o.archived })
          .where('financial_space_id', '=', c.financialSpaceId)
          .where('field_id', '=', c.id)
          .where('id', '=', o.id)
          .execute();
      else {
        await trx
          .insertInto('transaction_field_options')
          .values({ ...o, financial_space_id: c.financialSpaceId, field_id: c.id })
          .execute();
      }
    }
    const result = await work.mutations.reserve(trx, work.identity, c.id);
    await event(trx, c, 'transaction_field', v.archived, result.correlationId, auth);
    return { resource_id: c.id };
  } catch (error) {
    if (['23505', '23514'].includes(sqlstateOf(error)))
      throw new ConfigurationFailure('validation_failed');
    throw error;
  }
}
export async function readOwners(trx: Trx, space: string, kind: 'account' | 'wallet', id: string) {
  const row =
    kind === 'account'
      ? await trx
          .selectFrom('accounts')
          .where('deleted_at', 'is', null)
          .select(['version', 'wallet_id'])
          .where('financial_space_id', '=', space)
          .where('id', '=', id)
          .where('visibility', '=', 'user')
          .executeTakeFirst()
      : await trx
          .selectFrom('wallets')
          .select('version')
          .where('financial_space_id', '=', space)
          .where('id', '=', id)
          .executeTakeFirst();
  if (!row) throw new ConfigurationFailure('not_found');
  const wallet =
    kind === 'wallet'
      ? id
      : 'wallet_id' in row && typeof row.wallet_id === 'string'
        ? row.wallet_id
        : null;
  const owners = wallet
    ? await trx
        .selectFrom('wallet_owners')
        .select('person_id')
        .where('financial_space_id', '=', space)
        .where('wallet_id', '=', wallet)
        .orderBy('person_id')
        .execute()
    : await trx
        .selectFrom('account_owners')
        .select('person_id')
        .where('financial_space_id', '=', space)
        .where('account_id', '=', id)
        .orderBy('person_id')
        .execute();
  return {
    version: row.version,
    person_ids: owners.map((o) => o.person_id),
    inherited_from_wallet: kind === 'account' ? wallet : null,
  };
}
/** Call under the shared space write lock so an archive cannot race a new assignment. */
export async function validateOwnerSelection(
  trx: Trx,
  space: string,
  ids: readonly string[],
  previous: readonly string[],
) {
  if (ids.length > 16 || new Set(ids).size !== ids.length)
    throw new ConfigurationFailure('validation_failed');
  if (!ids.length) return;
  const people = await trx
    .selectFrom('household_people')
    .select(['id', 'archived'])
    .where('financial_space_id', '=', space)
    .where('id', 'in', ids)
    .execute();
  if (people.length !== ids.length) throw new ConfigurationFailure('not_found');
  if (people.some((p) => p.archived && !previous.includes(p.id)))
    throw new ConfigurationFailure('validation_failed');
}

export async function setOwners(
  trx: Trx,
  spaces: Pick<SpacesService, 'isMember'>,
  c: ConfigurationCommand,
  kind: 'account' | 'wallet',
  ids: string[],
  auth: Authentication,
) {
  try {
    const work = await beginConfigurationCommand(
      trx,
      spaces,
      c,
      kind === 'account' ? 'setAccountOwners' : 'setWalletOwners',
      [[...ids].sort()],
    );
    if (work.replayed) return { resource_id: c.id };
    await acquireLedgerWriteLock(trx, c.financialSpaceId);
    const prior = await readOwners(trx, c.financialSpaceId, kind, c.id);
    if (prior.version !== c.expectedVersion) throw new ConfigurationFailure('precondition_failed');
    if (prior.inherited_from_wallet) throw new ConfigurationFailure('validation_failed');
    await validateOwnerSelection(trx, c.financialSpaceId, ids, prior.person_ids);
    if (kind === 'account') {
      await trx
        .deleteFrom('account_owners')
        .where('financial_space_id', '=', c.financialSpaceId)
        .where('account_id', '=', c.id)
        .execute();
      if (ids.length)
        await trx
          .insertInto('account_owners')
          .values(
            ids.map((person_id) => ({
              financial_space_id: c.financialSpaceId,
              account_id: c.id,
              person_id,
            })),
          )
          .execute();
      await trx
        .updateTable('accounts')
        .set({ version: prior.version + 1, updated_at: new Date() })
        .where('financial_space_id', '=', c.financialSpaceId)
        .where('id', '=', c.id)
        .execute();
    } else {
      await trx
        .deleteFrom('wallet_owners')
        .where('financial_space_id', '=', c.financialSpaceId)
        .where('wallet_id', '=', c.id)
        .execute();
      if (ids.length)
        await trx
          .insertInto('wallet_owners')
          .values(
            ids.map((person_id) => ({
              financial_space_id: c.financialSpaceId,
              wallet_id: c.id,
              person_id,
            })),
          )
          .execute();
      await trx
        .updateTable('wallets')
        .set({ version: prior.version + 1 })
        .where('financial_space_id', '=', c.financialSpaceId)
        .where('id', '=', c.id)
        .execute();
    }
    // Ownership changes invalidate exports whose selected membership could have changed.

    const result = await work.mutations.reserve(trx, work.identity, c.id);
    const row =
      kind === 'wallet'
        ? await trx
            .selectFrom('wallets')
            .select('archived')
            .where('financial_space_id', '=', c.financialSpaceId)
            .where('id', '=', c.id)
            .executeTakeFirstOrThrow()
        : await trx
            .selectFrom('accounts')
            .where('deleted_at', 'is', null)
            .select('archived_at')
            .where('financial_space_id', '=', c.financialSpaceId)
            .where('id', '=', c.id)
            .executeTakeFirstOrThrow();
    await event(
      trx,
      c,
      kind,
      'archived' in row ? row.archived : row.archived_at !== null,
      result.correlationId,
      auth,
    );
    return { resource_id: c.id };
  } catch (error) {
    if (['23505', '23514'].includes(sqlstateOf(error)))
      throw new ConfigurationFailure('validation_failed');
    throw error;
  }
}

async function countPeople(trx: Trx, space: string) {
  return await trx
    .selectFrom('household_people')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('financial_space_id', '=', space)
    .executeTakeFirstOrThrow();
}

async function countFields(trx: Trx, space: string) {
  return await trx
    .selectFrom('transaction_fields')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('financial_space_id', '=', space)
    .executeTakeFirstOrThrow();
}
