import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';

import { createMigrationDatabase, type Database } from '../../src/database.js';
import { loadMigrationCatalog, type KnownMigration } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import {
  createFixtureCatalog,
  createOriginalInstallation,
  productionMigrationsDirectory,
} from './helpers/fixtures.js';
import { startTestServer, type CapturedLog } from './helpers/server.js';
import {
  createMigrationBarrier,
  createTestDatabase,
  withSuperuser,
  type TestDatabase,
} from './helpers/postgres.js';

let database: TestDatabase;
let open: { close(): Promise<void> }[] = [];
const discardDatabaseErrors = { error() {} };

beforeEach(async () => {
  database = await createTestDatabase();
  open = [];
});

afterEach(async () => {
  for (const resource of open.reverse()) {
    await resource.close();
  }
  await database.drop();
});

function track<T extends { close(): Promise<void> }>(resource: T): T {
  open.push(resource);
  return resource;
}

async function applyKnownSchema(): Promise<KnownMigration[]> {
  const known = await loadMigrationCatalog(productionMigrationsDirectory());
  const migration = createMigrationDatabase(database.migrationUrl, discardDatabaseErrors);
  try {
    await migrateToLatest(migration.db, known);
  } finally {
    await migration.close();
  }
  return known;
}

interface ServerFixture {
  readonly server: FastifyInstance;
  readonly captured: CapturedLog;
  readonly runtime: Database;
}

async function startServer(options?: {
  connectionString?: string;
  knownMigrations?: KnownMigration[];
  extend?: (server: FastifyInstance) => void;
}): Promise<ServerFixture> {
  const fixture = await startTestServer({
    database,
    ...(options?.connectionString === undefined
      ? {}
      : { connectionString: options.connectionString }),
    ...(options?.knownMigrations === undefined ? {} : { knownMigrations: options.knownMigrations }),
    ...(options?.extend === undefined ? {} : { extend: options.extend }),
  });
  track({ close: () => fixture.close() });
  return fixture;
}

describe('health endpoints against real PostgreSQL', () => {
  it('reports liveness before any schema exists', async () => {
    const { server } = await startServer();

    const response = await server.inject({ method: 'GET', url: '/health/live' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'live' });
  });

  it('refuses readiness until the known schema is applied', async () => {
    const { server } = await startServer();

    const response = await server.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'not_ready', reason: 'schema_uninitialized' });
  });

  it('becomes ready once the known schema is applied', async () => {
    await applyKnownSchema();
    const { server } = await startServer();

    const response = await server.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ready' });
  });

  it('serves an exact original ledger and refuses a changed middle entry', async () => {
    const knownMigrations = await createOriginalInstallation(database);
    const { server } = await startServer({ knownMigrations });
    const probe = () => server.inject({ method: 'GET', url: '/health/ready' });
    expect((await probe()).statusCode).toBe(200);
    await withSuperuser(database.migrationUrl, (client) =>
      client.query("UPDATE public.schema_migrations SET name='other' WHERE version=23"),
    );
    const rejected = await probe();
    expect(rejected.statusCode).toBe(503);
    expect(rejected.json()).toEqual({ status: 'not_ready', reason: 'schema_diverged' });
  });

  it('refuses readiness while the schema is only partially applied', async () => {
    await applyKnownSchema();
    const later = await createFixtureCatalog([
      { name: 'later_release', sql: 'CREATE TABLE public.later (id integer PRIMARY KEY);' },
    ]);
    try {
      const { server } = await startServer({ knownMigrations: later.migrations });

      const response = await server.inject({ method: 'GET', url: '/health/ready' });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ status: 'not_ready', reason: 'schema_behind' });
    } finally {
      await later.remove();
    }
  });

  it('keeps an old server unready while a newer artifact is migrating', async () => {
    const barrier = await createMigrationBarrier(database.superuserUrl);
    const newerRelease = await createFixtureCatalog([
      {
        name: 'blocked',
        sql: `${barrier.blockingSql}\nCREATE TABLE public.blocked (id integer PRIMARY KEY);`,
      },
    ]);
    const migration = createMigrationDatabase(database.migrationUrl, discardDatabaseErrors);
    let running: ReturnType<typeof migrateToLatest> | undefined;
    try {
      const oldRelease = await loadMigrationCatalog(productionMigrationsDirectory());
      const { server } = await startServer({ knownMigrations: oldRelease });
      running = migrateToLatest(migration.db, newerRelease.migrations);
      await barrier.waitForCommittedVersion(newerRelease.lastProductionVersion);

      const during = await server.inject({ method: 'GET', url: '/health/ready' });
      expect(during.statusCode).toBe(503);
      expect(during.json()).toEqual({ status: 'not_ready', reason: 'schema_migrating' });

      await barrier.release();
      await running;

      const after = await server.inject({ method: 'GET', url: '/health/ready' });
      expect(after.statusCode).toBe(503);
      expect(after.json()).toEqual({ status: 'not_ready', reason: 'schema_ahead' });
    } finally {
      await barrier.release();
      if (running !== undefined) {
        await running.catch(() => undefined);
      }
      await migration.close();
      await newerRelease.remove();
    }
  });

  it('refuses readiness for a schema newer than the artifact', async () => {
    await applyKnownSchema();
    await withSuperuser(database.superuserUrl, async (client) =>
      client.query(
        "INSERT INTO public.schema_migrations (version, name, checksum) VALUES (9999, 'from_a_newer_release', 'unknown')",
      ),
    );
    const { server } = await startServer();

    const response = await server.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'not_ready', reason: 'schema_ahead' });
  });

  it('refuses readiness for a rewritten history', async () => {
    await applyKnownSchema();
    await withSuperuser(database.superuserUrl, async (client) =>
      client.query("UPDATE public.schema_migrations SET checksum = 'rewritten'"),
    );
    const { server } = await startServer();

    const response = await server.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'not_ready', reason: 'schema_diverged' });
  });

  it('refuses readiness, but stays live, when the database cannot be reached', async () => {
    const unreachable = new URL(database.runtimeUrl);
    unreachable.pathname = '/valtally_absent_database';
    const { server } = await startServer({ connectionString: unreachable.toString() });

    await expect(
      server.inject({ method: 'GET', url: '/health/live' }).then((r) => r.statusCode),
    ).resolves.toBe(200);
    const response = await server.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'not_ready', reason: 'database_unavailable' });
  });

  it('marks every health response uncacheable', async () => {
    const { server } = await startServer();

    for (const url of ['/health/live', '/health/ready']) {
      const response = await server.inject({ method: 'GET', url });
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });
});

describe('health privacy', () => {
  it('sanitizes an idle pool failure and reconnects without leaving service', async () => {
    await applyKnownSchema();
    const { server, captured, runtime } = await startServer();
    const backend = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(runtime.db);
    const pid = backend.rows[0]?.pid;
    expect(pid).toBeTypeOf('number');

    await withSuperuser(database.superuserUrl, async (client) => {
      const terminated = await client.query<{ terminated: boolean }>(
        'SELECT pg_terminate_backend($1) AS terminated',
        [pid],
      );
      expect(terminated.rows[0]?.terminated).toBe(true);
    });

    await expect
      .poll(() => captured.text(), { timeout: 5_000 })
      .toContain('idle_database_connection_failed');
    const diagnostic = captured.lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((line) => line['event'] === 'idle_database_connection_failed');
    expect(diagnostic).toMatchObject({ sqlstate: '57P01' });
    expect(diagnostic?.['error_type']).toMatch(/^(Error|DatabaseError)$/);

    const capturedText = captured.text();
    for (const disclosure of [
      database.runtimeUrl,
      new URL(database.runtimeUrl).password,
      database.databaseName,
      'terminating connection',
      'administrator command',
      'at ',
    ]) {
      expect(capturedText).not.toContain(disclosure);
    }
    await expect(
      server.inject({ method: 'GET', url: '/health/live' }).then((response) => response.statusCode),
    ).resolves.toBe(200);
    await expect(
      server
        .inject({ method: 'GET', url: '/health/ready' })
        .then((response) => response.statusCode),
    ).resolves.toBe(200);
  });

  it('never discloses configuration, credentials, or internal failure text', async () => {
    const unreachable = new URL(database.runtimeUrl);
    unreachable.pathname = '/valtally_absent_database';
    const secret = unreachable.password;
    const { server, captured } = await startServer({ connectionString: unreachable.toString() });

    const bodies = [
      (await server.inject({ method: 'GET', url: '/health/live' })).body,
      (await server.inject({ method: 'GET', url: '/health/ready' })).body,
    ].join('\n');

    for (const disclosure of [
      secret,
      unreachable.hostname,
      unreachable.username,
      'valtally_absent_database',
      'password',
      'ECONNREFUSED',
      'at ',
      'pg',
    ]) {
      expect(bodies).not.toContain(disclosure);
    }
    expect(captured.text()).not.toContain(secret);
  });

  it('records a privacy-safe diagnostic when the database cannot be reached', async () => {
    const unreachable = new URL(database.runtimeUrl);
    unreachable.pathname = '/valtally_absent_database';
    const { server, captured } = await startServer({ connectionString: unreachable.toString() });

    await server.inject({ method: 'GET', url: '/health/ready' });

    // SQLSTATE 3D000: the database does not exist. A stable error class tells an
    // operator what to fix without disclosing the connection it was reached through.
    expect(captured.text()).toContain('3D000');
    expect(captured.text()).not.toContain(unreachable.password);
    expect(captured.text()).not.toContain('valtally_absent_database');
  });

  it('resolves an unknown application path to the shell without echoing it', async () => {
    const { server, captured } = await startServer();

    const response = await server.inject({ method: 'GET', url: '/does-not-exist-8d41f0' });

    // Anything outside the API is a client-side route the shell resolves itself.
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.body).not.toContain('8d41f0');
    // A path that matched no route is arbitrary caller-controlled text. Preserving it
    // would let anyone write a token straight into the log this project promises is
    // free of them, so an unmatched request is recorded as exactly that and no more.
    expect(captured.text()).not.toContain('8d41f0');
  });

  it('records a request that matched no route at all as exactly that', async () => {
    const { server, captured } = await startServer();

    const response = await server.inject({ method: 'POST', url: '/does-not-exist-7c22ae' });

    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain('7c22ae');
    expect(captured.text()).not.toContain('7c22ae');
    expect(captured.text()).toContain('unmatched');
  });

  it('answers an unknown API path without echoing it, in the response or in the log', async () => {
    const { server, captured } = await startServer();

    const response = await server.inject({ method: 'GET', url: '/api/v1/does-not-exist-3f90cb' });

    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json<{ code: string }>().code).toBe('not_found');
    expect(response.body).not.toContain('3f90cb');
    expect(captured.text()).not.toContain('3f90cb');
  });

  it('records a matched request by its route, not by the path the caller sent', async () => {
    const { server, captured } = await startServer();

    await server.inject({ method: 'GET', url: '/health/ready?access_token=41ba07' });

    expect(captured.text()).toContain('/health/ready');
    expect(captured.text()).not.toContain('41ba07');
  });

  it('answers an unexpected failure without disclosing it', async () => {
    const { server, captured } = await startServer({
      extend: (instance) => {
        instance.get('/test-only-failure', () => {
          throw new RangeError('internal detail 5c7ab2 must not escape');
        });
      },
    });

    const response = await server.inject({ method: 'GET', url: '/test-only-failure' });

    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json<{ code: string }>().code).toBe('internal_error');
    expect(response.body).not.toContain('5c7ab2');
    expect(captured.text()).not.toContain('5c7ab2');
    expect(captured.text()).toContain('"error_code":"internal_error"');
    expect(captured.text()).not.toContain('RangeError');
  });

  it('keeps query strings and secrets out of the structured log', async () => {
    const { server, captured } = await startServer();

    await server.inject({ method: 'GET', url: '/health/ready?access_token=b93e17' });

    expect(captured.text()).not.toContain('b93e17');
    expect(captured.text()).toContain('/health/ready');
    expect(captured.text()).not.toContain(new URL(database.runtimeUrl).password);
  });
});
