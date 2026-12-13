import type { ListJournal200, ListJournalParams } from '../api/generated/valtally.js';
import type { Period } from './journal-period.js';

/** Restrictions shown and removed together, including their dependent parameters. */
const filterKeys = {
  date: ['from', 'to'],
  search: ['search'],
  category: ['category_id', 'include_subcategories'],
  excludedCategories: ['exclude_category_ids'],
  uncategorized: ['uncategorized'],
  transferFees: ['include_transfer_fees'],
  type: ['kind'],
  merchant: ['merchant'],
  comment: ['comment'],
  participant: ['participant_id'],
  accounts: ['account_id'],
  amount: ['asset_id', 'amount_min', 'amount_max'],
  tags: ['tag_id', 'tag'],
  owner: ['person_id'],
  field: ['field_id', 'option_id'],
  budget: ['budget_id', 'budget_category_id', 'budget_year'],
  state: ['state'],
} as const satisfies Record<string, readonly (keyof ListJournalParams)[]>;

export type JournalFilterGroup = keyof typeof filterKeys;

/** A selected account has one native asset, even when no operations match the other filters. */
export function journalAccountBalance(
  filters: ListJournalParams,
  journal: Pick<ListJournal200, 'summary' | 'summary_next_cursor'> | undefined,
) {
  if (!filters.account_id || journal?.summary.length !== 1 || journal.summary_next_cursor)
    return undefined;
  const { asset, closing } = journal.summary[0]!;
  return { asset, closing, to: filters.to };
}

export function activeJournalFilters(filters: ListJournalParams): JournalFilterGroup[] {
  return (Object.keys(filterKeys) as JournalFilterGroup[]).filter((group) => {
    if (group === 'state') return filters.state === 'deleted';
    if (group === 'transferFees') return filters.include_transfer_fees === true;
    if (group === 'category') return !!filters.category_id;
    if (group === 'budget') return !!(filters.budget_id || filters.budget_category_id);
    if (group === 'field') return !!filters.field_id;
    return filterKeys[group].some((key) => filters[key] !== undefined && filters[key] !== '');
  });
}

export function clearJournalFilter(
  filters: ListJournalParams,
  period: Period,
  group: JournalFilterGroup,
): { filters: ListJournalParams; period: Period } {
  const next = { ...filters };
  for (const key of filterKeys[group]) delete next[key];
  return { filters: next, period: group === 'date' ? 'all' : period };
}
