import { expect, it } from 'vitest';
import { historicalInstant } from './historical-rates.js';
import { convertAtoms } from './valuation.js';
import { marketQuote, type MarketObservation } from './market-model.js';

it('applies historical freshness and future cutoffs to the live shared market quote owner', () => {
  const source = { kind: 'fiat' as const, code: 'EUR', network: null, contractAddress: null };
  const target = { ...source, code: 'USD' };
  const cutoff = new Date('2026-04-15T22:00:00Z');
  const row: MarketObservation = {
    instrumentId: 'fiat:EUR',
    series: 'historical',
    day: '2026-04-15',
    rate: '0.8',
    inverse: true,
    source: 'Frankfurter',
    observedAt: new Date('2026-04-15T00:00:00Z'),
    fetchedAt: cutoff,
  };
  expect(marketQuote(source, target, [row], cutoff, 'historical', 86400)).not.toBeNull();
  expect(marketQuote(source, target, [row], cutoff, 'historical', 3600)).toBeNull();
  expect(
    marketQuote(
      source,
      target,
      [{ ...row, observedAt: new Date('2026-04-16T00:00:00Z') }],
      cutoff,
      'historical',
      86400,
    ),
  ).toBeNull();
  expect(
    marketQuote(source, target, [{ ...row, series: 'current' }], cutoff, 'historical', 86400),
  ).toBeNull();
});

it('accepts only finite canonical millisecond UTC observation instants in supported years', () => {
  expect(historicalInstant('2026-09-15T12:00:00.123Z').toISOString()).toBe(
    '2026-09-15T12:00:00.123Z',
  );
  for (const value of [
    '2026-09-15T12:00:00Z',
    '2026-02-30T12:00:00.000Z',
    '2026-09-15T12:00:00.123456Z',
    '2026-09-15T12:00:00.000+01:00',
    '0000-01-01T00:00:00.000Z',
  ])
    expect(() => historicalInstant(value)).toThrow('validation_failed');
});
it('inverts the exact decimal rational with signed half-even target rounding', () => {
  expect(convertAtoms(-900719925474099301n, 2, 2, '3', true)).toBe(-300239975158033100n);
  expect(convertAtoms(101n, 2, 2, '2', true)).toBe(50n);
  expect(convertAtoms(103n, 2, 2, '2', true)).toBe(52n);
  expect(convertAtoms(-103n, 2, 2, '2', true)).toBe(-52n);
  expect(convertAtoms(1n, 0, 30, '3', true)).toBe(333333333333333333333333333333n);
});
