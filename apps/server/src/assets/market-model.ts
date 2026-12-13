import type { AssetIdentity } from './service.js';
import { isKnownCurrency } from './precision.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';
import { convertAtoms, type MarketRate } from './valuation.js';
import type { CryptoAsset } from '../ingestion/crypto/model.js';

export const DAY = 86400000;
export type MarketSeries = 'current' | 'historical';
export interface MarketInstrument {
  id: string;
  kind: 'fiat' | 'crypto';
  code: string;
  chain: string | null;
  contract: string | null;
  coinId: string | null;
}
export interface MarketObservation {
  instrumentId: string;
  series: MarketSeries;
  day: string;
  rate: string;
  inverse: boolean;
  observedAt: Date;
  fetchedAt: Date;
  source: string;
  marketCap?: string | null;
  volume24h?: string | null;
}
export const utcDay = (at: Date) => at.toISOString().slice(0, 10);
export const dayAfter = (day: string, offset = 1) =>
  utcDay(new Date(Date.parse(day) + offset * DAY));
export function historyStart(kind: MarketInstrument['kind'], now: Date): string {
  if (kind === 'crypto') return dayAfter(utcDay(now), -364);
  const date = new Date(now);
  date.setUTCFullYear(date.getUTCFullYear() - 5);
  return utcDay(date);
}

const chains: Record<string, string> = {
  ethereum: 'eip155:1',
  arbitrum: 'eip155:42161',
  optimism: 'eip155:10',
  base: 'eip155:8453',
  polygon: 'eip155:137',
  bsc: 'eip155:56',
  avalanche: 'eip155:43114',
};
/** Only public, verified identity coordinates enter the installation catalogue. */
export function marketInstrument(
  asset: Pick<AssetIdentity, 'code' | 'kind' | 'network' | 'contractAddress'>,
): MarketInstrument | null {
  if (asset.kind === 'fiat')
    return isKnownCurrency(asset.code) && asset.network === null && asset.contractAddress === null
      ? {
          id: `fiat:${asset.code}`,
          kind: 'fiat',
          code: asset.code,
          chain: null,
          contract: null,
          coinId: null,
        }
      : null;
  if (asset.contractAddress !== null) {
    const chain =
      chains[asset.network ?? ''] ??
      (/^eip155:[1-9]\d{0,15}$/.test(asset.network ?? '') ? asset.network : null);
    if (!chain || !/^0x[0-9a-f]{40}$/i.test(asset.contractAddress)) return null;
    const contract = asset.contractAddress.toLowerCase();
    return {
      id: `${chain}:${contract}`,
      kind: 'crypto',
      code: 'TOKEN',
      chain,
      contract,
      coinId: null,
    };
  }
  const native =
    asset.code === 'BTC' && (asset.network === null || asset.network === 'bitcoin')
      ? ['bitcoin', 'bitcoin']
      : asset.code === 'ETH' && (asset.network === null || asset.network === 'ethereum')
        ? ['ethereum', 'ethereum']
        : asset.code === 'SOL' && asset.network === 'solana'
          ? ['solana', 'solana']
          : asset.code === 'TRX' && asset.network === 'tron'
            ? ['tron', 'tron']
            : null;
  return native
    ? {
        id: `native:${native[0]}`,
        kind: 'crypto',
        code: asset.code,
        chain: native[0]!,
        contract: null,
        coinId: native[1]!,
      }
    : null;
}
export function cryptoInstrument(instrument: MarketInstrument): CryptoAsset {
  return {
    id: instrument.id,
    chain: instrument.chain!,
    contract_address: instrument.contract,
    symbol: null,
    name: null,
    decimals: null,
    coingecko_id: instrument.coinId,
    logo_url: null,
  };
}
export function exactRateParts(rate: string): { atoms: string; scale: number } {
  if (!/^(?:0|[1-9]\d{0,47})(?:\.\d{1,30})?$/.test(rate) || !/[1-9]/.test(rate))
    throw new Error('invalid_market_rate');
  const [whole, fraction = ''] = rate.split('.');
  return { atoms: BigInt(whole! + fraction).toString(), scale: fraction.length };
}
function ratio(row: MarketObservation): [bigint, bigint] {
  const parts = exactRateParts(row.rate),
    atoms = BigInt(parts.atoms),
    scale = 10n ** BigInt(parts.scale);
  return row.inverse ? [scale, atoms] : [atoms, scale];
}
const usd = (at: Date, series: MarketSeries): MarketObservation => ({
  instrumentId: 'fiat:USD',
  series,
  day: utcDay(at),
  rate: '1',
  inverse: false,
  observedAt: at,
  fetchedAt: at,
  source: 'Identity',
});

/** A cross quote retains its exact rational basis; the decimal is presentation only. */
export function marketQuote(
  asset: Pick<AssetIdentity, 'code' | 'kind' | 'network' | 'contractAddress'>,
  target: Pick<AssetIdentity, 'code' | 'kind' | 'network' | 'contractAddress'>,
  observations: readonly MarketObservation[],
  cutoff: Date,
  series: MarketSeries,
  maxAgeSeconds?: number,
  exclusive = false,
): MarketRate | null {
  const base = marketInstrument(asset),
    quote = marketInstrument(target);
  if (!base || !quote) return null;
  if (base.id === quote.id)
    return {
      code: asset.code,
      rate: '1',
      date: utcDay(cutoff),
      source: 'Identity',
      inverse: false,
    };
  const select = (instrument: MarketInstrument) =>
    instrument.id === 'fiat:USD'
      ? usd(cutoff, series)
      : observations
          .filter(
            (row) =>
              row.instrumentId === instrument.id &&
              row.series === series &&
              (exclusive ? row.observedAt < cutoff : row.observedAt <= cutoff) &&
              cutoff.getTime() - row.observedAt.getTime() <=
                (maxAgeSeconds ?? (instrument.kind === 'fiat' ? 7 * 86400 : 36 * 3600)) * 1000,
          )
          .sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime())[0];
  const a = select(base),
    b = select(quote);
  if (!a || !b) return null;
  const [an, ad] = ratio(a),
    [bn, bd] = ratio(b);
  const basis = { numerator: (an * bd).toString(), denominator: (ad * bn).toString() };
  const display = formatAtomicQuantity(convertAtoms(1n, 0, 30, '1', false, basis), 30);
  if (!/[1-9]/.test(display) || display.split('.')[0]!.length > 48) return null;
  const real = [a, b].filter((row) => row.source !== 'Identity');
  return {
    code: asset.code,
    rate: display,
    basis,
    inverse: false,
    date: utcDay(new Date(Math.min(...real.map((row) => row.observedAt.getTime())))),
    source: [...new Set(real.map((row) => row.source))].join(' / '),
  };
}

/** Coordinates from provider-resolved source assets, never an unverified ticker. */
export function sourceMarketInstrument(asset: CryptoAsset): MarketInstrument | null {
  if (asset.contract_address)
    return marketInstrument({
      kind: 'crypto',
      code: 'TOKEN',
      network: asset.chain,
      contractAddress: asset.contract_address,
    });
  if (!asset.coingecko_id || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(asset.coingecko_id)) return null;
  const known: Record<string, string> = {
    bitcoin: 'bitcoin',
    ethereum: 'ethereum',
    solana: 'solana',
    tron: 'tron',
  };
  const native = known[asset.coingecko_id];
  if (asset.chain.startsWith('exchange:') || /^eip155:[1-9]\d{0,15}$/.test(asset.chain))
    return {
      id: native ? `native:${native}` : `coin:${asset.coingecko_id}`,
      kind: 'crypto',
      code: 'TOKEN',
      chain: native ?? `exchange:coingecko`,
      contract: null,
      coinId: asset.coingecko_id,
    };
  return null;
}
