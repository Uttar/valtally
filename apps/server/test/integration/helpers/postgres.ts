import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

/**
 * Integration tests run against the same PostgreSQL service and the same role
 * provisioning SQL that the shipped Compose stack uses, so role separation is proven
 * against the deployment it protects rather than against a test-only approximation.
 */
const PROVISIONING_DIRECTORY = new URL('../../../../../docker/postgres/', import.meta.url);

export const MIGRATION_ROLE = 'valtally_migration';
export const RUNTIME_ROLE = 'valtally_runtime';
export const DISPATCHER_ROLE = 'valtally_dispatcher';

function requiredTestPassword(name: string): string {
  const value = process.env[name];
  if (value === undefined || !/^[0-9a-f]{48}$/.test(value)) {
    throw new Error(`${name} must be a verifier-provided hexadecimal password`);
  }
  return value;
}

// The verifier owns these synthetic, disposable credentials so every value used by
// this helper is available to its output privacy scan.
const passwords = {
  migration: requiredTestPassword('VALTALLY_TEST_MIGRATION_DB_PASSWORD'),
  runtime: requiredTestPassword('VALTALLY_TEST_RUNTIME_DB_PASSWORD'),
  dispatcher: requiredTestPassword('VALTALLY_TEST_DISPATCHER_DB_PASSWORD'),
};

export interface TestDatabase {
  readonly databaseName: string;
  readonly superuserUrl: string;
  readonly migrationUrl: string;
  readonly runtimeUrl: string;
  readonly dispatcherUrl: string;
  drop(): Promise<void>;
}

export function adminUrl(): string {
  const url = process.env['VALTALLY_TEST_POSTGRES_URL'];
  if (url === undefined || url === '') {
    throw new Error(
      'VALTALLY_TEST_POSTGRES_URL is required; run integration tests through scripts/verify.sh',
    );
  }
  return url;
}

async function withClient<T>(connectionString: string, run: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

export const withSuperuser = withClient;

export interface MigrationBarrier {
  /** SQL placed first in a fixture migration so that transaction waits here. */
  readonly blockingSql: string;
  waitForCommittedVersion(version: number): Promise<void>;
  release(): Promise<void>;
}

/**
 * Holds a unique test-only advisory lock that a fixture migration waits for. The
 * ledger poll observes a committed prefix from another session, so callers know the
 * migration runner is between migrations without guessing how long it takes to get
 * there.
 */
export async function createMigrationBarrier(connectionString: string): Promise<MigrationBarrier> {
  const key = BigInt.asIntN(63, BigInt(`0x${randomBytes(8).toString('hex')}`)).toString();
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1::bigint)', [key]);
  } catch (error) {
    await client.end();
    throw error;
  }

  let released = false;
  return {
    blockingSql: `SELECT pg_advisory_xact_lock('${key}'::bigint);`,
    waitForCommittedVersion: async (version) => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const ledger = await client.query<{ present: boolean }>(
          "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present",
        );
        if (ledger.rows[0]?.present === true) {
          const applied = await client.query<{ present: boolean }>(
            'SELECT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = $1) AS present',
            [version],
          );
          if (applied.rows[0]?.present === true) {
            return;
          }
        }
        await delay(10);
      }
      throw new Error(`timed out waiting for committed migration ${version}`);
    },
    release: async () => {
      if (released) {
        return;
      }
      released = true;
      try {
        const result = await client.query<{ unlocked: boolean }>(
          'SELECT pg_advisory_unlock($1::bigint) AS unlocked',
          [key],
        );
        if (result.rows[0]?.unlocked !== true) {
          throw new Error('test migration barrier was not held');
        }
      } finally {
        await client.end();
      }
    },
  };
}

function urlFor(base: string, databaseName: string, user: string, password: string): string {
  const url = new URL(base);
  url.username = user;
  url.password = password;
  url.pathname = `/${databaseName}`;
  return url.toString();
}

async function readProvisioningSql(fileName: string): Promise<string> {
  return readFile(fileURLToPath(new URL(fileName, PROVISIONING_DIRECTORY)), 'utf8');
}

let rolesProvisioned: Promise<void> | undefined;

async function provisionRoles(base: string): Promise<void> {
  const rolesSql = await readProvisioningSql('roles.sql');
  await withClient(base, async (client) => {
    await client.query(rolesSql);
    const requiredRoles = [MIGRATION_ROLE, RUNTIME_ROLE, DISPATCHER_ROLE];
    const present = await client.query<{ rolname: string }>(
      'SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])',
      [requiredRoles],
    );
    const found = new Set(present.rows.map((row) => row.rolname));
    const missing = requiredRoles.filter((role) => !found.has(role));
    if (missing.length > 0) {
      throw new Error(`database role provisioning is missing: ${missing.join(', ')}`);
    }
    await client.query(`ALTER ROLE ${MIGRATION_ROLE} PASSWORD '${passwords.migration}'`);
    await client.query(`ALTER ROLE ${RUNTIME_ROLE} PASSWORD '${passwords.runtime}'`);
    await client.query(`ALTER ROLE ${DISPATCHER_ROLE} PASSWORD '${passwords.dispatcher}'`);
  });
}

/**
 * Creates a disposable database provisioned exactly like a fresh instance: the
 * cluster roles from `roles.sql` and the per-database ownership and grants from
 * `database.sql`, with no migration applied yet.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const base = adminUrl();
  rolesProvisioned ??= provisionRoles(base);
  await rolesProvisioned;

  const databaseName = `valtally_test_${randomBytes(8).toString('hex')}`;
  await withClient(base, async (client) => {
    await client.query(`CREATE DATABASE ${databaseName}`);
  });

  const superuserUrl = new URL(base);
  superuserUrl.pathname = `/${databaseName}`;

  const databaseSql = await readProvisioningSql('database.sql');
  await withClient(superuserUrl.toString(), async (client) => {
    await client.query(databaseSql);
  });

  return {
    databaseName,
    superuserUrl: superuserUrl.toString(),
    migrationUrl: urlFor(base, databaseName, MIGRATION_ROLE, passwords.migration),
    runtimeUrl: urlFor(base, databaseName, RUNTIME_ROLE, passwords.runtime),
    dispatcherUrl: urlFor(base, databaseName, DISPATCHER_ROLE, passwords.dispatcher),
    drop: async () => {
      await withClient(base, async (client) => {
        await client.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
      });
    },
  };
}

export async function tableExists(connectionString: string, table: string): Promise<boolean> {
  return withClient(connectionString, async (client) => {
    const result = await client.query<{ present: string | null }>(
      `SELECT to_regclass($1)::text AS present`,
      [`public.${table}`],
    );
    return result.rows[0]?.present != null;
  });
}
