// Tableless Reporting composes owner reads and public reference valuation.
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import type { AssetIdentity } from '../assets/service.js';
import { createHash } from 'node:crypto';

import { convertAtoms } from '../assets/valuation.js';

import { readAnalysisFlows } from '../ledger/reports.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';

import {
  readValuation,
  reportValuationSnapshot,
  resolveValuation,
} from '../reporting/valuation.js';
// Report values are formatted sums and can exceed the storage width of a single posting.
export function reportAtoms(quantity: string, scale: number): bigint {
  const [integer, fraction = ''] = quantity.split('.');
  return BigInt(integer! + fraction.padEnd(scale, '0'));
}

export async function readAnalysis(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember' | 'readInContext'>,
  actorId: string,
  spaceId: string,
  query: Parameters<typeof readAnalysisFlows>[2] & { compare_from?: string; compare_to?: string },
) {
  if (!(await spaces.isMember(trx, actorId, spaceId))) return undefined;
  const { compare_from, compare_to, ...selection } = query;
  const data = await readAnalysisFlows(trx, spaceId, selection);
  const comparison =
    compare_from && compare_to
      ? await readAnalysisFlows(trx, spaceId, { ...selection, from: compare_from, to: compare_to })
      : undefined;
  const valuationInput = await readValuation(trx, spaces, actorId, spaceId);
  if (!valuationInput) return undefined;
  return { data, valuationInput, query, ...(comparison ? { comparison } : {}) };
}

export async function resolveAnalysis(
  input: Awaited<ReturnType<typeof readAnalysis>>,
  resolved?: Awaited<ReturnType<typeof resolveValuation>>,
) {
  if (!input) return undefined;
  const valuation =
    resolved ?? (await resolveValuation(input.valuationInput, !!input.query.asset_id));
  if (!valuation) return undefined;
  const current = resolvePeriod(input, valuation);
  if (!current) return undefined;
  const previous = input.comparison
    ? resolvePeriod({ ...input, data: input.comparison }, valuation)
    : undefined;
  return {
    ...current,
    ...(previous
      ? {
          comparison: {
            from: input.query.compare_from!,
            to: input.query.compare_to!,
            totals: previous.totals,
            categories: previous.categories,
            grouping_snapshot: previous.grouping_snapshot,
            valuation_snapshot: previous.valuation_snapshot,
            days: previous.days,
            months: previous.months,
            category_months: previous.category_months,
            unvalued_assets: previous.unvalued_assets,
          },
        }
      : {}),
  };
}

function resolvePeriod(
  input: NonNullable<Awaited<ReturnType<typeof readAnalysis>>>,
  valuation: NonNullable<Awaited<ReturnType<typeof resolveValuation>>>,
) {
  if (!input) return undefined;
  const { data, query } = input;
  const rates = new Map(valuation.rates.map((row) => [row.asset.id, row]));
  const target = query.asset_id ? rates.get(query.asset_id)?.asset : valuation.asset;
  if (!target) return undefined;
  const categories = new Map<
    string,
    { id: string; name: string; income: bigint; expense: bigint }
  >();
  const months = new Map<string, { month: string; income: bigint; expense: bigint }>();
  const days = new Map<string, { date: string; income: bigint; expense: bigint }>();
  const categoryMonths = new Map<
    string,
    { category_id: string; month: string; income: bigint; expense: bigint }
  >();
  const cells = new Map<string, { original: bigint; converted: bigint }>();
  const missing = new Map<string, AssetIdentity>();
  let income = 0n;
  let expense = 0n;
  for (const row of data.rows) {
    const entry = rates.get(row.asset_id);
    if (!entry) throw new Error('analysis asset missing');
    if (!query.asset_id && !entry.quote) {
      missing.set(entry.asset.id, entry.asset);
      continue;
    }
    const original = BigInt(row.atoms) * (row.entry_kind === 'expense' ? -1n : 1n);
    // Allocate each monthly cell's rounded value cumulatively across its calendar days.
    // The final cumulative conversion equals the existing monthly rounding policy.
    const key = JSON.stringify([row.month, row.asset_id, row.id, row.entry_kind]);
    const cell = cells.get(key) ?? { original: 0n, converted: 0n };
    cell.original += original;
    const converted = query.asset_id
      ? cell.original
      : convertAtoms(
          cell.original,
          entry.asset.decimalPlaces,
          target.decimalPlaces,
          entry.quote!.rate,
          entry.quote!.inverse,
          entry.quote!.basis,
        );
    const value = converted - cell.converted;
    cell.converted = converted;
    cells.set(key, cell);
    const kind = row.entry_kind === 'income' ? 'income' : 'expense';
    if (kind === 'income') income += value;
    else expense += value;
    const category = categories.get(row.id!) ?? {
      id: row.id!,
      name: row.name,
      income: 0n,
      expense: 0n,
    };
    category[kind] += value;
    categories.set(row.id!, category);
    const month = months.get(row.month) ?? { month: row.month, income: 0n, expense: 0n };
    month[kind] += value;
    months.set(row.month, month);
    const matrixKey = JSON.stringify([row.id, row.month]);
    const matrixCell = categoryMonths.get(matrixKey) ?? {
      category_id: row.id!,
      month: row.month,
      income: 0n,
      expense: 0n,
    };
    matrixCell[kind] += value;
    categoryMonths.set(matrixKey, matrixCell);
    const day = days.get(row.date) ?? { date: row.date, income: 0n, expense: 0n };
    day[kind] += value;
    days.set(row.date, day);
  }
  const format = (atoms: bigint) => formatAtomicQuantity(atoms, target.decimalPlaces);
  const categoryValues = [...categories.values()].map((row) => ({
    ...row,
    income: format(row.income),
    expense: format(row.expense),
  }));
  const valuationSnapshot = reportValuationSnapshot(data.ledgerVersion, target, valuation);
  const groupingSnapshot = createHash('sha256')
    .update(
      JSON.stringify([
        valuationSnapshot,
        [...categoryValues]
          .sort((a, b) => String(a.id ?? '').localeCompare(String(b.id ?? '')))
          .map((row) => [row.id, row.income, row.expense]),
      ]),
    )
    .digest('hex');
  return {
    asset: target,
    date: valuation.date,
    ledger_version: data.ledgerVersion,
    grouping_snapshot: groupingSnapshot,
    valuation_snapshot: valuationSnapshot,
    totals: { income: format(income), expense: format(expense), net: format(income - expense) },
    category_months: [...categoryMonths.values()].map((row) => ({
      ...row,
      income: format(row.income),
      expense: format(row.expense),
    })),
    categories: categoryValues,
    months: [...months.values()].map((row) => ({
      ...row,
      income: format(row.income),
      expense: format(row.expense),
    })),
    days: [...days.values()].map((row) => ({
      ...row,
      income: format(row.income),
      expense: format(row.expense),
    })),
    unvalued_assets: [...missing.values()],
    rates: valuation.rates
      .filter((row) => !query.asset_id && row.quote !== null)
      .map((row) => ({ asset: row.asset, ...row.quote! })),
  };
}
