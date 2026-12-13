import { afterEach, expect, it, vi } from 'vitest';
import { startMarketRefreshWorker } from './market-worker.js';
import { marketLoader, refreshMarketBatch } from './market-refresh.js';
import { dayAfter, historyStart } from './market-model.js';
import { convertAtoms, parseFiatRates } from './valuation.js';
import type { MarketJob, MarketStore } from './market-repository.js';
import type { CryptoMarketDataProvider } from '../ingestion/crypto/model.js';

const now = new Date('2026-10-07T12:00:00Z');
const job: MarketJob = {
  instrument: {
    id: 'native:bitcoin',
    kind: 'crypto',
    code: 'BTC',
    chain: 'bitcoin',
    contract: null,
    coinId: 'bitcoin',
  },
  series: 'current',
  cursor: '2026-10-07',
  token: 'synthetic',
};
function fixture() {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const claim = vi.fn<MarketStore['claim']>().mockResolvedValue([]);
  const finish = vi.fn<MarketStore['finish']>().mockResolvedValue(true);
  const currentPrices = vi.fn<CryptoMarketDataProvider['currentPrices']>().mockResolvedValue([
    {
      asset_id: 'native:bitcoin',
      price: '100',
      quote_currency: 'USD',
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
  const report = vi.fn();
  return { claim, finish, currentPrices, crypto, report };
}
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('loads only the requested historical range with inverse quotes through the live market loader', async () => {
  const historical: MarketJob = {
    ...job,
    series: 'historical',
    cursor: '2025-04-15',
    instrument: {
      id: 'fiat:EUR',
      kind: 'fiat',
      code: 'EUR',
      chain: null,
      contract: null,
      coinId: null,
    },
  };
  const fetcher = vi.fn(() =>
    Promise.resolve(
      new Response(
        'date,base,quote,rate\r\n2025-04-07,USD,EUR,0.8\r\n2025-04-15,USD,EUR,0.8\r\n2025-04-16,USD,EUR,0.8\r\n',
      ),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  const { crypto } = fixture();
  const load = marketLoader([historical], crypto, () => now);
  const { observations } = await load(historical, '2025-04-08', '2025-04-15');
  expect(fetcher).toHaveBeenCalledWith(
    'https://api.frankfurter.dev/v2/rates.csv?base=USD&quotes=EUR&from=2025-04-08&to=2025-04-15',
    expect.anything(),
  );
  expect(observations).toHaveLength(1);
  expect(observations[0]).toMatchObject({
    day: '2025-04-15',
    series: 'historical',
    rate: '0.8',
    inverse: true,
  });
  expect(convertAtoms(8000n, 2, 2, observations[0]!.rate, observations[0]!.inverse)).toBe(10000n);
});

it.each(['crypto', 'fiat'] as const)(
  'resumes a stale %s backfill at the current retention floor',
  async (kind) => {
    const historical: MarketJob = {
      ...job,
      instrument: { ...job.instrument, kind },
      series: 'historical',
      cursor: '2018-01-01',
    };
    const store = fixture();
    const load = vi.fn().mockResolvedValue({ observations: [] });
    const floor = historyStart(kind, now);
    expect(await refreshMarketBatch(store, [historical], load, () => now)).toEqual({
      completed: 1,
      failed: 0,
    });
    expect(load).toHaveBeenCalledWith(historical, floor, dayAfter(floor, 29));
    expect(store.finish.mock.calls[0]?.[2]).toBe(dayAfter(floor, 30));
  },
);

it('rejects impossible provider dates before storing or displaying fiat quotes', () => {
  expect(
    parseFiatRates('date,base,quote,rate\n2026-02-30,USD,EUR,0.8\n', 'USD', '2026-03-03'),
  ).toEqual([]);
});

it('starts collection immediately and only fetches claimed work on later ticks', async () => {
  const f = fixture();
  f.claim.mockResolvedValueOnce([job]);
  const stop = startMarketRefreshWorker(f, f.crypto, () => Promise.resolve(true), f.report);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(f.claim).toHaveBeenCalledWith(now, 16);
    expect(f.currentPrices).toHaveBeenCalledTimes(1);
    expect(f.finish.mock.calls[0]?.[1][0]).toMatchObject({
      instrumentId: 'native:bitcoin',
      rate: '100',
    });
    expect(f.report).toHaveBeenCalledWith({ completed: 1, failed: 0 });
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.claim).toHaveBeenCalledTimes(2);
    expect(f.currentPrices).toHaveBeenCalledTimes(1);
  } finally {
    await stop();
  }
});

it('waits for current schema and recovers from a failed database poll without logging the error', async () => {
  const f = fixture();
  const isCurrent = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  f.claim.mockRejectedValueOnce(new Error('synthetic-private-detail')).mockResolvedValueOnce([job]);
  const stop = startMarketRefreshWorker(f, f.crypto, isCurrent, f.report);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(f.claim).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.report).toHaveBeenCalledWith(null);
    expect(JSON.stringify(f.report.mock.calls)).not.toContain('synthetic-private-detail');
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.currentPrices).toHaveBeenCalledTimes(1);
  } finally {
    await stop();
  }
});

it('never overlaps ticks and drains a pending claim before shutdown', async () => {
  const f = fixture();
  let release!: (jobs: MarketJob[]) => void;
  f.claim.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const stop = startMarketRefreshWorker(f, f.crypto, () => Promise.resolve(true), f.report);
  await vi.advanceTimersByTimeAsync(120000);
  expect(f.claim).toHaveBeenCalledTimes(1);
  const stopped = stop();
  release([job]);
  await stopped;
  await vi.advanceTimersByTimeAsync(120000);
  expect(f.claim).toHaveBeenCalledTimes(1);
  expect(f.currentPrices).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
