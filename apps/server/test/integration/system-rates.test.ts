import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startMarketRefreshWorker } from '../../src/assets/market-worker.js';
import type { CryptoMarketDataProvider } from '../../src/ingestion/crypto/model.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import {
  createMarketStore,
  enrollMarketAssets,
  readMarketObservations,
} from '../../src/assets/market-repository.js';
import type { MarketObservation } from '../../src/assets/market-model.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

let database: TestDatabase, runtime: Database;
const eur = { code: 'EUR', kind: 'fiat' as const, network: null, contractAddress: null };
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
  runtime = createRuntimeDatabase(database.runtimeUrl, { error() {} });
});
afterEach(async () => {
  await runtime?.close();
  await database?.drop();
});

it('shared-market-worker-claims', async () => {
  const now = new Date();
  await enrollMarketAssets(runtime.db, [{ ...eur, code: 'BTC', kind: 'crypto' }], now);
  const currentPrices = vi.fn<CryptoMarketDataProvider['currentPrices']>().mockResolvedValue([
    {
      asset_id: 'native:bitcoin',
      quote_currency: 'USD',
      price: '100',
      observed_at: now.toISOString(),
      provider: 'coingecko',
      market_cap: null,
      volume_24h: null,
    },
  ]);
  const crypto: CryptoMarketDataProvider = {
    id: 'synthetic',
    currentPrices,
    resolveAssets: (assets) => Promise.resolve(assets),
    historicalPrices: () => Promise.resolve([]),
  };
  let complete!: () => void;
  const done = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const results: ({ completed: number; failed: number } | null)[] = [];
  const report = (result: { completed: number; failed: number } | null) => {
    results.push(result);
    if (
      result === null ||
      results.reduce((sum, row) => sum + (row ? row.completed + row.failed : 0), 0) >= 2
    )
      complete();
  };
  const first = startMarketRefreshWorker(
    createMarketStore(runtime.db),
    crypto,
    () => Promise.resolve(true),
    report,
  );
  const second = startMarketRefreshWorker(
    createMarketStore(runtime.db),
    crypto,
    () => Promise.resolve(true),
    report,
  );
  try {
    await done;
    await Promise.all([first(), second()]);
    expect(results.every((row) => row !== null && row.failed === 0)).toBe(true);
    expect(results.reduce((sum, row) => sum + row!.completed, 0)).toBe(2);
    expect(currentPrices).toHaveBeenCalledTimes(1);
    expect(
      (
        await readMarketObservations(
          runtime.db,
          ['native:bitcoin'],
          'current',
          new Date(0),
          new Date(),
        )
      )[0]?.rate,
    ).toBe('100');
  } finally {
    await Promise.all([first(), second()]);
  }
});

it('shares enrollment, splits concurrent claims and fences a superseded lease', async () => {
  const now = new Date();
  await Promise.all([
    enrollMarketAssets(runtime.db, [eur], now),
    enrollMarketAssets(runtime.db, [eur], now),
  ]);
  const a = createMarketStore(runtime.db),
    b = createMarketStore(runtime.db);
  const [first, second] = await Promise.all([a.claim(now, 1), b.claim(now, 1)]);
  expect(first).toHaveLength(1);
  expect(second).toHaveLength(1);
  expect(first[0]!.series).not.toBe(second[0]!.series);
  expect(await a.claim(now, 2)).toEqual([]);
  const old = first[0]!;
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE market_refresh_jobs SET lease_until=now()-interval '1 second' WHERE instrument_id=$1 AND series=$2",
      [old.instrument.id, old.series],
    ),
  );
  const renewed = (await b.claim(new Date(), 1))[0]!;
  expect(renewed.token).not.toBe(old.token);
  expect(await a.finish(old, [], old.cursor, now, false, new Date())).toBe(false);
  expect(
    await b.finish(
      renewed,
      [],
      renewed.cursor,
      new Date(now.getTime() + 86400000),
      false,
      new Date(),
    ),
  ).toBe(true);
});

it('commits cursor and immutable observations together, preserving originals on retries', async () => {
  const now = new Date();
  await enrollMarketAssets(runtime.db, [eur], now);
  const store = createMarketStore(runtime.db);
  const job = (await store.claim(now, 1))[0]!;
  const row: MarketObservation = {
    instrumentId: job.instrument.id,
    series: job.series,
    day: now.toISOString().slice(0, 10),
    observedAt: now,
    fetchedAt: now,
    rate: '1.234567890123456789',
    inverse: false,
    source: 'Google Finance',
  };
  await expect(
    store.finish(job, [row, { ...row, rate: '-1' }], row.day, now, false, now),
  ).rejects.toThrow();
  expect(
    await readMarketObservations(runtime.db, [job.instrument.id], job.series, new Date(0), now),
  ).toEqual([]);
  expect(await store.finish(job, [row], row.day, now, false, now)).toBe(true);
  const retry = (await store.claim(now, 1))[0]!;
  expect(await store.finish(retry, [{ ...row, rate: '999' }], row.day, now, false, now)).toBe(true);
  expect(
    (await readMarketObservations(runtime.db, [job.instrument.id], job.series, new Date(0), now))[0]
      ?.rate,
  ).toBe(row.rate);
  await expect(
    runtime.db.updateTable('market_observations').set({ rate_atoms: '999' }).execute(),
  ).rejects.toMatchObject({ code: '42501' });
  await expect(runtime.db.deleteFrom('market_observations').execute()).rejects.toMatchObject({
    code: '42501',
  });
});
