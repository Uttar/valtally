import type {
  CryptoAsset,
  CryptoMarketDataProvider,
  CryptoPricePoint,
} from '../ingestion/crypto/model.js';
import { DAY, sourceMarketInstrument, type MarketObservation } from './market-model.js';
import {
  enrollMarketInstruments,
  readMarketObservations,
  type MarketContext,
} from './market-repository.js';

/** Source connections reuse installation prices; metadata keeps its existing provider owner. */
export function catalogueCryptoMarket(
  trx: MarketContext,
  metadata: CryptoMarketDataProvider,
): CryptoMarketDataProvider {
  async function prices(
    assets: readonly CryptoAsset[],
    series: 'current' | 'historical',
    from: Date,
    to: Date,
  ) {
    const mapped = assets.flatMap((asset) => {
      const instrument = sourceMarketInstrument(asset);
      return instrument ? [{ asset, instrument }] : [];
    });
    await enrollMarketInstruments(trx, [
      ...new Map(mapped.map((row) => [row.instrument.id, row.instrument])).values(),
    ]);
    const observations = await readMarketObservations(
      trx,
      mapped.map((row) => row.instrument.id),
      series,
      from,
      to,
    );
    const point = (row: MarketObservation, id: string): CryptoPricePoint => ({
      asset_id: id,
      quote_currency: 'USD',
      price: row.rate,
      observed_at: row.observedAt.toISOString(),
      provider: 'coingecko',
      market_cap: row.marketCap ?? null,
      volume_24h: row.volume24h ?? null,
    });
    return mapped.flatMap(({ asset, instrument }) => {
      const matching = observations.filter(
        (row) => row.instrumentId === instrument.id && !row.inverse,
      );
      return (series === 'current' ? matching.slice(0, 1) : matching).map((row) =>
        point(row, asset.id),
      );
    });
  }
  return {
    id: 'system-market',
    resolveAssets: (assets, signal) => metadata.resolveAssets(assets, signal),
    currentPrices: (assets) => {
      const now = new Date();
      return prices(assets, 'current', new Date(now.getTime() - 1.5 * DAY), now);
    },
    historicalPrices: (asset, from, to) =>
      prices([asset], 'historical', new Date(from), new Date(to)),
  };
}
