import { beforeEach, expect, test, vi } from 'vitest';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import { readAccountGroupPositions } from '../ledger/account-groups.js';
import { readCapitalHistory, capitalSnapshots } from '../ledger/capital-history.js';
import { readPropertyPositions } from '../property/positions.js';
import { readValuation, resolveValuation } from './valuation.js';
import { readAccountGroupSummary, resolveAccountGroupSummary } from './account-groups.js';

vi.mock('../ledger/account-groups.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ledger/account-groups.js')>()),
  readAccountGroupPositions: vi.fn(),
}));
vi.mock('../ledger/capital-history.js', async (original) => ({
  ...(await original<typeof import('../ledger/capital-history.js')>()),
  readCapitalHistory: vi.fn(),
}));
vi.mock('../property/positions.js', () => ({ readPropertyPositions: vi.fn() }));
vi.mock('./valuation.js', () => ({ readValuation: vi.fn(), resolveValuation: vi.fn() }));
vi.mock('../ledger/journal.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ledger/journal.js')>()),
  acquireLedgerReadLock: vi.fn(() => Promise.resolve()),
}));
const trx = {} as Transaction<DatabaseSchema>;
const spaces = { isMember: vi.fn(() => Promise.resolve(true)) } as unknown as Pick<
  SpacesService,
  'isMember' | 'readInContext'
>;
const asset = {
  id: 'eur',
  code: 'EUR',
  kind: 'fiat' as const,
  decimalPlaces: 2,
  displayPrecision: 2,
  network: null,
  contractAddress: null,
};
const usd = { ...asset, id: 'usd', code: 'USD' };
const unknown = { ...asset, id: 'unknown', code: 'XXX' };
const position = (
  account_group: Awaited<ReturnType<typeof readAccountGroupPositions>>[number]['account_group'],
  atoms: string,
  asset_id = 'usd',
) => ({ account_group, atoms, asset_id, account_count: '1', archived_count: '0' });
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readPropertyPositions).mockResolvedValue([]);
  vi.mocked(readValuation).mockResolvedValue({
    assets: [asset, usd, unknown],
    target: asset,
    marketRates: [],
    configurations: new Map(),
    date: '2026-09-21',
    now: new Date('2026-09-21'),
  });
  vi.mocked(resolveValuation).mockResolvedValue({
    asset,
    date: '2026-09-21',
    rates: [
      { asset, quote: { rate: '1', date: '2026-09-21', source: 'Identity', inverse: false } },
      {
        asset: usd,
        quote: { rate: '0.5', date: '2026-09-21', source: 'Synthetic', inverse: false },
      },
      { asset: unknown, quote: null },
    ].map((row) => ({
      ...row,
      pricing_code: row.asset.code,
      configuration: {
        source: 'automatic' as const,
        version: 1,
        quote_asset_id: null,
        rate: null,
        observed_at: null,
      },
    })),
  });
});

test('moving accounts between groups preserves capital even at half-even boundaries', async () => {
  vi.mocked(readAccountGroupPositions).mockResolvedValue([
    position('money', '1'),
    position('money', '1'),
    position('liabilities', '-3'),
  ]);
  const before = await resolveAccountGroupSummary(
    await readAccountGroupSummary(trx, spaces, 'owner', 'space'),
  );
  vi.mocked(readAccountGroupPositions).mockResolvedValue([
    position('money', '1'),
    position('investments', '1'),
    position('liabilities', '-3'),
  ]);
  const after = await resolveAccountGroupSummary(
    await readAccountGroupSummary(trx, spaces, 'owner', 'space'),
  );
  expect(before?.capital).toBe('-0.02');
  expect(after?.capital).toBe(before?.capital);
  expect(after?.groups.find((group) => group.account_group === 'investments')).toMatchObject({
    subtotal: '0',
    account_count: '1',
  });
  expect(vi.mocked(readAccountGroupPositions).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(readValuation).mock.invocationCallOrder[0]!,
  );
});

test('keeps large exact balances, overpayments, archived counts and missing quotes truthful', async () => {
  vi.mocked(readAccountGroupPositions).mockResolvedValue([
    position('money', '900719925474099301', 'eur'),
    { ...position('liabilities', '101', 'eur'), archived_count: '1' },
    position('property', '100', 'unknown'),
    position('receivables', '0', 'unknown'),
  ]);
  const summary = await resolveAccountGroupSummary(
    await readAccountGroupSummary(trx, spaces, 'owner', 'space'),
  );
  expect(summary).toMatchObject({ capital: '9007199254740994.02', valuation_complete: false });
  expect(summary?.groups.find((group) => group.account_group === 'liabilities')).toMatchObject({
    subtotal: '1.01',
    archived_count: '1',
  });
  expect(summary?.groups.find((group) => group.account_group === 'property')).toMatchObject({
    subtotal: '0',
    valuation_complete: false,
    positions: [expect.objectContaining({ quantity: '1', quote: null })],
  });
  expect(summary?.groups.find((group) => group.account_group === 'receivables')).toMatchObject({
    valuation_complete: true,
  });
});

test('counts each recorded object once and keeps legacy accounts and cash separate', async () => {
  vi.mocked(readAccountGroupPositions).mockResolvedValue([
    position('money', '10000', 'eur'),
    position('property', '30000', 'eur'),
  ]);
  vi.mocked(readPropertyPositions).mockResolvedValue([
    { object_id: 'home', category: 'housing', asset_id: 'eur', date: '2026-09-01', atoms: '20000' },
    { object_id: 'home', category: 'housing', asset_id: 'eur', date: '2026-09-12', atoms: '22000' },
    { object_id: 'first', category: 'cars', asset_id: 'usd', date: '2026-09-13', atoms: '1' },
    { object_id: 'second', category: 'cars', asset_id: 'usd', date: '2026-09-13', atoms: '1' },
    { object_id: 'boat', category: 'boats', asset_id: 'unknown', date: '2026-09-16', atoms: '9' },
    { object_id: 'misc', category: 'misc', asset_id: 'unknown', date: '2026-09-16', atoms: '0' },
  ]);
  const summary = await resolveAccountGroupSummary(
    await readAccountGroupSummary(trx, spaces, 'owner', 'space'),
  );
  expect(summary).toMatchObject({
    capital: '620',
    valuation_complete: false,
    property: {
      count: '5',
      subtotal: '220',
      valuation_complete: false,
      missing_assets: ['XXX'],
      categories: [
        { category: 'boats', count: '1', subtotal: '0', valuation_complete: false },
        { category: 'cars', count: '2', subtotal: '0', valuation_complete: true },
        { category: 'housing', count: '1', subtotal: '220', valuation_complete: true },
        { category: 'misc', count: '1', subtotal: '0', valuation_complete: true },
      ],
    },
  });
  expect(summary?.groups.find((row) => row.account_group === 'money')?.subtotal).toBe('100');
  expect(summary?.groups.find((row) => row.account_group === 'property')?.subtotal).toBe('300');
});

test('values a property-only timeline from the first estimate and carries replacements forward', async () => {
  vi.mocked(readAccountGroupPositions).mockResolvedValue([]);
  vi.mocked(readPropertyPositions).mockResolvedValue([
    { object_id: 'home', category: 'housing', asset_id: 'eur', date: '2026-09-17', atoms: '50000' },
    { object_id: 'home', category: 'housing', asset_id: 'eur', date: '2026-09-19', atoms: '55000' },
  ]);
  vi.mocked(readCapitalHistory).mockImplementation((_trx, _space, from, to, first) => {
    if (!first) return Promise.resolve({ from, to, points: [] });
    return Promise.resolve({ from: first, to, points: capitalSnapshots([], first, to) });
  });
  const reportingSpaces = {
    ...spaces,
    readInContext: vi.fn(() => Promise.resolve({ timezone: 'UTC' })),
  } as unknown as typeof spaces;
  const summary = await resolveAccountGroupSummary(
    await readAccountGroupSummary(trx, reportingSpaces, 'owner', 'space', 1),
  );
  expect(readPropertyPositions).toHaveBeenCalledWith(trx, 'space', '2026-08-21', '2026-09-21');
  expect(readCapitalHistory).toHaveBeenCalledWith(
    trx,
    'space',
    '2026-08-21',
    '2026-09-21',
    '2026-09-17',
  );
  expect(summary?.history?.points.map(({ date, value }) => [date, value])).toEqual([
    ['2026-09-17', '500'],
    ['2026-09-18', '500'],
    ['2026-09-19', '550'],
    ['2026-09-20', '550'],
    ['2026-09-21', '550'],
  ]);
  expect(summary?.capital).toBe('550');
});
