import { afterAll, beforeAll, expect, it } from 'vitest';
import type pg from 'pg';

import { createMigrationDatabase } from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

const discardDatabaseErrors = { error() {} };

let database: TestDatabase;

const SPACE = '10000000-0000-4000-8000-000000000001';
const ASSET = '20000000-0000-4000-8000-000000000002';
const CASH = '30000000-0000-4000-8000-000000000003';
const BANK = '40000000-0000-4000-8000-000000000004';
async function migrate(): Promise<void> {
  const catalog = await loadMigrationCatalog(productionMigrationsDirectory());
  const migration = createMigrationDatabase(database.migrationUrl, discardDatabaseErrors);
  try {
    await migrateToLatest(migration.db, catalog);
  } finally {
    await migration.close();
  }
}

async function asSuperuser<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  return withSuperuser(database.superuserUrl, run);
}

beforeAll(async () => {
  database = await createTestDatabase();
  await migrate();
  await asSuperuser(async (client) => {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO public.assets
         (id, financial_space_id, code, kind, decimal_places, display_precision)
       VALUES ($1, $2, 'EUR', 'fiat', 2, 2)`,
      [ASSET, SPACE],
    );
    await client.query(
      `INSERT INTO public.financial_spaces
         (id, name, base_asset_id, timezone, default_locale)
       VALUES ($1, 'Synthetic space', $2, 'UTC', 'en')`,
      [SPACE, ASSET],
    );
    await client.query(
      `INSERT INTO public.accounts
         (id, financial_space_id, name, account_type, accounting_role, asset_policy, asset_id)
       VALUES
         ($1, $3, 'Preserved cash', 'cash', 'asset', 'single_asset', $4),
         ($2, $3, 'Preserved bank', 'bank', 'asset', 'single_asset', $4)`,
      [CASH, BANK, SPACE, ASSET],
    );
    await client.query('COMMIT');
  });
});

afterAll(async () => {
  await database.drop();
});

async function insertAccount(
  client: pg.Client,
  accountType: string,
  accountingRole: string,
  assetPolicy = 'single_asset',
): Promise<void> {
  await client.query(
    `INSERT INTO public.accounts
       (financial_space_id, name, account_type, accounting_role, asset_policy, asset_id)
     VALUES ($1, 'Synthetic account', $2, $3, $4, $5)`,
    [SPACE, accountType, accountingRole, assetPolicy, ASSET],
  );
}

it('enforces the current account pair constraints for cash and bank assets', async () => {
  const state = await asSuperuser(async (client) => {
    const rows = await client.query<{ id: string; account_type: string; accounting_role: string }>(
      `SELECT id, account_type, accounting_role
         FROM public.accounts
        WHERE id = ANY($1::uuid[])
        ORDER BY id`,
      [[CASH, BANK]],
    );
    const constraints = await client.query<{ name: string }>(
      `SELECT conname AS name
         FROM pg_constraint
        WHERE conrelid = 'public.accounts'::regclass AND contype = 'c'
        ORDER BY conname`,
    );
    return { rows: rows.rows, constraints: constraints.rows.map(({ name }) => name) };
  });

  expect(state.rows).toEqual([
    { id: CASH, account_type: 'cash', accounting_role: 'asset' },
    { id: BANK, account_type: 'bank', accounting_role: 'asset' },
  ]);
  expect(state.constraints).toContain('accounts_type_role_check');
});

it.each([
  ['cash', 'asset'],
  ['bank', 'asset'],
  ['generic', 'asset'],
  ['generic', 'liability'],
])('admits the closed account pair (%s, %s)', async (accountType, accountingRole) => {
  await expect(
    asSuperuser((client) => insertAccount(client, accountType, accountingRole)),
  ).resolves.toBeUndefined();
});

it('admits only named system account purposes and rejects a null purpose', async () => {
  for (const [purpose, role] of [
    ['opening_equity', 'equity'],
    ['category', 'expense'],
    ['category', 'income'],
  ] as const) {
    await expect(
      asSuperuser((client) =>
        client.query(
          `INSERT INTO public.accounts
             (financial_space_id, name, account_type, accounting_role, asset_policy, asset_id,
              visibility, system_purpose)
           VALUES ($1, 'Synthetic system account', 'system', $2, 'single_asset', $3,
                   'system', $4)`,
          [SPACE, role, ASSET, purpose],
        ),
      ),
    ).resolves.toBeDefined();
  }
  await expect(
    asSuperuser((client) =>
      client.query(
        `INSERT INTO public.accounts
           (financial_space_id, name, account_type, accounting_role, asset_policy, asset_id,
            visibility, system_purpose)
         VALUES ($1, 'Synthetic unnamed system account', 'system', 'equity', 'single_asset', $2,
                 'system', NULL)`,
        [SPACE, ASSET],
      ),
    ),
  ).rejects.toMatchObject({ code: '23514', constraint: 'accounts_type_role_check' });
});

it.each([
  ['cash', 'liability'],
  ['bank', 'liability'],
  ['credit', 'asset'],
  ['generic', 'equity'],
])('rejects every account pair outside the closed set (%s, %s)', async (accountType, role) => {
  await expect(
    asSuperuser((client) => insertAccount(client, accountType, role)),
  ).rejects.toMatchObject({
    code: '23514',
  });
});

it('retains the single-asset-only policy constraint', async () => {
  await expect(
    asSuperuser((client) => insertAccount(client, 'generic', 'asset', 'multi_asset')),
  ).rejects.toMatchObject({ code: '23514', constraint: 'accounts_asset_policy_check' });
});

it('adds a closed same-space authentication reference for account audit rows', async () => {
  const state = await asSuperuser(async (client) => {
    const columns = await client.query<{
      column_name: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `SELECT column_name, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'audit_events'
          AND column_name IN (
            'authentication_mechanism',
            'authentication_personal_access_token_id'
          )
        ORDER BY column_name`,
    );
    const constraints = await client.query<{ name: string; definition: string }>(
      `SELECT conname AS name, pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conrelid = 'public.audit_events'::regclass
          AND conname IN (
            'audit_events_authentication_check',
            'audit_events_authentication_personal_access_token_fkey'
          )
        ORDER BY conname`,
    );
    return { columns: columns.rows, constraints: constraints.rows };
  });

  expect(state.columns).toEqual([
    {
      column_name: 'authentication_mechanism',
      is_nullable: 'NO',
      column_default: "'owner_session'::text",
    },
    {
      column_name: 'authentication_personal_access_token_id',
      is_nullable: 'YES',
      column_default: null,
    },
  ]);
  expect(state.constraints).toHaveLength(2);
  expect(state.constraints[0]?.definition).toContain("authentication_mechanism = 'owner_session'");
  expect(state.constraints[0]?.definition).toContain(
    "authentication_mechanism = 'personal_access_token'",
  );
  expect(state.constraints[0]?.definition).toContain("'account.created'::text");
  expect(state.constraints[0]?.definition).toContain("'journal_entry.created'::text");
  expect(state.constraints[1]?.definition).toContain(
    'FOREIGN KEY (financial_space_id, authentication_personal_access_token_id)',
  );
  expect(state.constraints[1]?.definition).toContain(
    'personal_access_tokens(financial_space_id, id)',
  );
});
