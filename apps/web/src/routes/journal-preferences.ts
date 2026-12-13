import { periodRange, type Period } from './journal-period.js';
import { readJournalUrl } from './journal-url.js';
import type { JournalSelection } from './journal-selection.js';

export const journalColumns = [
  'category',
  'type',
  'merchant',
  'participant',
  'comment',
  'tags',
  'accounts',
  'amount',
] as const;
export type JournalColumn = (typeof journalColumns)[number];
export const journalColumnOrder = ['date', ...journalColumns] as const;
export type JournalTableColumn = (typeof journalColumnOrder)[number];
export const journalPageSizes = [25, 50, 100, 200] as const;
export interface JournalPreferences {
  columns: JournalColumn[];
  columnOrder?: JournalTableColumn[];
  pageSize: number;
  period: Period;
  from?: string | undefined;
  to?: string | undefined;
}
export function defaultJournalPreferences(): JournalPreferences {
  return {
    columns: ['category', 'merchant', 'accounts', 'amount'],
    pageSize: 50,
    period: 'month',
  };
}
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const journalPreferencePattern = new RegExp(
  `^valtally\\.journal-display\\.${uuid}\\.${uuid}$`,
);
export function journalPreferenceKey(
  actorId: string | undefined,
  spaceId: string,
): string | undefined {
  const key = `valtally.journal-display.${actorId}.${spaceId}`;
  return journalPreferencePattern.test(key) ? key : undefined;
}
/** Strict allowlist: no searches, account identities, drafts or financial data survive logout. */
export function parseJournalPreferences(raw: string | null): JournalPreferences | undefined {
  if (!raw || raw.length > 1000) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (
      Object.keys(record).some(
        (key) => !['columns', 'columnOrder', 'pageSize', 'period', 'from', 'to'].includes(key),
      )
    )
      return undefined;
    const { columns, columnOrder, pageSize, period, from, to } = record;
    if (
      columnOrder !== undefined &&
      (!Array.isArray(columnOrder) ||
        columnOrder.length !== journalColumnOrder.length ||
        new Set(columnOrder).size !== columnOrder.length ||
        columnOrder.some(
          (column: unknown) => !journalColumnOrder.some((allowed) => allowed === column),
        ))
    )
      return undefined;
    if (
      !Array.isArray(columns) ||
      !columns.length ||
      columns.length > journalColumns.length ||
      columns.some((column: unknown) => !journalColumns.some((allowed) => allowed === column)) ||
      new Set(columns).size !== columns.length ||
      !journalPageSizes.some((size) => size === pageSize) ||
      typeof period !== 'string' ||
      !['all', 'day', 'week', 'month', 'quarter', 'year', 'custom'].includes(period)
    )
      return undefined;
    for (const bound of [from, to]) {
      if (
        bound !== undefined &&
        (typeof bound !== 'string' ||
          !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(bound) ||
          !Number.isFinite(Date.parse(`${bound}T00:00:00Z`)) ||
          new Date(`${bound}T00:00:00Z`).toISOString().slice(0, 10) !== bound)
      )
        return undefined;
    }
    return {
      columns: columns as JournalColumn[],
      ...(columnOrder === undefined ? {} : { columnOrder: columnOrder as JournalTableColumn[] }),
      pageSize: pageSize as number,
      period: period as Period,
      ...(typeof from === 'string' ? { from } : {}),
      ...(typeof to === 'string' ? { to } : {}),
    };
  } catch {
    return undefined;
  }
}
export function hasJournalUrlSelection(params: URLSearchParams): boolean {
  return [
    'period',
    'from',
    'to',
    'account_id',
    'asset_id',
    'category_id',
    'kind',
    'state',
    'order',
    'search',
    'merchant',
    'comment',
    'participant_id',
    'amount_min',
    'amount_max',
    'tag',
    'tag_id',
    'person_id',
    'field_id',
    'option_id',
    'budget_id',
    'budget_category_id',
    'budget_year',
    'exclude_category_ids',
    'uncategorized',
    'include_transfer_fees',
  ].some((key) => params.has(key));
}
export function resolveJournalSelection(
  params: URLSearchParams,
  preferences: JournalPreferences,
  today: string,
): JournalSelection {
  if (params.get('view') === 'home' || hasJournalUrlSelection(params))
    return readJournalUrl(params);
  const { period, from, to } = preferences;
  const bounds =
    period === 'all'
      ? {}
      : from || to
        ? { ...(from ? { from } : {}), ...(to ? { to } : {}) }
        : periodRange(period, today);
  return { period, filters: { order: 'desc', ...bounds } };
}
