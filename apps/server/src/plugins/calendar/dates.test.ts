import { describe, it, expect } from 'vitest';
import { validDate, occurrenceDate, occurrenceIndex } from './dates.js';
describe('scheduled calendar dates', () => {
  it('keeps a month-end anchor through February and leap years', () => {
    expect([0, 1, 2, 3].map((i) => occurrenceDate('2026-01-31', 'monthly', i))).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ]);
    expect(occurrenceDate('2024-02-29', 'yearly', 1)).toBe('2025-02-28');
    expect(occurrenceDate('2024-02-29', 'yearly', 4)).toBe('2028-02-29');
    expect(occurrenceIndex('2026-01-31', 'monthly', '2026-03-28')).toBeNull();
    expect(occurrenceIndex('2026-01-31', 'monthly', '2026-03-31')).toBe(2);
  });
  it('uses calendar dates across DST and rejects invalid or out-of-range dates', () => {
    expect(occurrenceDate('2026-03-28', 'daily', 2)).toBe('2026-03-30');
    expect(occurrenceDate('2026-03-22', 'weekly', 2)).toBe('2026-04-05');
    expect(occurrenceDate('2026-03-22', 'once', 1)).toBeNull();
    expect(occurrenceDate('9999-12-31', 'daily', 1)).toBeNull();
    expect(occurrenceDate('0099-12-31', 'yearly', 1)).toBe('0100-12-31');
    for (const date of ['2026-02-29', '2026-04-31', '0000-01-01', '2026-13-01', '2026-00-02'])
      expect(validDate(date)).toBe(false);
  });
});
