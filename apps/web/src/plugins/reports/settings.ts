import type { ReportInterval } from './period.js';

export interface ReportSettings {
  mode: 'expense' | 'income' | 'cashflow';
  chart: 'breakdown' | 'trend' | 'tags';
  presentation: 'chart' | 'table' | 'matrix';
  interval: ReportInterval;
  sort: 'largest' | 'smallest' | 'name';
  search: string;
  comparison: 'off' | 'previous' | 'year' | 'custom';
  elapsed: boolean;
  show_all_categories?: boolean;
  compare_from?: string;
  compare_to?: string;
}

export const defaultReportSettings: ReportSettings = {
  mode: 'expense',
  chart: 'breakdown',
  presentation: 'chart',
  interval: 'month',
  sort: 'largest',
  search: '',
  comparison: 'off',
  elapsed: true,
  show_all_categories: false,
};

/** Stable comparison of saved definitions; relative periods ignore resolved dates. */
export function reportDefinitionKey(
  period: string,
  assetId: string,
  filters: object,
  settings: ReportSettings,
) {
  const normalized = Object.entries(filters as Record<string, unknown>)
    .filter(
      ([key, value]) =>
        value !== undefined && (period === 'custom' || !['from', 'to'].includes(key)),
    )
    .map(([key, value]) => [
      key,
      key.endsWith('_ids') && typeof value === 'string'
        ? [...new Set(value.toLowerCase().split(','))].sort().join(',')
        : value,
    ])
    .sort(([a], [b]) => String(a).localeCompare(String(b)));
  return JSON.stringify([
    period,
    assetId,
    normalized,
    Object.entries({ ...defaultReportSettings, ...settings }).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
  ]);
}
