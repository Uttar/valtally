import { expect, it } from 'vitest';
import { planValuationDate, resolveBudgetOverview } from './overview.js';
type Snapshot = Parameters<typeof resolveBudgetOverview>[0];
const asset = (id: string, code: string) => ({
  id,
  code,
  kind: 'fiat' as const,
  decimalPlaces: 2,
  displayPrecision: 2,
  network: null,
  contractAddress: null,
});
const eur = asset('eur', 'EUR'),
  rub = asset('rub', 'RUB');
const allocation = (
  id: string,
  month: string,
  category = 'food',
  limit = '10000',
  assetId = 'eur',
  archived = false,
) => ({
  id,
  month,
  category_id: category,
  direction: 'expense',
  name: category,
  limit_atoms: limit,
  asset_id: assetId,
  archived,
  version: 1,
  valuation_date: `${month}-01`,
  members: [{ id: category, name: category }],
});
function fixture(overrides: Record<string, unknown> = {}): Snapshot {
  return {
    input: {
      assets: [eur, rub],
      target: eur,
      configurations: new Map(
        [eur, rub].map((a) => [
          a.id,
          {
            id: a.id,
            rate_source: 'manual',
            rate_version: 1,
            manual_quote_asset_id: null,
            manual_rate_atoms: null,
            manual_rate_scale: null,
            manual_rate_at: null,
          },
        ]),
      ),
      date: '2026-04-16',
      now: new Date('2026-04-16T00:00:00Z'),
    },
    timezone: 'UTC',
    ledger_version: '1',
    calendarAvailable: false,
    allocations: [allocation('a', '2026-04')],
    flows: [],
    scheduled: [],
    months: ['2026-04'],
    mode: 'month',
    quotes: new Map(),
    ...overrides,
  } as unknown as Snapshot;
}
it('converts actual directly at its dated quote and separates archive-only missing rates', async () => {
  const s = fixture({
    allocations: [
      allocation('a', '2026-04'),
      allocation('archive', '2026-04', 'old', '10000', 'rub', true),
    ],
    flows: [
      { entry_id: 'e', date: '2026-04-10', category_id: 'food', asset_id: 'eur', atoms: '10000' },
      { entry_id: 'r', date: '2026-04-10', category_id: 'food', asset_id: 'rub', atoms: '800000' },
    ],
  });
  s.quotes.set(
    '2026-04-10',
    new Map([
      [
        'rub',
        {
          quote: { rate: '80', inverse: true, source: 'Saved', date: '2026-04-10' },
          cutoff: '2026-04-10T23:59:59Z',
          maxAgeSeconds: 86400,
        },
      ],
    ]),
  );
  const result = await resolveBudgetOverview(s);
  expect(result.complete).toBe(true);
  expect(result.income).toMatchObject({ groups: [], allocations: [], months: [{ plan: null }] });
  expect(result.months[0]!.actual).toBe('200');
  expect(result.months[0]!.daily).toEqual([{ date: '2026-04-10', amount: '200' }]);
  expect(result.allocations.find((a) => a.id === 'archive')).toMatchObject({
    complete: false,
    missing_assets: ['RUB'],
  });
  s.quotes.clear();
  expect((await resolveBudgetOverview(s)).complete).toBe(false);
});
it('rounds one split posting cell after union selection, including refunds and fees exactly once', async () => {
  const s = fixture({
    allocations: [allocation('a', '2026-04'), allocation('b', '2026-04', 'fees')],
    flows: [
      { entry_id: 'split', date: '2026-04-10', category_id: 'food', asset_id: 'rub', atoms: '1' },
      { entry_id: 'split', date: '2026-04-10', category_id: 'fees', asset_id: 'rub', atoms: '1' },
      {
        entry_id: 'refund',
        date: '2026-04-11',
        category_id: 'food',
        asset_id: 'eur',
        atoms: '-100',
      },
    ],
  });
  s.quotes.set(
    '2026-04-10',
    new Map([
      [
        'rub',
        {
          quote: { rate: '2', inverse: true, source: 'Saved', date: '2026-04-10' },
          cutoff: '2026-04-10T23:59:59Z',
          maxAgeSeconds: 86400,
        },
      ],
    ]),
  );
  const result = await resolveBudgetOverview(s);
  expect(result.months[0]!.actual).toBe('-0.99');
  expect(result.groups.map((g) => g.periods[0]!.actual)).toEqual(['-1', '0']);
  expect(result.months[0]!.daily).toEqual([
    { date: '2026-04-10', amount: '0.01' },
    { date: '2026-04-11', amount: '-1' },
  ]);
});
it('keeps independent saved monthly plans, no-plan actual, future null and archived plans separate', async () => {
  const result = await resolveBudgetOverview(
    fixture({
      mode: 'year',
      months: Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`),
      allocations: [
        allocation('jan', '2026-01', 'food', '10000'),
        allocation('mar', '2026-03', 'food', '25000'),
        allocation('may', '2026-05', 'food', '0'),
        allocation('old', '2026-02', 'food', '90000', 'eur', true),
      ],
      flows: [
        {
          entry_id: 'feb',
          date: '2026-02-10',
          category_id: 'food',
          asset_id: 'eur',
          atoms: '3000',
        },
      ],
    }),
  );
  expect(result.months[0]!.plan).toBe('100');
  expect(result.months[1]).toMatchObject({ plan: null, actual: '30', uncovered_actual: '30' });
  expect(result.months[2]!.plan).toBe('250');
  expect(result.months[4]).toMatchObject({ plan: '0', actual: null });
  expect(result.months[11]).toMatchObject({ plan: null, actual: null });
});
it('keeps monthly membership snapshots and deduplicates linked scheduled occurrences in the summary', async () => {
  const s = fixture({
    allocations: [
      allocation('a', '2026-04'),
      {
        ...allocation('b', '2026-09'),
        members: [
          { id: 'food', name: 'food' },
          { id: 'new', name: 'new' },
        ],
      },
    ],
    scheduled: [
      {
        id: 's/2026-04-01',
        date: '2026-04-01',
        category_id: 'food',
        asset_id: 'eur',
        quantity: '10',
        valuation_date: '2026-04-01',
      },
      {
        id: 's/2026-04-01',
        date: '2026-04-01',
        category_id: 'food',
        asset_id: 'eur',
        quantity: '10',
        valuation_date: '2026-04-01',
      },
    ],
  });
  const result = await resolveBudgetOverview(s);
  expect(result.groups[0]!.members).toEqual([{ id: 'food', name: 'food' }]);
  expect(result.months[0]!.payments).toEqual([
    { id: 's/2026-04-01', date: '2026-04-01', amount: '10' },
  ]);
});
it('uses the first saved command date capped at month start in the saved timezone; absence stays unknown', () => {
  expect(planValuationDate('2026-04-01', new Date('2026-03-01T23:30:00Z'), 'Europe/Paris')).toBe(
    '2026-03-02',
  );
  expect(planValuationDate('2026-04-01', new Date('2026-04-20T00:00:00Z'), 'UTC')).toBe(
    '2026-04-01',
  );
  expect(planValuationDate('2026-04-01', undefined, 'UTC')).toBeNull();
});

it('adds the twelve saved annual plans instead of multiplying the selected month', async () => {
  const plans = [2000, 2000, 2000, 2000, 2200, 2200, 2400, 2400, 2100, 2100, 2100, 2500];
  const months = plans.map((_, i) => `2026-${String(i + 1).padStart(2, '0')}`);
  const actuals = ['185000', '205000', '190000', '150000'];
  const result = await resolveBudgetOverview(
    fixture({
      mode: 'year',
      months,
      allocations: plans.map((limit, i) =>
        allocation(`plan-${i}`, months[i]!, 'food', String(limit * 100)),
      ),
      flows: actuals.map((atoms, i) => ({
        entry_id: `entry-${i}`,
        date: months[i] + '-10',
        category_id: 'food',
        asset_id: 'eur',
        atoms,
      })),
    }),
  );
  expect(result.months.reduce((n, m) => n + BigInt(m.plan!), 0n)).toBe(26000n);
  expect(result.months.reduce((n, m) => n + BigInt(m.actual ?? '0'), 0n)).toBe(7300n);
  expect(result.months[1]).toMatchObject({ plan: '2000', actual: '2050' });
});

it('includes split entries across sparse category scopes once, excluding other categories', async () => {
  const members = ['food', 'coffee'].map((id) => ({ id, name: id }));
  const result = await resolveBudgetOverview(
    fixture({
      allocations: [{ ...allocation('a', '2026-04'), members }],
      flows: ['coffee', 'fuel', 'home', 'food', 'train'].map((category_id, index) => ({
        entry_id: 'split',
        date: '2026-04-04',
        category_id,
        asset_id: 'eur',
        atoms: String((index + 1) * 100),
      })),
    }),
  );
  expect(result.allocations[0]!.actual).toBe('5');
  expect(result.months[0]!.daily).toEqual([{ date: '2026-04-04', amount: '5' }]);
});

it('keeps income plans, receipts, schedules and incomplete rates out of spending', async () => {
  const snapshot = fixture({
    allocations: [
      allocation('expense', '2026-04'),
      { ...allocation('income', '2026-04', 'salary', '12345'), direction: 'income' },
      { ...allocation('old', '2026-04', 'bonus', '10000', 'rub', true), direction: 'income' },
    ],
    flows: [
      { entry_id: 'spent', date: '2026-04-04', category_id: 'food', asset_id: 'eur', atoms: '999' },
      {
        entry_id: 'paid',
        date: '2026-04-05',
        category_id: 'salary',
        asset_id: 'eur',
        atoms: '10500',
      },
    ],
    scheduled: [
      {
        id: 'salary/1',
        date: '2026-04-25',
        category_id: 'salary',
        asset_id: 'eur',
        quantity: '20',
        valuation_date: '2026-04-01',
      },
    ],
  });
  const result = await resolveBudgetOverview(snapshot);
  expect(result.months[0]).toMatchObject({
    plan: '100',
    actual: '9.99',
    payments: [],
    budget_count: 1,
  });
  expect(result.income.months[0]).toMatchObject({
    plan: '123.45',
    actual: '105',
    budget_count: 1,
    daily: [{ date: '2026-04-05', amount: '105' }],
    payments: [{ amount: '20' }],
  });
  expect(result.income.groups.map((g) => g.id)).toEqual(['salary']);
  expect(result.income.complete).toBe(true);
  expect(result.income.allocations[1]).toMatchObject({ archived: true, complete: false });
  snapshot.flows.push({
    entry_id: 'fx',
    date: '2026-04-06',
    category_id: 'salary',
    asset_id: 'rub',
    atoms: '1000',
  });
  const partial = await resolveBudgetOverview(snapshot);
  expect(partial).toMatchObject({
    complete: true,
    missing_assets: [],
    income: { complete: false, missing_assets: ['RUB'] },
  });
});

it('distinguishes a missing income plan from a zero target and keeps future receipts unknown', async () => {
  const result = await resolveBudgetOverview(
    fixture({
      mode: 'year',
      months: ['2026-03', '2026-04', '2026-05'],
      allocations: [{ ...allocation('only', '2026-04', 'salary', '0'), direction: 'income' }],
      flows: [
        {
          entry_id: 'paid',
          date: '2026-03-01',
          category_id: 'salary',
          asset_id: 'eur',
          atoms: '4000',
        },
      ],
    }),
  );
  expect(result.groups).toEqual([]);
  expect(result.income.months).toMatchObject([
    { plan: null, actual: '40', uncovered_actual: '40' },
    { plan: '0', actual: '0', uncovered_actual: '0' },
    { plan: null, actual: null, uncovered_actual: null },
  ]);
});
