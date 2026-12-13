import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createPluginPreferencesService } from '../../src/access/plugin-preferences.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { withTenantContext } from '../../src/tenancy.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
let database: TestDatabase;
let runtime: Database;
const alice = randomUUID();
const bob = randomUUID();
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
      "INSERT INTO users(id,username,password_hash,is_owner) VALUES ($1,'synthetic-alice','$argon2id$synthetic',false),($2,'synthetic-bob','$argon2id$synthetic',false)",
      [alice, bob],
    );
  });
  runtime = createRuntimeDatabase(database.runtimeUrl, { error() {} });
});
afterEach(async () => {
  await runtime?.close();
  await database?.drop();
});
it('persists independent account switches, rejects races and enforces actor RLS on reused connections', async () => {
  const preferences = createPluginPreferencesService(runtime.db);
  expect((await preferences.read(alice)).size).toBe(0);
  const writes = await Promise.all([
    preferences.write(alice, 'reports', false, 0),
    preferences.write(alice, 'reports', true, 0),
  ]);
  expect(writes.filter(Boolean)).toHaveLength(1);
  expect(await preferences.write(bob, 'reports', true, 0)).toEqual({ enabled: true, version: 1 });
  expect((await createPluginPreferencesService(runtime.db).read(alice)).get('reports')).toEqual(
    writes.find(Boolean),
  );
  expect((await preferences.read(bob)).get('reports')).toEqual({ enabled: true, version: 1 });
  expect(await preferences.write(alice, 'reports', false, 0)).toBeUndefined();
  const visible = await withTenantContext(runtime.db, { actorId: alice }, (trx) =>
    trx.selectFrom('user_plugins').selectAll().execute(),
  );
  expect(visible.map((row) => row.user_id)).toEqual([alice]);
  expect(await runtime.db.selectFrom('user_plugins').selectAll().execute()).toEqual([]);
  await expect(
    withTenantContext(runtime.db, { actorId: alice }, (trx) =>
      trx
        .insertInto('user_plugins')
        .values({ user_id: bob, plugin_id: 'synthetic', enabled: false })
        .execute(),
    ),
  ).rejects.toMatchObject({ code: '42501' });
  const changed = await withTenantContext(runtime.db, { actorId: alice }, (trx) =>
    trx
      .updateTable('user_plugins')
      .set({ enabled: false })
      .where('user_id', '=', bob)
      .returningAll()
      .execute(),
  );
  expect(changed).toEqual([]);
  const events = await withTenantContext(runtime.db, { actorId: alice }, (trx) =>
    trx.selectFrom('user_plugin_events').selectAll().execute(),
  );
  expect(events).toHaveLength(1);
  expect(events[0]?.user_id).toBe(alice);
  await withSuperuser(database.superuserUrl, async (client) => {
    const policies = await client.query(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid IN ('public.user_plugins'::regclass,'public.user_plugin_events'::regclass)",
    );
    expect(policies.rows).toEqual([
      { relrowsecurity: true, relforcerowsecurity: true },
      { relrowsecurity: true, relforcerowsecurity: true },
    ]);
  });
});
it('rolls activation back when its account audit append fails', async () => {
  const preferences = createPluginPreferencesService(runtime.db);
  await preferences.write(alice, 'reports', true, 0);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      "CREATE FUNCTION public.reject_plugin_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$; CREATE TRIGGER reject_plugin_event BEFORE INSERT ON public.user_plugin_events FOR EACH ROW EXECUTE FUNCTION public.reject_plugin_event()",
    );
  });
  await expect(preferences.write(alice, 'reports', false, 1)).rejects.toThrow();
  expect((await preferences.read(alice)).get('reports')).toEqual({ enabled: true, version: 1 });
});
