import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { expect, it, vi } from 'vitest';
vi.mock('../build-info.js', () => ({ applicationBuild: 'synthetic' }));
import type { AccountAsset, GetValuation200RatesItem } from '../api/generated/valtally.js';
import { RateRow } from './exchange-rates.js';
import { convertDisplayQuantity } from './display-conversion.js';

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

const usd: AccountAsset = {
  id: 'usd',
  code: 'USD',
  kind: 'fiat',
  decimal_places: 2,
  display_precision: 2,
  network: null,
  contract_address: null,
};
it.each(['automatic', 'google', 'frankfurter', 'coinbase', 'manual'] as const)(
  'offers only system/custom and normalizes saved %s selection',
  (source) => {
    const row = {
      asset: usd,
      configuration: { source, version: 1, rate: '1.25', quote_asset_id: 'eur', observed_at: null },
      pricing_code: 'USD',
      quote: null,
    } as GetValuation200RatesItem;
    const html = renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: 'en' },
        createElement(RateRow, {
          spaceId: 'space',
          row,
          target: { ...usd, id: 'eur', code: 'EUR' },
          onSaved: async () => {},
        }),
      ),
    );
    expect(html.match(/<option /g)).toHaveLength(2);
    expect(html).toContain('System rate');
    expect(html).toContain('Custom rate');
    expect(html).toContain(`value="${source === 'manual' ? 'manual' : 'automatic'}" selected=""`);
    expect(html.includes('name="rate"')).toBe(source === 'manual');
  },
);
it('uses the exact system cross-rate basis for large displayed quantities', () => {
  expect(
    convertDisplayQuantity(
      '300000000000000000000000000000001.5',
      { decimal_places: 1 },
      { decimal_places: 0 },
      { rate: '0.333333333333333333333333333333', basis: { numerator: '1', denominator: '3' } },
    ),
  ).toBe('100000000000000000000000000000000');
});
