// Reporting composes space-owned observations and the shared daily historical catalogue.
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { historicalValuation } from '../assets/historical-rates.js';
import type { MarketRate } from '../assets/valuation.js';
import type { readValuation } from './valuation.js';
export type ValuationInput = NonNullable<Awaited<ReturnType<typeof readValuation>>>;
export type DatedQuote = Pick<MarketRate, 'rate' | 'date' | 'source' | 'inverse' | 'basis'>;
export interface HistoricalQuote {
  quote: DatedQuote | null;
  cutoff: string;
  maxAgeSeconds: number;
}
export type DatedQuotes = Map<string, Map<string, HistoricalQuote>>;
export async function readDatedQuotes(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  timezone: string,
  input: ValuationInput,
  requests: readonly { date: string; assetIds: readonly string[] }[],
) {
  const quotes: DatedQuotes = new Map();
  const assets = new Map(input.assets.map((asset) => [asset.id, asset]));
  const idsByDate = new Map<string, Set<string>>();
  for (const { date, assetIds } of requests) {
    const ids = idsByDate.get(date) ?? new Set<string>();
    for (const id of assetIds) ids.add(id);
    idsByDate.set(date, ids);
  }
  for (const [date, ids] of idsByDate) {
    const day = new Map<string, HistoricalQuote>();
    quotes.set(date, day);
    const foreign: string[] = [];
    for (const id of ids) {
      const asset = assets.get(id)!;
      if (
        id === input.target.id ||
        (asset.kind === 'fiat' && input.target.kind === 'fiat' && asset.code === input.target.code)
      )
        day.set(id, {
          quote: { rate: '1', date, source: 'Identity', inverse: false },
          cutoff: date,
          maxAgeSeconds: 0,
        });
      else foreign.push(id);
    }
    for (let offset = 0; offset < foreign.length; offset += 100) {
      const result = await historicalValuation(trx, spaceId, {
        target_asset_id: input.target.id,
        effective_date: date,
        timezone,
        at: null,
        positions: foreign
          .slice(offset, offset + 100)
          .map((asset_id) => ({ asset_id, quantity: '1' })),
      });
      for (const row of result.positions)
        day.set(row.asset_id, {
          quote: row.observation
            ? {
                rate: row.observation.rate,
                date: row.observation.observed_at.slice(0, 10),
                source: row.observation.source,
                inverse: row.orientation === 'inverse',
              }
            : row.market_quote,
          cutoff: result.cutoff,
          maxAgeSeconds: row.max_age_seconds,
        });
    }
  }
  return quotes;
}

/** Historical provider work is performed exclusively by the shared refresh command. */
export function resolveDatedQuotes(_input: ValuationInput, quotes: DatedQuotes) {
  return Promise.resolve(quotes);
}
