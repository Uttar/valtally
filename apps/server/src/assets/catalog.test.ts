import { describe, expect, it } from 'vitest';
import { currencyDecimalPlaces } from './precision.js';
import { currencyCatalog } from './catalog.js';
import { validateDefinition } from './service.js';

describe('currency reference catalog', () => {
  it('covers the server currency registry with exact minor-unit scales and native crypto', () => {
    const catalog = currencyCatalog();
    expect(catalog.filter((a) => a.kind === 'fiat').map((a) => a.code)).toEqual(
      Intl.supportedValuesOf('currency'),
    );
    expect(new Set(catalog.map((a) => a.code)).size).toBe(catalog.length);
    for (const [code, places] of [
      ['JPY', 0],
      ['EUR', 2],
      ['KWD', 3],
      ['BTC', 8],
      ['ETH', 18],
    ] as const) {
      expect(catalog.find((a) => a.code === code)).toMatchObject({
        decimal_places: places,
        display_precision: places,
      });
    }
    // CLDR still defines the fund unit's precision even when the runtime's active currency list omits it.
    expect(currencyDecimalPlaces('CLF')).toBe(4);
    for (const a of catalog)
      expect(
        validateDefinition({
          code: a.code,
          kind: a.kind,
          decimalPlaces: a.decimal_places,
          displayPrecision: a.display_precision,
          network: a.network,
          contractAddress: a.contract_address,
        }),
      ).toEqual([]);
  });
});
