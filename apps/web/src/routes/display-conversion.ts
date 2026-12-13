import type { AccountAsset } from '../api/generated/valtally.js';

/** Existing reference valuation: exact integer arithmetic with half-even rounding. */
export function convertDisplayQuantity(
  quantity: string,
  asset: Pick<AccountAsset, 'decimal_places'>,
  target: Pick<AccountAsset, 'decimal_places'>,
  quote: { rate: string; inverse?: boolean; basis?: { numerator: string; denominator: string } },
) {
  const [integer, fraction = ''] = quantity.split('.');
  const atoms = BigInt(integer! + fraction.padEnd(asset.decimal_places, '0'));
  const [wholeRate, rateFraction = ''] = quote.rate.split('.');
  const mantissa = BigInt(wholeRate! + rateFraction),
    scale = 10n ** BigInt(rateFraction.length);
  const n = quote.basis ? BigInt(quote.basis.numerator) : mantissa;
  const d = quote.basis ? BigInt(quote.basis.denominator) : scale;
  const factor = quote.inverse ? d : n,
    divisor = quote.inverse ? n : d;
  const numerator = atoms * factor * 10n ** BigInt(target.decimal_places);
  const denominator = divisor * 10n ** BigInt(asset.decimal_places);
  const sign = numerator < 0n ? -1n : 1n;
  const magnitude = numerator * sign;
  const quotient = magnitude / denominator,
    remainder = magnitude % denominator;
  const rounded =
    quotient +
    (remainder * 2n > denominator || (remainder * 2n === denominator && quotient % 2n !== 0n)
      ? 1n
      : 0n);
  const digits = rounded.toString().padStart(target.decimal_places + 1, '0');
  const value = `${rounded && sign < 0n ? '-' : ''}${target.decimal_places ? `${digits.slice(0, -target.decimal_places)}.${digits.slice(-target.decimal_places)}` : digits}`;
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}
