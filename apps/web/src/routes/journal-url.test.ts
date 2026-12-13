import type { ListJournalParams } from '../api/generated/valtally.js';
import { describe, expect, it } from 'vitest';
import { readJournalUrl, writeJournalUrl } from './journal-url.js';

const id = '10000000-0000-4000-8000-000000000001';
describe('journal URL state', () => {
  it('round trips bounded filters, concrete dates and sorting without cursors or unrelated state loss', () => {
    const filters = {
      account_id: id,
      category_id: id,
      tag_id: id,
      person_id: id,
      field_id: id,
      option_id: id,
      search: 'Synthetic café & tea',
      from: '2026-09-01',
      to: '2026-09-30',
      order: 'asc' as const,
      state: 'deleted' as const,
      kind: 'expense' as const,
      cursor: 'private',
      summary_cursor: 'private',
    };
    const url = writeJournalUrl(
      new URLSearchParams('locale=ru&view=reports&cursor=old'),
      filters,
      'month',
    );
    expect(url.get('locale')).toBe('ru');
    expect(url.get('view')).toBe('reports');
    expect(url.has('cursor')).toBe(false);
    expect(url.has('summary_cursor')).toBe(false);
    const expected: ListJournalParams = { ...filters };
    delete expected.cursor;
    delete expected.summary_cursor;
    expect(readJournalUrl(url)).toEqual({ filters: expected, period: 'month' });
  });
  it('rejects duplicate, foreign-shaped, oversized and impossible query values before requesting the API', () => {
    const url = new URLSearchParams(
      `account_id=not-id&tag_id=${id}&tag=ambiguous&option_id=${id}&from=2026-02-30&to=2026-02-01&order=wrong&kind=wrong&state=wrong&search=${'x'.repeat(201)}`,
    );
    url.append('person_id', id);
    url.append('person_id', id);
    expect(readJournalUrl(url)).toEqual({
      filters: { order: 'desc', tag_id: id, to: '2026-02-01' },
      period: 'custom',
    });
    expect(readJournalUrl(new URLSearchParams('from=2026-09-02&to=2026-09-01')).filters).toEqual({
      order: 'desc',
      from: '2026-09-02',
      to: '2026-09-01',
    });
  });
  it('resolves Home to current all-date descending scope and preserves canonical back/forward states', () => {
    const first = writeJournalUrl(
      new URLSearchParams('locale=en'),
      { account_id: id, order: 'asc' },
      'all',
    );
    const second = writeJournalUrl(first, { state: 'deleted' }, 'all');
    expect(readJournalUrl(first).filters).toEqual({ order: 'asc', account_id: id });
    expect(readJournalUrl(second).filters).toEqual({ order: 'desc', state: 'deleted' });
    first.set('view', 'home');
    expect(readJournalUrl(first)).toEqual({ filters: { order: 'desc' }, period: 'all' });
  });
  it('does not label arbitrary or partial date bounds as a complete preset', () => {
    expect(readJournalUrl(new URLSearchParams('period=month')).period).toBe('custom');
    expect(readJournalUrl(new URLSearchParams('period=all&from=2026-09-01')).period).toBe('custom');
    expect(
      readJournalUrl(new URLSearchParams('period=month&from=2026-09-02&to=2026-09-30')).period,
    ).toBe('custom');
  });
});

it('round trips Overview category unions, unassigned and fee-inclusive expense filters', () => {
  const filters = {
    kind: 'expense' as const,
    exclude_category_ids: id,
    uncategorized: false,
    include_transfer_fees: true,
    from: '2026-10-01',
    to: '2026-10-03',
    order: 'desc' as const,
  };
  expect(readJournalUrl(writeJournalUrl(new URLSearchParams(), filters, 'custom'))).toEqual({
    filters,
    period: 'custom',
  });
  expect(readJournalUrl(new URLSearchParams('uncategorized=true')).filters.uncategorized).toBe(
    true,
  );
  expect(
    readJournalUrl(new URLSearchParams('uncategorized=anything&exclude_category_ids=bad')).filters,
  ).toEqual({ order: 'desc' });
  expect(
    readJournalUrl(new URLSearchParams('exclude_category_ids=' + Array(6).fill(id).join(',')))
      .filters.exclude_category_ids,
  ).toBeUndefined();
});
