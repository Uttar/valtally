// tenancy-family: ledger
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
export interface FieldSelection {
  readonly field_id: string;
  readonly option_id: string;
}
export function validFieldSelections(values: unknown): values is readonly FieldSelection[] {
  if (!Array.isArray(values) || values.length > 64) return false;
  const ids = new Set<string>();
  for (const value of values as unknown[]) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const v = value as Record<string, unknown>;
    if (Object.keys(v).length !== 2) return false;
    for (const k of ['field_id', 'option_id'])
      if (
        typeof v[k] !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v[k])
      )
        return false;
    const id = v['field_id'] as string;
    if (ids.has(id)) return false;
    ids.add(id);
  }
  return true;
}
export function canonicalFieldSelections(values: readonly FieldSelection[]) {
  return [...values]
    .sort((a, b) => a.field_id.localeCompare(b.field_id))
    .map((v) => [v.field_id, v.option_id]);
}
export async function readRevisionFields(
  trx: Transaction<DatabaseSchema>,
  space: string,
  revision: string,
) {
  return (await readRevisionFieldsBatch(trx, space, [revision])).get(revision) ?? [];
}
export async function readRevisionFieldsBatch(
  trx: Transaction<DatabaseSchema>,
  space: string,
  revisions: readonly string[],
) {
  const grouped = new Map<
    string,
    { field_id: string; option_id: string; field_name: string; option_name: string }[]
  >();
  if (!revisions.length) return grouped;
  const rows = await trx
    .selectFrom('journal_revision_fields as v')
    .innerJoin('transaction_fields as f', (j) =>
      j.onRef('f.financial_space_id', '=', 'v.financial_space_id').onRef('f.id', '=', 'v.field_id'),
    )
    .innerJoin('transaction_field_options as o', (j) =>
      j
        .onRef('o.financial_space_id', '=', 'v.financial_space_id')
        .onRef('o.field_id', '=', 'v.field_id')
        .onRef('o.id', '=', 'v.option_id'),
    )
    .select([
      'v.revision_id',
      'v.field_id',
      'v.option_id',
      'f.name as field_name',
      'o.name as option_name',
    ])
    .where('v.financial_space_id', '=', space)
    .where('v.revision_id', 'in', revisions)
    .orderBy('v.field_id')
    .execute();
  for (const { revision_id, ...field } of rows) {
    const values = grouped.get(revision_id) ?? [];
    values.push(field);
    grouped.set(revision_id, values);
  }
  return grouped;
}
export async function validateFieldSelections(
  trx: Transaction<DatabaseSchema>,
  space: string,
  kind: string,
  values: readonly FieldSelection[],
  retained: readonly FieldSelection[] = [],
) {
  if (!validFieldSelections(values)) return 'validation_failed' as const;
  for (const value of values) {
    const row = await trx
      .selectFrom('transaction_field_options as o')
      .innerJoin('transaction_fields as f', (j) =>
        j
          .onRef('f.financial_space_id', '=', 'o.financial_space_id')
          .onRef('f.id', '=', 'o.field_id'),
      )
      .select(['o.archived', 'f.archived as field_archived', 'f.applies_to'])
      .where('o.financial_space_id', '=', space)
      .where('o.field_id', '=', value.field_id)
      .where('o.id', '=', value.option_id)
      .executeTakeFirst();
    if (!row) return 'not_found' as const;
    const preserved = retained.some(
      (v) => v.field_id === value.field_id && v.option_id === value.option_id,
    );
    if (
      !row.applies_to.includes(kind as 'expense') ||
      ((row.archived || row.field_archived) && !preserved)
    )
      return 'validation_failed' as const;
  }
  return undefined;
}
export async function writeRevisionFields(
  trx: Transaction<DatabaseSchema>,
  space: string,
  revision: string,
  values: readonly FieldSelection[],
) {
  if (values.length)
    await trx
      .insertInto('journal_revision_fields')
      .values(
        values.map((v) => ({
          financial_space_id: space,
          revision_id: revision,
          field_id: v.field_id,
          option_id: v.option_id,
        })),
      )
      .execute();
}

/** Revision attribution never follows mutable account ownership. */
export async function readRevisionParticipant(
  trx: Transaction<DatabaseSchema>,
  space: string,
  revision: string,
) {
  return (
    (await trx
      .selectFrom('journal_entry_revisions as r')
      .innerJoin('household_people as p', (j) =>
        j
          .onRef('p.financial_space_id', '=', 'r.financial_space_id')
          .onRef('p.id', '=', 'r.participant_id'),
      )
      .select(['p.id', 'p.name'])
      .where('r.financial_space_id', '=', space)
      .where('r.id', '=', revision)
      .executeTakeFirst()) ?? null
  );
}
export async function validateParticipant(
  trx: Transaction<DatabaseSchema>,
  space: string,
  id: string | null | undefined,
  retained: readonly (string | null)[] = [],
) {
  if (id == null) return undefined;
  const person = await trx
    .selectFrom('household_people')
    .select('archived')
    .where('financial_space_id', '=', space)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!person) return 'not_found' as const;
  if (person.archived && !retained.includes(id)) return 'validation_failed' as const;
  return undefined;
}
