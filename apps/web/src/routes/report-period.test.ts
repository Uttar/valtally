import { describe, expect, it } from 'vitest';
import { chartAtoms } from '../plugins/reports/charts.js';
import { reportBuckets, reportPeriodRange } from '../plugins/reports/period.js';

describe('report calendar presets', () => {
  it('crosses years and includes leap days without month overflow', () => {
    expect(reportPeriodRange('lastMonth', '2026-01-31')).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
    expect(reportPeriodRange('lastMonth', '2024-03-31')).toEqual({
      from: '2024-02-01',
      to: '2024-02-29',
    });
    expect(reportPeriodRange('lastYear', '2025-02-28')).toEqual({
      from: '2024-01-01',
      to: '2024-12-31',
    });
  });
  it('includes eleven complete months and the current month through today', () => {
    expect(reportPeriodRange('last12', '2026-09-19')).toEqual({
      from: '2025-10-01',
      to: '2026-09-19',
    });
    expect(reportPeriodRange('all', '2026-09-19')).toEqual({});
  });
});

describe('independent report grouping', () => {
  const days = [
    { date: '2024-12-30', income: '9007199254740993.01', expense: '0.01' },
    { date: '2025-01-01', income: '0.02', expense: '0.03' },
    { date: '2025-01-06', income: '0', expense: '0.01' },
  ];
  it('uses Monday weeks across years and inclusive calendar boundaries', () => {
    const rows = reportBuckets(days, 'week', 2);
    expect(rows).toEqual([
      {
        key: '2024-12-30',
        from: '2024-12-30',
        to: '2025-01-05',
        income: '9007199254740993.03',
        expense: '0.04',
      },
      { key: '2025-01-06', from: '2025-01-06', to: '2025-01-12', income: '0', expense: '0.01' },
    ]);
    expect(
      reportBuckets([{ date: '2024-02-29', income: '1', expense: '0' }], 'month', 2)[0]?.to,
    ).toBe('2024-02-29');
  });
  it('preserves exact totals at every grouping step', () => {
    for (const interval of ['day', 'week', 'month', 'quarter', 'year'] as const) {
      const rows = reportBuckets(days, interval, 2);
      expect(rows.reduce((sum, row) => sum + chartAtoms(row.income, 2), 0n)).toBe(
        900719925474099303n,
      );
      expect(rows.reduce((sum, row) => sum + chartAtoms(row.expense, 2), 0n)).toBe(5n);
    }
  });
});
