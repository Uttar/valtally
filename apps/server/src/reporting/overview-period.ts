import { readAnalysisFlows } from '../ledger/reports.js';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import { readOverviewContext } from '../ledger/overview.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';
import { reportAtoms, resolveAnalysis } from './analysis.js';
import { readValuation, resolveValuation } from './valuation.js';

export function overviewRanges(month: string, today: string) {
  const start = new Date(`${month}-01T00:00:00Z`);
  const previous = new Date(start);
  previous.setUTCMonth(previous.getUTCMonth() - 1);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const previousEnd = new Date(start);
  previousEnd.setUTCDate(0);
  if (month === today.slice(0, 7))
    previousEnd.setUTCDate(Math.min(Number(today.slice(8)), previousEnd.getUTCDate()));
  return {
    from: `${month}-01`,
    to: month === today.slice(0, 7) ? today : end.toISOString().slice(0, 10),
    previous_from: previous.toISOString().slice(0, 10),
    previous_to: previousEnd.toISOString().slice(0, 10),
  };
}

export function rootExpenses(
  rows: readonly { id: string | null; name: string; expense: string }[],
  categories: readonly { id: string; parent_id: string | null; name: string }[],
  places: number,
) {
  const lookup = new Map(categories.map((row) => [row.id, row]));
  const sums = new Map<string | null, { id: string | null; name: string; atoms: bigint }>();
  for (const row of rows) {
    let root = row.id ? lookup.get(row.id) : undefined;
    while (root?.parent_id) root = lookup.get(root.parent_id);
    const id = root?.id ?? row.id;
    const sum = sums.get(id) ?? { id, name: root?.name ?? row.name, atoms: 0n };
    sum.atoms += reportAtoms(row.expense, places);
    sums.set(id, sum);
  }
  return [...sums.values()].map(({ atoms, ...row }) => ({
    ...row,
    expense: formatAtomicQuantity(atoms, places),
  }));
}

export async function readOverviewPeriod(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember' | 'readInContext'>,
  actorId: string,
  spaceId: string,
  month: string,
) {
  if (!(await spaces.isMember(trx, actorId, spaceId))) return undefined;
  const context = await readOverviewContext(trx, spaceId);
  // The existing valuation owner resolves today's date in the financial-space timezone.
  const valuation = await readValuation(trx, spaces, actorId, spaceId);
  if (!valuation) return undefined;
  const today = valuation.date;
  if (month > today.slice(0, 7) || month === '0001-01')
    throw new ConfigurationFailure('validation_failed');
  const range = overviewRanges(month, today);
  const selectedQuery = { from: range.from, to: range.to };
  const previousQuery = { from: range.previous_from, to: range.previous_to };
  // Cells are already grouped by date. Resolve category paths and the ledger
  // version once, then omit the previous month's tail for partial comparisons.
  const flows = await readAnalysisFlows(trx, spaceId, {
    from: previousQuery.from,
    to: selectedQuery.to,
  });
  const period = (query: typeof selectedQuery) => ({
    data: {
      ...flows,
      rows: flows.rows.filter((row) => row.date >= query.from && row.date <= query.to),
    },
    query,
    valuationInput: valuation,
  });
  const selected = period(selectedQuery);
  const previous = period(previousQuery);
  return { context, range, selected, previous };
}

export async function resolveOverviewPeriod(input: Awaited<ReturnType<typeof readOverviewPeriod>>) {
  if (!input) return undefined;
  // Resolve one reference-rate snapshot for both periods; keep existing report rounding cells.
  const valuation = await resolveValuation(input.selected.valuationInput);
  if (!valuation) return undefined;
  const current = await resolveAnalysis(input.selected, valuation);
  const previous = await resolveAnalysis(input.previous, valuation);
  if (!current || !previous) return undefined;
  return {
    ...input.range,
    asset: current.asset,
    date: current.date,
    totals: current.totals,
    categories: rootExpenses(
      current.categories,
      input.context.categories,
      current.asset.decimalPlaces,
    ),
    unvalued_assets: current.unvalued_assets,
    rates: current.rates,
    history_start: input.context.history_start,
    previous: {
      expense: previous.totals.expense,
      complete:
        previous.unvalued_assets.length === 0 &&
        current.unvalued_assets.length === 0 &&
        input.context.history_start !== null &&
        input.context.history_start <= input.range.previous_from,
    },
  };
}
