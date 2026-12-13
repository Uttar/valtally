import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { CompiledQuery } from 'kysely';

import { createMigrationDatabase, createRuntimeDatabase } from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

/**
 * What the runtime role can actually reach, exercised as the serving process reaches
 * it: a non-owner, non-`BYPASSRLS` connection whose tenant context is set for the
 * duration of one transaction and no longer.
 *
 * The cross-space matrix covers all three roles separately. These tests check
 * protection from the moment each table is created.
 */

let database: TestDatabase;
let runtime: pg.Client | undefined;

const discardDatabaseErrors = { error() {} };

const ACTIVE_SPACE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_SPACE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ACTIVE_ASSET = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_ASSET = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

let activeMember = '';
let otherMember = '';

beforeAll(async () => {
  database = await createTestDatabase();
  const migration = createMigrationDatabase(database.migrationUrl, discardDatabaseErrors);
  try {
    await migrateToLatest(
      migration.db,
      await loadMigrationCatalog(productionMigrationsDirectory()),
    );
  } finally {
    await migration.close();
  }

  runtime = new pg.Client({ connectionString: database.runtimeUrl });
  await runtime.connect();

  await withSuperuser(database.superuserUrl, async (client) => {
    for (const [space, asset, archived] of [
      [ACTIVE_SPACE, ACTIVE_ASSET, null],
      [OTHER_SPACE, OTHER_ASSET, new Date('2026-01-01T00:00:00Z')],
    ] as const) {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO public.assets
           (id, financial_space_id, code, kind, decimal_places, display_precision)
         VALUES ($1, $2, 'RUB', 'fiat', 2, 2)`,
        [asset, space],
      );
      await client.query(
        `INSERT INTO public.financial_spaces
           (id, name, base_asset_id, timezone, default_locale, archived_at)
         VALUES ($1, 'Household', $2, 'Europe/Moscow', 'ru', $3)`,
        [space, asset, archived],
      );
      await client.query('COMMIT');
    }

    const members = await client.query<{ id: string }>(
      `INSERT INTO public.users (username, password_hash, is_owner)
       VALUES ('tenant-one', '$argon2id$synthetic', true),
              ('tenant-two', '$argon2id$synthetic', false)
       RETURNING id`,
    );
    activeMember = members.rows[0]?.id ?? '';
    otherMember = members.rows[1]?.id ?? '';
    await client.query(
      `INSERT INTO public.financial_space_members (financial_space_id, user_id)
       VALUES ($1, $2), ($3, $4)`,
      [ACTIVE_SPACE, activeMember, OTHER_SPACE, otherMember],
    );
  });
});

afterAll(async () => {
  await runtime?.end();
  await database.drop();
});

/** The runtime connection, or a failure that names the reason rather than a TypeError. */
function asRuntime(): pg.Client {
  if (runtime === undefined) {
    throw new Error('the runtime connection was never opened');
  }
  return runtime;
}

it('rechecks tenant RLS when one pooled generic SQL plan changes space and actor', async () => {
  const pooled = createRuntimeDatabase(database.runtimeUrl, discardDatabaseErrors, undefined, 1);
  const query = 'select id from public.assets where $1::text = $2::text order by id';
  try {
    for (let iteration = 0; iteration < 12; iteration++) {
      const other = iteration % 2 === 1;
      await pooled.db.transaction().execute(async (trx) => {
        await trx.executeQuery(CompiledQuery.raw('set local plan_cache_mode = force_generic_plan'));
        await trx.executeQuery(
          CompiledQuery.raw('select set_config($1, $2, true)', [
            'valtally.space_id',
            other ? OTHER_SPACE : ACTIVE_SPACE,
          ]),
        );
        await trx.executeQuery(
          CompiledQuery.raw('select set_config($1, $2, true)', [
            'valtally.actor_id',
            other ? otherMember : activeMember,
          ]),
        );
        expect(
          (await trx.executeQuery<{ id: string }>(CompiledQuery.raw(query, ['show', 'show']))).rows,
        ).toEqual([{ id: other ? OTHER_ASSET : ACTIVE_ASSET }]);
      });
    }
    expect((await pooled.db.executeQuery(CompiledQuery.raw(query, ['show', 'show']))).rows).toEqual(
      [],
    );
    const plans = await pooled.db.executeQuery<{ generic_plans: string }>(
      CompiledQuery.raw(
        'select generic_plans::text from pg_prepared_statements where statement = $1',
        [query],
      ),
    );
    expect(plans.rows).toHaveLength(1);
    expect(Number(plans.rows[0]?.generic_plans)).toBeGreaterThanOrEqual(12);
  } finally {
    await pooled.close();
  }
});

interface TenantContext {
  readonly space?: string;
  readonly actor?: string;
}

/**
 * One transaction with the context the repository layer would set, always rolled back.
 * `set_config(..., true)` is `SET LOCAL`, so the setting cannot outlive the transaction
 * and a pooled connection cannot inherit it.
 */
async function inContext<T>(
  context: TenantContext,
  run: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = asRuntime();
  await client.query('BEGIN');
  try {
    if (context.space !== undefined) {
      await client.query('SELECT set_config($1, $2, true)', ['valtally.space_id', context.space]);
    }
    if (context.actor !== undefined) {
      await client.query('SELECT set_config($1, $2, true)', ['valtally.actor_id', context.actor]);
    }
    return await run(client);
  } finally {
    await client.query('ROLLBACK');
  }
}

async function visibleSpaceIds(context: TenantContext): Promise<string[]> {
  return inContext(context, async (client) => {
    const rows = await client.query<{ id: string }>(
      'SELECT id FROM public.financial_spaces ORDER BY id',
    );
    return rows.rows.map((row) => row.id);
  });
}

async function visibleAssetIds(context: TenantContext): Promise<string[]> {
  return inContext(context, async (client) => {
    const rows = await client.query<{ id: string }>('SELECT id FROM public.assets ORDER BY id');
    return rows.rows.map((row) => row.id);
  });
}

/**
 * How many rows a settings edit reaches. A policy that does not match filters the row
 * out rather than raising, so the count is the observable difference between an edit
 * that was allowed and one that was silently confined to another space.
 */
async function renameUnder(context: TenantContext, id: string): Promise<number> {
  return inContext(context, async (client) => {
    const updated = await client.query(
      `UPDATE public.financial_spaces SET name = 'Renamed', updated_at = now() WHERE id = $1`,
      [id],
    );
    return updated.rowCount ?? 0;
  });
}

async function sqlstateOf(context: TenantContext, statement: string, values: readonly unknown[]) {
  return inContext(context, async (client) => {
    try {
      await client.query(statement, [...values]);
      return 'no_error';
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    }
  });
}

describe('transaction-local space context', () => {
  it('shows a space exactly to the context that names it', async () => {
    await expect(visibleSpaceIds({ space: ACTIVE_SPACE })).resolves.toEqual([ACTIVE_SPACE]);
    await expect(visibleSpaceIds({ space: OTHER_SPACE })).resolves.toEqual([OTHER_SPACE]);
  });

  it('shows space-owned rows only to their own space', async () => {
    await expect(visibleAssetIds({ space: ACTIVE_SPACE })).resolves.toEqual([ACTIVE_ASSET]);
    await expect(visibleAssetIds({ space: OTHER_SPACE })).resolves.toEqual([OTHER_ASSET]);
  });

  it('shows nothing at all to a connection carrying no context', async () => {
    await expect(visibleSpaceIds({})).resolves.toEqual([]);
    await expect(visibleAssetIds({})).resolves.toEqual([]);
  });

  it('does not let a context outlive the transaction that set it', async () => {
    await visibleAssetIds({ space: ACTIVE_SPACE });

    // The same physical connection, as a pool would hand it to the next request.
    const reused = await asRuntime().query<{ id: string }>('SELECT id FROM public.assets');

    expect(reused.rows).toEqual([]);
  });

  it('lets a space be edited under its own context', async () => {
    await expect(renameUnder({ space: ACTIVE_SPACE }, ACTIVE_SPACE)).resolves.toBe(1);
  });

  it('changes nothing when an edit is attempted from another space context', async () => {
    await expect(renameUnder({ space: OTHER_SPACE }, ACTIVE_SPACE)).resolves.toBe(0);
  });

  it('changes nothing when an edit is attempted with no context at all', async () => {
    await expect(renameUnder({}, ACTIVE_SPACE)).resolves.toBe(0);
  });

  it('refuses to write a row into a space the context does not name', async () => {
    expect(
      await sqlstateOf(
        { space: ACTIVE_SPACE },
        `INSERT INTO public.assets
           (financial_space_id, code, kind, decimal_places, display_precision)
         VALUES ($1, 'USD', 'fiat', 2, 2)`,
        [OTHER_SPACE],
      ),
    ).toBe('42501');
  });

  it('refuses to write a space-owned row with no context at all', async () => {
    expect(
      await sqlstateOf(
        {},
        `INSERT INTO public.assets
           (financial_space_id, code, kind, decimal_places, display_precision)
         VALUES ($1, 'USD', 'fiat', 2, 2)`,
        [ACTIVE_SPACE],
      ),
    ).toBe('42501');
  });

  it('refuses to write a membership under an actor context alone', async () => {
    expect(
      await sqlstateOf(
        { actor: activeMember },
        'INSERT INTO public.financial_space_members (financial_space_id, user_id) VALUES ($1, $2)',
        [ACTIVE_SPACE, activeMember],
      ),
    ).toBe('42501');
  });
});

describe('finding the space an actor belongs to', () => {
  async function membershipsFor(context: TenantContext): Promise<string[]> {
    return inContext(context, async (client) => {
      const rows = await client.query<{ financial_space_id: string }>(
        'SELECT financial_space_id FROM public.financial_space_members ORDER BY financial_space_id',
      );
      return rows.rows.map((row) => row.financial_space_id);
    });
  }

  it('lets an actor read their own membership before any space is known', async () => {
    await expect(membershipsFor({ actor: activeMember })).resolves.toEqual([ACTIVE_SPACE]);
    await expect(membershipsFor({ actor: otherMember })).resolves.toEqual([OTHER_SPACE]);
  });

  it('never shows one actor the membership of another', async () => {
    await expect(membershipsFor({ actor: activeMember })).resolves.not.toContain(OTHER_SPACE);
  });

  it('shows no membership to a connection carrying neither context', async () => {
    await expect(membershipsFor({})).resolves.toEqual([]);
  });
});

describe('the runtime role against its own protections', () => {
  it('cannot turn row level security off', async () => {
    expect(
      await sqlstateOf(
        { space: ACTIVE_SPACE },
        'ALTER TABLE public.assets DISABLE ROW LEVEL SECURITY',
        [],
      ),
    ).toBe('42501');
  });

  it('cannot change or remove a space-owned row, because no path in this release does', async () => {
    expect(
      await sqlstateOf({ space: ACTIVE_SPACE }, 'DELETE FROM public.assets WHERE id = $1', [
        ACTIVE_ASSET,
      ]),
    ).toBe('42501');
  });
});
