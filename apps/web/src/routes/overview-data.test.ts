import { expect, test } from 'vitest';
import {
  nextSixDays,
  rollingStart,
  share,
  upcomingPayments,
  expenseRows,
} from './overview-data.js';
import { operationTitle } from './operation-title.js';

test('uses human transaction identity before imported comments and distinguishes transfer accounts', () => {
  const purchase = {
    kind: 'expense',
    merchant: 'Synthetic shop',
    comment: 'statement synthetic; row 2',
    category: { name: 'Food' },
    legs: [{ account_name: 'Everyday' }],
  };
  expect(operationTitle(purchase, 'Expense')).toBe('Synthetic shop');
  expect(operationTitle({ ...purchase, merchant: null }, 'Expense')).toBe('Food');
  expect(
    operationTitle(
      { ...purchase, merchant: null, category: null, comment: 'Manual description' },
      'Expense',
    ),
  ).toBe('Manual description');
  expect(
    operationTitle(
      {
        ...purchase,
        kind: 'transfer',
        legs: [{ account_name: 'Everyday' }, { account_name: 'Savings' }],
      },
      'Transfer',
    ),
  ).toBe('Everyday → Savings');
  expect(operationTitle({ kind: 'income', legs: [] }, 'Income')).toBe('Income');
});
import type {
  GetOverviewPeriod200,
  ListSchedules200SchedulesItem,
} from '../api/generated/valtally.js';

test('capital ranges are rolling calendar months and seven days crosses month/year ends', () => {
  expect(rollingStart('2026-03-31', 1)).toBe('2026-02-28');
  expect(rollingStart('2024-08-31', 6)).toBe('2024-02-29');
  expect(rollingStart('2026-10-03', 6)).toBe('2026-04-03');
  expect(nextSixDays('2026-12-29')).toBe('2027-01-04');
  expect(share(-1n, 100n)).toBeUndefined();
  expect(share(0n, 0n)).toBeUndefined();
});
test('upcoming totals cover more than five events while excluding income, posted, skipped and overdue', () => {
  const schedule = (id: string, date: string, patch = {}): ListSchedules200SchedulesItem =>
    ({
      id,
      archived: false,
      next_date: date,
      transaction: {
        direction: 'expense',
        amount: { asset_id: 'eur', quantity: '9007199254740993.01' },
      },
      decimal_places: 2,
      occurrences: [{ effective_date: date, status: 'planned', journal_entry_id: null }],
      ...patch,
    }) as ListSchedules200SchedulesItem;
  const result = upcomingPayments(
    [
      ...Array.from({ length: 6 }, (_, i) => schedule(String(i), '2026-10-03')),
      schedule('overdue', '2026-10-02'),
      schedule('done', '2026-10-04', {
        occurrences: [{ effective_date: '2026-10-04', status: 'posted' }],
      }),
      schedule('canceled', '2026-10-04', { archived: true }),
    ],
    '2026-10-03',
  );
  expect(result.payments).toHaveLength(6);
  expect(result.overdue).toHaveLength(1);
  expect(result.totals[0]?.atoms).toBe(5404319552844595806n);
});
test('five categories plus other and unassigned reconcile exactly, including refunds', () => {
  const report = {
    asset: { decimal_places: 2 },
    categories: [
      ...Array.from({ length: 7 }, (_, i) => ({
        id: String(i),
        name: String(i),
        expense: String(7 - i),
      })),
      { id: 'refund', name: 'Refund', expense: '-0.01' },
      { id: null, name: '', expense: '0.02' },
    ],
  } as GetOverviewPeriod200;
  const result = expenseRows(report);
  expect(result.rows).toHaveLength(7);
  expect(result.rows[5]?.expense).toBe('2.99');
  expect(result.rows[6]?.id).toBeNull();
});

test('seven day selection includes the last day across years, rejects later dates and planned income', () => {
  const base = {
    id: 'one',
    archived: false,
    next_date: '2026-12-29',
    transaction: { direction: 'expense', amount: { asset_id: 'eur', quantity: '0.01' } },
    decimal_places: 2,
    occurrences: [
      { effective_date: '2027-01-04', status: 'planned', journal_entry_id: null },
      { effective_date: '2027-01-05', status: 'planned', journal_entry_id: null },
      { effective_date: '2026-12-30', status: 'skipped', journal_entry_id: null },
    ],
  } as ListSchedules200SchedulesItem;
  const income = {
    ...base,
    id: 'income',
    transaction: { ...base.transaction, direction: 'income' as const },
  };
  expect(
    upcomingPayments([base, income], '2026-12-29').payments.map((row) => row.effective_date),
  ).toEqual(['2027-01-04']);
});
