import { expect, it } from 'vitest';
import { capitalSnapshots } from './capital-history.js';
import { capitalRange } from '../reporting/capital-history.js';
it('accumulates openings, signed debt, transfers and corrections per account, with exact endpoints', () => {
  const row = (account_id: string, date: string, atoms: string) => ({
    account_id,
    asset_id: 'eur',
    date,
    atoms,
  });
  const points = capitalSnapshots(
    [
      row('cash', '2026-01-01', '100000'),
      row('debt', '2026-01-01', '-20000'),
      row('cash', '2026-01-02', '-30000'),
      row('investment', '2026-01-02', '30000'),
      row('cash', '2026-01-03', '-1000'),
      row('debt', '2026-01-03', '500'),
    ],
    '2026-01-01',
    '2026-01-03',
  );
  expect(points.map((p) => p.positions.reduce((n, p) => n + p.atoms, 0n))).toEqual([
    80000n,
    80000n,
    79500n,
  ]);
  expect(points[0]!.positions.find((p) => p.atoms === 100000n)).toBeDefined();
});
it('clamps calendar months across leap years without losing the visible endpoint', () => {
  expect(capitalRange('2024-03-31', 1)).toBe('2024-02-29');
  expect(capitalRange('2026-03-31', 1)).toBe('2026-02-28');
  const points = capitalSnapshots([], '2025-10-03', '2026-10-03');
  expect(points).toHaveLength(54);
  expect(points.at(-1)!.date).toBe('2026-10-03');
});
