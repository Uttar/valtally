// tenancy-family: foundation
import { sql, type Transaction } from 'kysely';
import type { SpacesService } from '../access/spaces.js';
import { createAuditWriter, type AccountCreatedAuditReference } from '../audit/service.js';
import {
  beginConfigurationCommand,
  ConfigurationFailure,
  type ConfigurationCommand,
} from '../commands/configuration.js';
import type { DatabaseSchema } from '../database.js';
import { createOutboxWriter } from '../events/outbox.js';
import { validateOwnerSelection } from '../ledger/household.js';
import { isEffectiveDate } from '../ledger/effective-date.js';
import { acquireLedgerExclusiveLock, readLedgerClock } from '../ledger/journal.js';
import { formatAtomicQuantity, parseCanonicalQuantity } from '../ledger/opening-amount.js';

type Trx = Transaction<DatabaseSchema>;
type Icon = DatabaseSchema['property_objects']['icon'];
type Authentication = AccountCreatedAuditReference['authentication'];
export interface ValuationInput {
  effective_date: string;
  quantity: string;
}
export interface PropertyInput extends ValuationInput {
  name: string;
  category: string;
  icon: Icon;
  asset_id: string;
}
interface PropertyRow {
  id: string;
  name: string;
  category: string;
  icon: Icon;
  version: number;
  asset_id: string;
  decimal_places: number;
  effective_date: string;
  quantity: string;
}

async function activePropertySpace(trx: Trx, spaceId: string, lock = true) {
  // Stabilize both the reporting currency and timezone against concurrent space settings changes.
  const space = await trx
    .selectFrom('financial_spaces')
    .select(['timezone', 'base_asset_id'])
    .where('id', '=', spaceId)
    .where('archived_at', 'is', null)
    .$if(lock, (query) => query.forShare())
    .executeTakeFirst();
  if (!space) throw new ConfigurationFailure('not_found');
  return space;
}

type Membership = Pick<SpacesService, 'isMember'>;

async function authorizePropertyRead(trx: Trx, spaces: Membership, actorId: string, space: string) {
  await activePropertySpace(trx, space);
  // A revocation may have committed while this transaction waited for the space row.
  if (!(await spaces.isMember(trx, actorId, space))) throw new ConfigurationFailure('not_found');
}

export async function listPropertyObjects(
  trx: Trx,
  spaces: Membership,
  actorId: string,
  space: string,
) {
  await authorizePropertyRead(trx, spaces, actorId, space);
  // One indexed latest-row lookup per object, independent of the size of its history.
  const result = await sql<PropertyRow>`
    SELECT o.id, o.name, o.category, o.icon, o.version, o.asset_id, a.decimal_places,
      v.effective_date::text, v.quantity::text
    FROM public.property_objects o
    JOIN public.assets a ON a.financial_space_id=o.financial_space_id AND a.id=o.asset_id
    JOIN LATERAL (
      SELECT effective_date, quantity FROM public.property_valuations
      WHERE financial_space_id=o.financial_space_id AND object_id=o.id
      ORDER BY effective_date DESC LIMIT 1
    ) v ON true
    WHERE o.financial_space_id=${space} ORDER BY o.name, o.id LIMIT 200
  `.execute(trx);
  return {
    objects: result.rows.map(({ decimal_places, effective_date, quantity, ...object }) => ({
      ...object,
      latest: { effective_date, quantity: formatAtomicQuantity(BigInt(quantity), decimal_places) },
    })),
  };
}

async function objectWithScale(trx: Trx, space: string, id: string) {
  const object = await trx
    .selectFrom('property_objects as o')
    .innerJoin('assets as a', (join) =>
      join
        .onRef('a.financial_space_id', '=', 'o.financial_space_id')
        .onRef('a.id', '=', 'o.asset_id'),
    )
    .select(['o.version', 'a.decimal_places'])
    .where('o.financial_space_id', '=', space)
    .where('o.id', '=', id)
    .executeTakeFirst();
  if (!object) throw new ConfigurationFailure('not_found');
  return object;
}

export async function listPropertyValuations(
  trx: Trx,
  spaces: Membership,
  actorId: string,
  space: string,
  id: string,
  cursor: string | undefined,
  limit: number,
) {
  await authorizePropertyRead(trx, spaces, actorId, space);
  const { decimal_places } = await objectWithScale(trx, space, id);
  if ((cursor && !isEffectiveDate(cursor)) || !Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new ConfigurationFailure('validation_failed');
  let query = trx
    .selectFrom('property_valuations')
    .select(['quantity', sql<string>`effective_date::text`.as('effective_date')])
    .where('financial_space_id', '=', space)
    .where('object_id', '=', id);
  if (cursor) query = query.where('effective_date', '<', cursor);
  const rows = await query
    .orderBy('effective_date', 'desc')
    .limit(limit + 1)
    .execute();
  const valuations = rows.slice(0, limit).map((row) => ({
    effective_date: row.effective_date,
    quantity: formatAtomicQuantity(BigInt(row.quantity), decimal_places),
  }));
  return {
    valuations,
    next_cursor: rows.length > limit ? valuations[limit - 1]!.effective_date : null,
  };
}

type PropertyOperation = 'createPropertyObject' | 'setPropertyValuation' | 'setPropertyOwners';
type PropertyEvent =
  'property_object.created' | 'property_object.valued' | 'property_object.owners_updated';

async function beginPropertyCommand(
  trx: Trx,
  spaces: Membership,
  c: ConfigurationCommand,
  operation: PropertyOperation,
  values: readonly unknown[],
) {
  // Deny archived spaces before looking up a key, without blocking a concurrent
  // retry on the space lock. The keyed wait has its own shorter deadline.
  await activePropertySpace(trx, c.financialSpaceId, false);
  const work = await beginConfigurationCommand(trx, spaces, c, operation, values);
  // Match import promotion: lock the space row before the shared Ledger resource.
  const space = await activePropertySpace(trx, c.financialSpaceId);
  await acquireLedgerExclusiveLock(trx, c.financialSpaceId);
  if (!(await spaces.isMember(trx, c.actorId, c.financialSpaceId)))
    throw new ConfigurationFailure('not_found');
  return { work, space };
}

async function advancePropertyVersion(trx: Trx, c: ConfigurationCommand) {
  const updated = await trx
    .updateTable('property_objects')
    .set({ version: c.expectedVersion + 1 })
    .where('financial_space_id', '=', c.financialSpaceId)
    .where('id', '=', c.id)
    .where('version', '=', c.expectedVersion)
    .executeTakeFirst();
  if (updated.numUpdatedRows !== 1n) throw new ConfigurationFailure('precondition_failed');
}

async function finishPropertyCommand(
  trx: Trx,
  c: ConfigurationCommand,
  work: Awaited<ReturnType<typeof beginConfigurationCommand>>,
  authentication: Authentication,
  occurredAt: Date,
  kind: PropertyEvent,
) {
  const { correlationId } = await work.mutations.reserve(trx, work.identity, c.id);
  const ref = {
    financialSpaceId: c.financialSpaceId,
    actorId: c.actorId,
    correlationId,
    occurredAt,
    kind,
  };
  await createAuditWriter().append(trx, { ...ref, authentication, targetId: c.id });
  await createOutboxWriter().append(trx, { ...ref, resourceId: c.id });
  return { object_id: c.id };
}

export async function saveProperty(
  trx: Trx,
  spaces: Membership,
  c: ConfigurationCommand,
  value: PropertyInput | ValuationInput,
  authentication: Authentication,
) {
  const creating = 'name' in value;
  const { space, work } = await beginPropertyCommand(
    trx,
    spaces,
    c,
    creating ? 'createPropertyObject' : 'setPropertyValuation',
    [
      ...(creating ? [value.name, value.category, value.icon, value.asset_id] : []),
      value.effective_date,
      value.quantity,
    ],
  );
  if (work.replayed) return { object_id: c.id };
  const clock = await readLedgerClock(trx, space.timezone);
  if (!isEffectiveDate(value.effective_date) || value.effective_date > clock.localDate)
    throw new ConfigurationFailure('validation_failed');
  const object = creating ? undefined : await objectWithScale(trx, c.financialSpaceId, c.id);
  if (object && (object.version !== c.expectedVersion || c.expectedVersion >= 2147483647))
    throw new ConfigurationFailure('precondition_failed');
  // Asset identity can change until its first use. Read its scale under the Ledger lock.
  const asset =
    object ??
    (await trx
      .selectFrom('assets')
      .select('decimal_places')
      .where('financial_space_id', '=', c.financialSpaceId)
      .where('id', '=', space.base_asset_id)
      .executeTakeFirstOrThrow());
  const quantity = parseCanonicalQuantity(value.quantity, asset.decimal_places);
  if (!quantity.ok || quantity.atoms < 0n) throw new ConfigurationFailure('validation_failed');
  if (creating) {
    const { name, category, icon, asset_id } = value;
    if (
      !name.trim() ||
      !category.trim() ||
      [...name].length > 80 ||
      [...category].length > 40 ||
      /[\p{Cc}\p{Cs}]/u.test(name + category)
    )
      throw new ConfigurationFailure('validation_failed');
    if (asset_id !== space.base_asset_id) throw new ConfigurationFailure('precondition_failed');
    const n = await trx
      .selectFrom('property_objects')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('financial_space_id', '=', c.financialSpaceId)
      .executeTakeFirstOrThrow();
    if (Number(n.n) >= 200) throw new ConfigurationFailure('validation_failed');
    const inserted = await trx
      .insertInto('property_objects')
      .values({
        id: c.id,
        financial_space_id: c.financialSpaceId,
        name: name.trim(),
        category: category.trim(),
        icon,
        asset_id,
        version: 1,
      })
      .onConflict((conflict) => conflict.columns(['financial_space_id', 'id']).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!inserted) throw new ConfigurationFailure('precondition_failed');
  } else {
    await advancePropertyVersion(trx, c);
  }
  await trx
    .insertInto('property_valuations')
    .values({
      financial_space_id: c.financialSpaceId,
      object_id: c.id,
      effective_date: value.effective_date,
      quantity: quantity.atoms.toString(),
    })
    .onConflict((conflict) =>
      conflict
        .columns(['financial_space_id', 'object_id', 'effective_date'])
        .doUpdateSet({ quantity: quantity.atoms.toString() }),
    )
    .execute();
  return finishPropertyCommand(
    trx,
    c,
    work,
    authentication,
    clock.now,
    creating ? 'property_object.created' : 'property_object.valued',
  );
}

async function propertyOwners(trx: Trx, space: string, id: string) {
  // A single snapshot binds the offered selection to its exact object version.
  const rows = await trx
    .selectFrom('property_objects as o')
    .leftJoin('property_owners as p', (join) =>
      join
        .onRef('p.financial_space_id', '=', 'o.financial_space_id')
        .onRef('p.object_id', '=', 'o.id'),
    )
    .select(['o.version', 'p.person_id'])
    .where('o.financial_space_id', '=', space)
    .where('o.id', '=', id)
    .orderBy('p.person_id')
    .execute();
  if (!rows[0]) throw new ConfigurationFailure('not_found');
  return { version: rows[0].version, person_ids: rows.flatMap((row) => row.person_id ?? []) };
}

export async function getPropertyOwners(
  trx: Trx,
  spaces: Membership,
  actor: string,
  space: string,
  id: string,
) {
  await authorizePropertyRead(trx, spaces, actor, space);
  return propertyOwners(trx, space, id);
}

export async function setPropertyOwners(
  trx: Trx,
  spaces: Membership,
  c: ConfigurationCommand,
  ids: string[],
  authentication: Authentication,
) {
  const { work } = await beginPropertyCommand(trx, spaces, c, 'setPropertyOwners', [
    [...ids].sort(),
  ]);
  if (work.replayed) return { object_id: c.id };
  const prior = await propertyOwners(trx, c.financialSpaceId, c.id);
  if (prior.version !== c.expectedVersion) throw new ConfigurationFailure('precondition_failed');
  await validateOwnerSelection(trx, c.financialSpaceId, ids, prior.person_ids);
  await advancePropertyVersion(trx, c);
  await trx
    .deleteFrom('property_owners')
    .where('financial_space_id', '=', c.financialSpaceId)
    .where('object_id', '=', c.id)
    .execute();
  if (ids.length)
    await trx
      .insertInto('property_owners')
      .values(
        ids.map((person_id) => ({
          financial_space_id: c.financialSpaceId,
          object_id: c.id,
          person_id,
        })),
      )
      .execute();
  return finishPropertyCommand(
    trx,
    c,
    work,
    authentication,
    new Date(),
    'property_object.owners_updated',
  );
}
