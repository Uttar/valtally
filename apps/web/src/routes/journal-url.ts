import type { ListJournalParams } from '../api/generated/valtally.js';
import { periodRange, type Period } from './journal-period.js';

const ids = [
  'budget_id',
  'budget_category_id',
  'account_id',
  'asset_id',
  'category_id',
  'tag_id',
  'person_id',
  'participant_id',
  'field_id',
  'option_id',
] as const;
const keys = [
  ...ids,
  'from',
  'to',
  'kind',
  'state',
  'order',
  'search',
  'merchant',
  'comment',
  'amount_min',
  'amount_max',
  'tag',
  'period',
  'budget_year',
  'exclude_category_ids',
  'uncategorized',
  'include_transfer_fees',
] as const;
const periods: readonly string[] = ['all', 'day', 'week', 'month', 'quarter', 'year', 'custom'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const date = (value: string) =>
  /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** URLs carry only bounded filter inputs; cursors and financial drafts remain in memory. */
export function readJournalUrl(params: URLSearchParams): {
  filters: ListJournalParams;
  period: Period;
} {
  if (params.get('view') === 'home') return { filters: { order: 'desc' }, period: 'all' };
  const one = (key: string) => (params.getAll(key).length === 1 ? params.get(key) : null);
  const filters: ListJournalParams = { order: one('order') === 'asc' ? 'asc' : 'desc' };
  for (const key of ids) {
    const value = one(key);
    if (value && uuid.test(value)) filters[key] = value.toLowerCase();
  }
  for (const key of ['from', 'to'] as const) {
    const value = one(key);
    if (value && date(value)) filters[key] = value;
  }
  const budgetYear = one('budget_year');
  if (budgetYear && /^(?!0000)\d{4}$/.test(budgetYear)) filters.budget_year = budgetYear;
  const excluded = one('exclude_category_ids')?.split(',');
  if (excluded?.length && excluded.length <= 5 && excluded.every((id) => uuid.test(id)))
    filters.exclude_category_ids = [...new Set(excluded.map((id) => id.toLowerCase()))].join(',');
  for (const key of ['uncategorized', 'include_transfer_fees'] as const) {
    if (one(key) === 'true' || one(key) === 'false') filters[key] = one(key) === 'true';
  }
  const kind = one('kind');
  if (kind === 'expense' || kind === 'income' || kind === 'transfer' || kind === 'opening')
    filters.kind = kind;
  if (one('state') === 'deleted') filters.state = 'deleted';
  for (const [key, max] of [
    ['search', 200],
    ['merchant', 200],
    ['comment', 200],
    ['tag', 80],
  ] as const) {
    const value = one(key);
    if (
      value &&
      [...value].length <= max &&
      [...value].every((character) => {
        const code = character.codePointAt(0)!;
        return code >= 0x20 && code !== 0x7f && (code < 0xd800 || code > 0xdfff);
      })
    )
      filters[key] = value;
  }
  for (const key of ['amount_min', 'amount_max'] as const) {
    const value = one(key);
    if (
      filters.asset_id &&
      value &&
      value.length <= 110 &&
      /^(?:0|[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/.test(value)
    )
      filters[key] = value;
  }
  if (filters.tag_id) delete filters.tag;
  if (!filters.field_id) delete filters.option_id;
  const requested = one('period');
  let period =
    requested && periods.includes(requested)
      ? (requested as Period)
      : filters.from || filters.to
        ? 'custom'
        : 'all';
  if (period === 'all' && (filters.from || filters.to)) period = 'custom';
  if (period !== 'all' && period !== 'custom') {
    const range = filters.from ? periodRange(period, filters.from) : {};
    if (!filters.from || !filters.to || range.from !== filters.from || range.to !== filters.to)
      period = 'custom';
  }
  return { filters, period };
}

export function writeJournalUrl(
  previous: URLSearchParams,
  filters: ListJournalParams,
  period: Period,
  rememberFilters = true,
): URLSearchParams {
  const next = new URLSearchParams(previous);
  const publicFilters: ListJournalParams = rememberFilters ? filters : { order: 'desc' };
  for (const key of [...keys, 'cursor', 'summary_cursor', 'limit', 'include_subcategories'])
    next.delete(key);
  for (const key of keys) {
    if (key === 'period') continue;
    const value = publicFilters[key];
    if (
      value !== undefined &&
      value !== '' &&
      !(key === 'order' && value === 'desc') &&
      !(key === 'state' && value === 'posted')
    )
      next.set(key, String(value));
  }
  if (rememberFilters) next.set('period', period);
  return next;
}
