import { expect, test } from 'vitest';
import { overviewRanges, rootExpenses } from './overview-period.js';

test('current months compare matching calendar days and completed months compare full months', () => {
  expect(overviewRanges('2026-03', '2026-03-31')).toEqual({
    from: '2026-03-01',
    to: '2026-03-31',
    previous_from: '2026-02-01',
    previous_to: '2026-02-28',
  });
  expect(overviewRanges('2026-09', '2026-10-03')).toEqual({
    from: '2026-09-01',
    to: '2026-09-30',
    previous_from: '2026-08-01',
    previous_to: '2026-08-31',
  });
  expect(overviewRanges('2026-10', '2026-10-03').previous_to).toBe('2026-09-03');
});

test('keeps an aggregate beyond the single-posting limit exact after a refund', () => {
  const subtotal = 2n * (10n ** 78n - 1n);
  expect(
    rootExpenses(
      [
        { id: null, name: '', expense: subtotal.toString() },
        { id: null, name: '', expense: '-1' },
      ],
      [],
      0,
    ),
  ).toEqual([{ id: null, name: '', expense: (subtotal - 1n).toString() }]);
});

test('root aggregation preserves already converted amounts beyond Number precision and refunds', () => {
  const roots = [
    { id: 'parent', parent_id: null, name: 'Parent' },
    { id: 'child', parent_id: 'parent', name: 'Child' },
  ];
  expect(
    rootExpenses(
      [
        { id: 'parent', name: 'Parent', expense: '9007199254740993.01' },
        { id: 'child', name: 'Child', expense: '-0.02' },
        { id: null, name: '', expense: '0.03' },
      ],
      roots,
      2,
    ),
  ).toEqual([
    { id: 'parent', name: 'Parent', expense: '9007199254740992.99' },
    { id: null, name: '', expense: '0.03' },
  ]);
});
