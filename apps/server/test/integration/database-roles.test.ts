import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  DISPATCHER_ROLE,
  MIGRATION_ROLE,
  RUNTIME_ROLE,
  adminUrl,
  createTestDatabase,
  withSuperuser,
  type TestDatabase,
} from './helpers/postgres.js';

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

describe('database role provisioning', () => {
  it.each([MIGRATION_ROLE, RUNTIME_ROLE, DISPATCHER_ROLE])(
    'creates %s without superuser, replication, or schema-management authority',
    async (role) => {
      const attributes = await withSuperuser(database.superuserUrl, async (client) =>
        client.query<{
          rolsuper: boolean;
          rolbypassrls: boolean;
          rolcreatedb: boolean;
          rolcreaterole: boolean;
          rolreplication: boolean;
          rolcanlogin: boolean;
          rolinherit: boolean;
        }>(
          `SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication,
                  rolcanlogin, rolinherit
             FROM pg_roles WHERE rolname = $1`,
          [role],
        ),
      );

      expect(attributes.rows[0]).toEqual({
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        rolcanlogin: true,
        rolinherit: role !== DISPATCHER_ROLE,
      });
    },
  );

  it('makes the migration role own the database and the public schema', async () => {
    const owners = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ database_owner: string; schema_owner: string }>(
        `SELECT pg_get_userbyid(d.datdba) AS database_owner,
                pg_get_userbyid(n.nspowner) AS schema_owner
           FROM pg_database d, pg_namespace n
          WHERE d.datname = current_database() AND n.nspname = 'public'`,
      ),
    );

    expect(owners.rows[0]).toEqual({
      database_owner: MIGRATION_ROLE,
      schema_owner: MIGRATION_ROLE,
    });
  });

  it('denies the runtime role any authority to create schema objects', async () => {
    await expect(
      withSuperuser(database.runtimeUrl, async (client) =>
        client.query('CREATE TABLE public.should_not_exist (id integer)'),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('gives the dormant dispatcher only connect and schema usage', async () => {
    const privileges = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{
        can_connect: boolean;
        can_create_in_database: boolean;
        can_create_temporary: boolean;
        can_use_schema: boolean;
        can_create_in_schema: boolean;
        is_runtime_member: boolean;
        is_migration_member: boolean;
      }>(
        `SELECT has_database_privilege($1, current_database(), 'CONNECT') AS can_connect,
                has_database_privilege($1, current_database(), 'CREATE') AS can_create_in_database,
                has_database_privilege($1, current_database(), 'TEMP') AS can_create_temporary,
                has_schema_privilege($1, 'public', 'USAGE') AS can_use_schema,
                has_schema_privilege($1, 'public', 'CREATE') AS can_create_in_schema,
                pg_has_role($1, $2, 'MEMBER') AS is_runtime_member,
                pg_has_role($1, $3, 'MEMBER') AS is_migration_member`,
        [DISPATCHER_ROLE, RUNTIME_ROLE, MIGRATION_ROLE],
      ),
    );

    expect(privileges.rows[0]).toEqual({
      can_connect: true,
      can_create_in_database: false,
      can_create_temporary: false,
      can_use_schema: true,
      can_create_in_schema: false,
      is_runtime_member: false,
      is_migration_member: false,
    });
  });

  it('leaves no create privilege on the public schema for PUBLIC', async () => {
    const granted = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ allowed: boolean }>(
        `SELECT has_schema_privilege('public', 'public', 'CREATE') AS allowed`,
      ),
    );

    expect(granted.rows[0]?.allowed).toBe(false);
  });

  it('leaves no connect privilege on the database for PUBLIC', async () => {
    const granted = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ allowed: boolean }>(
        `SELECT has_database_privilege('public', current_database(), 'CONNECT') AS allowed`,
      ),
    );

    expect(granted.rows[0]?.allowed).toBe(false);
  });
});

describe('passwords a deployment can carry', () => {
  /**
   * `compose.yaml` interpolates the password into a connection URL without encoding
   * it, while `docker/postgres/passwords.sql` issues that same raw value to the role.
   * One value, two consumers. Restricting the supported deployment to URL-unreserved
   * characters guarantees that both consumers receive the same string.
   */
  const composeStyleUrl = (base: string, name: string, role: string, password: string): string =>
    `postgresql://${role}:${password}@${new URL(base).host}/${name}`;

  it('supports generated hex and exposes reserved-character encoding mismatches', async () => {
    const base = adminUrl();
    const role = `valtally_url_probe_${randomBytes(6).toString('hex')}`;
    await withSuperuser(base, async (client) => {
      await client.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS`);
    });
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(`GRANT CONNECT ON DATABASE ${database.databaseName} TO ${role}`);
    });

    // `issued` is what provisioning stores on the role; `written` is what the URL
    // carries. Both come from one variable in the operator's environment.
    const attempt = async (issued: string, written: string): Promise<string> => {
      await withSuperuser(base, async (client) => {
        await client.query(`ALTER ROLE ${role} PASSWORD '${issued}'`);
      });
      try {
        await withSuperuser(
          composeStyleUrl(base, database.databaseName, role, written),
          async (client) => client.query('SELECT 1'),
        );
        return 'connected';
      } catch (error) {
        return typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : 'unreachable';
      }
    };

    try {
      // The documented recipe. Independently generated hex is URL-unreserved, so the
      // value issued to the role and the value the URL carries are the same string.
      const hex = randomBytes(24).toString('hex');
      await expect(attempt(hex, hex)).resolves.toBe('connected');

      // A reserved character ends the URL's authority early, so the URL no longer
      // addresses this database at all.
      await expect(attempt('reserved/password', 'reserved/password')).resolves.not.toBe(
        'connected',
      );

      // Percent-encoding it — the obvious advice, and the wrong advice — makes the two
      // consumers disagree: the role holds the encoded text while the URL decodes back
      // to the reserved form, so authentication is rejected.
      await expect(attempt('reserved%2Fpassword', 'reserved%2Fpassword')).resolves.toBe('28P01');
    } finally {
      await withSuperuser(database.superuserUrl, async (client) => {
        await client.query(`REVOKE ALL ON DATABASE ${database.databaseName} FROM ${role}`);
      });
      await withSuperuser(base, async (client) => {
        await client.query(`DROP ROLE IF EXISTS ${role}`);
      });
    }
  });
});

it('defaults the optional reader pool to read-only and clears tenant settings between transactions', async () => {
  const { createReadDatabase } = await import('../../src/database.js');
  const { enterActorContext, enterSpaceContext } = await import('../../src/tenancy.js');
  const { sql } = await import('kysely');
  const reader = createReadDatabase(database.runtimeUrl, { error() {} });
  try {
    await reader.readConnection(Date.now() + 20_000, async (connection) => {
      const state = await sql<{
        value: string;
      }>`select current_setting('transaction_read_only') as value`.execute(connection);
      expect(state.rows[0]?.value).toBe('on');
      const timeout = await sql<{
        value: string;
      }>`select current_setting('transaction_timeout') as value`.execute(connection);
      expect(timeout.rows[0]?.value).toBe('20s');
      await connection
        .transaction()
        .setIsolationLevel('repeatable read')
        .setAccessMode('read only')
        .execute(async (trx) => {
          await enterActorContext(trx, '10000000-0000-4000-8000-000000000001');
          await enterSpaceContext(trx, '20000000-0000-4000-8000-000000000001');
          const settings = await sql<{
            actor: string;
            space: string;
            isolation: string;
            readonly: string;
          }>`
            select current_setting('valtally.actor_id') as actor,
              current_setting('valtally.space_id') as space,
              current_setting('transaction_isolation') as isolation,
              current_setting('transaction_read_only') as readonly
          `.execute(trx);
          expect(settings.rows[0]).toEqual({
            actor: '10000000-0000-4000-8000-000000000001',
            space: '20000000-0000-4000-8000-000000000001',
            isolation: 'repeatable read',
            readonly: 'on',
          });
        });
      const settings = await sql<{ actor: string; space: string }>`
        select current_setting('valtally.actor_id', true) as actor,
          current_setting('valtally.space_id', true) as space
      `.execute(connection);
      expect(settings.rows[0]).toEqual({ actor: '', space: '' });
      await expect(
        sql`create temporary table forbidden_reader_write (id integer)`.execute(connection),
      ).rejects.toMatchObject({ code: '25006' });
    });
  } finally {
    await reader.close();
  }
});
