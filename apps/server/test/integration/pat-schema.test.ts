import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';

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

const SPACE_ID = '10000000-0000-4000-8000-000000000001';
const OTHER_SPACE_ID = '20000000-0000-4000-8000-000000000002';
const USER_ID = '30000000-0000-4000-8000-000000000003';
const OTHER_USER_ID = '40000000-0000-4000-8000-000000000004';
const ASSET_ID = '50000000-0000-4000-8000-000000000005';
const OTHER_ASSET_ID = '60000000-0000-4000-8000-000000000006';

const discardDatabaseErrors = { error() {} };
let database: TestDatabase;

async function asSuperuser<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  return withSuperuser(database.superuserUrl, run);
}

async function runtimeUpdate(
  statement: string,
  parameters: readonly unknown[],
): Promise<number | string> {
  const client = new pg.Client({ connectionString: database.runtimeUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT set_config($1, $2, true)', ['valtally.space_id', SPACE_ID]);
    try {
      const result = await client.query(statement, [...parameters]);
      await client.query('COMMIT');
      return result.rowCount ?? 0;
    } catch (error) {
      await client.query('ROLLBACK');
      return (error as { code?: string }).code ?? 'unknown';
    }
  } finally {
    await client.end();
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

  await asSuperuser(async (client) => {
    await client.query(
      `INSERT INTO public.users (id, username, password_hash, is_owner)
       VALUES ($1, 'pat-owner', '$argon2id$synthetic', true),
              ($2, 'pat-other', '$argon2id$synthetic', false)`,
      [USER_ID, OTHER_USER_ID],
    );
    for (const [spaceId, assetId, archivedAt] of [
      [SPACE_ID, ASSET_ID, null],
      [OTHER_SPACE_ID, OTHER_ASSET_ID, new Date('2026-01-01T00:00:00Z')],
    ] as const) {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO public.assets
           (id, financial_space_id, code, kind, decimal_places, display_precision)
         VALUES ($1, $2, 'RUB', 'fiat', 2, 2)`,
        [assetId, spaceId],
      );
      await client.query(
        `INSERT INTO public.financial_spaces
           (id, name, base_asset_id, timezone, default_locale, archived_at)
         VALUES ($1, 'Synthetic PAT space', $2, 'UTC', 'en', $3)`,
        [spaceId, assetId, archivedAt],
      );
      await client.query('COMMIT');
    }
    await client.query(
      `INSERT INTO public.financial_space_members (financial_space_id, user_id)
       VALUES ($1, $2), ($3, $4)`,
      [SPACE_ID, USER_ID, OTHER_SPACE_ID, OTHER_USER_ID],
    );
  });
});

afterAll(async () => {
  await database.drop();
});

describe('PAT migration', () => {
  it('records recent password authentication without treating migrated sessions as recent', async () => {
    const columns = await asSuperuser(async (client) =>
      client.query<{ column_name: string; is_nullable: string }>(
        `SELECT column_name, is_nullable
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'sessions'
            AND column_name = 'recent_password_authenticated_at'`,
      ),
    );

    expect(columns.rows).toEqual([
      { column_name: 'recent_password_authenticated_at', is_nullable: 'YES' },
    ]);
  });

  it('creates exactly the Access-owned PAT metadata columns', async () => {
    const columns = await asSuperuser(async (client) =>
      client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'personal_access_tokens'
          ORDER BY column_name`,
      ),
    );

    expect(columns.rows.map((row) => row.column_name)).toEqual([
      'created_at',
      'created_by',
      'expires_at',
      'financial_space_id',
      'id',
      'last_used_at',
      'local_agent',
      'public_prefix',
      'revoked_at',
      'scopes',
      'token_digest',
      'updated_at',
    ]);
  });

  it('enforces composite ownership, digest, prefix, scope, and timestamp constraints', async () => {
    const constraints = await asSuperuser(async (client) =>
      client.query<{ conname: string }>(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = 'public.personal_access_tokens'::regclass
          ORDER BY conname`,
      ),
    );

    expect(constraints.rows.map((row) => row.conname)).toEqual([
      'pat_mcp_actor',
      'personal_access_tokens_created_by_fkey',
      'personal_access_tokens_digest_check',
      'personal_access_tokens_expiry_check',
      'personal_access_tokens_local_expiry_check',
      'personal_access_tokens_pkey',
      'personal_access_tokens_prefix_check',
      'personal_access_tokens_scope_check',
      'personal_access_tokens_space_erasure_fkey',
      'personal_access_tokens_space_ownership_key',
      'personal_access_tokens_space_prefix_key',
      'personal_access_tokens_timestamps_check',
    ]);
  });

  it('forces a transaction-local space policy', async () => {
    const posture = await asSuperuser(async (client) =>
      client.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean; policy: string }>(
        `SELECT c.relrowsecurity, c.relforcerowsecurity, p.polname AS policy
           FROM pg_class c
           JOIN pg_policy p ON p.polrelid = c.oid
          WHERE c.oid = 'public.personal_access_tokens'::regclass`,
      ),
    );

    expect(posture.rows).toEqual([
      {
        relrowsecurity: true,
        relforcerowsecurity: true,
        policy: 'personal_access_tokens_in_context',
      },
    ]);
  });

  it('grants only select, insert, and lifecycle-column updates to runtime', async () => {
    const tableGrants = await asSuperuser(async (client) =>
      client.query<{ privilege_type: string }>(
        `SELECT privilege_type FROM information_schema.role_table_grants
          WHERE grantee = $1 AND table_schema = 'public'
            AND table_name = 'personal_access_tokens'
          ORDER BY privilege_type`,
        [RUNTIME_ROLE],
      ),
    );
    const updatedColumns = await asSuperuser(async (client) =>
      client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.role_column_grants
          WHERE grantee = $1 AND table_schema = 'public'
            AND table_name = 'personal_access_tokens' AND privilege_type = 'UPDATE'
          ORDER BY column_name`,
        [RUNTIME_ROLE],
      ),
    );

    expect(tableGrants.rows.map((row) => row.privilege_type)).toEqual(['INSERT', 'SELECT']);
    expect(updatedColumns.rows.map((row) => row.column_name)).toEqual([
      'last_used_at',
      'revoked_at',
      'updated_at',
    ]);
  });

  it('makes revocation terminal and lifecycle timestamps monotonic for direct runtime writes', async () => {
    const tokenId = '70000000-0000-4000-8000-000000000007';
    await asSuperuser(async (client) => {
      await client.query('BEGIN');
      try {
        await client.query(
          "SELECT set_config('valtally.space_id',$1,true),set_config('valtally.actor_id',$2,true)",
          [SPACE_ID, USER_ID],
        );
        await client.query(
          `INSERT INTO public.personal_access_tokens
             (id, financial_space_id, public_prefix, token_digest, scopes, created_by)
           VALUES ($1, $2, 'lifecycleGuard12', $3, ARRAY['space:read'], $4)`,
          [tokenId, SPACE_ID, Buffer.alloc(32), USER_ID],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    });

    expect(
      await runtimeUpdate(
        `UPDATE personal_access_tokens
            SET last_used_at = clock_timestamp(), updated_at = clock_timestamp()
          WHERE id = $1`,
        [tokenId],
      ),
    ).toBe(1);
    expect(
      await runtimeUpdate(
        'UPDATE personal_access_tokens SET last_used_at = created_at WHERE id = $1',
        [tokenId],
      ),
    ).toBe('23514');
    expect(
      await runtimeUpdate(
        `UPDATE personal_access_tokens
            SET revoked_at = clock_timestamp(), updated_at = clock_timestamp()
          WHERE id = $1`,
        [tokenId],
      ),
    ).toBe(1);
    expect(
      await runtimeUpdate('UPDATE personal_access_tokens SET revoked_at = NULL WHERE id = $1', [
        tokenId,
      ]),
    ).toBe('23514');
  });

  it.each([
    ['short digest', 'abcdefghijklmnop', Buffer.alloc(31), ['space:read']],
    ['bad prefix', 'short', Buffer.alloc(32), ['space:read']],
    ['unknown scope', 'abcdefghijklmnop', Buffer.alloc(32), ['space:write']],
    ['duplicate scope', 'abcdefghijklmnop', Buffer.alloc(32), ['space:read', 'space:read']],
  ])('rejects %s at the database boundary', async (_label, prefix, digest, scopes) => {
    const sqlstate = await asSuperuser(async (client) => {
      try {
        await client.query(
          `INSERT INTO public.personal_access_tokens
             (financial_space_id, public_prefix, token_digest, scopes, created_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [SPACE_ID, prefix, digest, scopes, USER_ID],
        );
        return 'no_error';
      } catch (error) {
        return (error as { code?: string }).code ?? 'unknown';
      }
    });

    expect(sqlstate).toBe('23514');
  });

  it('rejects a creator membership from another space', async () => {
    await asSuperuser(async (client) => {
      await client.query('BEGIN');
      try {
        await client.query(
          "SELECT set_config('valtally.space_id',$1,true),set_config('valtally.actor_id',$2,true)",
          [SPACE_ID, USER_ID],
        );
        const statement = `INSERT INTO public.personal_access_tokens
          (financial_space_id, public_prefix, token_digest, scopes, created_by)
          VALUES ($1, 'abcdefghijklmnop', $2, ARRAY['space:read'], $3)`;
        await client.query('SAVEPOINT valid_member');
        const valid = await client.query(statement, [SPACE_ID, Buffer.alloc(32), USER_ID]);
        expect(valid.rowCount).toBe(1);
        await client.query('ROLLBACK TO SAVEPOINT valid_member');
        let sqlstate = 'no_error';
        try {
          await client.query(statement, [SPACE_ID, Buffer.alloc(32), OTHER_USER_ID]);
        } catch (error) {
          sqlstate = (error as { code?: string }).code ?? 'unknown';
        }
        // The active-membership trigger rejects this before the composite FK.
        expect(sqlstate).toBe('23514');
      } finally {
        await client.query('ROLLBACK');
      }
    });
  });

  it('extends audit only for safe PAT issue and revoke references', async () => {
    const definitions = await asSuperuser(async (client) =>
      client.query<{ conname: string; definition: string }>(
        `SELECT conname, pg_get_constraintdef(oid) AS definition
           FROM pg_constraint
          WHERE conrelid = 'public.audit_events'::regclass
            AND conname IN ('audit_events_action_check', 'audit_events_safe_metadata_check')
          ORDER BY conname`,
      ),
    );

    expect(definitions.rows).toHaveLength(2);
    expect(definitions.rows[0]?.definition).toContain('personal_access_token.issued');
    expect(definitions.rows[0]?.definition).toContain('personal_access_token.revoked');
    expect(definitions.rows[1]?.definition).toContain(`'{"version": 1}'::jsonb`);
  });
});
