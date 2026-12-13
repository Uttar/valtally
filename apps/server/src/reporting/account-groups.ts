// Reporting composes Ledger balances, recorded property values and Assets reference quotes.
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import { accountGroups, readAccountGroupPositions } from '../ledger/account-groups.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';
import { convertAtoms } from '../assets/valuation.js';
import { readPropertyPositions } from '../property/positions.js';
import { capitalRange, readCapitalSeries, resolveCapitalSeries } from './capital-history.js';
import { readValuation, resolveValuation } from './valuation.js';

export async function readAccountGroupSummary(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember' | 'readInContext'>,
  actorId: string,
  spaceId: string,
  historyMonths?: number,
) {
  if (!(await spaces.isMember(trx, actorId, spaceId))) return undefined;
  // Read positions before valuation so concurrent account/asset creation cannot
  // introduce a position whose immutable asset is absent from the valuation read.
  const positions = await readAccountGroupPositions(trx, spaceId);
  const valuationInput = await readValuation(trx, spaces, actorId, spaceId);
  if (!valuationInput) return undefined;
  const property = await readPropertyPositions(
    trx,
    spaceId,
    historyMonths ? capitalRange(valuationInput.date, historyMonths) : valuationInput.date,
    valuationInput.date,
  );
  const space = historyMonths ? await spaces.readInContext(trx, spaceId) : undefined;
  const history =
    historyMonths && space
      ? await readCapitalSeries(
          trx,
          spaceId,
          space.timezone,
          valuationInput,
          historyMonths,
          property,
        )
      : undefined;
  return { positions, property, valuationInput, history };
}

export async function resolveAccountGroupSummary(
  input: Awaited<ReturnType<typeof readAccountGroupSummary>>,
) {
  if (!input) return undefined;
  const { positions, valuationInput } = input;
  const valuation = await resolveValuation(valuationInput);
  if (!valuation) return undefined;
  const format = (atoms: bigint) => formatAtomicQuantity(atoms, valuation.asset.decimalPlaces);
  const rates = new Map(valuation.rates.map((rate) => [rate.asset.id, rate]));
  function positionValue(assetId: string, quantity: string) {
    const entry = rates.get(assetId);
    if (!entry) throw new Error('capital position asset unavailable');
    const atoms = BigInt(quantity);
    const quote = entry.quote;
    const value = quote
      ? convertAtoms(
          atoms,
          entry.asset.decimalPlaces,
          valuationInput.target.decimalPlaces,
          quote.rate,
          quote.inverse,
          quote.basis,
        )
      : atoms === 0n
        ? 0n
        : null;
    return { entry, atoms, value };
  }

  let capital = 0n;
  const missing = new Set<string>();
  const groups = accountGroups.map((accountGroup) => {
    let subtotal = 0n;
    let count = 0n;
    let archived = 0n;
    let valued = true;
    const original = new Map<string, { entry: (typeof valuation.rates)[number]; atoms: bigint }>();
    // Convert each account once: regrouping must never change capital by rounding.
    for (const row of positions.filter((row) => row.account_group === accountGroup)) {
      const { entry, atoms, value } = positionValue(row.asset_id, row.atoms);
      count += BigInt(row.account_count);
      archived += BigInt(row.archived_count);
      if (value === null) {
        valued = false;
        missing.add(entry.asset.code);
      } else subtotal += value;
      original.set(row.asset_id, {
        entry,
        atoms: (original.get(row.asset_id)?.atoms ?? 0n) + atoms,
      });
    }
    const rows = [...original.values()].map(({ entry, atoms }) => ({
      asset: entry.asset,
      quantity: formatAtomicQuantity(atoms, entry.asset.decimalPlaces),
      quote: entry.quote
        ? {
            rate: entry.quote.rate,
            date: entry.quote.date,
            source: entry.quote.source,
            inverse: entry.quote.inverse ?? false,
            ...(entry.quote.basis ? { basis: entry.quote.basis } : {}),
          }
        : null,
    }));
    capital += subtotal;
    return {
      account_group: accountGroup,
      account_count: count.toString(),
      archived_count: archived.toString(),
      subtotal: format(subtotal),
      valuation_complete: valued,
      positions: rows,
    };
  });
  // The same bounded observations feed today's total and the dated series.
  const latest = new Map(input.property.map((row) => [row.object_id, row]));
  const categoryTotals = new Map<string, { count: number; subtotal: bigint; complete: boolean }>();
  const missingProperty = new Set<string>();
  let propertySubtotal = 0n;
  for (const row of latest.values()) {
    const { entry, value } = positionValue(row.asset_id, row.atoms);
    const category = categoryTotals.get(row.category) ?? { count: 0, subtotal: 0n, complete: true };
    category.count++;
    if (value === null) {
      missing.add(entry.asset.code);
      missingProperty.add(entry.asset.code);
      category.complete = false;
    } else {
      category.subtotal += value;
      propertySubtotal += value;
    }
    categoryTotals.set(row.category, category);
  }
  capital += propertySubtotal;
  const property = {
    count: String(latest.size),
    subtotal: format(propertySubtotal),
    valuation_complete: missingProperty.size === 0,
    missing_assets: [...missingProperty].sort(),
    categories: [...categoryTotals.keys()].sort().map((name) => {
      const category = categoryTotals.get(name)!;
      return {
        category: name,
        count: String(category.count),
        subtotal: format(category.subtotal),
        valuation_complete: category.complete,
      };
    }),
  };
  const complete = missing.size === 0;
  const history = input.history
    ? await resolveCapitalSeries(valuationInput, input.history, {
        capital: format(capital),
        valuation_complete: complete,
        rates: valuation.rates,
        missing_assets: [...missing].sort(),
      })
    : undefined;
  return {
    ...(history ? { history } : {}),
    asset: valuation.asset,
    date: valuation.date,
    capital: format(capital),
    valuation_complete: complete,
    groups,
    property,
  };
}
