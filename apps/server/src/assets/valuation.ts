import { isEffectiveDate } from '../ledger/effective-date.js';
import { fetchGoogleRate } from './google-finance.js';
/** Public reference prices, never transaction execution rates or financial payloads. */
import type { AssetIdentity } from './service.js';

export interface MarketRate {
  readonly observedAt?: string;
  readonly basis?: { readonly numerator: string; readonly denominator: string };
  readonly code: string;
  readonly rate: string;
  readonly date: string;
  readonly source: string;
  readonly inverse?: boolean;
}
const decimal = /^(?:0|[1-9]\d{0,47})(?:\.\d{1,30})?$/;
const positive = (value: string) => decimal.test(value) && /[1-9]/.test(value);

/** Rational multiplication, including inversion, with one half-even rounding. */
export function convertAtoms(
  atoms: bigint,
  sourceScale: number,
  targetScale: number,
  rate: string,
  inverse = false,
  basis?: MarketRate['basis'],
): bigint {
  if (!positive(rate)) throw new Error('invalid reference rate');
  const [integer, fraction = ''] = rate.split('.');
  const mantissa = BigInt(integer! + fraction);
  const scale = 10n ** BigInt(fraction.length);
  if (
    basis &&
    (!/^[1-9]\d{0,199}$/.test(basis.numerator) || !/^[1-9]\d{0,199}$/.test(basis.denominator))
  )
    throw new Error('invalid reference basis');
  const n = basis ? BigInt(basis.numerator) : mantissa;
  const d = basis ? BigInt(basis.denominator) : scale;
  const numerator = atoms * (inverse ? d : n) * 10n ** BigInt(targetScale);
  const denominator = (inverse ? n : d) * 10n ** BigInt(sourceScale);
  const sign = numerator < 0n ? -1n : 1n;
  const magnitude = numerator * sign;
  const quotient = magnitude / denominator;
  const remainder = magnitude % denominator;
  return (
    sign *
    (quotient +
      (remainder * 2n > denominator || (remainder * 2n === denominator && quotient % 2n !== 0n)
        ? 1n
        : 0n))
  );
}

function fiatRows(csv: string, base: string, strict: boolean): MarketRate[] {
  const [header, ...lines] = csv.trimEnd().split(/\r?\n/);
  if (header !== 'date,base,quote,rate') {
    if (strict) throw new Error('market_history_invalid');
    return [];
  }
  return lines.flatMap((line) => {
    const [date, receivedBase, code, rate] = line.split(',');
    if (
      !date ||
      !isEffectiveDate(date) ||
      receivedBase !== base ||
      !code ||
      !/^[A-Z]{3}$/.test(code) ||
      !rate ||
      !positive(rate)
    ) {
      if (strict) throw new Error('market_history_invalid');
      return [];
    }
    return [{ code, rate, date, source: 'Frankfurter' }];
  });
}

export function parseHistoricalFiatRates(csv: string, base: string): MarketRate[] {
  return fiatRows(csv, base, true);
}

export function parseFiatRates(csv: string, base: string, today: string): MarketRate[] {
  const now = Date.parse(today);
  return fiatRows(csv, base, false).filter(({ date }) => {
    const age = now - Date.parse(date);
    return age >= 0 && age <= 7 * 86400000;
  });
}

const cache = new Map<string, { expires: number; value: Promise<readonly MarketRate[]> }>();
const HOUR = 3600000;
async function cached(
  key: string,
  load: () => Promise<readonly MarketRate[]>,
): Promise<readonly MarketRate[]> {
  const existing = cache.get(key);
  if (existing && existing.expires > Date.now()) return existing.value;
  if (cache.size >= 512) cache.delete(cache.keys().next().value!);
  // Cache failures too: an unavailable provider must not be hammered on every view.
  const value = load().catch(() => []);
  cache.set(key, { expires: Date.now() + HOUR, value });
  return value;
}
export async function publicText(url: string): Promise<string> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
    headers: { Accept: 'text/plain' },
  });
  if (!response.ok || !response.body) throw new Error('reference prices unavailable');
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    for (let chunk = 0; chunk < 1024; chunk++) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      text += decoder.decode(value, { stream: true });
      if (text.length > 64000) throw new Error('reference response too large');
    }
    throw new Error('reference response too fragmented');
  } finally {
    await reader.cancel();
  }
}

export function supportedNativeCrypto(asset: AssetIdentity): boolean {
  return (
    asset.kind === 'crypto' &&
    asset.contractAddress === null &&
    ((asset.code === 'BTC' && (asset.network === null || asset.network === 'bitcoin')) ||
      (asset.code === 'ETH' && (asset.network === null || asset.network === 'ethereum')))
  );
}

export async function publicRates(
  assets: readonly AssetIdentity[],
  target: AssetIdentity,
  today: string,
  provider: 'automatic' | 'google' = 'automatic',
): Promise<readonly MarketRate[]> {
  if (provider === 'google') {
    if (target.kind !== 'fiat' || !/^[A-Z]{3}$/.test(target.code)) return [];
    const codes = [
      ...new Set(
        assets
          .filter(
            (asset) =>
              asset.kind === 'fiat' && /^[A-Z]{3}$/.test(asset.code) && asset.code !== target.code,
          )
          .map((asset) => asset.code),
      ),
    ];
    return (
      await Promise.all(
        codes.map((code) =>
          cached(`google:${code}:${target.code}:${today}`, () =>
            fetchGoogleRate(code, target.code),
          ),
        ),
      )
    ).flat();
  }
  if (supportedNativeCrypto(target)) {
    const sources = assets.filter(
      (asset) =>
        asset.id !== target.id &&
        ((asset.kind === 'fiat' && /^[A-Z]{3}$/.test(asset.code)) || supportedNativeCrypto(asset)),
    );
    const quotes = await Promise.all(
      sources.map((asset) => {
        if (asset.code === target.code)
          return Promise.resolve([
            { code: asset.code, rate: '1', date: today, source: 'Coinbase' },
          ]);
        const inverse = asset.kind === 'fiat';
        const base = inverse ? target.code : asset.code;
        const quote = inverse ? asset.code : target.code;
        return cached(`crypto-target:${base}:${quote}:${today}`, async () => {
          const body: unknown = JSON.parse(
            await publicText(`https://api.coinbase.com/v2/prices/${base}-${quote}/spot`),
          );
          const data = (body as { data?: { amount?: unknown; base?: unknown; currency?: unknown } })
            .data;
          if (
            data?.base !== base ||
            data.currency !== quote ||
            typeof data.amount !== 'string' ||
            !positive(data.amount)
          )
            return [];
          return [
            { code: asset.code, rate: data.amount, inverse, date: today, source: 'Coinbase' },
          ];
        });
      }),
    );
    return quotes.flat();
  }
  if (target.kind !== 'fiat' || !/^[A-Z]{3}$/.test(target.code)) return [];
  const fiat = assets.some((asset) => asset.kind === 'fiat' && asset.id !== target.id)
    ? await cached(`fiat:${target.code}:${today}`, async () =>
        parseFiatRates(
          await publicText(`https://api.frankfurter.dev/v2/rates.csv?base=${target.code}`),
          target.code,
          today,
        ).map((rate) => ({ ...rate, inverse: true })),
      )
    : [];
  const crypto = assets.filter(supportedNativeCrypto);
  const quotes = await Promise.all(
    crypto.map((asset) =>
      cached(`crypto:${asset.code}:${target.code}:${today}`, async () => {
        const body: unknown = JSON.parse(
          await publicText(`https://api.coinbase.com/v2/prices/${asset.code}-${target.code}/spot`),
        );
        const data = (body as { data?: { amount?: unknown; base?: unknown; currency?: unknown } })
          .data;
        if (
          data?.base !== asset.code ||
          data.currency !== target.code ||
          typeof data.amount !== 'string' ||
          !positive(data.amount)
        )
          return [];
        return [{ code: asset.code, rate: data.amount, date: today, source: 'Coinbase' }];
      }),
    ),
  );
  return [...fiat, ...quotes.flat()];
}
