import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createBillingService } from '../../src/access/billing.js';
import type { BillingProvider, BillingSnapshot } from '../../billing-provider.js';
import { vi } from 'vitest';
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

function provider() {
  let current: BillingSnapshot = {
    subscriptionId: null,
    status: 'none',
    paidUntil: null,
    cancelAtPeriodEnd: false,
  };
  return {
    current(value: BillingSnapshot) {
      current = value;
    },
    adapter: {
      apiVersion: 1,
      price: { id: 'price_synthetic', amount: '50', currency: 'EUR', interval: 'year' },
      createCustomer: vi.fn(async (actor: string) => Promise.resolve(`cus_${actor}`)),
      checkout: vi.fn<BillingProvider['checkout']>(() =>
        Promise.resolve({
          id: 'cs_test_synthetic',
          url: 'https://checkout.stripe.com/c/pay/synthetic',
        }),
      ),
      checkoutState: vi.fn(async () =>
        Promise.resolve({
          status: 'open' as const,
          url: 'https://checkout.stripe.com/c/pay/synthetic',
        }),
      ),
      portal: vi.fn(async () => Promise.resolve('https://billing.stripe.com/synthetic')),
      read: vi.fn(async () => Promise.resolve(current)),
      event: vi.fn(async () =>
        Promise.resolve({
          id: 'evt_synthetic',
          actorId: alice,
          customerId: `cus_${alice}`,
        }),
      ),
    } satisfies BillingProvider,
  };
}
it('serializes account checkouts, reuses an uncertain intent and refuses unknown old attempts', async () => {
  const fake = provider();
  const billing = createBillingService(runtime.db, fake.adapter);
  fake.adapter.checkout.mockRejectedValueOnce(new Error('synthetic transport timeout'));
  await expect(billing.checkout(alice, 'fr')).rejects.toThrow();
  const firstAttempt = fake.adapter.checkout.mock.calls[0];
  expect(firstAttempt?.[2]).toBe('fr');
  const results = await Promise.all([billing.checkout(alice, 'ru'), billing.checkout(alice, 'en')]);
  expect(results[0]).toBe(results[1]);
  expect(fake.adapter.createCustomer).toHaveBeenCalledTimes(1);
  expect(fake.adapter.checkout.mock.calls[1]).toEqual(firstAttempt);
  expect(fake.adapter.checkout).toHaveBeenCalledTimes(2);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE account_billing SET checkout_id=NULL, checkout_started_at=now()-interval '24 hours' WHERE user_id=$1",
      [alice],
    ),
  );
  await expect(billing.checkout(alice)).rejects.toThrow('billing_reconciliation_required');
  expect(fake.adapter.checkout).toHaveBeenCalledTimes(2);
});
it('binds customers to actors, deduplicates events and updates paid state atomically under RLS', async () => {
  const fake = provider();
  const billing = createBillingService(runtime.db, fake.adapter);
  await billing.checkout(alice);
  fake.current({
    subscriptionId: 'sub_synthetic',
    status: 'active',
    paidUntil: new Date(Date.now() + 60000).toISOString(),
    cancelAtPeriodEnd: true,
  });
  await billing.webhook(Buffer.from('{}'), 'synthetic');
  await billing.webhook(Buffer.from('{}'), 'synthetic');
  expect(await billing.isPro(alice)).toBe(true);
  expect(await billing.isPro(bob)).toBe(false);
  const rows = await withTenantContext(runtime.db, { actorId: alice }, (trx) =>
    trx
      .selectFrom('account_billing_events')
      .selectAll()
      .where('event_id', '=', 'evt_synthetic')
      .execute(),
  );
  expect(rows).toHaveLength(1);
  expect(await runtime.db.selectFrom('account_billing').selectAll().execute()).toEqual([]);
  expect(
    await withTenantContext(runtime.db, { actorId: bob }, (trx) =>
      trx.selectFrom('account_billing').selectAll().execute(),
    ),
  ).toEqual([]);
  fake.adapter.event.mockResolvedValue({
    id: 'evt_foreign',
    actorId: alice,
    customerId: 'cus_foreign',
  });
  await expect(billing.webhook(Buffer.from('{}'), 'synthetic')).rejects.toThrow(
    'billing_customer_mismatch',
  );
  fake.current({
    subscriptionId: 'sub_synthetic',
    status: 'canceled',
    paidUntil: null,
    cancelAtPeriodEnd: false,
  });
  fake.adapter.event.mockResolvedValue({
    id: 'evt_older',
    actorId: alice,
    customerId: `cus_${alice}`,
  });
  await billing.webhook(Buffer.from('{}'), 'synthetic');
  expect(await billing.isPro(alice)).toBe(false);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "CREATE FUNCTION reject_billing_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$; CREATE TRIGGER reject_billing_event BEFORE INSERT ON account_billing_events FOR EACH ROW EXECUTE FUNCTION reject_billing_event()",
    ),
  );
  fake.current({
    subscriptionId: 'sub_synthetic',
    status: 'active',
    paidUntil: new Date(Date.now() + 60000).toISOString(),
    cancelAtPeriodEnd: false,
  });
  await expect(billing.refresh(alice)).rejects.toThrow();
  expect(await billing.isPro(alice)).toBe(false);
});
