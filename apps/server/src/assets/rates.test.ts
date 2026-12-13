import { expect, test } from 'vitest';
import { manualQuote, rateConfiguration } from './rates.js';
import { convertAtoms } from './valuation.js';
const asset = {
  id: 'usd',
  kind: 'fiat' as const,
  code: 'USD',
  decimalPlaces: 2,
  displayPrecision: 2,
  network: null,
  contractAddress: null,
};
const target = { ...asset, id: 'eur', code: 'EUR' };
const row = {
  rate_source: 'manual' as const,
  rate_version: 2,
  manual_quote_asset_id: 'eur',
  manual_rate_atoms: '12345678901234567890123456789',
  manual_rate_scale: 28,
  manual_rate_at: new Date('2026-09-21T10:00:00Z'),
};
test('manual valuation preserves decimal precision and exact orientation', () => {
  const quote = manualQuote(row, asset, target, new Date('2026-09-21T12:00:00Z'))!;
  expect(quote.rate).toBe('1.2345678901234567890123456789');
  expect(convertAtoms(100n, 2, 2, quote.rate, quote.inverse)).toBe(123n);
  expect(rateConfiguration(row)).toMatchObject({
    source: 'manual',
    version: 2,
    quote_asset_id: 'eur',
    rate: quote.rate,
  });
});
test('manual quotes expire, reject future timestamps and never move to a new reporting pair', () => {
  expect(manualQuote(row, asset, target, new Date('2026-09-28T10:00:00.001Z'))).toBeNull();
  expect(manualQuote(row, asset, target, new Date('2026-09-21T09:00:00Z'))).toBeNull();
  expect(
    manualQuote(row, asset, { ...target, id: 'rub' }, new Date('2026-09-21T12:00:00Z')),
  ).toBeNull();
  expect(
    manualQuote(row, { ...asset, kind: 'crypto' }, target, new Date('2026-09-22T10:00:00.001Z')),
  ).toBeNull();
});
