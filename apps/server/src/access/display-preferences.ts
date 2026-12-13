// tenancy-family: foundation
import { Type, type Static } from '@sinclair/typebox';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { ConfigurationFailure } from '../commands/configuration.js';

const closed = { additionalProperties: false } as const;
const columns = [
  Type.Literal('category'),
  Type.Literal('type'),
  Type.Literal('merchant'),
  Type.Literal('participant'),
  Type.Literal('comment'),
  Type.Literal('tags'),
  Type.Literal('accounts'),
  Type.Literal('amount'),
] as const;
const date = Type.String({ format: 'date', pattern: '^(?!0000)' });
const version = Type.Integer({ minimum: 0, maximum: 2147483646 });
const journal = Type.Object(
  {
    columns: Type.Optional(
      Type.Array(Type.Union([...columns]), {
        minItems: 1,
        maxItems: columns.length,
        uniqueItems: true,
      }),
    ),
    columnOrder: Type.Optional(
      Type.Array(Type.Union([Type.Literal('date'), ...columns]), {
        minItems: columns.length + 1,
        maxItems: columns.length + 1,
        uniqueItems: true,
      }),
    ),
    pageSize: Type.Optional(
      Type.Union([Type.Literal(25), Type.Literal(50), Type.Literal(100), Type.Literal(200)]),
    ),
    period: Type.Optional(
      Type.Union([
        Type.Literal('all'),
        Type.Literal('day'),
        Type.Literal('week'),
        Type.Literal('month'),
        Type.Literal('quarter'),
        Type.Literal('year'),
        Type.Literal('custom'),
      ]),
    ),
    from: Type.Optional(Type.Union([date, Type.Null()])),
    to: Type.Optional(Type.Union([date, Type.Null()])),
  },
  { ...closed, minProperties: 1 },
);
const accountGroups = Type.Object(
  {
    money: Type.Optional(Type.Boolean()),
    receivables: Type.Optional(Type.Boolean()),
    liabilities: Type.Optional(Type.Boolean()),
    investments: Type.Optional(Type.Boolean()),
    property: Type.Optional(Type.Boolean()),
  },
  { ...closed, minProperties: 1 },
);
const choices = { journal: Type.Optional(journal), account_groups: Type.Optional(accountGroups) };
export const SpaceDisplaySchema = Type.Object({ version, ...choices }, closed);
export const SpaceDisplayUpdate = Type.Object(
  { expected_version: version, ...choices },
  { ...closed, minProperties: 2 },
);
export type SpaceDisplay = Static<typeof SpaceDisplaySchema>;
type Trx = Transaction<DatabaseSchema>;

export async function readSpaceDisplay(
  trx: Trx,
  actor: string,
  space: string,
): Promise<SpaceDisplay> {
  const row = await trx
    .selectFrom('user_preferences')
    .select(sql<SpaceDisplay | null>`space_displays -> ${space}::uuid::text`.as('display'))
    .where('user_id', '=', actor)
    .executeTakeFirst();
  return row?.display ?? { version: 0 };
}

export async function updateSpaceDisplay(
  trx: Trx,
  actor: string,
  space: string,
  patch: Static<typeof SpaceDisplayUpdate>,
): Promise<SpaceDisplay> {
  const current = await readSpaceDisplay(trx, actor, space);
  if (current.version !== patch.expected_version)
    throw new ConfigurationFailure('precondition_failed');
  const next = {
    ...current,
    version: current.version + 1,
    ...(patch.journal && { journal: { ...current.journal, ...patch.journal } }),
    ...(patch.account_groups && {
      account_groups: { ...current.account_groups, ...patch.account_groups },
    }),
  };
  if (next.journal?.from && next.journal.to && next.journal.from > next.journal.to)
    throw new ConfigurationFailure('validation_failed');
  // One initial account row may also be created by a concurrent locale or appearance change.
  if (current.version === 0)
    await trx
      .insertInto('user_preferences')
      .values({ user_id: actor, ui_locale: null })
      .onConflict((conflict) => conflict.column('user_id').doNothing())
      .execute();
  const result = await trx
    .updateTable('user_preferences')
    .set({
      space_displays: sql`jsonb_set(space_displays, ARRAY[${space}::uuid::text], ${JSON.stringify(next)}::jsonb)`,
    })
    .where('user_id', '=', actor)
    .where(
      sql<number>`coalesce((space_displays -> ${space}::uuid::text ->> 'version')::integer, 0)`,
      '=',
      current.version,
    )
    .executeTakeFirst();
  if (result.numUpdatedRows !== 1n) throw new ConfigurationFailure('precondition_failed');
  return next;
}
