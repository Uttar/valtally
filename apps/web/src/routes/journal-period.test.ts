import { describe, it, expect, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { calendarQuery } from '../plugins/calendar/data.js';
import { periodRange, shiftPeriod, displayDate } from './journal-period.js';
import {
  reportComparisonRanges,
  reportMatrixMonths,
  reportDrilldownRange,
  reportBuckets,
} from '../plugins/reports/period.js';
import { reportTrendMaximum } from '../plugins/reports/charts.js';
import { defaultReportSettings, reportDefinitionKey } from '../plugins/reports/settings.js';
import {
  activeJournalFilters,
  clearJournalFilter,
  journalAccountBalance,
} from './journal-filter-state.js';

it('exposes zero amount bounds and explicit category restrictions as removable filter groups', () => {
  expect(
    activeJournalFilters({ order: 'asc', state: 'posted', include_transfer_fees: false }),
  ).toEqual([]);
  expect(
    activeJournalFilters({
      asset_id: 'eur',
      amount_min: '0',
      amount_max: '999999999999999999999.99',
      from: '2026-11-01',
      to: '2026-11-30',
      uncategorized: false,
      kind: 'income',
      field_id: 'project',
      option_id: 'trip',
    }),
  ).toEqual(['date', 'uncategorized', 'type', 'amount', 'field']);
});

it('clears dependent filter values together while preserving unrelated restrictions and sort order', () => {
  const filters = {
    order: 'asc' as const,
    kind: 'income' as const,
    asset_id: 'eur',
    amount_min: '0',
    amount_max: '999999999999999999999.99',
    from: '2026-11-01',
    to: '2026-11-30',
    field_id: 'project',
    option_id: 'trip',
    budget_category_id: 'food',
    budget_year: '2026',
  };
  const amount = clearJournalFilter(filters, 'month', 'amount');
  expect(amount).toEqual({
    filters: {
      order: 'asc',
      kind: 'income',
      from: '2026-11-01',
      to: '2026-11-30',
      field_id: 'project',
      option_id: 'trip',
      budget_category_id: 'food',
      budget_year: '2026',
    },
    period: 'month',
  });
  expect(clearJournalFilter(filters, 'month', 'date')).toEqual({
    filters: { ...filters, from: undefined, to: undefined },
    period: 'all',
  });
  expect(clearJournalFilter(filters, 'month', 'field').filters).not.toHaveProperty('option_id');
  expect(clearJournalFilter(filters, 'month', 'budget').filters).not.toHaveProperty('budget_year');
  expect(filters.amount_min).toBe('0');
});

it('compares elapsed calendar periods, clamps leap dates and refuses unbounded comparisons', () => {
  const settings = { ...defaultReportSettings, comparison: 'previous' as const };
  expect(
    reportComparisonRanges({ from: '2026-10-01', to: '2026-10-31' }, settings, '2026-10-12'),
  ).toEqual({
    current: { from: '2026-10-01', to: '2026-10-12' },
    comparison: { from: '2026-09-01', to: '2026-09-12' },
    invalid: false,
  });
  expect(
    reportComparisonRanges(
      { from: '2024-02-01', to: '2024-02-29' },
      { ...settings, comparison: 'year' },
      '2026-10-12',
    ).comparison,
  ).toEqual({ from: '2023-02-01', to: '2023-02-28' });
  expect(
    reportComparisonRanges({ from: '2026-10-05', to: '2026-10-08' }, settings, '2026-10-12')
      .comparison,
  ).toEqual({ from: '2026-10-01', to: '2026-10-04' });
  expect(reportComparisonRanges({}, settings, '2026-10-12').invalid).toBe(true);
  expect(
    reportComparisonRanges({ from: '0001-01-01', to: '0001-01-31' }, settings, '2026-10-12')
      .invalid,
  ).toBe(true);
  expect(
    reportComparisonRanges(
      { from: '2026-01-01', to: '2026-01-31' },
      { ...settings, comparison: 'custom', compare_from: '2026-02-30', compare_to: '2026-03-01' },
      '2026-10-12',
    ).invalid,
  ).toBe(true);
});
it('keeps empty matrix months and pages wide ranges without hiding their full totals', () => {
  const result = reportMatrixMonths(
    [{ month: '2026-02' }],
    { from: '2025-01-01', to: '2026-12-31' },
    1,
  );
  expect(result.count).toBe(24);
  expect(result.months).toHaveLength(12);
  expect(result.months[0]).toBe('2026-01');
  expect(result.months.at(-1)).toBe('2026-12');
});
it('matches saved relative definitions independently of resolved dates and filter ordering', () => {
  const key = (filters: object) => reportDefinitionKey('month', '', filters, defaultReportSettings);
  expect(key({ from: '2026-10-01', account_ids: 'b,a' })).toBe(
    key({ from: '2026-11-01', account_ids: 'a,b' }),
  );
  expect(key({ exclude_tag_ids: 'a' })).not.toBe(key({ tag_ids: 'a' }));
});
describe('journal calendar periods', () => {
  it('keeps all dates unbounded and uses complete ISO weeks, quarters and leap months', () => {
    expect(periodRange('all', '2024-02-15')).toEqual({});
    expect(periodRange('week', '2024-01-01')).toEqual({ from: '2024-01-01', to: '2024-01-07' });
    expect(periodRange('month', '2024-02-20')).toEqual({ from: '2024-02-01', to: '2024-02-29' });
    expect(periodRange('quarter', '2024-02-20')).toEqual({ from: '2024-01-01', to: '2024-03-31' });
    expect(periodRange('year', '2024-02-20')).toEqual({ from: '2024-01-01', to: '2024-12-31' });
    expect(shiftPeriod('month', '2024-02-01', '2024-02-29', 1)).toBe('2024-03-01');
    expect(shiftPeriod('custom', '2024-02-28', '2024-03-01', -1)).toBe('2024-02-25');
    expect(displayDate('2024-01-01', 'en')).toContain('2024');
  });
});

import {
  defaultJournalPreferences,
  journalColumnOrder,
  parseJournalPreferences,
  journalPreferenceKey,
  resolveJournalSelection,
} from './journal-preferences.js';
it('starts with the current month and honors explicit all-date links over remembered dates', () => {
  const preferences = defaultJournalPreferences();
  expect(resolveJournalSelection(new URLSearchParams(), preferences, '2026-10-11')).toEqual({
    filters: { order: 'desc', from: '2026-10-01', to: '2026-10-31' },
    period: 'month',
  });
  const saved = { ...preferences, period: 'custom' as const, from: '2026-09-03', to: '2026-09-07' };
  expect(resolveJournalSelection(new URLSearchParams(), saved, '2026-10-11').filters.from).toBe(
    '2026-09-03',
  );
  expect(resolveJournalSelection(new URLSearchParams('period=all'), saved, '2026-10-11')).toEqual({
    filters: { order: 'desc' },
    period: 'all',
  });
  expect(
    resolveJournalSelection(new URLSearchParams('view=home'), saved, '2026-10-11').period,
  ).toBe('all');
  expect(
    resolveJournalSelection(
      new URLSearchParams('from=2026-08-02&to=2026-08-05'),
      saved,
      '2026-10-11',
    ).period,
  ).toBe('custom');
});

it('retains complete column permutations while accepting legacy visibility preferences', () => {
  const legacy = defaultJournalPreferences();
  expect(parseJournalPreferences(JSON.stringify(legacy))).toEqual(legacy);
  const ordered = { ...legacy, columnOrder: [...journalColumnOrder].reverse() };
  expect(parseJournalPreferences(JSON.stringify(ordered))).toEqual(ordered);
  for (const columnOrder of [
    [],
    ['date'],
    [...journalColumnOrder, 'date'],
    journalColumnOrder.map(() => 'date'),
    journalColumnOrder.map((id) => (id === 'amount' ? 'synthetic-private' : id)),
    'date',
    null,
  ])
    expect(parseJournalPreferences(JSON.stringify({ ...legacy, columnOrder }))).toBeUndefined();
});
it('accepts only bounded display choices without retaining private fields or malformed dates', () => {
  const preferences = {
    ...defaultJournalPreferences(),
    columns: ['amount' as const, 'comment' as const],
    pageSize: 100,
    period: 'custom' as const,
    from: '2026-02-28',
    to: '2026-03-02',
  };
  expect(parseJournalPreferences(JSON.stringify(preferences))).toEqual(preferences);
  for (const value of [
    { ...preferences, pageSize: 201 },
    { ...preferences, columns: [] },
    { ...preferences, columns: ['private'] },
    { ...preferences, search: 'synthetic-private' },
    { ...preferences, from: '2026-02-30' },
  ])
    expect(parseJournalPreferences(JSON.stringify(value))).toBeUndefined();
  expect(parseJournalPreferences('{')).toBeUndefined();
  const actor = '00000000-0000-4000-8000-000000000001',
    space = '00000000-0000-4000-8000-000000000002';
  expect(journalPreferenceKey(actor, space)).not.toBe(journalPreferenceKey(space, actor));
  expect(journalPreferenceKey(undefined, space)).toBeUndefined();
});

it('retains an unfinished custom period without undefined API values', () => {
  const preferences = {
    ...defaultJournalPreferences(),
    period: 'custom' as const,
    from: '2026-10-01',
  };
  expect(resolveJournalSelection(new URLSearchParams(), preferences, '2026-10-11')).toEqual({
    period: 'custom',
    filters: { order: 'desc', from: '2026-10-01' },
  });
});

import { writeJournalUrl } from './journal-url.js';
it('restores journal selection locally without putting private filters in an opted-out address', () => {
  const filters = {
    search: 'Synthetic private search',
    account_id: '00000000-0000-4000-8000-000000000002',
    from: '2026-09-01',
    to: '2026-09-30',
    order: 'asc' as const,
  };
  const home = new URLSearchParams('view=home&locale=ru&search=older-private-value');
  const disabled = writeJournalUrl(home, filters, 'month', false);
  expect([...disabled.keys()]).toEqual(['view', 'locale']);
  expect(disabled.get('locale')).toBe('ru');
  const enabled = writeJournalUrl(home, filters, 'month', true);
  expect(enabled.get('search')).toBe(filters.search);
  expect(enabled.get('account_id')).toBe(filters.account_id);
  expect(enabled.get('period')).toBe('month');
});

it('round-trips bounded column filters and removes all private column values when URL memory is off', () => {
  const filters = {
    order: 'desc' as const,
    merchant: 'Synthetic 10% store',
    comment: 'Synthetic note',
    participant_id: '00000000-0000-4000-8000-000000000007',
    asset_id: '00000000-0000-4000-8000-000000000008',
    amount_min: '0',
    amount_max: '999999999999999999999.99',
  };
  const encoded = writeJournalUrl(new URLSearchParams('locale=ru'), filters, 'all');
  expect(
    resolveJournalSelection(encoded, defaultJournalPreferences(), '2026-10-11').filters,
  ).toEqual(filters);
  expect(writeJournalUrl(encoded, filters, 'all', false).toString()).toBe('locale=ru');
  const invalid = new URLSearchParams(
    'amount_min=-1&amount_max=Infinity&merchant=' + 'a'.repeat(201),
  );
  expect(
    resolveJournalSelection(invalid, defaultJournalPreferences(), '2026-10-11').filters,
  ).toEqual({ order: 'desc' });
});

it('keeps comparison bucket drilldowns inside their own partial period', () => {
  const ranges = reportComparisonRanges(
    { from: '2026-01-05', to: '2026-01-15' },
    {
      ...defaultReportSettings,
      comparison: 'custom',
      compare_from: '2025-12-23',
      compare_to: '2025-12-27',
    },
    '2026-10-12',
  );
  expect(reportDrilldownRange(ranges.comparison!, '2025-12-01', 'month')).toEqual({
    from: '2025-12-23',
    to: '2025-12-27',
  });
  expect(reportDrilldownRange(ranges.comparison!, '2025-12-22', 'week')).toEqual({
    from: '2025-12-23',
    to: '2025-12-27',
  });
  expect(reportDrilldownRange(ranges.current, '2026-01-01', 'month')).toEqual({
    from: '2026-01-05',
    to: '2026-01-15',
  });
  expect(reportDrilldownRange(ranges.comparison!, undefined, 'month')).toEqual(ranges.comparison);
});
it('shares the exact trend scale across both separately bucketed periods', () => {
  const current = reportBuckets([{ date: '2026-01-10', income: '10', expense: '5' }], 'month', 2);
  const previous = reportBuckets(
    [{ date: '2025-12-25', income: '9007199254740993.01', expense: '40' }],
    'month',
    2,
  );
  expect(reportTrendMaximum([...current, ...previous], 'cashflow', 2)).toBe(900719925474099301n);
  expect(reportTrendMaximum([...current, ...previous], 'expense', 2)).toBe(4000n);
  expect(current[0]?.from).toBe('2026-01-01');
  expect(previous[0]?.from).toBe('2025-12-01');
});

import {
  calendarDate,
  calendarDays,
  calendarValue,
  moveCalendarDate,
  withinDateBounds,
  formatDateInputValue,
  parseDateInputValue,
  formatMonthInputValue,
  parseMonthInputValue,
} from './date-input-calendar.js';

it('keeps typed civil dates day-first independently of browser locale and timezone', () => {
  expect(formatDateInputValue('2026-10-15')).toBe('15/10/2026');
  expect(parseDateInputValue('15/10/2026')).toBe('2026-10-15');
  expect(parseDateInputValue('03/04/2026')).toBe('2026-04-03');
  expect(parseDateInputValue('29/02/2024')).toBe('2024-02-29');
  expect(parseDateInputValue('01/01/0001')).toBe('0001-01-01');
  expect(formatDateInputValue('0001-01-01')).toBe('01/01/0001');
  expect(parseDateInputValue('31/12/9999')).toBe('9999-12-31');
  for (const invalid of [
    '29/02/2025',
    '31/04/2026',
    '10/15/2026',
    '00/10/2026',
    '01/01/0000',
    '15/10/20',
    '2026-10-15',
    '',
  ]) {
    expect(parseDateInputValue(invalid)).toBeUndefined();
  }
  expect(formatDateInputValue('')).toBe('');
});

it('keeps typed months independent of browser language and rejects partial or invalid months', () => {
  expect(formatMonthInputValue('2026-11')).toBe('11/2026');
  expect(parseMonthInputValue('11/2026')).toBe('2026-11');
  expect(parseMonthInputValue('01/0001')).toBe('0001-01');
  expect(parseMonthInputValue('12/9999')).toBe('9999-12');
  for (const value of ['00/2026', '13/2026', '11/26', '11/0000', '2026-11', 'November 2026', ''])
    expect(parseMonthInputValue(value)).toBeUndefined();
  expect(withinDateBounds(parseMonthInputValue('11/2026')!, '2026-01', '2026-10')).toBe(false);
  expect(formatMonthInputValue('')).toBe('');
});

it('navigates distant civil dates and clamps month/year moves without timezone shifts', () => {
  expect(calendarDate(22, 2, 1)).toBe('0022-02-01');
  expect(moveCalendarDate('2024-02-29', -12, 'month')).toBe('2023-02-28');
  expect(moveCalendarDate('2026-03-31', -1, 'month')).toBe('2026-02-28');
  expect(moveCalendarDate('2026-01-01', -1, 'day')).toBe('2025-12-31');
  expect(moveCalendarDate('0001-01-01', -1, 'month')).toBe('0001-01-01');
  expect(moveCalendarDate('9999-12-31', 1, 'month')).toBe('9999-12-31');
  const monday = calendarDays('2024-02', 1);
  expect(monday.slice(0, 4)).toEqual([null, null, null, '2024-02-01']);
  expect(monday.filter(Boolean)).toHaveLength(29);
  expect(calendarDays('9999-12', 1).filter(Boolean).at(-1)).toBe('9999-12-31');
  expect(calendarDays('0001-01', 1).filter(Boolean)[0]).toBe('0001-01-01');
  expect(calendarDays('2024-02', 0).slice(0, 5)).toEqual([null, null, null, null, '2024-02-01']);
});

it('retains time precision and rejects calendar choices outside existing native bounds', () => {
  expect(calendarValue('2001-02-03', 'datetime-local', '2026-11-04T12:34:56')).toBe(
    '2001-02-03T12:34:56',
  );
  expect(calendarValue('2001-02-03', 'month', '')).toBe('2001-02');
  expect(calendarValue('2001-02-03', 'datetime-local', '')).toBe('2001-02-03T00:00');
  expect(withinDateBounds('2001-02-03', '2001-02-03', '2001-02-03')).toBe(true);
  expect(withinDateBounds('2001-02-02', '2001-02-03')).toBe(false);
  expect(withinDateBounds('2001-02-04', undefined, '2001-02-03')).toBe(false);
  expect(withinDateBounds('2001-02-03T12:34', '2001-02-03T12:34:00')).toBe(true);
});

import type { ListJournalHistory200RevisionsItem } from '../api/generated/valtally.js';
import { duplicateEntrySeed } from './duplicate-entry.js';
import { bulkCorrection, runBulkCorrections } from './journal-bulk.js';
import { accountReturnReducer, returningAccountContext } from './personal-setup.js';
import { accountGroupHeading } from './account-groups.js';
import { operationTitle } from './operation-title.js';
import { cryptoReviewSettingsHref } from '../plugins/crypto/review-presentation.js';
import { matchesScheduleSearch } from '../plugins/calendar/dates.js';

it('finds schedules by displayed localized dates as well as ISO dates', () => {
  for (const locale of ['en', 'ru', 'fr']) {
    const dates = ['2026-11-04', '2027-03-31'];
    for (const date of dates) {
      expect(
        matchesScheduleSearch(['Synthetic payment'], dates, displayDate(date, locale), locale),
      ).toBe(true);
      expect(matchesScheduleSearch(['Synthetic payment'], dates, date, locale)).toBe(true);
    }
    expect(matchesScheduleSearch(['Synthetic payment'], dates, '2025-11-04', locale)).toBe(false);
    expect(matchesScheduleSearch(['Synthetic payment'], dates, '  SYNTHETIC  ', locale)).toBe(true);
  }
});

const asset = {
  id: 'asset',
  code: 'EUR',
  kind: 'fiat' as const,
  decimal_places: 2,
  display_precision: 2,
  network: null,
  contract_address: null,
};

it('keeps the selected account’s exact native closing independent of matching flows', () => {
  const filters = { account_id: 'account', search: 'no matches', to: '2026-10-31' };
  const total = {
    asset,
    opening: '-9007199254740993.12',
    change: '0',
    closing: '-9007199254740993.12',
    matching_change: '0',
    income: '0',
    expense: '0',
  };
  const journal = { summary: [total], summary_next_cursor: null };
  expect(journalAccountBalance(filters, journal)).toEqual({
    asset,
    closing: '-9007199254740993.12',
    to: '2026-10-31',
  });
  expect(
    journalAccountBalance(
      { account_id: 'account' },
      { ...journal, summary: [{ ...total, opening: '0', closing: '0' }] },
    ),
  ).toEqual({ asset, closing: '0', to: undefined });
  expect(journalAccountBalance({}, journal)).toBeUndefined();
  expect(journalAccountBalance(filters, undefined)).toBeUndefined();
  expect(journalAccountBalance(filters, { ...journal, summary: [] })).toBeUndefined();
  expect(journalAccountBalance(filters, { ...journal, summary: [total, total] })).toBeUndefined();
  const partial = { ...journal, summary_next_cursor: 'more' };
  expect(journalAccountBalance(filters, partial)).toBeUndefined();
});

const revision: ListJournalHistory200RevisionsItem = {
  id: 'original',
  revision_id: 'original-revision',
  revision_number: 3,
  previous_revision_id: 'previous-revision',
  action: 'edit',
  state: 'posted',
  kind: 'expense',
  effective_date: '2026-01-02',
  committed_at: '2026-01-02T12:00:00Z',
  category_id: 'category',
  category_name: 'Everyday',
  merchant: 'Synthetic shop',
  comment: 'Retained comment',
  participant: { id: 'person', name: 'Synthetic person' },
  custom_fields: [
    { field_id: 'field', option_id: 'option', field_name: 'Purpose', option_name: 'Home' },
  ],
  items: [
    {
      name: 'Item',
      amount: '9007199254740993.12',
      category_id: 'item-category',
      quantity: '1.5',
      unit: 'kg',
      unit_price: '1.25',
      discount: '0.01',
    },
  ],
  tags: [{ id: 'tag', name: 'Synthetic tag' }],
  legs: [
    {
      account_id: 'source',
      account_name: 'Everyday',
      asset,
      quantity: '-9007199254740993.12',
    },
  ],
};

it('preserves exact finance and itemization while changing only selected bulk metadata', () => {
  const command = bulkCorrection(revision, {
    addTagIds: ['new', 'new'],
    removeTagIds: ['tag'],
    participantId: null,
  });
  expect(command.transaction).toMatchObject({
    tag_ids: ['new'],
    participant_id: null,
    amount: { quantity: '9007199254740993.12' },
    effective_date: revision.effective_date,
    comment: revision.comment,
    custom_fields: [{ field_id: 'field', option_id: 'option' }],
  });
  expect(command.transaction).not.toHaveProperty('items');
  expect(command.transaction).not.toHaveProperty('merchant');
  expect(bulkCorrection(revision, {}).transaction).toMatchObject({
    tag_ids: ['tag'],
    participant_id: 'person',
  });
  expect(() =>
    bulkCorrection(revision, { addTagIds: Array.from({ length: 16 }, (_, i) => `new-${i}`) }),
  ).toThrow('bulk_tag_limit');
  expect(
    bulkCorrection(revision, {
      addTagIds: Array.from({ length: 16 }, (_, i) => `new-${i}`),
      removeTagIds: ['tag'],
    }).transaction.tag_ids,
  ).toHaveLength(16);
  for (const kind of ['transfer', 'opening'] as const)
    expect(() => bulkCorrection({ ...revision, kind }, {})).toThrow('unsupported_bulk_entry');
});

it('checks every selected tag change before saving any transaction', async () => {
  const operations = [
    { id: 'first', revision_id: 'r1' },
    { id: 'second', revision_id: 'r2' },
  ];
  const revisions: Record<string, ListJournalHistory200RevisionsItem> = {
    first: { ...revision, id: 'first', revision_id: 'r1' },
    second: {
      ...revision,
      id: 'second',
      revision_id: 'r2',
      tags: Array.from({ length: 16 }, (_, i) => ({ id: `tag-${i}`, name: `Tag ${i}` })),
    },
  };
  const events: string[] = [];
  await expect(
    runBulkCorrections({
      operations,
      changes: { addTagIds: ['extra'] },
      completed: new Set<string>(),
      attempt: { current: null },
      loadRevision: (id: string) => {
        events.push(`load:${id}`);
        return Promise.resolve(revisions[id]);
      },
      preview: () => {
        events.push('preview');
        return Promise.resolve('receipt');
      },
      commit: () => {
        events.push('commit');
        return Promise.resolve();
      },
      newKey: () => 'key',
      onProgress: () => {},
    }),
  ).rejects.toThrow('bulk_tag_limit');
  expect(events).toEqual(['load:first', 'load:second']);
});

it('replays an uncertain bulk write with its original command, receipt and key before continuing', async () => {
  const completed = new Set<string>();
  const attempt: Parameters<typeof runBulkCorrections>[0]['attempt'] = { current: null };
  const writes: unknown[] = [];
  const progress: number[] = [];
  let firstAttempt = true;
  let key = 0;
  const input = {
    operations: [
      { id: 'first', revision_id: 'r1' },
      { id: 'second', revision_id: 'r2' },
    ],
    changes: { comment: 'Updated' },
    completed,
    attempt,
    loadRevision: (id: string) =>
      Promise.resolve({
        ...revision,
        id,
        revision_id: id === 'first' ? 'r1' : 'r2',
      }),
    preview: () => Promise.resolve('receipt'),
    commit: (pending: unknown) => {
      writes.push(structuredClone(pending));
      if (firstAttempt) {
        firstAttempt = false;
        return Promise.reject(new Error('connection lost'));
      }
      return Promise.resolve();
    },
    newKey: () => `key-${++key}`,
    onProgress: (value: number) => progress.push(value),
  };
  await expect(runBulkCorrections(input)).rejects.toThrow('connection lost');
  expect(completed.size).toBe(0);
  await runBulkCorrections(input);
  expect(writes).toHaveLength(3);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0]).toMatchObject({
    id: 'first',
    key: 'key-1',
    receipt: 'receipt',
    command: {
      entry_id: 'first',
      expected_revision_id: 'r1',
      action: 'edit',
      transaction: {
        comment: 'Updated',
        amount: { asset_id: 'asset', quantity: '9007199254740993.12' },
      },
    },
  });
  expect(writes[2]).toMatchObject({ id: 'second', key: 'key-2', receipt: 'receipt' });
  expect([...completed]).toEqual(['first', 'second']);
  expect(progress).toEqual([1, 2]);
  expect(attempt.current).toBeNull();
});

it('restores account details only after an explicit return and consumes that context', () => {
  const context = {
    detailId: 'account',
    search: 'synthetic',
    tab: 'archived',
    sort: 'name',
    favoritesOnly: true,
  } as const;
  const remembered = accountReturnReducer(undefined, {
    type: 'remember',
    spaceId: 'space',
    context,
  });
  expect(returningAccountContext(remembered, 'space')).toBeUndefined();
  const requested = accountReturnReducer(remembered, { type: 'return' });
  expect(returningAccountContext(requested, 'space')).toEqual(context);
  expect(returningAccountContext(requested, 'other-space')).toBeUndefined();
  const consumed = accountReturnReducer(requested, { type: 'clear' });
  expect(returningAccountContext(consumed, 'space')).toBeUndefined();
});

it('does not pair a filtered account count with an unfiltered group subtotal', () => {
  const total = {
    account_group: 'money' as const,
    account_count: '3',
    archived_count: '0',
    subtotal: '70.00',
    valuation_complete: true,
    positions: [],
  };
  expect(accountGroupHeading(total, 1, true)).toEqual({ count: '1', total: undefined });
  expect(accountGroupHeading(total, 3, false)).toEqual({ count: '3', total });
  expect(accountGroupHeading(undefined, 2, false)).toEqual({ count: '2', total: undefined });
});

it('keeps human operation identity and exact source context separate from technical comments', () => {
  const row = {
    kind: 'expense',
    merchant: 'Synthetic shop',
    category: { name: 'Food' },
    comment: 'statement synthetic; row 1',
    legs: [{ account_name: 'Everyday' }],
  };
  expect(operationTitle(row, 'Expense')).toBe('Synthetic shop');
  expect(
    operationTitle(
      {
        ...row,
        kind: 'transfer',
        legs: [{ account_name: 'Everyday' }, { account_name: 'Savings' }],
      },
      'Transfer',
    ),
  ).toBe('Everyday → Savings');
  const source = new URL(
    cryptoReviewSettingsHref('source/one', 'mapping', 'exchange:test/asset:A&B#C'),
    'https://example.test',
  );
  expect(source.searchParams.get('connection')).toBe('source/one');
  expect(source.searchParams.get('asset')).toBe('exchange:test/asset:A&B#C');
  expect(source.hash).toBe('#crypto-source-source%2Fone');
});

it('copies exact saved operation fields while allowlisting away source identities and links', () => {
  const seed = duplicateEntrySeed({
    ...revision,
    external_bank_id: 'bank-link',
    schedule_id: 'schedule',
    idempotency_key: 'old-key',
  } as typeof revision);
  expect(seed).toEqual({
    kind: revision.kind,
    effective_date: revision.effective_date,
    sourceQuantity: '9007199254740993.12',
    category_id: revision.category_id,
    category_name: revision.category_name,
    merchant: revision.merchant,
    comment: revision.comment,
    participant: revision.participant,
    custom_fields: revision.custom_fields,
    items: revision.items,
    tags: revision.tags,
    legs: revision.legs,
    fee: undefined,
    fee_asset: undefined,
    fee_category_name: undefined,
  });
  expect(seed?.legs).not.toBe(revision.legs);
  expect(seed?.legs[0]?.asset).not.toBe(asset);
  expect(seed?.items?.[0]).not.toBe(revision.items?.[0]);
  expect(seed?.tags[0]).not.toBe(revision.tags[0]);
  expect(seed?.custom_fields?.[0]).not.toBe(revision.custom_fields?.[0]);
});

it.each(['income', 'expense'] as const)(
  'copies %s into an ordinary positive-amount draft',
  (kind) => {
    const seed = duplicateEntrySeed({
      ...revision,
      kind,
      legs: [{ ...revision.legs[0]!, quantity: kind === 'income' ? '12.34' : '-12.34' }],
    });
    expect(seed?.sourceQuantity).toBe('12.34');
  },
);

it.each([true, false])(
  'preserves fee currency and included=%s without charging an additional fee twice',
  (included) => {
    const transfer: ListJournalHistory200RevisionsItem = {
      ...revision,
      kind: 'transfer',
      category_id: null,
      category_name: null,
      items: [],
      fee: {
        asset_id: asset.id,
        quantity: '0.12',
        category_id: 'fee-category',
        included_in_source: included,
      },
      fee_asset: asset,
      fee_category_name: 'Fees',
      legs: [
        { ...revision.legs[0]!, quantity: '-10.12' },
        {
          ...revision.legs[0]!,
          account_id: 'destination',
          quantity: '9.5',
          asset: { ...asset, id: 'usd', code: 'USD' },
        },
      ],
    };
    const seed = duplicateEntrySeed(transfer);
    expect(seed?.sourceQuantity).toBe(included ? '10.12' : '10');
    expect(seed?.fee).toEqual(transfer.fee);
    expect(seed?.fee).not.toBe(transfer.fee);
    expect(seed?.fee_asset?.id).toBe(asset.id);
    expect(seed?.legs[1]?.quantity).toBe('9.5');
    expect(seed?.legs[1]?.asset.code).toBe('USD');
  },
);

it('excludes opening balances and deleted revisions', () => {
  expect(duplicateEntrySeed({ ...revision, kind: 'opening' })).toBeUndefined();
  expect(duplicateEntrySeed({ ...revision, state: 'deleted' })).toBeUndefined();
});

import {
  createConfirmationBatch,
  type ConfirmationCommand,
} from '../plugins/calendar/confirmation-batch.js';

it('confirms only the frozen displayed occurrence, version and key for each schedule', async () => {
  // Reading live schedules during execution would incorrectly include the newly exposed backlog.
  const displayed = [
    { scheduleId: 'payment', date: '2026-10-01', expectedVersion: 3 },
    { scheduleId: 'transfer', date: '2026-10-02', expectedVersion: 7 },
  ];
  let key = 0;
  const batch = createConfirmationBatch(displayed, () => `key-${++key}`);
  displayed[0]!.date = '2026-10-03';
  displayed[0]!.expectedVersion = 9;
  displayed.push({ scheduleId: 'newly-visible', date: '2026-10-04', expectedVersion: 1 });
  const posted: ConfirmationCommand[] = [];
  await batch.run((command) => {
    posted.push(command);
    return Promise.resolve();
  });
  expect(posted).toEqual([
    { scheduleId: 'payment', date: '2026-10-01', expectedVersion: 3, key: 'key-1' },
    { scheduleId: 'transfer', date: '2026-10-02', expectedVersion: 7, key: 'key-2' },
  ]);
  expect(batch.completed).toBe(2);
  expect(batch.total).toBe(2);
});

it('stops on an unknown response and retries that exact command without repeating completed writes', async () => {
  // Restarting the loop at zero or replacing a retry key could create duplicate writes.
  let key = 0;
  const batch = createConfirmationBatch(
    [
      { scheduleId: 'first', date: '2026-10-01', expectedVersion: 1 },
      { scheduleId: 'unknown', date: '2026-10-02', expectedVersion: 2 },
      { scheduleId: 'last', date: '2026-10-03', expectedVersion: 3 },
    ],
    () => `key-${++key}`,
  );
  const attempted: ConfirmationCommand[] = [];
  let loseResponse = true;
  const write = (command: ConfirmationCommand) => {
    attempted.push(command);
    if (command.scheduleId === 'unknown' && loseResponse) {
      loseResponse = false;
      return Promise.reject(new Error('response lost after possible commit'));
    }
    return Promise.resolve();
  };
  await expect(batch.run(write)).rejects.toThrow('response lost');
  expect(batch.completed).toBe(1);
  expect(attempted.map((command) => command.scheduleId)).toEqual(['first', 'unknown']);
  await batch.run(write);
  expect(attempted).toEqual([
    { scheduleId: 'first', date: '2026-10-01', expectedVersion: 1, key: 'key-1' },
    { scheduleId: 'unknown', date: '2026-10-02', expectedVersion: 2, key: 'key-2' },
    { scheduleId: 'unknown', date: '2026-10-02', expectedVersion: 2, key: 'key-2' },
    { scheduleId: 'last', date: '2026-10-03', expectedVersion: 3, key: 'key-3' },
  ]);
  expect(attempted[1]).toBe(attempted[2]);
  expect(batch.completed).toBe(3);
  await batch.run(write);
  expect(attempted).toHaveLength(4);
});

it('shares an in-flight run so repeated activation cannot submit a queued occurrence twice', async () => {
  // Allowing overlapping loops could write the same first occurrence twice before completion advances.
  const batch = createConfirmationBatch(
    [{ scheduleId: 'payment', date: '2026-10-01', expectedVersion: 1 }],
    () => 'stable-key',
  );
  let release!: () => void;
  const response = new Promise<void>((resolve) => {
    release = resolve;
  });
  const posted: ConfirmationCommand[] = [];
  const write = async (command: ConfirmationCommand) => {
    posted.push(command);
    await response;
  };
  const first = batch.run(write);
  const second = batch.run(write);
  expect(posted).toHaveLength(1);
  release();
  await Promise.all([first, second]);
  expect(posted).toHaveLength(1);
  expect(batch.completed).toBe(1);
});

import type { ListSchedules200TransferSchedulesItem } from '../api/generated/valtally.js';
import { scheduleEditSeed, scheduleReplacementBody } from '../plugins/calendar/schedule-edit.js';

const schedule: ListSchedules200TransferSchedulesItem = {
  id: 'old',
  version: 4,
  mode: 'confirmation',
  frequency: 'monthly',
  archived: false,
  end_date: '2027-12-31',
  next_date: '2026-11-30',
  category_name: '',
  account_name: 'Source',
  destination_account_name: 'Destination',
  asset_code: 'EUR',
  decimal_places: 2,
  destination_asset_code: 'USD',
  destination_decimal_places: 2,
  occurrences: [],
  transaction: {
    source_account_id: 'source',
    destination_account_id: 'destination',
    source_amount: { asset_id: 'eur', quantity: '9007199254740993.12' },
    destination_amount: { asset_id: 'usd', quantity: '12.34' },
    effective_date: '2026-01-31',
    fee: { asset_id: 'eur', quantity: '0.12', category_id: 'fees', included_in_source: false },
    tags: ['Draft tag'],
    tag_ids: ['tag'],
    merchant: 'Synthetic shop',
    comment: 'Saved comment',
    participant_id: 'person',
    custom_fields: [{ field_id: 'field', option_id: 'option' }],
  },
};
it('seeds the next payment with exact command quantities rather than journal total-debit math', () => {
  const seed = scheduleEditSeed(schedule, new Map([['tag', 'Saved tag']]), 'Fees');
  expect(seed?.sourceQuantity).toBe('9007199254740993.12');
  expect(seed?.date).toBe(schedule.next_date);
  expect(seed?.fee).toEqual(schedule.transaction.fee);
  expect(seed?.destinationQuantity).toBe('12.34');
  expect(seed?.selectedTags).toEqual([{ id: 'tag', name: 'Saved tag' }]);
  expect(seed?.tags).toEqual(['Draft tag']);
  expect(seed?.participantId).toBe('person');
  expect(seed?.customFields).toEqual([{ field_id: 'field', option_id: 'option' }]);
  expect(seed?.id).toBe(schedule.id);
  expect(seed?.frequency).toBe(schedule.frequency);
  expect(seed?.endDate).toBe(schedule.end_date);
  expect(scheduleEditSeed({ ...schedule, archived: true }, new Map())).toBeUndefined();
});
it('binds one replacement request to the saved source version without posting or reusing its identity', () => {
  const body = scheduleReplacementBody(schedule, {
    transaction: schedule.transaction,
    frequency: 'monthly',
    mode: 'automatic',
    archived: false,
    expected_version: 0,
    end_date: null,
  });
  expect(body).toMatchObject({
    replaces_schedule_id: 'old',
    expected_replaced_version: 4,
    expected_version: 0,
    mode: 'automatic',
    end_date: null,
  });
  expect(body.transaction).toBe(schedule.transaction);
  expect(body).not.toHaveProperty('action');
  expect(body).not.toHaveProperty('idempotency_key');
});

it('fetches one selected month, reuses a fresh previous month and follows only that month’s continuation', async () => {
  const requests: string[] = [];
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const params = new URL(
      input instanceof Request ? input.url : input,
      'https://synthetic.invalid',
    ).searchParams;
    requests.push(
      [params.get('view'), params.get('month'), params.get('cursor')].filter(Boolean).join('/'),
    );
    const more = params.get('month') === '2026-09' && !params.has('cursor');
    return Promise.resolve(
      Response.json({
        schedules: [],
        transfer_schedules: [],
        next_cursor: more ? 'next' : null,
        ...(more ? { has_schedules: true } : {}),
      }),
    );
  });
  const client = new QueryClient();
  try {
    await client.fetchQuery(calendarQuery('space', 'month', '2026-08'));
    const september = await client.fetchQuery(calendarQuery('space', 'month', '2026-09'));
    await client.fetchQuery(calendarQuery('space', 'month', '2026-08'));
    expect(september.hasSchedules).toBe(true);
    expect(requests).toEqual(['month/2026-08', 'month/2026-09', 'month/2026-09/next']);
  } finally {
    transport.mockRestore();
    client.clear();
  }
});

it('imports only missing journal settings with verifiable actor ownership', async () => {
  const { legacyDisplayPatch } = await import('./legacy-display.js');
  const actor = '00000000-0000-4000-8000-000000000001';
  const space = '00000000-0000-4000-8000-000000000002';
  const legacy = new Map([
    [
      `valtally.journal-display.${actor}.${space}`,
      JSON.stringify({ columns: ['amount'], pageSize: 25, period: 'custom', from: '2026-10-01' }),
    ],
    [`valtally.account-group.${space}.money`, 'true'],
    [`valtally.account-group.${space}.property`, 'false'],
  ]);
  const storage = { getItem: (key: string) => legacy.get(key) ?? null };
  expect(
    legacyDisplayPatch(storage, actor, space, {
      version: 2,
      journal: { pageSize: 100, from: null },
      account_groups: { money: false },
    }),
  ).toEqual({
    journal: { columns: ['amount'], period: 'custom' },
  });
  expect(legacyDisplayPatch(storage, space, space, { version: 0 })).toBeUndefined();
  expect(legacyDisplayPatch(storage, actor, actor, { version: 0 })).toBeUndefined();
});
