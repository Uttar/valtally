import { createElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type { AccountAsset, Space } from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { Overview } from './overview.js';
import { CapitalHistory } from './capital-history.js';

vi.mock('../auth/session.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../auth/session.js')>()),
  useSession: () => ({ data: { data: { user: { id: 'synthetic-user' } } } }),
}));
const plugins = vi.hoisted(() => ({ property: true }));
vi.mock('../plugins/provider.js', () => ({
  usePluginEnabled: (id: string) => id === 'valtally-property' && plugins.property,
  usePlugins: () => ({ plugins: [] }),
}));
vi.mock('react-intl', async (original) => {
  const actual = await original<typeof import('react-intl')>();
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
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const asset: AccountAsset = {
  id: 'eur',
  code: 'EUR',
  kind: 'fiat',
  decimal_places: 2,
  display_precision: 2,
  network: null,
  contract_address: null,
};
const space: Space = {
  id: 'space-a',
  name: 'Synthetic',
  timezone: 'Europe/Paris',
  default_locale: 'en',
  base_asset: asset,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};
const emptyProperty = {
  count: '0',
  subtotal: '0',
  valuation_complete: true,
  missing_assets: [],
  categories: [],
};
function render(hidden = false, selectedSpace = space, failMonth = false, propertyOnly = false) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-03T12:00:00Z'));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) =>
      key === 'valtally.overview.hide-amounts.synthetic-user' ? String(hidden) : null,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const key = (family: string, ...extra: string[]) => spaceQueryKey(space.id, family, ...extra);
  client.setQueryData(key('overview-capital', asset.id, '2026-10-03'), {
    asset,
    capital: '9876543.21',
    valuation_complete: true,
    property: propertyOnly
      ? {
          count: '1',
          subtotal: '9876543.21',
          valuation_complete: true,
          missing_assets: [],
          categories: [
            {
              category: 'real_estate',
              count: '1',
              subtotal: '9876543.21',
              valuation_complete: true,
            },
          ],
        }
      : emptyProperty,
    groups: [
      {
        account_group: 'money',
        subtotal: propertyOnly ? '0' : '9876543.21',
        account_count: propertyOnly ? '0' : '1',
        valuation_complete: true,
        positions: [],
      },
    ],
  });
  const monthKey = key('overview-month', asset.id, '2026-10', '2026-10-03');
  client.setQueryData(monthKey, {
    asset,
    from: '2026-10-01',
    to: '2026-10-03',
    previous_from: '2026-09-01',
    previous_to: '2026-09-03',
    totals: { income: '1000', expense: '321.99', net: '678.01' },
    previous: { expense: '123.45', complete: true },
    categories: [{ id: 'food', name: 'Synthetic food', expense: '321.99' }],
    unvalued_assets: [],
    rates: [],
  });
  if (failMonth)
    client
      .getQueryCache()
      .find({ queryKey: monthKey })!
      .setState({ status: 'error', error: new Error('synthetic failure') });
  client.setQueryData(key('overview-recent', asset.id, '2026-10-03'), {
    operations: [
      {
        id: 'entry',
        effective_date: '2026-10-03',
        kind: 'expense',
        comment: 'Synthetic purchase',
        category: { name: 'Synthetic food' },
        legs: [
          { account_id: 'account', account_name: 'Synthetic account', asset, quantity: '-321.99' },
        ],
      },
    ],
  });
  client.setQueryData(
    spaceQueryKey(space.id, 'overview-history', asset.id, '2026-10-03', 6, space.timezone),
    {
      asset,
      history: { from: '2026-04-03', to: '2026-10-03', points: [] },
    },
  );
  client.setQueryData(key('overview-unassigned', '2026-10-03'), false);
  client.setQueryData(key('overview-import-attention'), false);
  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        IntlProvider,
        { locale: 'en' },
        createElement(
          MemoryRouter,
          {},
          createElement(Overview, {
            space: selectedSpace,
            onAdd: () => {},
            onOperation: () => {},
            onJournal: () => {},
          }),
        ),
      ),
    ),
  );
  client.clear();
  return html;
}
it('amounts remain visible even if the removed local privacy preference was set', () => {
  const html = render(true);
  expect(html).toContain('9,876,543.21');
  expect(html).toContain('321.99');
  expect(html).not.toContain('Hide amounts');
  expect(html).not.toContain('Amount hidden');
});
it('shows valued property and zero cash without the empty-account prompt in a property-only space', () => {
  const html = render(false, space, false, true);
  expect(html).toContain('Real estate');
  expect(html).toContain('/?view=property&amp;property_category=real_estate');
  expect(html).not.toContain('Start with an account');
  expect(html).toMatch(/Money in accounts:[\s\S]{0,32}0\.00/);
});
it('hides property tools without losing recorded value or showing the create-account prompt', () => {
  plugins.property = false;
  try {
    const html = render(false, space, false, true);
    expect(html).toContain('9,876,543.21');
    expect(html).not.toContain('overview-property');
    expect(html).not.toContain('view=property');
    expect(html).not.toContain('panel=imports');
    expect(html).not.toContain('panel=create');
  } finally {
    plugins.property = true;
  }
});

it('keeps the property card in reading and keyboard order on both layouts', () => {
  for (const narrow of [false, true]) {
    vi.stubGlobal('matchMedia', () => ({ matches: narrow }));
    try {
      const html = render(false, space, false, true);
      const property = html.indexOf('id="overview-property"');
      const month = html.indexOf('id="overview-month"');
      expect(property).toBeGreaterThan(html.indexOf('id="overview-capital"'));
      expect(property < month).toBe(narrow);
    } finally {
      vi.unstubAllGlobals();
    }
  }
});
it('a different space never renders cached amounts or descriptions from the previous space', () => {
  const html = render(false, { ...space, id: 'space-b' });
  expect(html).not.toContain('9,876,543.21');
  expect(html).not.toContain('Synthetic purchase');
  expect(html).toContain('Loading');
});
it('a failed monthly block preserves independent capital and recent operations', () => {
  const html = render(false, space, true);
  expect(html).toContain('Could not load this section');
  expect(html).toContain('9,876,543.21');
  expect(html).toContain('Synthetic purchase');
  expect(html).not.toContain('678.01');
  expect(html).toContain('History is not available yet');
});

it('offers one chart Tab stop and keeps every exact point in the date alternative', () => {
  const html = renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: 'en' },
      createElement(CapitalHistory, {
        requestedFrom: '2026-01-01',
        data: {
          asset,
          date: '2026-01-03',
          capital: '9007199254740993.14',
          valuation_complete: true,
          groups: [],
          property: emptyProperty,
          history: {
            from: '2026-01-01',
            to: '2026-01-03',
            points: [
              { date: '2026-01-01', value: '9007199254740993.12', missing_assets: [], rates: [] },
              { date: '2026-01-02', value: '9007199254740993.13', missing_assets: [], rates: [] },
              { date: '2026-01-03', value: '9007199254740993.14', missing_assets: [], rates: [] },
            ],
          },
        },
      }),
    ),
  );
  expect(html.match(/tabindex="0"/g)).toHaveLength(1);
  expect(html.match(/tabindex="-1"/g)).toHaveLength(2);
  expect(html.match(/<option/g)).toHaveLength(3);
  expect(html).toContain('9,007,199,254,740,993.12');
  expect(html).toContain('9,007,199,254,740,993.14');
});
