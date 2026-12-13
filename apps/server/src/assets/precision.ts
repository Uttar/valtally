/**
 * What the runtime's own CLDR data says about a currency.
 *
 * Precision is read from the currency rather than accepted from a caller: the number of
 * minor-unit digits is a property of the money, not a preference, and the yen having
 * none while the dinar has three is exactly the kind of fact a hand-kept table gets
 * wrong. Nothing here converts an amount; it only describes how many digits one has.
 */

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));

export function isKnownCurrency(code: string): boolean {
  return CURRENCIES.has(code);
}

/** The minor-unit digits CLDR records for this currency. */
export function currencyDecimalPlaces(code: string): number {
  const { maximumFractionDigits } = new Intl.NumberFormat('en', {
    style: 'currency',
    currency: code,
  }).resolvedOptions();
  if (maximumFractionDigits === undefined) {
    // Unreachable for a currency the runtime just said it knows, and worth failing on
    // rather than defaulting: a guessed precision is a wrong amount later.
    throw new Error('the runtime reports no minor unit for a currency it knows');
  }
  return maximumFractionDigits;
}
