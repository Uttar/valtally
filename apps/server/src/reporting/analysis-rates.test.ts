import { beforeEach, expect, test, vi } from 'vitest';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import { readValuation, resolveValuation } from './valuation.js';
import { currentMarketSnapshot } from '../assets/market-repository.js';
import { listAssets } from '../assets/presentation.js';
import { readRateConfigurations } from '../assets/rates.js';

vi.mock('../assets/presentation.js', () => ({ listAssets: vi.fn() }));
vi.mock('../assets/market-repository.js', () => ({ currentMarketSnapshot: vi.fn() }));
vi.mock('../assets/rates.js', async (original) => ({
  ...(await original<typeof import('../assets/rates.js')>()),
  readRateConfigurations: vi.fn(),
}));
const eur = {
  id: 'eur',
  code: 'EUR',
  kind: 'fiat' as const,
  decimalPlaces: 2,
  displayPrecision: 2,
  network: null,
  contractAddress: null,
};
const usd = { ...eur, id: 'usd', code: 'USD' };
const gbp = { ...eur, id: 'gbp', code: 'GBP' };
const trx = {} as Transaction<DatabaseSchema>;
const spaces = {
  isMember: vi.fn(() => Promise.resolve(true)),
  readInContext: vi.fn(() => Promise.resolve({ timezone: 'UTC', baseAsset: eur })),
} as unknown as Pick<SpacesService, 'isMember' | 'readInContext'>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(currentMarketSnapshot).mockResolvedValue([]);
  vi.mocked(listAssets).mockResolvedValue({ assets: [eur, usd, gbp], next_cursor: null });
  vi.mocked(readRateConfigurations).mockResolvedValue(
    [eur, usd, gbp].map((asset) => ({
      id: asset.id,
      rate_source: asset.id === 'gbp' ? ('google' as const) : ('automatic' as const),
      rate_version: 1,
      manual_quote_asset_id: null,
      manual_rate_atoms: null,
      manual_rate_scale: null,
      manual_rate_at: null,
    })),
  );
});

test('legacy provider settings share the same stored system quote', async () => {
  const now = new Date();
  vi.mocked(currentMarketSnapshot).mockResolvedValue(
    ['EUR', 'GBP'].map((code) => ({
      instrumentId: `fiat:${code}`,
      series: 'current',
      day: now.toISOString().slice(0, 10),
      rate: code === 'EUR' ? '2' : '3',
      inverse: false,
      observedAt: now,
      fetchedAt: now,
      source: 'Google Finance',
    })),
  );
  const result = await resolveValuation(await readValuation(trx, spaces, 'owner', 'space'));
  expect(result?.rates.find((row) => row.asset.id === 'usd')?.quote).toMatchObject({ rate: '0.5' });
  expect(result?.rates.find((row) => row.asset.id === 'gbp')?.quote).toMatchObject({ rate: '1.5' });
});
test('missing stored rates stay missing without provider calls', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected_network'));
  try {
    const snapshot = await readValuation(trx, spaces, 'owner', 'space');
    const result = await resolveValuation(snapshot);
    expect(result?.rates.find((row) => row.asset.id === 'usd')?.quote).toBeNull();
    await resolveValuation(snapshot, true);
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    fetcher.mockRestore();
  }
});
