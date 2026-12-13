import { expect, it } from 'vitest';
import { budgetNet, budgetTotals } from './totals.js';

it('subtracts expense limits and actuals independently with exact signed differences', () => {
  const income = budgetTotals(
    [
      { plan: '9007199254740993.99', actual: '3.2' },
      { plan: '200', actual: null },
    ],
    2,
  );
  const spending = budgetTotals(
    [
      { plan: '9007199254740994', actual: '3.21' },
      { plan: '100', actual: null },
    ],
    2,
  );
  expect(budgetNet(income, spending)).toEqual({ plan: 9999n, actual: -1n });
});
it('keeps future actuals and missing plans distinct from zero', () => {
  const pending = budgetTotals([{ plan: '0', actual: null }], 2);
  expect(budgetNet(pending, pending)).toEqual({ plan: 0n, actual: null });
  const uncovered = budgetTotals([{ plan: null, actual: '1' }], 2);
  expect(budgetNet(uncovered, { plan: 10n, actual: 0n })).toEqual({ plan: null, actual: 100n });
});
