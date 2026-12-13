import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import pg from 'pg';

import { createMigrationDatabase, createRuntimeDatabase } from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { withTenantContext } from '../../src/tenancy.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import {
  DISPATCHER_ROLE,
  MIGRATION_ROLE,
  RUNTIME_ROLE,
  createTestDatabase,
  withSuperuser,
  type TestDatabase,
} from './helpers/postgres.js';

/**
 * The cumulative M0 isolation boundary, exercised against the roles and PostgreSQL
 * objects the deployment provisions. Later slices append their own paths rather than
 * treating this M0-only evidence as coverage of resources that do not exist yet.
 */

const ACTIVE_SPACE = '10000000-0000-4000-8000-000000000001';
const OTHER_SPACE = '20000000-0000-4000-8000-000000000002';
const ACTIVE_ASSET = '30000000-0000-4000-8000-000000000003';
const OTHER_ASSET = '40000000-0000-4000-8000-000000000004';
const ACTIVE_USER = '50000000-0000-4000-8000-000000000005';
const OTHER_USER = '60000000-0000-4000-8000-000000000006';
const ACTIVE_MEMBER = '70000000-0000-4000-8000-000000000007';
const OTHER_MEMBER = '80000000-0000-4000-8000-000000000008';
const ACTIVE_SESSION = '90000000-0000-4000-8000-000000000009';
const OTHER_SESSION = 'a0000000-0000-4000-8000-00000000000a';
const ACTIVE_ACCOUNT = 'b0000000-0000-4000-8000-00000000000b';
const OTHER_ACCOUNT = 'c0000000-0000-4000-8000-00000000000c';
const ACTIVE_RESULT = 'd0000000-0000-4000-8000-00000000000d';
const OTHER_RESULT = 'e0000000-0000-4000-8000-00000000000e';
const ACTIVE_AUDIT = 'f0000000-0000-4000-8000-00000000000f';
const OTHER_AUDIT = '01000000-0000-4000-8000-000000000010';
const ACTIVE_COUNTER = '02000000-0000-4000-8000-000000000020';
const OTHER_COUNTER = '03000000-0000-4000-8000-000000000030';
const ACTIVE_EVENT = '04000000-0000-4000-8000-000000000040';
const OTHER_EVENT = '05000000-0000-4000-8000-000000000050';
const ACTIVE_PAT = '06000000-0000-4000-8000-000000000060';
const OTHER_PAT = '07000000-0000-4000-8000-000000000070';
const OTHER_LEDGER_VERSION = '08000000-0000-4000-8000-000000000080';
const OTHER_OPENING_RESULT = '09000000-0000-4000-8000-000000000090';
const OTHER_JOURNAL_ENTRY = '0a000000-0000-4000-8000-0000000000a0';
const OTHER_REVISION = '0b000000-0000-4000-8000-0000000000b0';
const OTHER_POSTING = '0c000000-0000-4000-8000-0000000000c0';
const OTHER_COUNTER_POSTING = '0d000000-0000-4000-8000-0000000000d0';
const ACTIVE_CATEGORY = '0e000000-0000-4000-8000-0000000000e0';
const OTHER_CATEGORY = '0f000000-0000-4000-8000-0000000000f0';
const ACTIVE_CATEGORY_ACCOUNT = '11000000-0000-4000-8000-000000000110';
const OTHER_CATEGORY_ACCOUNT = '12000000-0000-4000-8000-000000000120';
const ACTIVE_CATEGORY_BACKING = '13000000-0000-4000-8000-000000000130';
const OTHER_CATEGORY_BACKING = '14000000-0000-4000-8000-000000000140';
const ACTIVE_TRADING_ACCOUNT = '15000000-0000-4000-8000-000000000150';
const OTHER_TRADING_ACCOUNT = '16000000-0000-4000-8000-000000000160';
const ACTIVE_TRADING_BACKING = '17000000-0000-4000-8000-000000000170';
const OTHER_TRADING_BACKING = '18000000-0000-4000-8000-000000000180';

const OTHER_PROPERTY = '19000000-0000-4000-8000-000000000190';
const OTHER_OWNER = '1b000000-0000-4000-8000-0000000001b0';
const OTHER_VALUATION = '1a000000-0000-4000-8000-0000000001a0';

const OTHER_ROW_IDS: Readonly<Record<string, string>> = {
  accounts: OTHER_ACCOUNT,
  assets: OTHER_ASSET,
  audit_events: OTHER_AUDIT,
  categories: OTHER_CATEGORY,
  category_backing_accounts: OTHER_CATEGORY_BACKING,
  financial_space_members: OTHER_MEMBER,
  financial_spaces: OTHER_SPACE,
  journal_entries: OTHER_JOURNAL_ENTRY,
  journal_entry_revisions: OTHER_REVISION,
  ledger_versions: OTHER_LEDGER_VERSION,
  ledger_read_state: OTHER_LEDGER_VERSION,
  ledger_account_day_totals: OTHER_LEDGER_VERSION,
  ledger_flow_day_totals: OTHER_LEDGER_VERSION,
  mutation_results: OTHER_RESULT,
  outbox_events: OTHER_EVENT,
  personal_access_tokens: OTHER_PAT,
  postings: OTHER_POSTING,
  property_objects: OTHER_PROPERTY,
  property_owners: OTHER_OWNER,
  property_valuations: OTHER_VALUATION,
  space_event_sequences: OTHER_COUNTER,
  trading_accounts: OTHER_TRADING_BACKING,
};

const LEDGER_CONTEXT_ROWS = [
  ['categories', OTHER_CATEGORY],
  ['category_backing_accounts', OTHER_CATEGORY_BACKING],
  ['ledger_versions', OTHER_LEDGER_VERSION],
  ['journal_entries', OTHER_JOURNAL_ENTRY],
  ['journal_entry_revisions', OTHER_REVISION],
  ['postings', OTHER_POSTING],
  ['trading_accounts', OTHER_TRADING_BACKING],
] as const;

interface ConformanceRegistry {
  readonly profiles: Readonly<Record<string, readonly string[]>>;
  readonly tables: Readonly<Record<string, readonly string[]>>;
}

const CONFORMANCE = JSON.parse(
  readFileSync(
    new URL('../../../../docs/engineering/tenancy-conformance.json', import.meta.url),
    'utf8',
  ),
) as ConformanceRegistry;
const TABLE_ENTRIES = Object.entries(CONFORMANCE.tables);
const LIVE_CASE_IDS = [
  'actor-context-isolation',
  'catalog-exact',
  'cross-space-join-isolation',
  'dispatcher-read-denial',
  'profile-controls',
  'repository-context-reuse',
  'space-context-isolation',
] as const;
type LiveCaseId = (typeof LIVE_CASE_IDS)[number];

function tablesFor(caseId: LiveCaseId): readonly string[] {
  return TABLE_ENTRIES.filter(([, row]) => row.slice(2).includes(caseId))
    .map(([table]) => table)
    .sort();
}

const ACTOR_CONTEXT_TABLES = tablesFor('actor-context-isolation');
const M0_TABLES = tablesFor('catalog-exact');
const CROSS_SPACE_JOIN_TABLES = tablesFor('cross-space-join-isolation');
const DISPATCHER_READ_TABLES = tablesFor('dispatcher-read-denial');
const PROFILE_TABLES = tablesFor('profile-controls');
const REPOSITORY_REUSE_TABLES = tablesFor('repository-context-reuse');
const SPACE_CONTEXT_TABLES = tablesFor('space-context-isolation');
const DECLARED_CASE_IDS = [...new Set(TABLE_ENTRIES.flatMap(([, row]) => row.slice(2)))].sort();

type ContextRole = 'migration' | 'runtime';
type RoleClient = ContextRole | 'dispatcher';

const CONTEXT_ROLES: readonly { readonly label: string; readonly role: ContextRole }[] = [
  { label: MIGRATION_ROLE, role: 'migration' },
  { label: RUNTIME_ROLE, role: 'runtime' },
];

let database: TestDatabase;
let migrationClient: pg.Client | undefined;
let runtimeClient: pg.Client | undefined;
let dispatcherClient: pg.Client | undefined;

const discardDatabaseErrors = { error() {} };

async function createSpace(
  client: pg.Client,
  spaceId: string,
  assetId: string,
  archivedAt: Date | null,
): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(
      `INSERT INTO public.assets
         (id, financial_space_id, code, kind, decimal_places, display_precision)
       VALUES ($1, $2, 'RUB', 'fiat', 2, 2)`,
      [assetId, spaceId],
    );
    await client.query(
      `INSERT INTO public.financial_spaces
         (id, name, base_asset_id, timezone, default_locale, archived_at)
       VALUES ($1, 'Synthetic household', $2, 'Europe/Paris', 'en', $3)`,
      [spaceId, assetId, archivedAt],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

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

  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      `INSERT INTO public.users (id, username, password_hash, is_owner)
       VALUES ($1, 'isolation-owner', '$argon2id$synthetic', true),
              ($2, 'isolation-member', '$argon2id$synthetic', false)`,
      [ACTIVE_USER, OTHER_USER],
    );
    await createSpace(client, ACTIVE_SPACE, ACTIVE_ASSET, null);
    await createSpace(client, OTHER_SPACE, OTHER_ASSET, new Date('2026-01-01T00:00:00Z'));
    await client.query(
      "INSERT INTO public.property_objects (financial_space_id,id,name,category,icon,asset_id,version) VALUES ($1,$2,'Foreign home','real_estate','house',$3,1)",
      [OTHER_SPACE, OTHER_PROPERTY, OTHER_ASSET],
    );
    await client.query(
      "INSERT INTO public.household_people (financial_space_id,id,name,version) VALUES ($1,$2,'Foreign participant',1)",
      [OTHER_SPACE, OTHER_OWNER],
    );
    await client.query(
      'INSERT INTO public.property_owners (financial_space_id,id,object_id,person_id) VALUES ($1,$2,$3,$2)',
      [OTHER_SPACE, OTHER_OWNER, OTHER_PROPERTY],
    );
    await client.query(
      "INSERT INTO public.property_valuations (financial_space_id,id,object_id,effective_date,quantity) VALUES ($1,$2,$3,'2025-01-01',15000)",
      [OTHER_SPACE, OTHER_VALUATION, OTHER_PROPERTY],
    );
    await client.query(
      `INSERT INTO public.financial_space_members (id, financial_space_id, user_id)
       VALUES ($1, $2, $3), ($4, $5, $6)`,
      [ACTIVE_MEMBER, ACTIVE_SPACE, ACTIVE_USER, OTHER_MEMBER, OTHER_SPACE, OTHER_USER],
    );
    await client.query(
      `INSERT INTO public.sessions
         (id, user_id, token_hash, csrf_token_hash, absolute_expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 day'),
              ($5, $6, $7, $8, now() + interval '1 day')`,
      [
        ACTIVE_SESSION,
        ACTIVE_USER,
        '1'.repeat(64),
        '2'.repeat(64),
        OTHER_SESSION,
        OTHER_USER,
        '3'.repeat(64),
        '4'.repeat(64),
      ],
    );
    await client.query(
      `INSERT INTO public.user_preferences (user_id, ui_locale)
       VALUES ($1, 'en'), ($2, 'ru')`,
      [ACTIVE_USER, OTHER_USER],
    );
    await client.query(
      `INSERT INTO public.accounts
         (id, financial_space_id, name, account_type, accounting_role, asset_policy, asset_id,
          visibility, system_purpose)
       VALUES ($1, $2, 'Active synthetic account', 'bank', 'asset', 'single_asset', $3,
               'user', NULL),
              ($4, $5, 'Other synthetic account', 'bank', 'asset', 'single_asset', $6,
               'user', NULL),
              ($7, $2, 'Active category backing', 'system', 'expense', 'single_asset', $3,
               'system', 'category'),
              ($8, $5, 'Other category backing', 'system', 'expense', 'single_asset', $6,
               'system', 'category'),
              ($9, $2, 'Active trading', 'system', 'equity', 'single_asset', $3,
               'system', 'trading'),
              ($10, $5, 'Other trading', 'system', 'equity', 'single_asset', $6,
               'system', 'trading')`,
      [
        ACTIVE_ACCOUNT,
        ACTIVE_SPACE,
        ACTIVE_ASSET,
        OTHER_ACCOUNT,
        OTHER_SPACE,
        OTHER_ASSET,
        ACTIVE_CATEGORY_ACCOUNT,
        OTHER_CATEGORY_ACCOUNT,
        ACTIVE_TRADING_ACCOUNT,
        OTHER_TRADING_ACCOUNT,
      ],
    );
    await client.query(
      `INSERT INTO public.trading_accounts
         (id, financial_space_id, asset_id, account_id)
       VALUES ($1, $2, $3, $4), ($5, $6, $7, $8)`,
      [
        ACTIVE_TRADING_BACKING,
        ACTIVE_SPACE,
        ACTIVE_ASSET,
        ACTIVE_TRADING_ACCOUNT,
        OTHER_TRADING_BACKING,
        OTHER_SPACE,
        OTHER_ASSET,
        OTHER_TRADING_ACCOUNT,
      ],
    );
    await client.query(
      `INSERT INTO public.categories (id, financial_space_id, name, direction)
       VALUES ($1, $2, 'Active synthetic category', 'expense'),
              ($3, $4, 'Other synthetic category', 'expense')`,
      [ACTIVE_CATEGORY, ACTIVE_SPACE, OTHER_CATEGORY, OTHER_SPACE],
    );
    await client.query(
      `INSERT INTO public.category_backing_accounts
         (id, financial_space_id, category_id, category_direction, asset_id, account_id)
       VALUES ($1, $2, $3, 'expense', $4, $5),
              ($6, $7, $8, 'expense', $9, $10)`,
      [
        ACTIVE_CATEGORY_BACKING,
        ACTIVE_SPACE,
        ACTIVE_CATEGORY,
        ACTIVE_ASSET,
        ACTIVE_CATEGORY_ACCOUNT,
        OTHER_CATEGORY_BACKING,
        OTHER_SPACE,
        OTHER_CATEGORY,
        OTHER_ASSET,
        OTHER_CATEGORY_ACCOUNT,
      ],
    );
    for (const [id, space, actor, prefix, digest] of [
      [ACTIVE_PAT, ACTIVE_SPACE, ACTIVE_USER, 'abcdefghijklmnop', Buffer.alloc(32, 1)],
      [OTHER_PAT, OTHER_SPACE, OTHER_USER, 'qrstuvwxyzABCDEF', Buffer.alloc(32, 2)],
    ] as const) {
      await client.query('BEGIN');
      try {
        await client.query(
          "SELECT set_config('valtally.space_id',$1,true),set_config('valtally.actor_id',$2,true)",
          [space, actor],
        );
        await client.query(
          `INSERT INTO public.personal_access_tokens
             (id, financial_space_id, public_prefix, token_digest, scopes, created_by)
           VALUES ($1, $2, $3, $4, ARRAY['space:read'], $5)`,
          [id, space, prefix, digest, actor],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    await client.query(
      `INSERT INTO public.mutation_results
         (id, financial_space_id, actor_id, operation_id, idempotency_key_hash,
          request_digest, result_resource_type, result_resource_id)
       VALUES ($1, $2, $3, 'createAccount', $4, $5, 'account', $6),
              ($7, $8, $9, 'createAccount', $10, $11, 'account', $12)`,
      [
        ACTIVE_RESULT,
        ACTIVE_SPACE,
        ACTIVE_USER,
        'a'.repeat(64),
        'b'.repeat(64),
        ACTIVE_ACCOUNT,
        OTHER_RESULT,
        OTHER_SPACE,
        OTHER_USER,
        'c'.repeat(64),
        'd'.repeat(64),
        OTHER_ACCOUNT,
      ],
    );
    await client.query(
      `INSERT INTO public.audit_events
         (id, financial_space_id, actor_type, actor_id, action, target_type, target_id,
          source, correlation_id, safe_metadata)
       VALUES ($1, $2, 'user', $3, 'account.created', 'account', $4, 'api', $5,
               '{"version": 1}'::jsonb),
              ($6, $7, 'user', $8, 'account.created', 'account', $9, 'api', $10,
               '{"version": 1}'::jsonb)`,
      [
        ACTIVE_AUDIT,
        ACTIVE_SPACE,
        ACTIVE_USER,
        ACTIVE_ACCOUNT,
        ACTIVE_RESULT,
        OTHER_AUDIT,
        OTHER_SPACE,
        OTHER_USER,
        OTHER_ACCOUNT,
        OTHER_RESULT,
      ],
    );
    await client.query(
      `INSERT INTO public.space_event_sequences (id, financial_space_id, last_sequence)
       VALUES ($1, $2, 1), ($3, $4, 1)`,
      [ACTIVE_COUNTER, ACTIVE_SPACE, OTHER_COUNTER, OTHER_SPACE],
    );
    await client.query(
      `INSERT INTO public.outbox_events
         (id, financial_space_id, event_type, schema_version, sequence, actor_id,
          correlation_id, resource_type, resource_id, payload)
       VALUES ($1, $2, 'account.updated', 1, 1, $3, $4, 'account', $5,
               '{"state": "active", "version": 1}'::jsonb),
              ($6, $7, 'account.updated', 1, 1, $8, $9, 'account', $10,
               '{"state": "active", "version": 1}'::jsonb)`,
      [
        ACTIVE_EVENT,
        ACTIVE_SPACE,
        ACTIVE_USER,
        ACTIVE_RESULT,
        ACTIVE_ACCOUNT,
        OTHER_EVENT,
        OTHER_SPACE,
        OTHER_USER,
        OTHER_RESULT,
        OTHER_ACCOUNT,
      ],
    );
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO public.ledger_versions (id, financial_space_id, version)
         VALUES ($1, $2, 1)`,
        [OTHER_LEDGER_VERSION, OTHER_SPACE],
      );
      await client.query(
        `INSERT INTO ledger_read_state(id,financial_space_id,format_version,financial_version,operation_count) VALUES($1,$2,1,0,0)`,
        [OTHER_LEDGER_VERSION, OTHER_SPACE],
      );
      await client.query(
        `INSERT INTO ledger_account_day_totals(id,financial_space_id,account_id,asset_id,effective_date,quantity,income,expense,row_count) VALUES($1,$2,$3,$4,'2020-01-01',0,0,0,0)`,
        [OTHER_LEDGER_VERSION, OTHER_SPACE, OTHER_ACCOUNT, OTHER_ASSET],
      );
      await client.query(
        `INSERT INTO ledger_flow_day_totals(id,financial_space_id,account_id,asset_id,effective_date,category_id,flow_kind,quantity,row_count) VALUES($1,$2,$3,$4,'2020-01-01',NULL,'opening',0,0)`,
        [OTHER_LEDGER_VERSION, OTHER_SPACE, OTHER_ACCOUNT, OTHER_ASSET],
      );

      await client.query(
        `INSERT INTO public.mutation_results
           (id, financial_space_id, actor_id, operation_id, idempotency_key_hash,
            request_digest, result_resource_type, result_resource_id)
         VALUES ($1, $2, $3, 'createOpening', $4, $5, 'journal_entry', $6)`,
        [
          OTHER_OPENING_RESULT,
          OTHER_SPACE,
          OTHER_USER,
          'e'.repeat(64),
          'f'.repeat(64),
          OTHER_JOURNAL_ENTRY,
        ],
      );
      await client.query(
        `INSERT INTO public.journal_entries
           (id, financial_space_id, origin, entry_kind, opening_account_id, current_revision_id)
         VALUES ($1, $2, 'manual', 'opening', $3, $4)`,
        [OTHER_JOURNAL_ENTRY, OTHER_SPACE, OTHER_ACCOUNT, OTHER_REVISION],
      );
      await client.query(
        `INSERT INTO public.journal_entry_revisions
           (id, financial_space_id, journal_entry_id, revision_number, operation, state,
            effective_date, timezone, actor_id, correlation_id, committed_at, ledger_version, entry_kind, opening_account_id)
         VALUES ($1, $2, $3, 1, 'create', 'posted', DATE '2026-01-01', 'UTC',
                 $4, $5, now(), 1, 'opening', $6)`,
        [
          OTHER_REVISION,
          OTHER_SPACE,
          OTHER_JOURNAL_ENTRY,
          OTHER_USER,
          OTHER_OPENING_RESULT,
          OTHER_ACCOUNT,
        ],
      );
      await client.query(
        `INSERT INTO public.postings
           (id, financial_space_id, journal_entry_id, revision_id, posting_index,
            account_id, asset_id, quantity, reconciliation_line_id)
         VALUES ($1, $3, $4, $5, 0, $6, $7, 1, $8),
                ($2, $3, $4, $5, 1, $6, $7, -1, NULL)`,
        [
          OTHER_POSTING,
          OTHER_COUNTER_POSTING,
          OTHER_SPACE,
          OTHER_JOURNAL_ENTRY,
          OTHER_REVISION,
          OTHER_ACCOUNT,
          OTHER_ASSET,
          OTHER_OPENING_RESULT,
        ],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  });

  migrationClient = new pg.Client({ connectionString: database.migrationUrl });
  runtimeClient = new pg.Client({ connectionString: database.runtimeUrl });
  dispatcherClient = new pg.Client({ connectionString: database.dispatcherUrl });
  await migrationClient.connect();
  await runtimeClient.connect();
  await dispatcherClient.connect();
});

afterAll(async () => {
  await migrationClient?.end();
  await runtimeClient?.end();
  await dispatcherClient?.end();
  await database?.drop();
});

function clientFor(role: RoleClient): pg.Client {
  const client =
    role === 'migration' ? migrationClient : role === 'runtime' ? runtimeClient : dispatcherClient;
  if (client === undefined) {
    throw new Error(`${role} connection was never opened`);
  }
  return client;
}

interface Context {
  readonly space?: string;
  readonly actor?: string;
}

async function inContext<T>(
  role: ContextRole,
  context: Context,
  run: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = clientFor(role);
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

async function sqlstateInContext(
  role: ContextRole,
  context: Context,
  statement: string,
  values: readonly unknown[] = [],
): Promise<string> {
  return inContext(role, context, async (client) => {
    try {
      await client.query(statement, [...values]);
      return 'no_error';
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    }
  });
}

async function sqlstate(client: pg.Client, statement: string): Promise<string> {
  try {
    await client.query(statement);
    return 'no_error';
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
}

async function writeOutcomeInContext(
  role: ContextRole,
  context: Context,
  statement: string,
  values: readonly unknown[],
): Promise<number | string> {
  return inContext(role, context, async (client) => {
    try {
      const result = await client.query(statement, [...values]);
      return result.rowCount ?? 0;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    }
  });
}

async function appliedPublicTables(client: pg.Client): Promise<readonly string[]> {
  const result = await client.query<{ table_name: string }>(
    `SELECT c.relname AS table_name
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p')
      ORDER BY c.relname`,
  );
  return result.rows.map((row) => row.table_name);
}

describe('the applied M0 catalog inventory', () => {
  it('binds every declared live case to this executable suite', () => {
    expect(DECLARED_CASE_IDS).toEqual([...LIVE_CASE_IDS].sort());
  });

  it('exactly matches the cumulative table matrix', async () => {
    const catalog = await withSuperuser(database.superuserUrl, appliedPublicTables);
    expect(catalog).toEqual(M0_TABLES);
  });

  it.each(PROFILE_TABLES)('matches the live controls registered for public.%s', async (table) => {
    const [profileId] = CONFORMANCE.tables[table] ?? [];
    const [, scope, ownership, forceRls, context] = CONFORMANCE.profiles[profileId ?? ''] ?? [];
    const ownershipColumns = ownership?.startsWith('space-owned:')
      ? ownership === 'space-owned:financial_space_id+composite-id'
        ? ((
            {
              crypto_assets: ['financial_space_id', 'connection_id', 'asset_id'],
              crypto_history: ['financial_space_id', 'connection_id', 'transaction_id', 'revision'],
              crypto_prices: [
                'financial_space_id',
                'connection_id',
                'asset_id',
                'observed_at',
                'provider',
              ],
              crypto_account_bindings: [
                'financial_space_id',
                'owner_user_id',
                'connection_id',
                'source_asset_id',
              ],
              crypto_review_decisions: ['financial_space_id', 'owner_user_id', 'source_identity'],
              crypto_review_entries: [
                'financial_space_id',
                'owner_user_id',
                'source_identity',
                'component_id',
              ],
              crypto_source_aliases: ['financial_space_id', 'owner_user_id', 'key_identity'],
            } as Record<string, string[]>
          )[table] ?? ['financial_space_id', 'id'])
        : ownership.slice('space-owned:'.length).split('+')
      : [];
    const controls = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{
        enabled: boolean;
        forced: boolean;
        has_space_id: boolean;
        has_composite_id: boolean;
        has_id_primary_key: boolean;
        policy_count: number;
        using_space: boolean;
        using_actor: boolean;
        check_space: boolean;
        check_actor: boolean;
        using_expression: string | null;
        check_expression: string | null;
      }>(
        `SELECT c.relrowsecurity AS enabled,
                c.relforcerowsecurity AS forced,
                EXISTS (
                  SELECT 1 FROM pg_attribute a
                   WHERE a.attrelid = c.oid AND a.attname = 'financial_space_id'
                     AND a.attnum > 0 AND NOT a.attisdropped
                ) AS has_space_id,
                EXISTS (
                  SELECT 1 FROM pg_constraint k
                   WHERE k.conrelid = c.oid AND k.contype IN ('u', 'p')
                     AND ARRAY(
                       SELECT a.attname::text
                         FROM unnest(k.conkey) WITH ORDINALITY key(attnum, position)
                         JOIN pg_attribute a ON a.attrelid = k.conrelid
                                            AND a.attnum = key.attnum
                        ORDER BY key.position
                     ) = $2::text[]
                ) AS has_composite_id,
                EXISTS (
                  SELECT 1 FROM pg_constraint k
                   WHERE k.conrelid = c.oid AND k.contype = 'p'
                     AND ARRAY(
                       SELECT a.attname::text
                         FROM unnest(k.conkey) WITH ORDINALITY key(attnum, position)
                         JOIN pg_attribute a ON a.attrelid = k.conrelid
                                            AND a.attnum = key.attnum
                        ORDER BY key.position
                     ) = ARRAY['id']::text[]
                ) AS has_id_primary_key,
                (SELECT count(*)::integer FROM pg_policy p WHERE p.polrelid = c.oid)
                  AS policy_count,
                EXISTS (
                  SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid
                    AND pg_get_expr(p.polqual, p.polrelid) LIKE '%valtally_space_context%'
                ) AS using_space,
                EXISTS (
                  SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid
                    AND pg_get_expr(p.polqual, p.polrelid) LIKE '%valtally_actor_context%'
                ) AS using_actor,
                EXISTS (
                  SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid
                    AND pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%valtally_space_context%'
                ) AS check_space,
                EXISTS (
                  SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid
                    AND pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%valtally_actor_context%'
                ) AS check_actor,
                (SELECT pg_get_expr(p.polqual, p.polrelid) FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname <> 'ledger_dependency_read' LIMIT 1) AS using_expression,
                (SELECT pg_get_expr(p.polwithcheck, p.polrelid) FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname <> 'ledger_dependency_read' LIMIT 1) AS check_expression
           FROM pg_class c
          WHERE c.oid = $1::regclass`,
        [`public.${table}`, ownershipColumns],
      ),
    );
    const row = controls.rows[0];
    const space = scope === 'space root' || scope === 'space-owned';
    const spacePolicy = [
      'space',
      'space-or-own-actor-read',
      'space-and-actor',
      'space-or-own-actor-read-and-actor-write',
      'space-or-verified-email-read',
      'space-member-read-migration-write',
      'space-actor-read-migration-write',
    ].includes(context ?? '');
    const validContext = {
      infrastructure: ['none'],
      'actor-scoped': ['none', 'actor-query', 'actor'],
      'instance-scoped': ['none'],
      'space root': ['space'],
      'space-owned': [
        'space',
        'space-or-own-actor-read',
        'space-and-actor',
        'space-or-own-actor-read-and-actor-write',
        'space-or-verified-email-read',
        'space-member-read-migration-write',
        'space-actor-read-migration-write',
      ],
    }[scope ?? '']?.includes(context ?? '');
    const expectedOwnership =
      scope === 'space-owned'
        ? ownership
        : scope === 'space root'
          ? 'space-identity:id'
          : 'not-space-owned';

    expect(row).toBeDefined();
    expect(validContext).toBe(true);
    expect(ownership).toBe(expectedOwnership);
    if (scope === 'space-owned') expect(ownershipColumns[0]).toBe('financial_space_id');
    expect(forceRls).toBe(space || context === 'actor' ? 'required' : 'not-applicable');
    expect(row?.enabled).toBe(forceRls === 'required');
    expect(row?.forced).toBe(forceRls === 'required');
    const ledgerDependencyRead = [
      'bank_account_links',
      'bank_history_links',
      'crypto_account_bindings',
    ].includes(table);
    expect(row?.policy_count).toBe(
      context === 'space-or-verified-email-read' || ledgerDependencyRead
        ? 2
        : spacePolicy || context === 'actor'
          ? 1
          : 0,
    );
    if (ledgerDependencyRead) {
      const dependency = await withSuperuser(database.superuserUrl, (client) =>
        client.query<{ command: string; roles: string[]; using_expression: string }>(
          `SELECT p.polcmd AS command,
                  ARRAY(SELECT r.rolname::text FROM pg_roles r WHERE r.oid=ANY(p.polroles) ORDER BY r.rolname) AS roles,
                  pg_get_expr(p.polqual,p.polrelid) AS using_expression
             FROM pg_policy p WHERE p.polrelid=$1::regclass AND p.polname='ledger_dependency_read'`,
          [`public.${table}`],
        ),
      );
      expect(dependency.rows).toHaveLength(1);
      expect(dependency.rows[0]).toMatchObject({ command: 'r', roles: [MIGRATION_ROLE] });
      expect(dependency.rows[0]?.using_expression.replaceAll(/[()\s]/g, '')).toBe(
        "CURRENT_USER='valtally_migration'::nameANDfinancial_space_id=valtally_space_context",
      );
    }
    expect(row?.using_space).toBe(spacePolicy);
    expect(row?.using_actor).toBe(
      [
        'space-or-own-actor-read',
        'space-and-actor',
        'actor',
        'space-or-own-actor-read-and-actor-write',
        'space-member-read-migration-write',
        'space-actor-read-migration-write',
      ].includes(context ?? ''),
    );
    expect(row?.check_space).toBe(spacePolicy);
    expect(row?.check_actor).toBe(
      context === 'actor' ||
        context === 'space-and-actor' ||
        context === 'space-or-own-actor-read-and-actor-write',
    );
    expect(row?.has_space_id).toBe(scope === 'space-owned');
    if (
      context === 'space-member-read-migration-write' ||
      context === 'space-actor-read-migration-write'
    ) {
      const normalize = (expression: string | null | undefined) =>
        expression?.replaceAll(/\s/g, '');
      const migrationCheck =
        "((financial_space_id=valtally_space_context())AND(CURRENT_USER='valtally_migration'::name))";
      const using =
        context === 'space-actor-read-migration-write'
          ? "((financial_space_id=valtally_space_context())AND((owner_user_id=valtally_actor_context())OR(CURRENT_USER='valtally_migration'::name)))"
          : "((financial_space_id=valtally_space_context())AND((CURRENT_USER='valtally_migration'::name)OR(EXISTS(SELECT1FROMfinancial_space_membersmWHERE((m.financial_space_id=csv_import_identity_keys.financial_space_id)AND(m.user_id=valtally_actor_context())AND(m.departed_atISNULL))))))";
      expect(normalize(row?.using_expression)).toBe(using);
      expect(normalize(row?.check_expression)).toBe(migrationCheck);
    }
    if (context === 'space-and-actor') {
      const conjunction =
        'financial_space_id=valtally_space_contextANDowner_user_id=valtally_actor_context';
      const normalize = (expression: string | null | undefined) =>
        expression?.replaceAll(/[()\s]/g, '');
      expect(normalize(row?.using_expression)).toBe(conjunction);
      expect(normalize(row?.check_expression)).toBe(conjunction);
    }
    if (context === 'space-or-verified-email-read') {
      const policies = await withSuperuser(database.superuserUrl, (client) =>
        client.query<{
          name: string;
          command: string;
          using_expression: string | null;
          check_expression: string | null;
        }>(
          `SELECT polname AS name, polcmd AS command,
                  pg_get_expr(polqual, polrelid) AS using_expression,
                  pg_get_expr(polwithcheck, polrelid) AS check_expression
             FROM pg_policy
            WHERE polrelid = $1::regclass
            ORDER BY polname`,
          [`public.${table}`],
        ),
      );
      const normalize = (expression: string | null) =>
        expression?.replaceAll(/\s|[()]|::text/g, '').toLowerCase();
      expect(
        policies.rows.map((policy) => ({
          name: policy.name,
          command: policy.command,
          using_expression: normalize(policy.using_expression),
          check_expression: normalize(policy.check_expression),
        })),
      ).toEqual([
        {
          name: 'space_invitations_recipient',
          command: 'r',
          using_expression: "recipient_email=nullifcurrent_setting'valtally.invitee_email',true,''",
          check_expression: undefined,
        },
        {
          name: 'space_invitations_space',
          command: '*',
          using_expression: 'financial_space_id=valtally_space_context',
          check_expression: 'financial_space_id=valtally_space_context',
        },
      ]);
    }
    if (scope === 'space-owned') {
      expect(row?.has_composite_id).toBe(true);
    }
    if (ownership === 'space-identity:id') {
      expect(row?.has_id_primary_key).toBe(true);
    }
  });

  it('discovers valid PostgreSQL declaration variants from the catalog', async () => {
    const client = clientFor('migration');
    await client.query('BEGIN');
    try {
      await client.query(
        'CREATE TABLE IF NOT EXISTS public.if_not_exists_fixture (id integer PRIMARY KEY)',
      );
      await client.query('CREATE UNLOGGED TABLE public.unlogged_fixture (id integer PRIMARY KEY)');
      await client.query('create table public.lowercase_fixture (id integer PRIMARY KEY)');
      await client.query('CREATE TABLE public."quoted_fixture" (id integer PRIMARY KEY)');
      await client.query('CREATE\nTABLE\npublic.multiline_fixture (id integer PRIMARY KEY)');

      const catalog = await appliedPublicTables(client);
      expect(catalog.filter((table) => table.endsWith('_fixture'))).toEqual([
        'if_not_exists_fixture',
        'lowercase_fixture',
        'multiline_fixture',
        'quoted_fixture',
        'unlogged_fixture',
      ]);
    } finally {
      await client.query('ROLLBACK');
    }
  });
});

async function dispatcherExposure(client: pg.Client) {
  const table = await client.query<{ table_name: string; relkind: string; privilege: string }>(
    `SELECT c.relname AS table_name, c.relkind, p.privilege
       FROM pg_class c
       CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
                          ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) AS p(privilege)
      WHERE c.relnamespace = 'public'::regnamespace
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND has_table_privilege($1, c.oid, p.privilege)`,
    [DISPATCHER_ROLE],
  );
  const column = await client.query<{
    table_name: string;
    column_name: string;
    privilege: string;
  }>(
    `SELECT c.relname AS table_name, a.attname AS column_name, p.privilege
       FROM pg_class c
       JOIN pg_attribute a ON a.attrelid = c.oid
                          AND a.attnum > 0
                          AND NOT a.attisdropped
       CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'),
                          ('REFERENCES')) AS p(privilege)
      WHERE c.relnamespace = 'public'::regnamespace
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND has_column_privilege($1, c.oid, a.attnum, p.privilege)`,
    [DISPATCHER_ROLE],
  );
  const routine = await client.query<{ routine_name: string }>(
    `SELECT p.proname AS routine_name
       FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND has_function_privilege($1, p.oid, 'EXECUTE')`,
    [DISPATCHER_ROLE],
  );
  const sequence = await client.query<{ sequence_name: string; privilege: string }>(
    `SELECT c.relname AS sequence_name, p.privilege
       FROM pg_class c
       CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) AS p(privilege)
      WHERE c.relnamespace = 'public'::regnamespace
        AND c.relkind = 'S'
        AND has_sequence_privilege($1, c.oid, p.privilege)`,
    [DISPATCHER_ROLE],
  );
  const publicObjects = await client.query<{
    object_name: string;
    object_kind: string;
    privilege: string;
  }>(
    `SELECT c.relname AS object_name, c.relkind::text AS object_kind,
            acl.privilege_type AS privilege
       FROM pg_class c
       CROSS JOIN LATERAL aclexplode(
         COALESCE(c.relacl, acldefault(
           (CASE WHEN c.relkind = 'S' THEN 'S' ELSE 'r' END)::"char", c.relowner
         ))
       ) acl
      WHERE c.relnamespace = 'public'::regnamespace
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
        AND acl.grantee = 0
      UNION ALL
     SELECT p.proname, 'function', acl.privilege_type
       FROM pg_proc p
       CROSS JOIN LATERAL aclexplode(
         COALESCE(p.proacl, acldefault('f'::"char", p.proowner))
       ) acl
      WHERE p.pronamespace = 'public'::regnamespace
        AND acl.grantee = 0`,
  );
  const defaultPrivileges = await client.query<{
    object_kind: string;
    grantee: string;
    privilege: string;
  }>(
    `WITH owner AS (
       SELECT oid FROM pg_roles WHERE rolname = $1
     ), kinds(object_kind) AS (
       VALUES ('r'::"char"), ('S'::"char"), ('f'::"char")
     ), applicable_defaults AS (
       SELECT kinds.object_kind,
              COALESCE(global_defaults.defaclacl, acldefault(kinds.object_kind, owner.oid)) AS acl
         FROM owner
         CROSS JOIN kinds
         LEFT JOIN pg_default_acl global_defaults
           ON global_defaults.defaclrole = owner.oid
          AND global_defaults.defaclnamespace = 0
          AND global_defaults.defaclobjtype = kinds.object_kind
       UNION ALL
       SELECT defaults.defaclobjtype, defaults.defaclacl
         FROM owner
         JOIN pg_default_acl defaults ON defaults.defaclrole = owner.oid
        WHERE defaults.defaclnamespace = 'public'::regnamespace
          AND defaults.defaclobjtype IN ('r', 'S', 'f')
     )
     SELECT applicable_defaults.object_kind::text,
            CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE acl.grantee::regrole::text END AS grantee,
            acl.privilege_type AS privilege
       FROM applicable_defaults
       CROSS JOIN LATERAL aclexplode(applicable_defaults.acl) acl
      WHERE acl.grantee IN (0, $2::regrole::oid)`,
    [MIGRATION_ROLE, DISPATCHER_ROLE],
  );
  const memberships = await client.query<{ role_name: string }>(
    `SELECT roleid::regrole::text AS role_name
       FROM pg_auth_members
      WHERE member = $1::regrole`,
    [DISPATCHER_ROLE],
  );
  return { table, column, routine, sequence, publicObjects, defaultPrivileges, memberships };
}

describe('the dormant M0 dispatcher boundary', () => {
  it('has no effective, PUBLIC, default, or inherited domain authority', async () => {
    const grants = await withSuperuser(database.superuserUrl, dispatcherExposure);

    expect(grants.table.rows).toEqual([]);
    expect(grants.column.rows).toEqual([]);
    expect(grants.routine.rows).toEqual([]);
    expect(grants.sequence.rows).toEqual([]);
    expect(grants.publicObjects.rows).toEqual([]);
    expect(grants.defaultPrivileges.rows).toEqual([]);
    expect(grants.memberships.rows).toEqual([]);
  });

  it('rejects synthetic authority across every applicable relation kind and grant path', async () => {
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('BEGIN');
      try {
        await client.query('CREATE TABLE public.dispatcher_table_fixture (id integer)');
        await client.query(
          'CREATE TABLE public.dispatcher_partitioned_fixture (id integer) PARTITION BY RANGE (id)',
        );
        await client.query(
          'CREATE VIEW public.dispatcher_view_fixture AS SELECT id FROM public.dispatcher_table_fixture',
        );
        await client.query(
          'CREATE MATERIALIZED VIEW public.dispatcher_materialized_fixture AS SELECT 1 AS id',
        );
        await client.query('CREATE FOREIGN DATA WRAPPER dispatcher_fdw_fixture NO HANDLER');
        await client.query(
          'CREATE SERVER dispatcher_server_fixture FOREIGN DATA WRAPPER dispatcher_fdw_fixture',
        );
        await client.query(
          'CREATE FOREIGN TABLE public.dispatcher_foreign_fixture (id integer) SERVER dispatcher_server_fixture',
        );
        await client.query('CREATE SEQUENCE public.dispatcher_sequence_fixture');
        await client.query(
          "CREATE FUNCTION public.dispatcher_function_fixture() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
        );
        await client.query(
          `GRANT SELECT ON TABLE public.dispatcher_table_fixture,
                                 public.dispatcher_partitioned_fixture,
                                 public.dispatcher_view_fixture,
                                 public.dispatcher_materialized_fixture,
                                 public.dispatcher_foreign_fixture
             TO ${DISPATCHER_ROLE}`,
        );
        await client.query(
          `GRANT MAINTAIN ON TABLE public.dispatcher_table_fixture TO ${DISPATCHER_ROLE}`,
        );
        await client.query('GRANT SELECT ON public.dispatcher_view_fixture TO PUBLIC');
        await client.query(
          `GRANT USAGE ON SEQUENCE public.dispatcher_sequence_fixture TO ${DISPATCHER_ROLE}`,
        );
        await client.query(
          `GRANT EXECUTE ON FUNCTION public.dispatcher_function_fixture() TO ${DISPATCHER_ROLE}`,
        );
        await client.query(`GRANT ${RUNTIME_ROLE} TO ${DISPATCHER_ROLE}`);
        await client.query(
          `ALTER DEFAULT PRIVILEGES FOR ROLE ${MIGRATION_ROLE}
             GRANT EXECUTE ON FUNCTIONS TO ${DISPATCHER_ROLE}`,
        );
        await client.query(
          `ALTER DEFAULT PRIVILEGES FOR ROLE ${MIGRATION_ROLE} IN SCHEMA public
             GRANT SELECT ON TABLES TO ${DISPATCHER_ROLE}`,
        );

        const grants = await dispatcherExposure(client);
        expect([
          ...new Set(grants.table.rows.map((row) => `${row.table_name}:${row.relkind}`)),
        ]).toEqual(
          expect.arrayContaining([
            'dispatcher_table_fixture:r',
            'dispatcher_partitioned_fixture:p',
            'dispatcher_view_fixture:v',
            'dispatcher_materialized_fixture:m',
            'dispatcher_foreign_fixture:f',
          ]),
        );
        expect(grants.table.rows).toContainEqual({
          table_name: 'dispatcher_table_fixture',
          relkind: 'r',
          privilege: 'MAINTAIN',
        });
        expect(grants.publicObjects.rows.length).toBeGreaterThan(0);
        expect(grants.defaultPrivileges.rows).toContainEqual({
          object_kind: 'f',
          grantee: DISPATCHER_ROLE,
          privilege: 'EXECUTE',
        });
        expect(grants.defaultPrivileges.rows).toContainEqual({
          object_kind: 'r',
          grantee: DISPATCHER_ROLE,
          privilege: 'SELECT',
        });
        expect(grants.memberships.rows).toEqual([{ role_name: RUNTIME_ROLE }]);
      } finally {
        await client.query('ROLLBACK');
      }
    });
  });

  it.each(DISPATCHER_READ_TABLES)('cannot read public.%s', async (table) => {
    await expect(
      clientFor('dispatcher').query(`SELECT * FROM public.${table} LIMIT 1`),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('cannot write or join domain rows', async () => {
    await expect(
      clientFor('dispatcher').query(
        'UPDATE public.financial_spaces SET name = name WHERE id = $1',
        [OTHER_SPACE],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      clientFor('dispatcher').query(
        `SELECT f.id
           FROM public.sessions s
           JOIN public.financial_space_members m ON m.user_id = s.user_id
           JOIN public.assets a ON a.financial_space_id = m.financial_space_id
           JOIN public.financial_spaces f ON f.id = a.financial_space_id
          WHERE s.id = $1`,
        [OTHER_SESSION],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('cannot turn a local setting into domain access or leave it on reuse', async () => {
    const client = clientFor('dispatcher');
    await client.query('BEGIN');
    try {
      await client.query('SELECT set_config($1, $2, true)', ['valtally.space_id', ACTIVE_SPACE]);
      expect(await sqlstate(client, 'SELECT id FROM public.assets')).toBe('42501');
    } finally {
      await client.query('ROLLBACK');
    }

    const context = await client.query<{ missing: boolean }>(
      `SELECT nullif(current_setting('valtally.space_id', true), '') IS NULL AS missing`,
    );
    expect(context.rows[0]?.missing).toBe(true);
    expect(await sqlstate(client, 'SELECT id FROM public.assets')).toBe('42501');
  });
});

describe('ledger table space context', () => {
  it.each(LEDGER_CONTEXT_ROWS)(
    'prevents missing or wrong context from reading or writing public.%s',
    async (table, id) => {
      for (const context of [{}, { space: ACTIVE_SPACE }] as const) {
        const outcome = await inContext('migration', context, async (client) => {
          const read = await client.query<{ id: string }>(
            `SELECT id FROM public.${table} WHERE id = $1`,
            [id],
          );
          const write = await client.query<{ id: string }>(
            `UPDATE public.${table} SET id = id WHERE id = $1 RETURNING id`,
            [id],
          );
          return { read: read.rows, write: write.rows };
        });
        expect(outcome).toEqual({ read: [], write: [] });
      }
    },
  );
});

describe.each(CONTEXT_ROLES)('$label under forced row-level security', ({ role }) => {
  it('has SELECT authority but actor context reveals only the actor membership', async () => {
    expect(ACTOR_CONTEXT_TABLES).toEqual(['financial_space_members']);
    const visible = await inContext(role, { actor: ACTIVE_USER }, async (client) => {
      const authority = await client.query<{ allowed: boolean }>(
        `SELECT has_table_privilege(
                  current_user,
                  'public.financial_space_members',
                  'SELECT'
                ) AS allowed`,
      );
      const members = await client.query<{ id: string }>(
        `SELECT id
           FROM public.financial_space_members
          WHERE id = ANY($1::uuid[])
          ORDER BY id`,
        [[ACTIVE_MEMBER, OTHER_MEMBER]],
      );
      return { authority: authority.rows[0]?.allowed, members: members.rows };
    });

    expect(visible).toEqual({ authority: true, members: [{ id: ACTIVE_MEMBER }] });
  });

  it('reveals no membership when both contexts are missing', async () => {
    const client = clientFor(role);
    const members = await client.query<{ id: string }>(
      'SELECT id FROM public.financial_space_members ORDER BY id',
    );

    expect(members.rows).toEqual([]);
  });

  it('fails closed on malformed actor context', async () => {
    expect(
      await sqlstateInContext(
        role,
        { actor: 'not-an-identifier' },
        'SELECT id FROM public.financial_space_members',
      ),
    ).toBe('22P02');
  });

  it('expires actor context before the same physical connection is reused', async () => {
    const client = clientFor(role);
    await client.query('BEGIN');
    await client.query('SELECT set_config($1, $2, true)', ['valtally.actor_id', ACTIVE_USER]);
    const inside = await client.query<{ id: string }>(
      'SELECT id FROM public.financial_space_members ORDER BY id',
    );
    await client.query('COMMIT');
    expect(inside.rows).toEqual([{ id: ACTIVE_MEMBER }]);

    const context = await client.query<{ actor_id: string | null }>(
      'SELECT public.valtally_actor_context()::text AS actor_id',
    );
    expect(context.rows[0]).toEqual({ actor_id: null });

    const after = await client.query<{ id: string }>(
      'SELECT id FROM public.financial_space_members ORDER BY id',
    );
    expect(after.rows).toEqual([]);
  });

  it('hides every foreign direct identifier', async () => {
    expect(SPACE_CONTEXT_TABLES).toEqual([
      'accounts',
      'assets',
      'audit_events',
      'categories',
      'category_backing_accounts',
      'financial_space_members',
      'financial_spaces',
      'journal_entries',
      'journal_entry_revisions',
      'ledger_account_day_totals',
      'ledger_flow_day_totals',
      'ledger_read_state',
      'ledger_versions',
      'mutation_results',
      'outbox_events',
      'personal_access_tokens',
      'postings',
      'property_objects',
      'property_owners',
      'property_valuations',
      'space_event_sequences',
      'trading_accounts',
    ]);
    const outcomes: Record<string, readonly { readonly id: string }[] | string> = {};
    for (const table of SPACE_CONTEXT_TABLES) {
      const id = OTHER_ROW_IDS[table];
      expect(id).toBeDefined();
      if (role === 'runtime' && ['audit_events', 'outbox_events'].includes(table)) {
        outcomes[table] = await sqlstateInContext(
          role,
          { space: ACTIVE_SPACE },
          `SELECT id FROM public.${table} WHERE id = $1`,
          [id],
        );
      } else {
        outcomes[table] = await inContext(role, { space: ACTIVE_SPACE }, async (client) => {
          const result = await client.query<{ id: string }>(
            `SELECT id FROM public.${table} WHERE id = $1`,
            [id],
          );
          return result.rows;
        });
      }
    }

    expect(outcomes).toEqual(
      Object.fromEntries(
        SPACE_CONTEXT_TABLES.map((table) => [
          table,
          role === 'runtime' && ['audit_events', 'outbox_events'].includes(table) ? '42501' : [],
        ]),
      ),
    );
  });

  it('hides every foreign session-to-space join', async () => {
    expect(CROSS_SPACE_JOIN_TABLES).toEqual([
      'accounts',
      'assets',
      'audit_events',
      'categories',
      'category_backing_accounts',
      'financial_space_members',
      'financial_spaces',
      'mutation_results',
      'outbox_events',
      'personal_access_tokens',
      'sessions',
      'space_event_sequences',
      'trading_accounts',
    ]);
    const outcomes: Record<string, readonly { readonly id: string }[] | string> = {};
    for (const table of CROSS_SPACE_JOIN_TABLES.filter((candidate) => candidate !== 'sessions')) {
      const ownershipJoin =
        table === 'financial_spaces'
          ? 'target.id = member.financial_space_id'
          : 'target.financial_space_id = member.financial_space_id';
      const statement = `SELECT target.id
           FROM public.sessions session
           JOIN public.financial_space_members member ON member.user_id = session.user_id
           JOIN public.${table} target ON ${ownershipJoin}
          WHERE session.id = $1`;
      if (role === 'runtime' && ['audit_events', 'outbox_events'].includes(table)) {
        outcomes[table] = await sqlstateInContext(role, { space: ACTIVE_SPACE }, statement, [
          OTHER_SESSION,
        ]);
      } else {
        outcomes[table] = await inContext(role, { space: ACTIVE_SPACE }, async (client) => {
          const result = await client.query<{ id: string }>(statement, [OTHER_SESSION]);
          return result.rows;
        });
      }
    }

    expect(outcomes).toEqual(
      Object.fromEntries(
        CROSS_SPACE_JOIN_TABLES.filter((table) => table !== 'sessions').map((table) => [
          table,
          role === 'runtime' && ['audit_events', 'outbox_events'].includes(table) ? '42501' : [],
        ]),
      ),
    );
  });

  it('changes no foreign space-owned row and refuses mismatched inserts', async () => {
    const spaces = await writeOutcomeInContext(
      role,
      { space: ACTIVE_SPACE },
      'UPDATE public.financial_spaces SET name = name WHERE id = $1',
      [OTHER_SPACE],
    );
    const assets = await writeOutcomeInContext(
      role,
      { space: ACTIVE_SPACE },
      'UPDATE public.assets SET code = code WHERE id = $1',
      [OTHER_ASSET],
    );
    const members = await writeOutcomeInContext(
      role,
      { space: ACTIVE_SPACE },
      'UPDATE public.financial_space_members SET user_id = user_id WHERE id = $1',
      [OTHER_MEMBER],
    );
    const pats = await writeOutcomeInContext(
      role,
      { space: ACTIVE_SPACE },
      'UPDATE public.personal_access_tokens SET last_used_at = now() WHERE id = $1',
      [OTHER_PAT],
    );
    const changed = [spaces, assets, members, pats];
    expect(changed).toEqual(role === 'runtime' ? [0, '42501', '42501', 0] : [0, 0, 0, 0]);

    expect(
      await sqlstateInContext(
        role,
        { space: ACTIVE_SPACE },
        `INSERT INTO public.assets
           (financial_space_id, code, kind, decimal_places, display_precision)
         VALUES ($1, 'USD', 'fiat', 2, 2)`,
        [OTHER_SPACE],
      ),
    ).toBe('42501');

    for (const revoked of [false, true]) {
      expect(
        await sqlstateInContext(
          role,
          { space: ACTIVE_SPACE, actor: ACTIVE_USER },
          `INSERT INTO public.personal_access_tokens
             (financial_space_id, public_prefix, token_digest, scopes, created_by, revoked_at)
           VALUES ($1, 'foreignPATprefix', $2, ARRAY['space:read'], $3,
                   CASE WHEN $4::boolean THEN clock_timestamp() ELSE NULL END)`,
          [OTHER_SPACE, Buffer.alloc(32, 3), OTHER_USER, revoked],
        ),
        // Active credentials fail the membership trigger first. A revoked row
        // bypasses that trigger and must still be rejected by the tenant RLS policy.
      ).toBe(revoked ? '42501' : '23514');
    }
  });

  it('fails closed on malformed context', async () => {
    expect(
      await sqlstateInContext(role, { space: 'not-an-identifier' }, 'SELECT id FROM public.assets'),
    ).toBe('22P02');
  });

  it('clears both contexts before the same physical connection is reused', async () => {
    const client = clientFor(role);
    await client.query('BEGIN');
    await client.query('SELECT set_config($1, $2, true)', ['valtally.space_id', ACTIVE_SPACE]);
    await client.query('SELECT set_config($1, $2, true)', ['valtally.actor_id', ACTIVE_USER]);
    const inside = await client.query<{ id: string }>(
      'SELECT id FROM public.assets WHERE id = $1',
      [ACTIVE_ASSET],
    );
    await client.query('COMMIT');
    expect(inside.rows).toEqual([{ id: ACTIVE_ASSET }]);

    const contexts = await client.query<{ space_id: string | null; actor_id: string | null }>(
      `SELECT public.valtally_space_context()::text AS space_id,
              public.valtally_actor_context()::text AS actor_id`,
    );
    expect(contexts.rows[0]).toEqual({ space_id: null, actor_id: null });

    const after = await client.query<{ id: string }>('SELECT id FROM public.assets');
    expect(after.rows).toEqual([]);
  });
});

describe('repository context guard', () => {
  it('requires fresh context on pooled reuse and aborts a missing-context call', async () => {
    expect(REPOSITORY_REUSE_TABLES).toEqual([
      'accounts',
      'assets',
      'categories',
      'category_backing_accounts',
      'mutation_results',
      'personal_access_tokens',
      'trading_accounts',
    ]);
    const runtime = createRuntimeDatabase(database.runtimeUrl, discardDatabaseErrors);
    try {
      const first = await withTenantContext(
        runtime.db,
        { financialSpaceId: ACTIVE_SPACE },
        async (trx) => {
          const backend = await sql<{
            pid: number;
          }>`select pg_backend_pid()::integer as pid`.execute(trx);
          const [accounts, assets, categories, categoryBackings, trading, results, pats] =
            await Promise.all([
              trx.selectFrom('accounts').select('id').where('id', '=', ACTIVE_ACCOUNT).execute(),
              trx.selectFrom('assets').select('id').where('id', '=', ACTIVE_ASSET).execute(),
              trx.selectFrom('categories').select('id').where('id', '=', ACTIVE_CATEGORY).execute(),
              trx
                .selectFrom('category_backing_accounts')
                .select('id')
                .where('id', '=', ACTIVE_CATEGORY_BACKING)
                .execute(),
              trx
                .selectFrom('trading_accounts')
                .select('id')
                .where('id', '=', ACTIVE_TRADING_BACKING)
                .execute(),
              trx
                .selectFrom('mutation_results')
                .select('id')
                .where('id', '=', ACTIVE_RESULT)
                .execute(),
              trx
                .selectFrom('personal_access_tokens')
                .select('id')
                .where('id', '=', ACTIVE_PAT)
                .execute(),
            ]);
          return {
            pid: backend.rows[0]?.pid,
            accounts,
            assets,
            categories,
            categoryBackings,
            trading,
            results,
            pats,
          };
        },
      );
      const reused = await withTenantContext(runtime.db, { actorId: ACTIVE_USER }, async (trx) => {
        const backend = await sql<{ pid: number }>`select pg_backend_pid()::integer as pid`.execute(
          trx,
        );
        const [accounts, assets, categories, categoryBackings, trading, results, pats] =
          await Promise.all([
            trx.selectFrom('accounts').select('id').where('id', '=', ACTIVE_ACCOUNT).execute(),
            trx.selectFrom('assets').select('id').where('id', '=', ACTIVE_ASSET).execute(),
            trx.selectFrom('categories').select('id').where('id', '=', ACTIVE_CATEGORY).execute(),
            trx
              .selectFrom('category_backing_accounts')
              .select('id')
              .where('id', '=', ACTIVE_CATEGORY_BACKING)
              .execute(),
            trx
              .selectFrom('trading_accounts')
              .select('id')
              .where('id', '=', ACTIVE_TRADING_BACKING)
              .execute(),
            trx
              .selectFrom('mutation_results')
              .select('id')
              .where('id', '=', ACTIVE_RESULT)
              .execute(),
            trx
              .selectFrom('personal_access_tokens')
              .select('id')
              .where('id', '=', ACTIVE_PAT)
              .execute(),
          ]);
        return {
          pid: backend.rows[0]?.pid,
          accounts,
          assets,
          categories,
          categoryBackings,
          trading,
          results,
          pats,
        };
      });

      expect(typeof first.pid).toBe('number');
      expect(first).toMatchObject({
        accounts: [{ id: ACTIVE_ACCOUNT }],
        assets: [{ id: ACTIVE_ASSET }],
        categories: [{ id: ACTIVE_CATEGORY }],
        categoryBackings: [{ id: ACTIVE_CATEGORY_BACKING }],
        trading: [{ id: ACTIVE_TRADING_BACKING }],
        results: [{ id: ACTIVE_RESULT }],
        pats: [{ id: ACTIVE_PAT }],
      });
      expect(reused.pid).toBe(first.pid);
      expect(reused).toMatchObject({
        accounts: [],
        assets: [],
        categories: [],
        categoryBackings: [],
        trading: [],
        results: [],
        pats: [],
      });
      await expect(
        withTenantContext(runtime.db, {}, () => Promise.resolve('unreachable')),
      ).rejects.toThrow('a space-owned repository call always carries a tenant context');
    } finally {
      await runtime.close();
    }
  });
});
