import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';

import { createMigrationDatabase } from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import {
  RUNTIME_ROLE,
  createTestDatabase,
  withSuperuser,
  type TestDatabase,
} from './helpers/postgres.js';

/**
 * The shape of the space-owned schema, asserted against real PostgreSQL rather than
 * against the migration text. Every claim here is one the database itself enforces:
 * an application that forgets a rule still cannot write a row that breaks it.
 */

let database: TestDatabase;

const discardDatabaseErrors = { error() {} };

/** Fixed identifiers, so a failure names the same row every run. */
const SPACE = '11111111-1111-4111-8111-111111111111';
const ARCHIVED_SPACE = '22222222-2222-4222-8222-222222222222';
const ASSET = '33333333-3333-4333-8333-333333333333';
const ARCHIVED_ASSET = '44444444-4444-4444-8444-444444444444';
const CRYPTO_ASSET = '55555555-5555-4555-8555-555555555555';
const ABSENT_ASSET = '66666666-6666-4666-8666-666666666666';

const SPACE_OWNED_TABLES = [
  'accounts',
  'assets',
  'audit_events',
  'categories',
  'category_backing_accounts',
  'financial_space_members',
  'journal_entries',
  'journal_entry_revisions',
  'ledger_versions',
  'mutation_results',
  'outbox_events',
  'payment_occurrences',
  'payment_schedules',
  'personal_access_tokens',
  'postings',
  'price_observations',
  'property_objects',
  'property_owners',
  'property_valuations',
  'rate_versions',
  'space_billing',
  'space_billing_events',
  'space_event_sequences',
  'space_plan_events',
  'space_plans',
  'trading_accounts',
];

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
});

afterAll(async () => {
  await database.drop();
});

async function asSuperuser<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  return withSuperuser(database.superuserUrl, run);
}

const INSERT_ASSET = `
  INSERT INTO public.assets (id, financial_space_id, code, kind, decimal_places, display_precision)
  VALUES ($1, $2, $3, $4, $5, $6)`;

const INSERT_SPACE = `
  INSERT INTO public.financial_spaces (id, name, base_asset_id, timezone, default_locale, archived_at)
  VALUES ($1, $2, $3, $4, $5, $6)`;

/**
 * A space and its base asset are one fact: the asset is space-owned and the space
 * requires it, so neither row is valid alone and both are written in one transaction.
 */
async function createSpace(
  client: pg.Client,
  space: { readonly id: string; readonly assetId: string; readonly archived: boolean },
): Promise<void> {
  await client.query('BEGIN');
  await client.query(INSERT_ASSET, [space.assetId, space.id, 'RUB', 'fiat', 2, 2]);
  await client.query(INSERT_SPACE, [
    space.id,
    'Household',
    space.assetId,
    'Europe/Moscow',
    'ru',
    space.archived ? new Date('2026-01-01T00:00:00Z') : null,
  ]);
  await client.query('COMMIT');
}

/** The SQLSTATE a statement raises, with the surrounding transaction always rolled back. */
async function sqlstateOf(statement: string, values: readonly unknown[]): Promise<string> {
  return asSuperuser(async (client) => {
    try {
      await client.query('BEGIN');
      await client.query(statement, [...values]);
      await client.query('COMMIT');
      return 'no_error';
    } catch (error) {
      await client.query('ROLLBACK');
      return (error as { code?: string }).code ?? 'unknown';
    }
  });
}

beforeAll(async () => {
  await asSuperuser(async (client) => {
    await createSpace(client, { id: SPACE, assetId: ASSET, archived: false });
  });
});

describe('the space-owned schema', () => {
  it('creates exactly the tables this release now holds', async () => {
    const present = await asSuperuser(async (client) =>
      client.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' ORDER BY table_name`,
      ),
    );

    expect(present.rows.map((row) => row.table_name)).toEqual([
      'account_billing',
      'account_billing_events',
      'account_billing_mappings',
      'account_deletion_jobs',
      'account_owners',
      'account_plugin_grants',
      'account_pro_grants',
      'accounts',
      'ai_connection_events',
      'ai_connections',
      'assets',
      'audit_events',
      'bank_account_links',
      'bank_authorizations',
      'bank_balances',
      'bank_connections',
      'bank_history_links',
      'bank_history_rows',
      'bank_history_runs',
      'bank_import_identity_keys',
      'bank_provider_credentials',
      'budget_allocations',
      'budget_members',
      'categories',
      'category_backing_accounts',
      'crypto_account_bindings',
      'crypto_assets',
      'crypto_connections',
      'crypto_history',
      'crypto_prices',
      'crypto_review_decisions',
      'crypto_review_entries',
      'crypto_sender_lookups',
      'crypto_source_aliases',
      'csv_import_identity_keys',
      'debts',
      'financial_services',
      'financial_space_members',
      'financial_spaces',
      'household_people',
      'identity_audit_events',
      'identity_logout_events',
      'import_candidates',
      'import_draft_commands',
      'import_drafts',
      'import_proposals',
      'import_resource_mappings',
      'import_results',
      'import_sessions',
      'import_source_links',
      'journal_entries',
      'journal_entry_revisions',
      'journal_revision_fields',
      'journal_revision_items',
      'journal_revision_tags',
      'ledger_account_day_totals',
      'ledger_flow_day_totals',
      'ledger_read_state',
      'ledger_versions',
      'login_throttle',
      'market_instruments',
      'market_observations',
      'market_refresh_jobs',
      'mcp_api_previews',
      'mcp_oauth_clients',
      'mcp_oauth_codes',
      'mcp_oauth_tokens',
      'mcp_transaction_previews',
      'mutation_results',
      'operation_quota_policy',
      'operator_access_audit',
      'operator_read_audit',
      'operator_statistics',
      'outbox_events',
      'payer_billing_history',
      'payment_occurrences',
      'payment_schedules',
      'personal_access_tokens',
      'plugin_access_policies',
      'postings',
      'price_observations',
      'property_objects',
      'property_owners',
      'property_valuations',
      'rate_versions',
      'retail_receipt_links',
      'schema_migrations',
      'server_integration_events',
      'server_integrations',
      'service_providers',
      'sessions',
      'setup_secrets',
      'space_access_events',
      'space_billing',
      'space_billing_events',
      'space_event_sequences',
      'space_invitations',
      'space_ownership_events',
      'space_plan_events',
      'space_plans',
      'tags',
      'trading_accounts',
      'transaction_field_options',
      'transaction_fields',
      'user_plugin_events',
      'user_plugins',
      'user_preferences',
      'users',
      'wallet_owners',
      'wallet_references',
      'wallets',
    ]);
  });

  it.each(SPACE_OWNED_TABLES)('gives %s a non-null financial space column', async (table) => {
    const column = await asSuperuser(async (client) =>
      client.query<{ is_nullable: string }>(
        `SELECT is_nullable FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'financial_space_id'`,
        [table],
      ),
    );

    expect(column.rows).toEqual([{ is_nullable: 'NO' }]);
  });

  it.each([
    [
      'financial_spaces',
      [
        'base_asset_id',
        'base_asset_kind',
        'created_at',
        'default_locale',
        'id',
        'name',
        'timezone',
        'updated_at',
        'version',
      ],
    ],
    ['ledger_versions', ['configuration_version', 'id', 'updated_at', 'version']],
    ['rate_versions', ['id', 'updated_at', 'version']],
    [
      'price_observations',
      [
        'base_asset_id',
        'id',
        'observed_at',
        'priority',
        'quote_asset_id',
        'rate_atoms',
        'rate_scale',
        'rate_version',
        'source',
      ],
    ],
    ['property_objects', ['asset_id', 'category', 'icon', 'id', 'name', 'version']],
    ['property_owners', ['id', 'object_id', 'person_id']],
    ['property_valuations', ['effective_date', 'id', 'object_id', 'quantity']],
    ['journal_entries', ['created_at', 'current_revision_id', 'entry_kind', 'id', 'origin']],
    [
      'journal_entry_revisions',
      [
        'actor_id',
        'committed_at',
        'correlation_id',
        'effective_date',
        'entry_kind',
        'id',
        'journal_entry_id',
        'ledger_version',
        'operation',
        'revision_number',
        'state',
        'timezone',
      ],
    ],
    [
      'postings',
      [
        'account_id',
        'asset_id',
        'id',
        'journal_entry_id',
        'posting_index',
        'quantity',
        'revision_id',
      ],
    ],
    [
      'assets',
      [
        'code',
        'created_at',
        'decimal_places',
        'display_precision',
        'historical_policy_version',
        'id',
        'kind',
        'presentation_version',
        'rate_source',
        'rate_version',
      ],
    ],
    ['categories', ['created_at', 'direction', 'id', 'name', 'sort_order', 'version']],
    [
      'category_backing_accounts',
      ['account_id', 'asset_id', 'category_direction', 'category_id', 'created_at', 'id'],
    ],
    ['trading_accounts', ['account_id', 'asset_id', 'created_at', 'id']],
    [
      'accounts',
      [
        'account_type',
        'accounting_role',
        'asset_id',
        'asset_policy',
        'created_at',
        'favorite',
        'id',
        'name',
        'updated_at',
        'version',
        'visibility',
      ],
    ],
    [
      'audit_events',
      [
        'action',
        'actor_id',
        'actor_type',
        'authentication_mechanism',
        'correlation_id',
        'id',
        'occurred_at',
        'safe_metadata',
        'source',
        'target_id',
        'target_type',
      ],
    ],
    ['financial_space_members', ['access_id', 'created_at', 'id', 'role', 'user_id']],
    [
      'mutation_results',
      [
        'actor_id',
        'created_at',
        'id',
        'idempotency_key_hash',
        'operation_id',
        'request_digest',
        'result_resource_id',
        'result_resource_type',
      ],
    ],
    [
      'outbox_events',
      [
        'actor_id',
        'correlation_id',
        'event_type',
        'id',
        'occurred_at',
        'payload',
        'resource_id',
        'resource_type',
        'schema_version',
        'sequence',
      ],
    ],
    [
      'personal_access_tokens',
      [
        'created_at',
        'created_by',
        'id',
        'local_agent',
        'public_prefix',
        'scopes',
        'token_digest',
        'updated_at',
      ],
    ],
    ['space_event_sequences', ['id', 'last_sequence', 'updated_at']],
    // `ui_locale` is deliberately absent: a cleared preference is a null locale on a
    // row that stays, so its version can keep advancing and an old tag can never come
    // back around to being valid.
    [
      'user_preferences',
      [
        'category_appearance',
        'created_at',
        'fx_fees',
        'historical_rates',
        'journal_url_state',
        'quick_undo',
        'report_presets',
        'space_displays',
        'transaction_itemization',
        'updated_at',
        'user_id',
        'version',
      ],
    ],
  ])('requires exactly the other columns %s is meaningless without', async (table, expected) => {
    const required = await asSuperuser(async (client) =>
      client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1 AND is_nullable = 'NO'
            AND column_name <> 'financial_space_id'
          ORDER BY column_name`,
        [table],
      ),
    );

    // The tenancy column has its own assertion above, as the requirement it carries is a
    // different one. This is an exact set, so a column that quietly becomes optional is
    // as visible as one that becomes required; `archived_at` is absent from every list
    // because a space is active until something archives it.
    expect(required.rows.map((row) => row.column_name)).toEqual(expected);
  });

  it.each(SPACE_OWNED_TABLES)(
    'gives %s the composite ownership key children use',
    async (table) => {
      const unique = await asSuperuser(async (client) =>
        client.query<{ columns: string }>(
          `SELECT string_agg(a.attname, ',' ORDER BY a.attname) AS columns
           FROM pg_constraint c
           JOIN unnest(c.conkey) AS k(attnum) ON true
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
          WHERE c.conrelid = $1::regclass AND c.contype IN ('u','p')
          GROUP BY c.oid`,
          [`public.${table}`],
        ),
      );

      expect(unique.rows.map((row) => row.columns)).toContain('financial_space_id,id');
    },
  );

  it.each([...SPACE_OWNED_TABLES, 'financial_spaces'])(
    'forces row level security on %s',
    async (table) => {
      const security = await asSuperuser(async (client) =>
        client.query<{ enabled: boolean; forced: boolean; policies: string }>(
          `SELECT c.relrowsecurity AS enabled,
                  c.relforcerowsecurity AS forced,
                  (SELECT count(*)::text FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
             FROM pg_class c
            WHERE c.oid = $1::regclass`,
          [`public.${table}`],
        ),
      );

      expect(security.rows[0]).toEqual({ enabled: true, forced: true, policies: '1' });
    },
  );

  it('leaves the actor-scoped preference table without a financial space column', async () => {
    const columns = await asSuperuser(async (client) =>
      client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'user_preferences'
          ORDER BY column_name`,
      ),
    );

    expect(columns.rows.map((row) => row.column_name)).toEqual([
      'appearance',
      'budget_baseline',
      'category_appearance',
      'created_at',
      'fx_fees',
      'historical_rates',
      'journal_url_state',
      'quick_undo',
      'report_presets',
      'space_displays',
      'transaction_itemization',
      'ui_locale',
      'updated_at',
      'user_id',
      'version',
    ]);
  });

  it('preserves archived spaces alongside an active space', async () => {
    await asSuperuser(async (client) => {
      await createSpace(client, { id: ARCHIVED_SPACE, assetId: ARCHIVED_ASSET, archived: true });
    });

    const spaces = await asSuperuser(async (client) =>
      client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.financial_spaces',
      ),
    );

    expect(spaces.rows[0]?.count).toBe('2');
  });

  it('admits separate active spaces for hosted accounts; Access serializes provisioning per actor', async () => {
    await asSuperuser(async (client) => {
      await createSpace(client, {
        id: '77777777-7777-4777-8777-777777777777',
        assetId: '88888888-8888-4888-8888-888888888888',
        archived: false,
      });
    });
    const spaces = await asSuperuser((client) =>
      client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.financial_spaces WHERE archived_at IS NULL',
      ),
    );
    expect(spaces.rows[0]?.count).toBe('2');
  });

  it('refuses a base reporting asset that belongs to no space of its own', async () => {
    expect(
      await sqlstateOf('UPDATE public.financial_spaces SET base_asset_id = $1 WHERE id = $2', [
        ABSENT_ASSET,
        SPACE,
      ]),
    ).toBe('23503');
  });

  it('refuses a base reporting asset owned by a different space', async () => {
    expect(
      await sqlstateOf('UPDATE public.financial_spaces SET base_asset_id = $1 WHERE id = $2', [
        ARCHIVED_ASSET,
        SPACE,
      ]),
    ).toBe('23503');
  });

  it('refuses a reporting asset whose stored kind does not match the composite key', async () => {
    await asSuperuser(async (client) => {
      await client.query(INSERT_ASSET, [CRYPTO_ASSET, SPACE, 'BTC', 'crypto', 8, 8]);
    });

    expect(
      await sqlstateOf('UPDATE public.financial_spaces SET base_asset_id = $1 WHERE id = $2', [
        CRYPTO_ASSET,
        SPACE,
      ]),
    ).toBe('23503');
  });

  it('accepts an owned crypto reporting asset with its matching kind', async () => {
    await asSuperuser(async (client) => {
      await client.query(
        "UPDATE public.financial_spaces SET base_asset_id = $1, base_asset_kind = 'crypto' WHERE id = $2",
        [CRYPTO_ASSET, SPACE],
      );
      const row = await client.query<{ base_asset_kind: string }>(
        'SELECT base_asset_kind FROM public.financial_spaces WHERE id = $1',
        [SPACE],
      );
      expect(row.rows[0]!.base_asset_kind).toBe('crypto');
      await client.query(
        "UPDATE public.financial_spaces SET base_asset_id = $1, base_asset_kind = 'fiat' WHERE id = $2",
        [ASSET, SPACE],
      );
    });
  });

  it('lets a space change its base reporting asset to another fiat asset of its own', async () => {
    // Proving an absence, not a presence. The specification requires the current
    // reporting asset to be changeable, so nothing here may make it immutable.
    const replacement = '10000000-0000-4000-8000-000000000001';
    await asSuperuser(async (client) => {
      await client.query(INSERT_ASSET, [replacement, SPACE, 'USD', 'fiat', 2, 2]);
      await client.query('UPDATE public.financial_spaces SET base_asset_id = $1 WHERE id = $2', [
        replacement,
        SPACE,
      ]);
    });

    const current = await asSuperuser(async (client) =>
      client.query<{ base_asset_id: string; base_asset_kind: string }>(
        'SELECT base_asset_id, base_asset_kind FROM public.financial_spaces WHERE id = $1',
        [SPACE],
      ),
    );
    expect(current.rows[0]).toEqual({ base_asset_id: replacement, base_asset_kind: 'fiat' });

    await asSuperuser(async (client) => {
      await client.query('UPDATE public.financial_spaces SET base_asset_id = $1 WHERE id = $2', [
        ASSET,
        SPACE,
      ]);
    });
  });

  it('keeps asset precision mutable before that asset receives its first posting', async () => {
    // The accounting identity becomes immutable only after a posting references this
    // asset. This isolated schema fixture has no posting, so setup remains editable.
    expect(
      await sqlstateOf(
        'UPDATE public.assets SET decimal_places = 4, display_precision = 4 WHERE id = $1',
        [ASSET],
      ),
    ).toBe('no_error');
  });

  it('refuses an asset kind it does not define', async () => {
    expect(await sqlstateOf(INSERT_ASSET, [ABSENT_ASSET, SPACE, 'XYZ', 'security', 2, 2])).toBe(
      '23514',
    );
  });

  it('keeps crypto network and contract identity off fiat assets', async () => {
    expect(
      await sqlstateOf('UPDATE public.assets SET network = $1 WHERE id = $2', ['ethereum', ASSET]),
    ).toBe('23514');
  });

  it('requires a network whenever a crypto contract identity is present', async () => {
    expect(
      await sqlstateOf(
        `INSERT INTO public.assets
           (id, financial_space_id, code, kind, decimal_places, display_precision,
            network, contract_address)
         VALUES ($1, $2, 'USDT', 'crypto', 6, 4, NULL, '0x1234')`,
        [ABSENT_ASSET, SPACE],
      ),
    ).toBe('23514');
  });

  it('refuses a display precision finer than the asset can hold', async () => {
    expect(await sqlstateOf(INSERT_ASSET, [ABSENT_ASSET, SPACE, 'XYZ', 'fiat', 2, 4])).toBe(
      '23514',
    );
  });

  it('refuses an asset code that is not a canonical upper-case code', async () => {
    expect(await sqlstateOf(INSERT_ASSET, [ABSENT_ASSET, SPACE, 'rub', 'fiat', 2, 2])).toBe(
      '23514',
    );
  });

  it('refuses a duplicate asset code within one space', async () => {
    expect(await sqlstateOf(INSERT_ASSET, [ABSENT_ASSET, SPACE, 'RUB', 'fiat', 2, 2])).toBe(
      '23505',
    );
  });

  it('refuses an asset that belongs to no space at all', async () => {
    const nowhere = '99999999-9999-4999-8999-999999999999';

    expect(await sqlstateOf(INSERT_ASSET, [ABSENT_ASSET, nowhere, 'XYZ', 'fiat', 2, 2])).toBe(
      '23503',
    );
  });

  it('refuses a second membership for the same person in the same space', async () => {
    const user = await asSuperuser(async (client) => {
      const created = await client.query<{ id: string }>(
        `INSERT INTO public.users (username, password_hash, is_owner)
         VALUES ('member-owner', '$argon2id$synthetic', false) RETURNING id`,
      );
      const id = created.rows[0]?.id ?? '';
      await client.query(
        'INSERT INTO public.financial_space_members (financial_space_id, user_id) VALUES ($1, $2)',
        [SPACE, id],
      );
      return id;
    });

    expect(
      await sqlstateOf(
        'INSERT INTO public.financial_space_members (financial_space_id, user_id) VALUES ($1, $2)',
        [SPACE, user],
      ),
    ).toBe('23505');
  });
});

describe('runtime role privileges on the space-owned schema', () => {
  it.each([
    // A space's name, timezone, and default locale are settings the owner can change, so
    // the role that serves user traffic may update one. Nothing removes a space, and
    // nothing edits an asset or a membership, so none of those is granted.
    ['financial_spaces', ['INSERT', 'SELECT', 'UPDATE']],
    ['accounts', ['INSERT', 'SELECT']],
    ['ledger_versions', ['INSERT', 'SELECT']],
    ['rate_versions', ['INSERT', 'SELECT']],
    ['price_observations', ['INSERT', 'SELECT']],
    ['property_objects', ['INSERT', 'SELECT']],
    ['property_owners', ['DELETE', 'INSERT', 'SELECT']],
    ['property_valuations', ['INSERT', 'SELECT']],
    ['journal_entries', ['INSERT', 'SELECT']],
    ['journal_entry_revisions', ['INSERT', 'SELECT']],
    ['postings', ['INSERT', 'SELECT']],
    ['assets', ['INSERT', 'SELECT']],
    ['audit_events', ['INSERT']],
    ['financial_space_members', ['INSERT', 'SELECT']],
    ['mutation_results', ['INSERT', 'SELECT']],
    ['outbox_events', ['INSERT']],
    ['personal_access_tokens', ['INSERT', 'SELECT']],
    ['space_event_sequences', ['INSERT', 'SELECT', 'UPDATE']],
    // A preference is stated, changed, and cleared by the person it belongs to, and
    // clearing sets the locale to null rather than removing the row, so no delete is
    // needed and the row's version can never be recycled.
    ['user_preferences', ['INSERT', 'SELECT', 'UPDATE']],
  ])('grants the runtime role exactly what %s needs', async (table, expected) => {
    const grants = await asSuperuser(async (client) =>
      client.query<{ privilege_type: string }>(
        `SELECT DISTINCT privilege_type FROM information_schema.role_table_grants
          WHERE grantee = $1 AND table_schema = 'public' AND table_name = $2
          ORDER BY privilege_type`,
        [RUNTIME_ROLE, table],
      ),
    );

    expect(grants.rows.map((row) => row.privilege_type)).toEqual(expected);
  });
});
