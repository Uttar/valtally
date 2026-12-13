import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createSpaceBillingService } from '../../src/access/space-billing.js';
import { configureSpacePlanPolicy } from '../../src/access/space-plan.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

let database: TestDatabase;
let runtime: Database;
const actor = randomUUID();
const spaces = [randomUUID(), randomUUID()];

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
    await client.query('BEGIN');
    await client.query(
      "INSERT INTO users(id,username,password_hash,is_owner) VALUES ($1,'synthetic-legacy-owner','$argon2id$synthetic',true)",
      [actor],
    );
    for (const space of spaces) {
      const asset = randomUUID();
      await client.query(
        "INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES ($1,$2,'EUR','fiat',2,2)",
        [asset, space],
      );
      await client.query(
        "INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale) VALUES ($1,'Synthetic legacy target',$2,'UTC','en')",
        [space, asset],
      );
      await client.query(
        "INSERT INTO financial_space_members(financial_space_id,user_id,role) VALUES ($1,$2,'owner')",
        [space, actor],
      );
    }
    await client.query('INSERT INTO account_pro_grants(user_id,enabled) VALUES ($1,true)', [actor]);
    await client.query('COMMIT');
  });
  runtime = createRuntimeDatabase(database.runtimeUrl, { error() {} });
  configureSpacePlanPolicy(runtime.db, {
    apiVersion: 1,
    operationLimit: '1000',
    trialCalendarMonths: 0,
    existingSpaceGraceCalendarMonths: 0,
  });
});

afterEach(async () => {
  await runtime?.close();
  await database?.drop();
});

it('allows only one concurrent legacy grant target and commits no losing entitlement or audit', async () => {
  const billing = createSpaceBillingService(runtime.db);
  // Hold both inserts before unique-key arbitration. This proves the race without
  // depending on request timing or serializing the two space transactions in the test.
  const results = await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(`CREATE FUNCTION synthetic_mapping_barrier() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock_shared(731521); RETURN NEW; END $$;
      CREATE TRIGGER synthetic_mapping_barrier BEFORE INSERT ON account_billing_mappings
      FOR EACH ROW EXECUTE FUNCTION synthetic_mapping_barrier()`);
    await client.query('SELECT pg_advisory_lock(731521)');
    const pending = Promise.allSettled(
      spaces.map((space) => billing.mapLegacy(actor, space, 'complimentary')),
    );
    try {
      const deadline = Date.now() + 10_000;
      let waiting = 0;
      while (Date.now() < deadline) {
        const locks = await client.query<{
          count: number;
        }>(`SELECT count(*)::int AS count FROM pg_locks
          WHERE locktype='advisory' AND classid=0 AND objid=731521 AND NOT granted`);
        waiting = locks.rows[0]!.count;
        if (waiting === 2) break;
        await delay(10);
      }
      expect(waiting).toBe(2);
    } finally {
      await client.query('SELECT pg_advisory_unlock(731521)');
      await pending;
    }
    return pending;
  });
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  const rejected = results.find((result) => result.status === 'rejected');
  expect(rejected).toMatchObject({ status: 'rejected', reason: { code: 'billing_conflict' } });
  const winner = spaces[results.findIndex((result) => result.status === 'fulfilled')]!;
  const loser = spaces.find((space) => space !== winner)!;
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (await client.query('SELECT target_space_id FROM account_billing_mappings')).rows,
    ).toEqual([{ target_space_id: winner }]);
    expect(
      (await client.query('SELECT financial_space_id FROM space_plans WHERE complimentary_pro'))
        .rows,
    ).toEqual([{ financial_space_id: winner }]);
    expect(
      (
        await client.query(
          "SELECT financial_space_id FROM space_plan_events WHERE action='legacy.complimentary.mapped'",
        )
      ).rows,
    ).toEqual([{ financial_space_id: winner }]);
  });
  await expect(billing.mapLegacy(actor, winner, 'complimentary')).resolves.toBeDefined();
  await expect(billing.mapLegacy(actor, loser, 'complimentary')).rejects.toThrow(
    'billing_conflict',
  );
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM space_plan_events',
        )
      ).rows[0]!.count,
    ).toBe(1);
  });
});

it('rolls back a legacy reservation when no eligible grant exists', async () => {
  await withSuperuser(database.superuserUrl, (client) =>
    client.query('UPDATE account_pro_grants SET enabled=false WHERE user_id=$1', [actor]),
  );
  await expect(
    createSpaceBillingService(runtime.db).mapLegacy(actor, spaces[0]!, 'complimentary'),
  ).rejects.toThrow('billing_conflict');
  await withSuperuser(database.superuserUrl, async (client) => {
    expect((await client.query('SELECT * FROM account_billing_mappings')).rows).toEqual([]);
    expect((await client.query('SELECT * FROM space_plans')).rows).toEqual([]);
    expect((await client.query('SELECT * FROM space_plan_events')).rows).toEqual([]);
  });
});
