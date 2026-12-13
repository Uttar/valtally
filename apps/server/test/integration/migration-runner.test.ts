import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';

import {
  createMigrationDatabase as openMigrationDatabase,
  createRuntimeDatabase as openRuntimeDatabase,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import {
  MIGRATION_ADVISORY_LOCK_KEY,
  MigrationRefusedError,
  migrateToLatest,
  readAppliedMigrations,
  readSchemaState,
} from '../../src/migration/runner.js';
import {
  createFixtureCatalog,
  createOriginalInstallation,
  productionMigrationsDirectory,
} from './helpers/fixtures.js';
import {
  createMigrationBarrier,
  createTestDatabase,
  tableExists,
  withSuperuser,
  type TestDatabase,
} from './helpers/postgres.js';

let database: TestDatabase;
const discardDatabaseErrors = { error() {} };
const createMigrationDatabase = (connectionString: string) =>
  openMigrationDatabase(connectionString, discardDatabaseErrors);
const createRuntimeDatabase = (connectionString: string) =>
  openRuntimeDatabase(connectionString, discardDatabaseErrors);

beforeEach(async () => {
  database = await createTestDatabase();
});

afterEach(async () => {
  await database.drop();
});

const productionCatalog = () => loadMigrationCatalog(productionMigrationsDirectory());

describe('forward migration against real PostgreSQL', () => {
  it('keeps existing wallets, estimates and account placement rules at the baseline', async () => {
    const migration = createMigrationDatabase(database.migrationUrl);
    const space = randomUUID(),
      asset = randomUUID(),
      service = randomUUID(),
      wallet = randomUUID(),
      account = randomUUID(),
      property = randomUUID();
    try {
      const known = await createOriginalInstallation(database);
      await withSuperuser(database.superuserUrl, async (client) => {
        await client.query('BEGIN');
        await client.query(
          "INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'EUR','fiat',2,2)",
          [asset, space],
        );
        await client.query(
          "INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale) VALUES($1,'Retained space',$2,'UTC','en')",
          [space, asset],
        );
        await client.query(
          "INSERT INTO financial_services(id,financial_space_id,name,provider,kind) VALUES($1,$2,'Retained bank','manual','bank')",
          [service, space],
        );
        await client.query(
          "INSERT INTO wallets(id,financial_space_id,name,kind,service_id) VALUES($1,$2,'Retained wallet','bank',$3)",
          [wallet, space, service],
        );
        await client.query(
          "INSERT INTO accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id,wallet_id) VALUES($1,$2,'Retained account','bank','asset','single_asset',$3,$4)",
          [account, space, asset, wallet],
        );
        await client.query('COMMIT');

        await client.query(
          "INSERT INTO property_objects(financial_space_id,id,name,category,icon,asset_id,version) VALUES($1,$2,'Bike','transport','box',$3,1)",
          [space, property, asset],
        );
        await client.query(
          "INSERT INTO property_valuations(financial_space_id,object_id,effective_date,quantity) VALUES($1,$2,'2020-01-01',12345)",
          [space, property],
        );
      });
      expect(await migrateToLatest(migration.db, known)).toEqual({
        stateBefore: 'current',
        appliedVersions: [],
      });
      await withSuperuser(database.superuserUrl, async (client) => {
        expect(
          (await client.query('SELECT wallet_id, service_id FROM accounts WHERE id=$1', [account]))
            .rows,
        ).toEqual([{ wallet_id: wallet, service_id: null }]);
        expect(
          (
            await client.query(
              'SELECT quantity::text FROM property_valuations WHERE financial_space_id=$1 AND object_id=$2',
              [space, property],
            )
          ).rows,
        ).toEqual([{ quantity: '12345' }]);
        expect(
          (
            await client.query(
              'SELECT person_id FROM property_owners WHERE financial_space_id=$1 AND object_id=$2',
              [space, property],
            )
          ).rows,
        ).toEqual([]);
        await expect(
          client.query('UPDATE accounts SET service_id=$2 WHERE id=$1', [account, service]),
        ).rejects.toMatchObject({ code: '23514', constraint: 'account_service_placement' });
        expect(
          (
            await client.query(
              'UPDATE accounts SET wallet_id=NULL, service_id=$2 WHERE id=$1 RETURNING service_id',
              [account, service],
            )
          ).rows,
        ).toEqual([{ service_id: service }]);
      });
    } finally {
      await migration.close();
    }
  });

  it('preserves installed AI consent deadlines without replaying older migrations', async () => {
    const migration = createMigrationDatabase(database.migrationUrl);
    const actor = randomUUID();
    const space = randomUUID();
    const asset = randomUUID();
    const deadlines = () =>
      withSuperuser(
        database.superuserUrl,
        async (client) =>
          (
            await client.query<{ id: string; deadline: string | null }>(
              'SELECT id, expires_at::text AS deadline FROM ai_connections ORDER BY id',
            )
          ).rows,
      );
    try {
      const known = await createOriginalInstallation(database);
      await withSuperuser(database.superuserUrl, async (client) => {
        await client.query('BEGIN');
        await client.query(
          "SELECT set_config('valtally.actor_id',$1,true), set_config('valtally.space_id',$2,true)",
          [actor, space],
        );
        await client.query(
          "INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'EUR','fiat',2,2)",
          [asset, space],
        );
        await client.query(
          "INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale) VALUES($1,'Retained space',$2,'UTC','en')",
          [space, asset],
        );
        await client.query(
          "INSERT INTO users(id,username,is_owner,identity_issuer,identity_subject) VALUES($1,'retained',false,'https://synthetic.invalid','retained')",
          [actor],
        );
        await client.query(
          'INSERT INTO financial_space_members(financial_space_id,user_id) VALUES($1,$2)',
          [space, actor],
        );
        await client.query(
          `INSERT INTO ai_connections(financial_space_id,actor_id,client_id,issuer,created_at,expires_at)
           VALUES ($1,$2,'valtally-chatgpt','https://synthetic.invalid',now(),now()+interval '30 days'),
                  ($1,$2,'valtally-cli','https://synthetic.invalid',now()-interval '40 days',now()-interval '10 days')`,
          [space, actor],
        );
        await client.query('COMMIT');
      });
      const before = await deadlines();
      expect(before).toHaveLength(2);
      expect((await migrateToLatest(migration.db, known)).appliedVersions).toEqual([]);
      expect(await deadlines()).toEqual(before);
    } finally {
      await migration.close();
    }
  });

  it('keeps retained spaces without blocking asset-first provisioning or weakening erasure', async () => {
    const migration = createMigrationDatabase(database.migrationUrl);
    const retainedSpace = randomUUID();
    const retainedAsset = randomUUID();
    const newSpace = randomUUID();
    const newAsset = randomUUID();
    const orphanSpace = randomUUID();
    try {
      const known = await createOriginalInstallation(database);
      const retained = await withSuperuser(database.superuserUrl, async (client) => {
        await client.query('BEGIN');
        await client.query(
          "INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'EUR','fiat',2,2)",
          [retainedAsset, retainedSpace],
        );
        await client.query(
          "INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale) VALUES($1,'Synthetic retained space',$2,'Europe/Paris','ru')",
          [retainedSpace, retainedAsset],
        );
        await client.query('COMMIT');
        return (
          await client.query<Record<string, unknown>>(
            'SELECT * FROM financial_spaces WHERE id=$1',
            [retainedSpace],
          )
        ).rows;
      });
      await migrateToLatest(migration.db, known);
      await withSuperuser(database.superuserUrl, async (client) => {
        expect(
          (
            await client.query<Record<string, unknown>>(
              'SELECT * FROM financial_spaces WHERE id=$1',
              [retainedSpace],
            )
          ).rows,
        ).toEqual(retained);
        await client.query('BEGIN');
        await client.query(
          "INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'EUR','fiat',2,2)",
          [newAsset, newSpace],
        );
        await client.query(
          "INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale) VALUES($1,'Synthetic new space',$2,'Europe/Paris','en')",
          [newSpace, newAsset],
        );
        await client.query('COMMIT');
        await client.query('BEGIN');
        await client.query(
          "INSERT INTO assets(financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,'EUR','fiat',2,2)",
          [orphanSpace],
        );
        await expect(client.query('COMMIT')).rejects.toMatchObject({ code: '23503' });
        await client.query('ROLLBACK');
        expect(
          (await client.query('SELECT id FROM assets WHERE financial_space_id=$1', [orphanSpace]))
            .rows,
        ).toEqual([]);
        await client.query('BEGIN');
        await client.query("SELECT set_config('valtally.space_id',$1,true)", [newSpace]);
        await client.query('DELETE FROM financial_spaces WHERE id=$1', [newSpace]);
        await client.query('COMMIT');
        expect(
          (await client.query('SELECT id FROM assets WHERE financial_space_id=$1', [newSpace]))
            .rows,
        ).toEqual([]);
        expect(
          (
            await client.query<Record<string, unknown>>(
              'SELECT * FROM financial_spaces WHERE id=$1',
              [retainedSpace],
            )
          ).rows,
        ).toEqual(retained);
        expect(
          (await client.query('SELECT id FROM assets WHERE financial_space_id=$1', [retainedSpace]))
            .rows,
        ).toEqual([{ id: retainedAsset }]);
      });
    } finally {
      await migration.close();
    }
  });

  it('preserves the original ledger and applies only new migrations, once each', async () => {
    const baseline = await createOriginalInstallation(database);
    const migration = createMigrationDatabase(database.migrationUrl);
    const fixture = await createFixtureCatalog([
      { name: 'first', sql: 'CREATE TABLE public.first (id integer PRIMARY KEY);' },
      { name: 'second', sql: 'INSERT INTO public.first (id) VALUES (42);' },
    ]);
    const ledger = () =>
      withSuperuser(
        database.migrationUrl,
        async (client) =>
          (
            await client.query(
              'SELECT *, applied_at::text AS stamp FROM public.schema_migrations ORDER BY version',
            )
          ).rows,
      );
    try {
      const before = await ledger();
      expect(before).toHaveLength(53);
      expect(await migrateToLatest(migration.db, baseline)).toEqual({
        stateBefore: 'current',
        appliedVersions: [],
      });
      expect(await ledger()).toEqual(before);
      const next = fixture.lastProductionVersion + 1;
      const first = fixture.migrations.slice(0, -1);
      expect(await migrateToLatest(migration.db, first)).toEqual({
        stateBefore: 'behind',
        appliedVersions: first.slice(1).map((entry) => entry.version),
      });
      expect(await migrateToLatest(migration.db, fixture.migrations)).toEqual({
        stateBefore: 'behind',
        appliedVersions: [next + 1],
      });
      expect(await migrateToLatest(migration.db, fixture.migrations)).toEqual({
        stateBefore: 'current',
        appliedVersions: [],
      });
      expect((await ledger()).slice(0, before.length)).toEqual(before);
      expect(await readSchemaState(migration.db, baseline)).toBe('ahead');
      await withSuperuser(database.migrationUrl, async (client) => {
        expect((await client.query('SELECT * FROM public.first')).rows).toEqual([{ id: 42 }]);
        await client.query(
          "UPDATE public.schema_migrations SET checksum='damaged' WHERE version=$1",
          [next],
        );
      });
      await expect(migrateToLatest(migration.db, fixture.migrations)).rejects.toMatchObject({
        reason: 'schema_diverged',
      });
    } finally {
      await migration.close();
      await fixture.remove();
    }
  });

  it('rejects an incomplete original ledger without trying to recreate the schema', async () => {
    await createOriginalInstallation(database);
    const known = await productionCatalog();
    const migration = createMigrationDatabase(database.migrationUrl);
    try {
      await withSuperuser(database.migrationUrl, (client) =>
        client.query('DELETE FROM public.schema_migrations WHERE version=53'),
      );
      await expect(migrateToLatest(migration.db, known)).rejects.toMatchObject({
        reason: 'schema_diverged',
      });
      expect(await readAppliedMigrations(migration.db)).toHaveLength(52);
    } finally {
      await migration.close();
    }
  });

  it('applies the artifact migrations to an empty database and reaches a current schema', async () => {
    const known = await productionCatalog();
    const migration = createMigrationDatabase(database.migrationUrl);
    try {
      const result = await migrateToLatest(migration.db, known);

      expect(result.stateBefore).toBe('uninitialized');
      expect(result.appliedVersions).toEqual(known.map((entry) => entry.version));
      await expect(readSchemaState(migration.db, known)).resolves.toBe('current');
    } finally {
      await migration.close();
    }
  });

  it('records the exact version, name, and checksum of every applied migration', async () => {
    const known = await productionCatalog();
    const migration = createMigrationDatabase(database.migrationUrl);
    try {
      await migrateToLatest(migration.db, known);

      await expect(readAppliedMigrations(migration.db)).resolves.toEqual(
        known.map(({ version, name, checksum }) => ({ version, name, checksum })),
      );
    } finally {
      await migration.close();
    }
  });

  it('does not reapply or fork history when a restarted process migrates again', async () => {
    const known = await productionCatalog();
    const first = createMigrationDatabase(database.migrationUrl);
    await migrateToLatest(first.db, known);
    const appliedAt = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ applied_at: Date }>('SELECT applied_at FROM public.schema_migrations'),
    );
    await first.close();

    const second = createMigrationDatabase(database.migrationUrl);
    try {
      const result = await migrateToLatest(second.db, known);

      expect(result.stateBefore).toBe('current');
      expect(result.appliedVersions).toEqual([]);
      const after = await withSuperuser(database.superuserUrl, async (client) =>
        client.query<{ applied_at: Date }>('SELECT applied_at FROM public.schema_migrations'),
      );
      expect(after.rows).toEqual(appliedAt.rows);
    } finally {
      await second.close();
    }
  });

  it('lets exactly one of two concurrent starters apply the schema', async () => {
    const fixture = await createFixtureCatalog([
      { name: 'first', sql: 'CREATE TABLE public.first (id integer PRIMARY KEY);' },
      { name: 'second', sql: 'CREATE TABLE public.second (id integer PRIMARY KEY);' },
    ]);
    const left = createMigrationDatabase(database.migrationUrl);
    const right = createMigrationDatabase(database.migrationUrl);
    try {
      const [leftResult, rightResult] = await Promise.all([
        migrateToLatest(left.db, fixture.migrations),
        migrateToLatest(right.db, fixture.migrations),
      ]);

      const everyVersion = fixture.migrations.map((migration) => migration.version);
      const appliedByBoth = [...leftResult.appliedVersions, ...rightResult.appliedVersions];
      expect(appliedByBoth.toSorted((left, right) => left - right)).toEqual(everyVersion);
      expect(
        [leftResult.appliedVersions.length, rightResult.appliedVersions.length].toSorted(),
      ).toEqual([0, everyVersion.length]);
      const ledger = await withSuperuser(database.superuserUrl, async (client) =>
        client.query<{ count: string }>('SELECT count(*) AS count FROM public.schema_migrations'),
      );
      expect(ledger.rows[0]?.count).toBe(String(everyVersion.length));
    } finally {
      await Promise.all([left.close(), right.close()]);
      await fixture.remove();
    }
  });

  it('holds the advisory lock for the whole run so a second session cannot start one', async () => {
    const barrier = await createMigrationBarrier(database.superuserUrl);
    const fixture = await createFixtureCatalog([
      {
        name: 'blocked',
        sql: `${barrier.blockingSql}\nCREATE TABLE public.blocked (id integer PRIMARY KEY);`,
      },
    ]);
    const migration = createMigrationDatabase(database.migrationUrl);
    let inFlight: ReturnType<typeof migrateToLatest> | undefined;
    try {
      inFlight = migrateToLatest(migration.db, fixture.migrations);
      await barrier.waitForCommittedVersion(fixture.lastProductionVersion);

      const contended = await withSuperuser(database.superuserUrl, async (client) =>
        client.query<{ acquired: boolean }>('SELECT pg_try_advisory_lock($1::bigint) AS acquired', [
          MIGRATION_ADVISORY_LOCK_KEY,
        ]),
      );
      expect(contended.rows[0]?.acquired).toBe(false);

      await barrier.release();
      await inFlight;
      await expect(readSchemaState(migration.db, fixture.migrations)).resolves.toBe('current');
    } finally {
      await barrier.release();
      if (inFlight !== undefined) {
        await inFlight.catch(() => undefined);
      }
      await migration.close();
      await fixture.remove();
    }
  });

  it('refuses a schema carrying a migration the artifact does not know', async () => {
    const known = await productionCatalog();
    const migration = createMigrationDatabase(database.migrationUrl);
    try {
      await migrateToLatest(migration.db, known);
      await withSuperuser(database.migrationUrl, async (client) =>
        client.query(
          "INSERT INTO public.schema_migrations (version, name, checksum) VALUES (9999, 'from_a_newer_release', 'unknown')",
        ),
      );

      await expect(migrateToLatest(migration.db, known)).rejects.toMatchObject({
        name: 'MigrationRefusedError',
        reason: 'schema_ahead',
      });
      await expect(readSchemaState(migration.db, known)).resolves.toBe('ahead');
    } finally {
      await migration.close();
    }
  });

  it('refuses a schema whose recorded history no longer matches the artifact', async () => {
    const known = await productionCatalog();
    const migration = createMigrationDatabase(database.migrationUrl);
    try {
      await migrateToLatest(migration.db, known);
      await withSuperuser(database.migrationUrl, async (client) =>
        client.query("UPDATE public.schema_migrations SET checksum = 'rewritten'"),
      );

      await expect(migrateToLatest(migration.db, known)).rejects.toBeInstanceOf(
        MigrationRefusedError,
      );
      await expect(readSchemaState(migration.db, known)).resolves.toBe('diverged');
    } finally {
      await migration.close();
    }
  });

  it('leaves no partial schema behind when a migration fails', async () => {
    const fixture = await createFixtureCatalog([
      { name: 'good', sql: 'CREATE TABLE public.good (id integer PRIMARY KEY);' },
      { name: 'bad', sql: 'CREATE TABLE public.bad (id integer PRIMARY KEY);\nSELECT 1 / 0;' },
    ]);
    const migration = createMigrationDatabase(database.migrationUrl);
    try {
      await expect(migrateToLatest(migration.db, fixture.migrations)).rejects.toThrow();

      await expect(tableExists(database.superuserUrl, 'good')).resolves.toBe(true);
      await expect(tableExists(database.superuserUrl, 'bad')).resolves.toBe(false);
      await expect(readAppliedMigrations(migration.db)).resolves.toEqual(
        fixture.migrations
          .slice(0, -1)
          .map(({ version, name, checksum }) => ({ version, name, checksum })),
      );
      await expect(readSchemaState(migration.db, fixture.migrations)).resolves.toBe('behind');
    } finally {
      await migration.close();
      await fixture.remove();
    }
  });
});

describe('runtime role authority over the migration ledger', () => {
  it('may read the ledger but may not write it', async () => {
    const known = await productionCatalog();
    const migration = createMigrationDatabase(database.migrationUrl);
    await migrateToLatest(migration.db, known);
    await migration.close();

    const runtime = createRuntimeDatabase(database.runtimeUrl);
    try {
      await expect(readSchemaState(runtime.db, known)).resolves.toBe('current');

      await expect(
        withSuperuser(database.runtimeUrl, async (client) =>
          client.query(
            "INSERT INTO public.schema_migrations (version, name, checksum) VALUES (2, 'x', 'y')",
          ),
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        withSuperuser(database.runtimeUrl, async (client) =>
          client.query('DELETE FROM public.schema_migrations'),
        ),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await runtime.close();
    }
  });

  it('is not the owner of the migration ledger', async () => {
    const known = await productionCatalog();
    const migration = createMigrationDatabase(database.migrationUrl);
    try {
      await migrateToLatest(migration.db, known);

      const owner = await withSuperuser(database.superuserUrl, async (client) =>
        client.query<{ owner: string }>(
          "SELECT tableowner AS owner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'schema_migrations'",
        ),
      );
      expect(owner.rows[0]?.owner).toBe('valtally_migration');
    } finally {
      await migration.close();
    }
  });
});

it('retains both ledger generations and forced RLS on an existing installation', async () => {
  const known = await productionCatalog();
  const migration = createMigrationDatabase(database.migrationUrl);
  const space = '10000000-0000-4000-8000-000000000001';
  const asset = '20000000-0000-4000-8000-000000000002';
  try {
    await createOriginalInstallation(database);
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO public.assets(id, financial_space_id, code, kind, decimal_places, display_precision)
        VALUES ($1, $2, 'EUR', 'fiat', 2, 2)`,
        [asset, space],
      );
      await client.query(
        `INSERT INTO public.financial_spaces(id, name, base_asset_id, timezone, default_locale)
        VALUES ($1, 'Synthetic retained space', $2, 'UTC', 'en')`,
        [space, asset],
      );
      await client.query(
        'INSERT INTO public.ledger_versions(financial_space_id, version, configuration_version) VALUES ($1, 17, 8)',
        [space],
      );
      await client.query('COMMIT');
    });
    await migrateToLatest(migration.db, known);
    await withSuperuser(database.superuserUrl, async (client) => {
      const result = await client.query(
        'SELECT version::text, configuration_version::text FROM public.ledger_versions WHERE financial_space_id = $1',
        [space],
      );
      expect(result.rows).toEqual([{ version: '17', configuration_version: '8' }]);
      const policy = await client.query(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.ledger_versions'::regclass",
      );
      expect(policy.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    });
  } finally {
    await migration.close();
  }
});
