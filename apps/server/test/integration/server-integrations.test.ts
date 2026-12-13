import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createIntegrationSettings } from '../../src/access/integration-settings.js';
import { createIntegrationAdministration } from '../../src/access/integration-administration.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

let database: TestDatabase, runtime: Database;
const owner = randomUUID(),
  member = randomUUID(),
  sessionId = randomUUID(),
  memberSession = randomUUID();
const masterKey = Buffer.alloc(32, 47);
const session = { userId: owner, sessionId, csrfTokenHash: 'synthetic' };
function services() {
  const settings = createIntegrationSettings(runtime.db, masterKey);
  const resolve = settings.registry.register({
    id: 'synthetic',
    name: { en: 'Synthetic', ru: 'Синтетический' },
    fields: [{ key: 'api_key', label: { en: 'Key', ru: 'Ключ' }, secret: true, required: true }],
    environment: () => Promise.resolve({ api_key: 'synthetic-environment-key' }),
    validate: async () => {},
  });
  return {
    settings,
    resolve,
    admin: createIntegrationAdministration(runtime.db, undefined, settings),
  };
}
beforeEach(async () => {
  database = await createTestDatabase();
  const migration = createMigrationDatabase(database.migrationUrl, { error() {} });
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
      "INSERT INTO users(id,username,password_hash,is_owner) VALUES ($1,'synthetic-owner','$argon2id$synthetic',true),($2,'synthetic-member','$argon2id$synthetic',false)",
      [owner, member],
    );
    await client.query(
      "INSERT INTO sessions(id,user_id,token_hash,csrf_token_hash,absolute_expires_at,recent_password_authenticated_at) VALUES ($1,$2,'synthetic-owner-token','synthetic',now()+interval '1 day',now()),($3,$4,'synthetic-member-token','synthetic',now()+interval '1 day',now())",
      [sessionId, owner, memberSession, member],
    );
  });
  runtime = createRuntimeDatabase(database.runtimeUrl, { error() {} });
});
afterEach(async () => {
  await runtime?.close();
  await database?.drop();
});
it('persists encrypted overrides across service restart and distinguishes disable from fallback', async () => {
  const service = services();
  const saved = await service.admin.write(
    session,
    'synthetic',
    { mode: 'configured', values: { api_key: 'synthetic-private-override' } },
    0,
  );
  expect(saved.version).toBe(1);
  expect(JSON.stringify(saved)).not.toContain('synthetic-private-override');
  expect((await services().resolve()).values).toEqual({ api_key: 'synthetic-private-override' });
  await withSuperuser(database.superuserUrl, async (client) => {
    const state = await client.query('SELECT * FROM server_integrations');
    expect(JSON.stringify(state.rows)).not.toContain('synthetic-private-override');
    const events = await client.query<{ changed_fields: string[] }>(
      'SELECT * FROM server_integration_events',
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]!.changed_fields).toEqual(['api_key']);
    expect(JSON.stringify(events.rows)).not.toContain('synthetic-private-override');
  });
  await service.admin.write(session, 'synthetic', { mode: 'disabled', values: {} }, 1);
  expect((await services().resolve()).values).toBeNull();
  await service.admin.write(session, 'synthetic', { mode: 'configured', values: {} }, 2);
  expect((await service.resolve()).values).toEqual({ api_key: 'synthetic-private-override' });
  await service.admin.write(session, 'synthetic', { mode: 'environment', values: {} }, 3);
  expect((await service.resolve()).values).toEqual({ api_key: 'synthetic-environment-key' });
  expect(
    (await runtime.db.selectFrom('server_integrations').select('ciphertext').executeTakeFirst())
      ?.ciphertext,
  ).toBeNull();
});
it('rejects a space member, expired confirmation, revoked session and concurrent stale updates', async () => {
  const { admin } = services();
  await expect(
    admin.list({ ...session, userId: member, sessionId: memberSession }),
  ).rejects.toMatchObject({ code: 'insufficient_scope' });
  const outcomes = await Promise.allSettled([
    admin.write(
      session,
      'synthetic',
      { mode: 'configured', values: { api_key: 'synthetic-one' } },
      0,
    ),
    admin.write(
      session,
      'synthetic',
      { mode: 'configured', values: { api_key: 'synthetic-two' } },
      0,
    ),
  ]);
  expect(outcomes.filter((value) => value.status === 'fulfilled')).toHaveLength(1);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      "UPDATE sessions SET recent_password_authenticated_at=now()-interval '1 hour' WHERE id=$1",
      [sessionId],
    );
  });
  await expect(
    admin.write(session, 'synthetic', { mode: 'disabled', values: {} }, 1),
  ).rejects.toThrow();
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('UPDATE sessions SET revoked_at=now() WHERE id=$1', [sessionId]);
  });
  await expect(admin.list(session)).rejects.toMatchObject({ code: 'insufficient_scope' });
});
it('rolls settings back if the audit insert fails and denies audit reading or mutation to runtime', async () => {
  const { admin, resolve } = services();
  await admin.write(
    session,
    'synthetic',
    { mode: 'configured', values: { api_key: 'synthetic-old' } },
    0,
  );
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      "CREATE FUNCTION public.reject_integration_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$; CREATE TRIGGER reject_integration_event BEFORE INSERT ON public.server_integration_events FOR EACH ROW EXECUTE FUNCTION public.reject_integration_event()",
    );
  });
  await expect(
    admin.write(
      session,
      'synthetic',
      { mode: 'configured', values: { api_key: 'synthetic-new' } },
      1,
    ),
  ).rejects.toThrow();
  expect(await resolve()).toMatchObject({ version: 1, values: { api_key: 'synthetic-old' } });
  await expect(
    runtime.db.selectFrom('server_integration_events').selectAll().execute(),
  ).rejects.toMatchObject({ code: '42501' });
  await expect(runtime.db.deleteFrom('server_integration_events').execute()).rejects.toMatchObject({
    code: '42501',
  });
});
