import { expect, it, vi } from 'vitest';
import { resolveAnalysis } from './analysis.js';
import { resolveValuation } from '../../reporting/valuation.js';

vi.mock('../../reporting/valuation.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../reporting/valuation.js')>()),
  readValuation: vi.fn(),
  resolveValuation: vi.fn(),
}));

const target = {
  id: 'eur',
  code: 'EUR',
  kind: 'fiat' as const,
  decimalPlaces: 2,
  displayPrecision: 2,
  network: null,
  contractAddress: null,
};
const source = { ...target, id: 'usd', code: 'USD' };
const snapshot = (query = {}) => ({
  query,
  valuationInput: {
    assets: [source],
    target,
    marketRates: [],
    configurations: new Map(),
    date: '2026-10-03',
    now: new Date('2026-10-03T00:00:00Z'),
  },
  data: {
    ledgerVersion: '1',
    rows: [
      {
        date: '2024-12-30',
        month: '2024-12',
        id: 'food',
        name: 'Food',
        asset_id: 'usd',
        entry_kind: 'expense' as const,
        atoms: '-1',
      },
      {
        date: '2024-12-31',
        month: '2024-12',
        id: 'food',
        name: 'Food',
        asset_id: 'usd',
        entry_kind: 'expense' as const,
        atoms: '-1',
      },
      {
        date: '2025-01-01',
        month: '2025-01',
        id: 'food',
        name: 'Food',
        asset_id: 'usd',
        entry_kind: 'expense' as const,
        atoms: '-3',
      },
    ],
  },
});

it('allocates daily rounding while retaining each monthly cell and all totals', async () => {
  vi.mocked(resolveValuation).mockResolvedValue({
    asset: target,
    date: '2026-10-03',
    rates: [
      {
        asset: source,
        pricing_code: 'USD',
        configuration: {
          source: 'automatic',
          version: 1,
          quote_asset_id: null,
          rate: null,
          observed_at: null,
        },
        quote: { rate: '0.5', inverse: false, date: '2026-10-03', source: 'Frankfurter' },
      },
    ],
  });
  const report = await resolveAnalysis(snapshot());
  expect(report?.days).toEqual([
    { date: '2024-12-30', income: '0', expense: '0' },
    { date: '2024-12-31', income: '0', expense: '0.01' },
    { date: '2025-01-01', income: '0', expense: '0.02' },
  ]);
  expect(report?.months).toEqual([
    { month: '2024-12', income: '0', expense: '0.01' },
    { month: '2025-01', income: '0', expense: '0.02' },
  ]);
  expect(report?.categories[0]?.expense).toBe('0.03');
  expect(report?.totals).toEqual({ income: '0', expense: '0.03', net: '-0.03' });
  const original = await resolveAnalysis(snapshot({ asset_id: 'usd' }));
  expect(original?.days.map((row) => row.expense)).toEqual(['0.01', '0.01', '0.03']);
  expect(original?.totals.expense).toBe('0.05');
});
