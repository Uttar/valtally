import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';

import { createMigrationDatabase } from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { hashPassword } from '../../src/access/passwords.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import {
  RUNTIME_ROLE,
  createTestDatabase,
  withSuperuser,
  type TestDatabase,
} from './helpers/postgres.js';

let database: TestDatabase;
let ownerDigest: string;

const discardDatabaseErrors = { error() {} };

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
  ownerDigest = await hashPassword('synthetic-owner-passphrase-schema');
});

afterAll(async () => {
  await database.drop();
});

async function asSuperuser<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  return withSuperuser(database.superuserUrl, run);
}

async function sqlstateOfInsert(statement: string, values: readonly unknown[]): Promise<string> {
  return asSuperuser(async (client) => {
    try {
      await client.query('BEGIN');
      await client.query(statement, [...values]);
      return 'no_error';
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    } finally {
      await client.query('ROLLBACK');
    }
  });
}

const INSERT_USER =
  'INSERT INTO public.users (username, password_hash, is_owner) VALUES ($1, $2, $3)';

/**
 * The tables this slice owns. What the whole instance holds is asserted where the
 * space-owned schema is created, so a later slice adding a table does not also have to
 * restate the instance's inventory here.
 */
const OWNED_TABLES = ['login_throttle', 'schema_migrations', 'sessions', 'setup_secrets', 'users'];

describe('the actor-scoped authentication schema', () => {
  it('creates the tables this slice owns', async () => {
    const present = await asSuperuser(async (client) =>
      client.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = ANY($1) ORDER BY table_name`,
        [OWNED_TABLES],
      ),
    );

    expect(present.rows.map((row) => row.table_name)).toEqual(OWNED_TABLES);
  });

  it('carries no financial space column, because none of it is space-owned', async () => {
    const columns = await asSuperuser(async (client) =>
      client.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.columns
          WHERE table_schema = 'public' AND column_name = 'financial_space_id'
            AND table_name = ANY($1)`,
        [OWNED_TABLES],
      ),
    );

    expect(columns.rows).toEqual([]);
  });

  it('gives the owner exactly the columns this release maintains', async () => {
    const columns = await asSuperuser(async (client) =>
      client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'users' ORDER BY column_name`,
      ),
    );

    // No `updated_at`: nothing in v0.1 updates an owner, and a timestamp no path
    // maintains would say something untrue about the row.
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      'created_at',
      'deleted_at',
      'deleted_identity_digest',
      'id',
      'identity_issuer',
      'identity_subject',
      'is_owner',
      'password_hash',
      'username',
    ]);
  });

  it('accepts the first owner', async () => {
    expect(await sqlstateOfInsert(INSERT_USER, ['owner-one', ownerDigest, true])).toBe('no_error');
  });

  it('refuses a second owner even when the first is committed', async () => {
    await asSuperuser(async (client) => {
      await client.query(INSERT_USER, ['committed-owner', ownerDigest, true]);
    });

    expect(await sqlstateOfInsert(INSERT_USER, ['second-owner', ownerDigest, true])).toBe('23505');

    await asSuperuser(async (client) => {
      await client.query('DELETE FROM public.users');
    });
  });

  it('still allows a non-owner user, so the constraint restricts owners alone', async () => {
    expect(await sqlstateOfInsert(INSERT_USER, ['member-one', ownerDigest, false])).toBe(
      'no_error',
    );
  });

  it('refuses a duplicate username', async () => {
    await asSuperuser(async (client) => {
      await client.query(INSERT_USER, ['duplicate-name', ownerDigest, false]);
    });

    expect(await sqlstateOfInsert(INSERT_USER, ['duplicate-name', ownerDigest, false])).toBe(
      '23505',
    );

    await asSuperuser(async (client) => {
      await client.query('DELETE FROM public.users');
    });
  });

  it('refuses a stored password that is not an Argon2id digest', async () => {
    expect(await sqlstateOfInsert(INSERT_USER, ['plaintext-user', 'not-a-digest', false])).toBe(
      '23514',
    );
  });

  it('refuses a throttle scope it does not define', async () => {
    expect(
      await sqlstateOfInsert(
        `INSERT INTO public.login_throttle (scope, subject_hash, failure_count, window_started_at)
         VALUES ($1, $2, 1, now())`,
        ['guesswork', 'a'.repeat(64)],
      ),
    ).toBe('23514');
  });

  it('holds at most one setup secret', async () => {
    await asSuperuser(async (client) => {
      await client.query('INSERT INTO public.setup_secrets (secret_hash) VALUES ($1)', [
        'b'.repeat(64),
      ]);
    });

    expect(
      await sqlstateOfInsert('INSERT INTO public.setup_secrets (secret_hash) VALUES ($1)', [
        'c'.repeat(64),
      ]),
    ).toBe('23505');

    await asSuperuser(async (client) => {
      await client.query('DELETE FROM public.setup_secrets');
    });
  });

  it('removes a user’s sessions with the user', async () => {
    const remaining = await asSuperuser(async (client) => {
      const user = await client.query<{ id: string }>(`${INSERT_USER} RETURNING id`, [
        'cascade-user',
        ownerDigest,
        false,
      ]);
      const userId = user.rows[0]?.id;
      await client.query(
        `INSERT INTO public.sessions (user_id, token_hash, csrf_token_hash, absolute_expires_at)
         VALUES ($1, $2, $3, now() + interval '30 days')`,
        [userId, 'd'.repeat(64), 'e'.repeat(64)],
      );
      await client.query('DELETE FROM public.users WHERE id = $1', [userId]);
      return client.query<{ count: string }>('SELECT count(*)::text AS count FROM public.sessions');
    });

    expect(remaining.rows[0]?.count).toBe('0');
  });
});

describe('runtime role privileges on the authentication schema', () => {
  it.each([
    ['users', ['INSERT', 'SELECT']],
    ['sessions', ['DELETE', 'INSERT', 'SELECT', 'UPDATE']],
    ['setup_secrets', ['DELETE', 'INSERT', 'SELECT', 'UPDATE']],
    ['login_throttle', ['DELETE', 'INSERT', 'SELECT', 'UPDATE']],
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

  it.each(['DELETE', 'UPDATE'])('never lets the runtime role %s a user', async (privilege) => {
    const allowed = await asSuperuser(async (client) =>
      client.query<{ allowed: boolean }>(
        `SELECT has_table_privilege($1, 'public.users', $2) AS allowed`,
        [RUNTIME_ROLE, privilege],
      ),
    );

    expect(allowed.rows[0]?.allowed).toBe(false);
  });
});
