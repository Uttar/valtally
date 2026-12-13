import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { canBulkEdit } from './journal-days.js';
import { journalColumnOrder } from './journal-preferences.js';
import type { ListJournal200OperationsItem as Operation } from '../api/generated/valtally.js';
// The production Babel plugin supplies message IDs for these descriptors.
vi.mock('react-intl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-intl')>();
  return {
    ...actual,
    defineMessages: (messages: Record<string, { defaultMessage: string }>) =>
      Object.fromEntries(
        Object.entries(messages).map(([key, value]) => [
          key,
          { ...value, id: value.defaultMessage },
        ]),
      ),
  };
});
const row = (id: string, date: string) =>
  ({
    id,
    effective_date: date,
    state: 'posted',
    kind: 'expense',
    category: { id: 'category', name: 'Food' },
    legs: [{}],
  }) as Operation;
it('selects only operations supported by the existing bulk correction contract', () => {
  const r = row('a', '2026-04-01');
  expect(canBulkEdit(r)).toBe(true);
  for (const invalid of [
    { ...r, kind: 'transfer' },
    { ...r, state: 'deleted' },
    { ...r, category: null },
    { ...r, legs: [{}, {}] },
  ])
    expect(canBulkEdit(invalid as Operation)).toBe(false);
});

it('renders positive income and both transfer signs through exact money formatting', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { IntlProvider } = await import('react-intl');
  const { JournalDays } = await import('./journal-days.js');
  const asset = {
    id: 'eur',
    code: 'EUR',
    kind: 'fiat' as const,
    decimal_places: 2,
    display_precision: 2,
    network: null,
    contract_address: null,
  };
  const base = {
    ...row('income', '2026-04-01'),
    revision_id: 'revision',
    kind: 'income' as const,
    tags: [],
    comment: 'Synthetic note',
    category: { id: 'category', name: 'Synthetic gift', icon: 'gift' as const },
    legs: [
      {
        account_id: 'bank',
        account_name: 'Bank',
        account_icon_url: `/assets/service-icons/${'a'.repeat(64)}.png`,
        asset,
        quantity: '1000',
      },
    ],
  };
  const client = new QueryClient();
  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        IntlProvider,
        { locale: 'en' },
        createElement(JournalDays, {
          filters: { order: 'desc', comment: 'Synthetic' },
          columns: ['category', 'comment', 'accounts', 'amount'],
          columnOrder: [
            'amount',
            ...journalColumnOrder.filter((column) => column !== 'amount' && column !== 'date'),
            'date',
          ],
          filterColumn: 'comment',
          filterPanelId: 'column-filter',
          onSelectPage: () => {},
          onFilter: () => {},
          operations: [
            base,
            {
              ...base,
              id: 'transfer',
              kind: 'transfer',
              category: null,
              legs: [
                { ...base.legs[0]!, quantity: '-50' },
                {
                  ...base.legs[0]!,
                  account_id: 'saving',
                  account_icon_url: 'https://untrusted.example/icon.png',
                  quantity: '50',
                },
              ],
            },
          ],
          selected: new Set<string>(),
          onSelect: () => {},
          onOpen: () => {},
        }),
      ),
    ),
  );
  client.clear();
  expect(html).toContain('+EUR\u00a01,000.00');
  expect(html).toContain('-EUR\u00a050.00');
  expect(html).toContain('+EUR\u00a050.00');
  expect(html).toContain('<table');
  expect(html.match(/data-journal-operation=/g)).toHaveLength(2);
  expect(html).not.toContain('<li ');
  expect(html).toContain('data-category-icon="gift"');
  expect(html).toContain('Filter: Comment');
  expect(html).not.toContain('aria-haspopup="dialog"');
  expect(html).toContain('aria-expanded="true" aria-controls="column-filter"');
  expect(html).toContain(`/assets/service-icons/${'a'.repeat(64)}.png`);
  expect(html).toContain('width="20" height="20"');
  expect(html).not.toContain('https://untrusted.example');
  // Every row and its headers must follow the same order, including mandatory Date.
  const fields = [...html.matchAll(/data-journal-column="([^"]+)"/g)].map((match) => match[1]);
  expect(fields).toEqual(
    Array(3).fill(['amount', 'category', 'comment', 'accounts', 'date']).flat(),
  );
  expect(html).toContain('aria-describedby=');
  expect(html).toContain('aria-sort="descending"');
  expect(html).not.toContain('data-journal-column="tags"');
});
