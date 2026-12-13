import type { CryptoMarketDataProvider } from '../ingestion/crypto/model.js';
import { fetchGoogleRate } from './google-finance.js';
import { parseHistoricalFiatRates, publicText, publicRates } from './valuation.js';
import {
  cryptoInstrument,
  DAY,
  dayAfter,
  exactRateParts,
  historyStart,
  utcDay,
  type MarketObservation,
} from './market-model.js';
import type { MarketJob, MarketStore } from './market-repository.js';

export interface MarketLoadResult {
  observations: MarketObservation[];
  coinId?: string | null;
}
export type MarketLoader = (job: MarketJob, from: string, to: string) => Promise<MarketLoadResult>;
const usd = {
  id: 'fiat:USD',
  code: 'USD',
  kind: 'fiat' as const,
  decimalPlaces: 2,
  displayPrecision: 2,
  network: null,
  contractAddress: null,
};
const nextDaily = (now: Date) => new Date(`${dayAfter(utcDay(now))}T01:00:00.000Z`);

/** One finite batch; a retry cannot replace a committed daily observation. */
export async function refreshMarketBatch(
  store: MarketStore,
  jobs: readonly MarketJob[],
  load: MarketLoader,
  clock: () => Date = () => new Date(),
) {
  let completed = 0,
    failed = 0;
  for (let offset = 0; offset < jobs.length; offset += 4) {
    await Promise.all(
      jobs.slice(offset, offset + 4).map(async (job) => {
        const now = clock(),
          today = utcDay(now),
          lastDay = job.instrument.kind === 'crypto' ? today : dayAfter(today, -1);
        let cursor = job.cursor;
        try {
          const floor = historyStart(job.instrument.kind, now);
          if (job.series === 'historical' && cursor < floor) cursor = floor;
          const from =
            job.series === 'current' ? today : [floor, dayAfter(cursor, -7)].sort().at(-1)!;
          const to = job.series === 'current' ? today : [dayAfter(cursor, 29), lastDay].sort()[0]!;
          if (from > to) {
            await store.finish(job, [], cursor, nextDaily(now), false, clock());
            return;
          }
          const result = await load(job, from, to);
          if (job.series === 'current' && !result.observations.length)
            throw new Error('market_rate_missing');
          cursor = job.series === 'current' ? today : dayAfter(to);
          const next = job.series === 'historical' && cursor <= lastDay ? clock() : nextDaily(now);
          if (
            await store.finish(
              job,
              result.observations,
              cursor,
              next,
              false,
              clock(),
              result.coinId,
            )
          )
            completed++;
        } catch {
          // Only aggregate status leaves the command; provider bodies/keys are never logged.
          failed++;
          await store.finish(
            job,
            [],
            job.cursor,
            new Date(clock().getTime() + 3600000),
            true,
            clock(),
          );
        }
      }),
    );
  }
  return { completed, failed };
}

/** Shared promises batch public fiat fallback and crypto spot calls within one claim. */
export function marketLoader(
  jobs: readonly MarketJob[],
  crypto: CryptoMarketDataProvider,
  clock: () => Date = () => new Date(),
  signal?: AbortSignal,
): MarketLoader {
  const requests = new Map<string, Promise<unknown>>();
  function once<T>(key: string, work: () => Promise<T>): Promise<T> {
    let result = requests.get(key);
    if (!result) {
      result = work();
      requests.set(key, result);
    }
    return result as Promise<T>;
  }
  async function cryptoAsset(job: MarketJob) {
    const asset = cryptoInstrument(job.instrument);
    if (asset.coingecko_id) return asset;
    return once(`identity:${asset.id}`, async () => {
      const resolved = (await crypto.resolveAssets([asset], signal))[0];
      if (!resolved?.coingecko_id) throw new Error('market_identity_missing');
      return resolved;
    });
  }
  return async (job, from, to) => {
    signal?.throwIfAborted();
    const now = clock(),
      instrument = job.instrument;
    if (instrument.kind === 'crypto') {
      const asset = await cryptoAsset(job);
      const points =
        job.series === 'current'
          ? await once('crypto-current', async () => {
              const candidates = await Promise.all(
                jobs
                  .filter((j) => j.series === 'current' && j.instrument.kind === 'crypto')
                  .map((j) => cryptoAsset(j).catch(() => null)),
              );
              return crypto.currentPrices(
                candidates.filter((a) => a !== null),
                signal,
              );
            })
          : await crypto.historicalPrices(
              asset,
              `${from}T00:00:00.000Z`,
              new Date(
                Math.min(clock().getTime(), Date.parse(`${to}T23:59:59.999Z`)),
              ).toISOString(),
              signal,
              'daily',
            );
      const fetched = clock();
      const observations: MarketObservation[] = [];
      for (const point of points) {
        if (point.asset_id !== asset.id) continue;
        const at = new Date(point.observed_at);
        if (!Number.isFinite(at.getTime()) || at > fetched || point.price === '0') continue;
        exactRateParts(point.price);
        if (
          job.series === 'current'
            ? now.getTime() - at.getTime() > DAY
            : utcDay(at) < from || utcDay(at) > to || at.toISOString().slice(11) !== '00:00:00.000Z'
        )
          continue;
        observations.push({
          instrumentId: instrument.id,
          series: job.series,
          day: job.series === 'current' ? utcDay(now) : utcDay(at),
          rate: point.price,
          inverse: false,
          observedAt: at,
          fetchedAt: clock(),
          source: 'CoinGecko',
          marketCap: point.market_cap,
          volume24h: point.volume_24h,
        });
      }
      return { observations, coinId: asset.coingecko_id };
    }
    if (job.series === 'current') {
      const google = await fetchGoogleRate(instrument.code, 'USD').catch(() => []);
      let quote = google[0];
      if (!quote) {
        const fallback = await once('fiat-current', () =>
          publicRates([{ ...usd, id: instrument.id, code: instrument.code }], usd, utcDay(now)),
        );
        quote = fallback.find((row) => row.code === instrument.code);
      }
      if (!quote) return { observations: [] };
      return {
        observations: [
          {
            instrumentId: instrument.id,
            series: 'current',
            day: utcDay(now),
            rate: quote.rate,
            inverse: quote.inverse ?? false,
            observedAt: new Date(quote.observedAt ?? `${quote.date}T00:00:00.000Z`),
            fetchedAt: clock(),
            source: quote.source,
          },
        ],
      };
    }
    // A response is bounded to eight currencies and at most 37 days, including gap repair.
    const fiat = jobs.filter((j) => j.series === 'historical' && j.instrument.kind === 'fiat');
    const index = fiat.findIndex((j) => j.instrument.id === instrument.id);
    const codes = fiat
      .slice(Math.floor(index / 8) * 8, Math.floor(index / 8) * 8 + 8)
      .map((j) => j.instrument.code);
    const rates = await once(`fiat-history:${from}:${to}:${codes.join(',')}`, async () => {
      const csv = await publicText(
        `https://api.frankfurter.dev/v2/rates.csv?base=USD&quotes=${codes.join(',')}&from=${from}&to=${to}`,
      );
      return parseHistoricalFiatRates(csv, 'USD');
    });
    return {
      observations: rates
        .filter((row) => row.code === instrument.code && row.date >= from && row.date <= to)
        .map((row) => ({
          instrumentId: instrument.id,
          series: 'historical',
          day: row.date,
          rate: row.rate,
          inverse: true,
          observedAt: new Date(`${row.date}T00:00:00.000Z`),
          fetchedAt: clock(),
          source: 'Frankfurter',
        })),
    };
  };
}
