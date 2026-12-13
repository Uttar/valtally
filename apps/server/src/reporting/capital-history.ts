import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { readCapitalHistory } from '../ledger/capital-history.js';
import type { PropertyPosition } from '../property/positions.js';
import { convertAtoms } from '../assets/valuation.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';
import {
  readDatedQuotes,
  resolveDatedQuotes,
  type DatedQuote,
  type ValuationInput,
} from './dated-valuation.js';

export function capitalRange(today: string, months: number) {
  const first = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() - months);
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(Number(today.slice(8)), last));
  return first.toISOString().slice(0, 10);
}
export async function readCapitalSeries(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  timezone: string,
  input: ValuationInput,
  months: number,
  property: readonly PropertyPosition[],
) {
  const history = await readCapitalHistory(
    trx,
    spaceId,
    capitalRange(input.date, months),
    input.date,
    property[0]?.date ?? null,
  );
  const latest = new Map<string, { asset_id: string; atoms: bigint }>();
  let next = 0;
  for (const point of history.points) {
    while (next < property.length && property[next]!.date <= point.date) {
      const row = property[next++]!;
      latest.set(row.object_id, { asset_id: row.asset_id, atoms: BigInt(row.atoms) });
    }
    point.positions.push(...latest.values());
  }
  const quotes = await readDatedQuotes(
    trx,
    spaceId,
    timezone,
    input,
    history.points
      .filter((point) => point.date !== input.date)
      .map((point) => ({
        date: point.date,
        assetIds: point.positions.filter((p) => p.atoms !== 0n).map((p) => p.asset_id),
      })),
  );
  return { history, quotes };
}
export async function resolveCapitalSeries(
  input: ValuationInput,
  series: Awaited<ReturnType<typeof readCapitalSeries>>,
  current: {
    capital: string;
    valuation_complete: boolean;
    missing_assets?: string[];
    rates: { asset: { id: string }; quote: DatedQuote | null }[];
  },
) {
  const quotes = await resolveDatedQuotes(input, series.quotes);
  const assets = new Map(input.assets.map((asset) => [asset.id, asset]));
  const fallback = new Map(current.rates.map((row) => [row.asset.id, row.quote]));
  return {
    from: series.history.from,
    to: series.history.to,
    points: series.history.points.map((point) => {
      let total = 0n;
      const missing = new Set<string>();
      const sources = new Map<string, { asset_id: string; source: string; date: string }>();
      for (const position of point.positions) {
        if (position.atoms === 0n || point.date === input.date) continue;
        const asset = assets.get(position.asset_id)!;
        const quote = quotes.get(point.date)?.get(asset.id)?.quote ?? fallback.get(asset.id);
        if (!quote) missing.add(asset.code);
        else {
          total += convertAtoms(
            position.atoms,
            asset.decimalPlaces,
            input.target.decimalPlaces,
            quote.rate,
            quote.inverse,
            quote.basis,
          );
          sources.set(asset.id, { asset_id: asset.id, source: quote.source, date: quote.date });
        }
      }
      return {
        date: point.date,
        value:
          point.date === input.date
            ? current.valuation_complete
              ? current.capital
              : null
            : missing.size
              ? null
              : formatAtomicQuantity(total, input.target.decimalPlaces),
        missing_assets: point.date === input.date ? (current.missing_assets ?? []) : [...missing],
        rates: [...sources.values()],
      };
    }),
  };
}
