import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { describe, expect, it, vi } from 'vitest';
import type { AccountAsset, GetValuation200, Space } from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';
import {
  fitSummaryAmount,
  SummaryAmount,
  useDisplayMoney,
  ValuationProvider,
} from './display-money.js';
import { localToday } from './journal-period.js';
import { CategoryChart, TrendChart, type ChartCategory } from '../plugins/reports/charts.js';
import { CategoryDecoration } from './category-appearance.js';

describe('category decoration', () => {
  it.each([null, undefined, 'unknown'])(
    'keeps the saved color without a known icon: %s',
    (icon) => {
      const html = renderToStaticMarkup(
        createElement(CategoryDecoration, {
          ...(icon === undefined ? {} : { icon }),
          color: '#12aBcD',
        }),
      );
      expect(html).toContain('background-color:#12aBcD');
      expect(html).toContain('aria-hidden="true"');
      expect(html).not.toContain('<svg');
      expect(html).not.toContain('data-category-icon');
    },
  );

  it.each([null, '#12aBcD'])('retains the icon with optional color: %s', (color) => {
    const html = renderToStaticMarkup(createElement(CategoryDecoration, { icon: 'food', color }));
    expect(html).toContain('data-category-icon="food"');
    expect(html).toContain('<svg');
    if (color) expect(html).toContain(`background-color:${color}`);
    else expect(html).not.toContain('background-color');
  });

  it.each([null, undefined, '', 'invalid'])('omits an empty or invalid appearance: %s', (color) => {
    expect(
      renderToStaticMarkup(
        createElement(CategoryDecoration, {
          icon: null,
          ...(color === undefined ? {} : { color }),
        }),
      ),
    ).toBe('');
  });
});

describe('summary amount font fitting', () => {
  function fixture(width: number, lineWidths: number[], baseFontSize = 24) {
    const style = {
      fontSize: '',
      removeProperty: () => {
        style.fontSize = '';
      },
    };
    const value = { style, clientWidth: width };
    const content = {
      get scrollWidth() {
        const size = style.fontSize ? Number.parseFloat(style.fontSize) : baseFontSize;
        return Math.ceil((Math.max(...lineWidths) * size) / baseFontSize);
      },
    };
    const fit = (minimum = 12) => {
      vi.stubGlobal('getComputedStyle', () => ({ fontSize: `${baseFontSize}px` }));
      try {
        return fitSummaryAmount(value as unknown as HTMLElement, content as HTMLElement, minimum);
      } finally {
        vi.unstubAllGlobals();
      }
    };
    return {
      value,
      content,
      fit,
      setBaseFontSize: (size: number) => {
        baseFontSize = size;
      },
    };
  }

  it('fits the widest monetary line, including a wider equivalent', () => {
    const { value, content, fit } = fixture(180, [240, 280]);
    expect(fit()).toBe(false);
    expect(content.scrollWidth).toBeLessThanOrEqual(180);
    expect(Number.parseFloat(value.style.fontSize)).toBeGreaterThan(15);
    expect(Number.parseFloat(value.style.fontSize)).toBeLessThan(16);
  });

  it('restores ordinary typography when the container grows or the value shortens', () => {
    const widths = [280];
    const { value, fit } = fixture(180, widths);
    fit();
    value.clientWidth = 320;
    expect(fit()).toBe(false);
    expect(value.style.fontSize).toBe('');
    value.clientWidth = 180;
    fit();
    widths[0] = 100;
    expect(fit()).toBe(false);
    expect(value.style.fontSize).toBe('');
  });

  it('remeasures inherited typography instead of shrinking an already fitted size', () => {
    const { value, fit, setBaseFontSize } = fixture(180, [280]);
    fit();
    const first = value.style.fontSize;
    fit();
    expect(value.style.fontSize).toBe(first);
    setBaseFontSize(32);
    fit();
    expect(Number.parseFloat(value.style.fontSize)).toBeGreaterThan(20);
  });

  it('retains a readable size and reports when an extreme value needs inline scrolling', () => {
    const { value, fit } = fixture(100, [1000]);
    expect(fit(16)).toBe(true);
    expect(value.style.fontSize).toBe('16px');
  });

  it('does not enlarge already small text', () => {
    const { value, fit } = fixture(100, [200], 10);
    expect(fit()).toBe(true);
    expect(value.style.fontSize).toBe('10px');
  });

  it('leaves hidden containers ready for a later width measurement', () => {
    const { value, fit } = fixture(0, [280]);
    expect(fit()).toBe(false);
    expect(value.style.fontSize).toBe('');
    value.clientWidth = 180;
    expect(fit()).toBe(false);
    expect(Number.parseFloat(value.style.fontSize)).toBeLessThan(24);
  });

  it.each(['-EUR\u00a0123,456,789.01', '-123\u00a0456\u00a0789,01\u00a0EUR'])(
    'renders the exact localized amount once without a disclosure: %s',
    (amount) => {
      const html = renderToStaticMarkup(
        createElement(SummaryAmount, { children: createElement('bdi', null, amount) }),
      );
      expect(html.split(amount)).toHaveLength(2);
      expect(html).not.toContain('<details');
      expect(html).not.toContain('<summary');
    },
  );
});

// The production Babel plugin supplies message IDs; mirror that extraction boundary
// for this node-only render without changing the real Intl formatter.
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

const eur: AccountAsset = {
  id: 'eur',
  code: 'EUR',
  kind: 'fiat',
  decimal_places: 2,
  display_precision: 2,
  network: null,
  contract_address: null,
};
const usd: AccountAsset = { ...eur, id: 'usd', code: 'USD' };
function renderCategoryChart(rows: ChartCategory[], total: string, showAllCategories = false) {
  return renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: 'en' },
      createElement(CategoryChart, {
        rows,
        total,
        showAllCategories,
        asset: eur,
        title: 'Spending',
        otherLabel: 'Other',
        selected: undefined,
        onSelect: () => undefined,
      }),
    ),
  );
}
it('renders exact large category proportions and finite zero-total geometry', () => {
  const render = (amount: string, total: string) =>
    renderCategoryChart([{ id: 'category', name: 'Synthetic', amount }], total);
  expect(render('9007199254740993.01', '18014398509481986.02')).toContain('width:50%');
  const empty = render('0', '0');
  expect(empty).toContain('width:0%');
  expect(empty).not.toMatch(/NaN|Infinity/);
});
it('shows the same total with either the exact remainder or its individual categories', () => {
  const rows = [...Array<string>(8).fill('1'), '0.12', '0.08'].map((amount, index) => ({
    id: String(index + 1),
    name: `Category ${index + 1}`,
    amount,
  }));
  const grouped = renderCategoryChart(rows, '8.2');
  expect(grouped).toContain('Other: EUR\u00a00.20');
  expect(grouped).not.toContain('Category 9');
  expect(grouped).toContain('EUR\u00a08.20');
  const expanded = renderCategoryChart(rows, '8.2', true);
  expect(expanded).toContain('Category 9: EUR\u00a00.12');
  expect(expanded).toContain('Category 10: EUR\u00a00.08');
  expect(expanded).not.toContain('Other');
  expect(expanded).toContain('EUR\u00a08.20');
});
const space: Space = {
  id: 'synthetic',
  name: 'Synthetic',
  timezone: 'UTC',
  default_locale: 'en',
  base_asset: eur,
  created_at: '2026-09-19T00:00:00Z',
  updated_at: '2026-09-19T00:00:00Z',
};
it.each(['expense', 'income', 'cashflow'] as const)(
  'describes only displayed time chart series in %s mode',
  (mode) => {
    const html = renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: 'en' },
        createElement(TrendChart, {
          rows: [
            {
              key: '2026-09',
              label: 'Sep 2026',
              shortLabel: 'Sep',
              income: '3200',
              expense: '1178',
            },
          ],
          asset: eur,
          incomeLabel: 'Income',
          expenseLabel: 'Spending',
          onSelect: () => undefined,
          ...{ mode },
        }),
      ),
    );
    if (mode !== 'income') expect(html).toContain('Spending EUR');
    if (mode !== 'expense') expect(html).toContain('Income EUR');
    if (mode === 'expense') expect(html).not.toContain('Income');
    if (mode === 'income') expect(html).not.toContain('Spending');
    expect(html).not.toContain('Income EUR 0.00');
    expect(html).not.toContain('Spending EUR 0.00');
  },
);
function render(
  quantity: string,
  asset: AccountAsset,
  rate: string | null | undefined,
  inverse = false,
  locale = 'en',
  source = 'Synthetic',
  text = false,
) {
  const client = new QueryClient();
  if (rate !== undefined) {
    const valuation: GetValuation200 = {
      asset: eur,
      date: localToday('UTC'),
      rates: [
        {
          asset,
          pricing_code: source === 'Identity' ? eur.code : asset.code,
          configuration: {
            source: 'automatic',
            version: 1,
            quote_asset_id: null,
            rate: null,
            observed_at: null,
          },
          quote: rate === null ? null : { rate, inverse, date: localToday('UTC'), source },
        },
      ],
    };
    client.setQueryData(spaceQueryKey(space.id, 'valuation', eur.id, localToday('UTC')), valuation);
  }
  function Amount() {
    const money = useDisplayMoney();
    return text ? money(quantity, asset, locale, true) : money(quantity, asset, locale);
  }
  const result = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        IntlProvider,
        { locale, defaultLocale: locale },
        createElement(ValuationProvider, { space, children: createElement(Amount) }),
      ),
    ),
  );
  client.clear();
  return result;
}
describe('account currency presentation', () => {
  it.each(['en', 'ru', 'fr'])(
    'places the original first and the estimate in a secondary element in %s',
    (locale) => {
      const html = render('12', usd, '0.5', false, locale);
      const original = locale !== 'en' ? '12,00\u00a0USD' : 'USD\u00a012.00';
      const converted = locale !== 'en' ? '6,00\u00a0EUR' : 'EUR\u00a06.00';
      expect(html).toMatch(
        new RegExp(`<bdi>${original}</bdi><bdi class="[^"]*secondary[^"]*">≈ ${converted}</bdi>`),
      );
      expect(render('12', usd, '0.5', false, locale, 'Synthetic', true)).toBe(
        `${original} · ≈ ${converted}`,
      );
    },
  );
  it('does not duplicate amounts already in the primary currency', () => {
    const html = render('12', eur, '0.5');
    expect(html).not.toContain('secondary');
    expect(html).not.toContain('≈');
  });
  it.each(['en', 'ru', 'fr'])('shows imported primary-currency amounts once in %s', (locale) => {
    const imported: AccountAsset = {
      ...eur,
      id: 'imported-eur',
      code: 'VTU000001',
      kind: 'crypto',
      network: 'disposable-test',
      short_designation: 'EUR',
      decimal_places: 8,
    };
    const expected = locale !== 'en' ? '-12,12345678\u00a0EUR' : '-EUR\u00a012.12345678';
    for (const text of [false, true]) {
      const html = render('-12.12345678', imported, '1', false, locale, 'Identity', text);
      expect(html).toBe(text ? expected : `<bdi>${expected}</bdi>`);
    }
  });
  it.each(['Synthetic', 'Manual'])(
    'keeps foreign-currency originals at a unit %s rate',
    (source) => {
      for (const text of [false, true]) {
        const html = render('12', usd, '1', false, 'en', source, text);
        expect(html).toContain('≈');
        expect(html).toContain('EUR');
        expect(html).toContain('USD');
      }
    },
  );
  it.each([null, undefined])(
    'keeps unvalued originals explicit, including failed/loading rates',
    (rate) => {
      const html = render('12', usd, rate);
      expect(html).toContain('12.00');
      expect(html).toContain('Rate unavailable');
      expect(html).not.toContain('≈');
    },
  );
  it('preserves exact large values and uses half-even rounding for inverse rates', () => {
    expect(render('9007199254740993', usd, '1')).toContain('9,007,199,254,740,993.00');
    expect(render('0.01', usd, '2', true)).toMatch(/0\.01.*secondary.*≈.*0\.00/s);
    expect(render('-0.03', usd, '2', true)).toMatch(/-USD\s0\.03.*secondary.*≈ -EUR\s0\.02/s);
  });
  it('formats both monetary lines with the selected locale', () => {
    expect(render('12.34', usd, '0.5', false, 'ru')).toMatch(/12,34.*secondary.*≈.*6,17/s);
  });
});

it('the reusable reference conversion preserves half-even and inverse precision for overview payment totals', async () => {
  const { convertDisplayQuantity } = await import('./display-conversion.js');
  expect(convertDisplayQuantity('0.01', usd, eur, { rate: '0.5' })).toBe('0');
  expect(convertDisplayQuantity('0.03', usd, eur, { rate: '0.5' })).toBe('0.02');
  expect(convertDisplayQuantity('-0.03', usd, eur, { rate: '0.5' })).toBe('-0.02');
  expect(
    convertDisplayQuantity('9007199254740993.01', usd, eur, { rate: '2', inverse: true }),
  ).toBe('4503599627370496.5');
});

it('values all upcoming events once, beyond five rows, and explicitly retains missing quote information', async () => {
  const { upcomingPayments, valueUpcoming } = await import('./overview-data.js');
  const schedule = (id: string, assetId: string, code: string, quantity: string) =>
    ({
      id,
      archived: false,
      next_date: '2026-10-03',
      asset_code: code,
      decimal_places: 2,
      transaction: { direction: 'expense', amount: { asset_id: assetId, quantity } },
      occurrences: [{ effective_date: '2026-10-03', status: 'planned', journal_entry_id: null }],
    }) as import('../api/generated/valtally.js').ListSchedules200SchedulesItem;
  const payments = upcomingPayments(
    [
      ...Array.from({ length: 6 }, (_, i) => schedule(String(i), 'eur', 'EUR', '0.01')),
      schedule('usd', 'usd', 'USD', '0.03'),
      schedule('missing', 'unknown', 'SYN', '100'),
    ],
    '2026-10-03',
  ).payments;
  const valuation = {
    asset: eur,
    date: '2026-10-03',
    rates: [
      { asset: eur, quote: { rate: '1', inverse: false, date: '2026-10-03', source: 'Identity' } },
      {
        asset: usd,
        quote: { rate: '0.5', inverse: false, date: '2026-10-03', source: 'Synthetic' },
      },
    ],
  } as GetValuation200;
  expect(payments).toHaveLength(8);
  expect(valueUpcoming(payments, valuation)).toEqual({ quantity: '0.08', missing: ['SYN'] });
});
