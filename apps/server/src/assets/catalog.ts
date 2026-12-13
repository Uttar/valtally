import { currencyDecimalPlaces } from './precision.js';

/** Reference definitions only: reading the catalog never creates space-owned assets. */
export function currencyCatalog() {
  return [
    ...Intl.supportedValuesOf('currency').map((code) => ({
      code,
      kind: 'fiat' as const,
      decimal_places: currencyDecimalPlaces(code),
      display_precision: currencyDecimalPlaces(code),
      network: null,
      contract_address: null,
    })),
    {
      code: 'BTC',
      kind: 'crypto' as const,
      decimal_places: 8,
      display_precision: 8,
      network: 'bitcoin',
      contract_address: null,
    },
    {
      code: 'ETH',
      kind: 'crypto' as const,
      decimal_places: 18,
      display_precision: 18,
      network: 'ethereum',
      contract_address: null,
    },
  ];
}
