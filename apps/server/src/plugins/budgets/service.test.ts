import { expect, it } from 'vitest';
import { budgetProgress, monthRange } from './service.js';
it('uses exact budget thresholds, signed refunds and incomplete valuation', () => {
  const limit = 900719925474099300n;
  expect(budgetProgress(limit, (limit * 80n) / 100n - 1n, true).status).toBe('on_track');
  expect(budgetProgress(limit, (limit * 80n) / 100n, true).status).toBe('warning');
  expect(budgetProgress(limit, limit + 1n, true)).toMatchObject({ remaining: -1n, status: 'over' });
  expect(budgetProgress(100n, -25n, true)).toEqual({
    remaining: 125n,
    status: 'on_track',
    percent: '-25',
  });
  expect(budgetProgress(0n, 0n, true)).toMatchObject({ remaining: 0n, percent: null });
  expect(budgetProgress(0n, 1n, true).status).toBe('over');
  expect(budgetProgress(100n, 100n, true).status).not.toBe('over');
  expect(budgetProgress(100n, 0n, false)).toEqual({
    remaining: null,
    status: 'incomplete',
    percent: null,
  });
});
it('uses half-open month boundaries including leap years without accepting overflow', () => {
  expect(monthRange('2024-02')).toEqual({ start: '2024-02-01', end: '2024-03-01' });
  expect(monthRange('2026-12')).toEqual({ start: '2026-12-01', end: '2027-01-01' });
  for (const month of ['0000-01', '2026-13', '2026-1', '9999-12'])
    expect(() => monthRange(month)).toThrow();
});

it('treats income as a target, never as an expense warning or overrun', () => {
  expect(budgetProgress(100n, 99n, true, 'income')).toEqual({
    remaining: 1n,
    percent: '99',
    status: 'pending',
  });
  expect(budgetProgress(100n, 100n, true, 'income').status).toBe('met');
  expect(budgetProgress(100n, 101n, true, 'income')).toEqual({
    remaining: -1n,
    percent: '101',
    status: 'met',
  });
  expect(budgetProgress(0n, 1n, true, 'income')).toEqual({
    remaining: -1n,
    percent: null,
    status: 'met',
  });
  expect(budgetProgress(100n, 101n, false, 'income')).toEqual({
    remaining: null,
    percent: null,
    status: 'incomplete',
  });
});
