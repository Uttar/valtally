// Reporting composes scoped Ledger reads with the current saved valuation snapshot.
import { createHash } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import type { AssetsService } from '../assets/service.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import {
  readAnalysisFlows,
  readExportSelectionVersion,
  readReportAmountKeys,
  readReportVersion,
  type ReportAmountRate,
} from '../ledger/reports.js';
import { readJournal, type JournalQuery } from '../ledger/workspace.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';
import { readValuation, requireReportValuationSnapshot, resolveValuation } from './valuation.js';
import { reportAtoms, resolveAnalysis } from './analysis.js';

/** Match exactly the positive-valued categories after the chart's first eight. */
export function otherCategoryIds(
  categories: readonly { id: string; income: string; expense: string }[],
  kind: 'income' | 'expense',
  scale: number,
) {
  return categories
    .filter((row) => reportAtoms(row[kind], scale) > 0n)
    .sort((a, b) => {
      const left = reportAtoms(a[kind], scale);
      const right = reportAtoms(b[kind], scale);
      return left === right ? a.id.localeCompare(b.id) : left > right ? -1 : 1;
    })
    .slice(8)
    .map((row) => row.id);
}

export function reportAmountRates(
  valuation: NonNullable<Awaited<ReturnType<typeof resolveValuation>>>,
  assetId?: string,
) {
  const target = assetId
    ? valuation.rates.find((row) => row.asset.id === assetId)?.asset
    : valuation.asset;
  if (!target) return undefined;
  const rates: ReportAmountRate[] = [];
  const fingerprint: (string | null)[][] = [];
  for (const row of valuation.rates) {
    if (assetId && row.asset.id !== assetId) continue;
    if (assetId) {
      rates.push({ assetId: row.asset.id, numerator: '1', denominator: '1' });
      fingerprint.push([row.asset.id, '1', '1']);
      continue;
    }
    if (!row.quote) {
      fingerprint.push([row.asset.id, null, null]);
      continue;
    }
    const [integer = '0', fraction = ''] = row.quote.rate.split('.');
    let numerator = row.quote.basis
      ? BigInt(row.quote.basis.numerator)
      : BigInt(integer + fraction);
    let denominator = row.quote.basis
      ? BigInt(row.quote.basis.denominator)
      : 10n ** BigInt(fraction.length);
    if (row.quote.inverse) [numerator, denominator] = [denominator, numerator];
    numerator *= 10n ** BigInt(target.decimalPlaces);
    denominator *= 10n ** BigInt(row.asset.decimalPlaces);
    if (numerator <= 0n || denominator <= 0n) throw new Error('invalid report amount rate');
    rates.push({
      assetId: row.asset.id,
      numerator: String(numerator),
      denominator: String(denominator),
    });
    fingerprint.push([row.asset.id, String(numerator), String(denominator)]);
  }
  fingerprint.sort((a, b) => a[0]!.localeCompare(b[0]!));
  return { target, rates, fingerprint };
}

export async function readSortedReportOperations(
  trx: Transaction<DatabaseSchema>,
  owners: {
    spaces: Pick<SpacesService, 'isMember' | 'readInContext'>;
    assets: Pick<AssetsService, 'readAsset' | 'readAssets'>;
  },
  actorId: string,
  spaceId: string,
  query: JournalQuery,
  options: {
    readonly other?: boolean;
    readonly otherSnapshot?: string;
    readonly valuationSnapshot?: string;
    readonly orderBy?: 'date' | 'amount';
  } = {},
) {
  if (!(await owners.spaces.isMember(trx, actorId, spaceId))) return undefined;
  const version = await readReportVersion(trx, spaceId, query.ledger_version);
  const valuationInput = await readValuation(trx, owners.spaces, actorId, spaceId);
  if (!valuationInput) return undefined;
  const valuation = await resolveValuation(valuationInput, !!query.asset_id);
  if (!valuation) return undefined;
  const converted = reportAmountRates(valuation, query.asset_id);
  if (!converted) return undefined;
  requireReportValuationSnapshot(options.valuationSnapshot, version, converted.target, valuation);
  const analysis = options.other
    ? await resolveAnalysis(
        { query, valuationInput, data: await readAnalysisFlows(trx, spaceId, query) },
        valuation,
      )
    : undefined;
  if (options.other && !analysis) return undefined;
  if (options.other && options.otherSnapshot !== analysis!.grouping_snapshot)
    throw new ConfigurationFailure('precondition_failed');
  const selection = options.other
    ? {
        ...query,
        report_exact_category_ids: otherCategoryIds(
          analysis!.categories,
          query.kind === 'income' ? 'income' : 'expense',
          converted.target.decimalPlaces,
        ),
      }
    : query;
  const baseSelection = await readExportSelectionVersion(
    trx,
    spaceId,
    selection,
    version,
    undefined,
    true,
  );
  const selectionVersion = createHash('sha256')
    .update(
      JSON.stringify([
        baseSelection,
        query.order ?? 'desc',
        options.orderBy ?? 'amount',
        options.other ?? false,
        converted.target.id,
        converted.fingerprint,
      ]),
    )
    .digest('hex');
  if (query.selection_version !== undefined && query.selection_version !== selectionVersion)
    throw new ConfigurationFailure('precondition_failed');
  if (options.orderBy === 'date') {
    const result = await readJournal(trx, spaceId, selection, owners.assets, { summary: false });
    return {
      ledger_version: version,
      selection_version: selectionVersion,
      operations: result.operations,
      amounts: [],
      next_cursor: result.next_cursor,
    };
  }
  const parts = query.cursor?.split('~');
  const after = parts
    ? { atoms: parts[0] === 'u' ? null : parts[0]!, date: parts[1]!, id: parts[2]! }
    : undefined;
  const keys = await readReportAmountKeys(trx, spaceId, selection, converted.rates, after);
  if (!keys.length)
    return {
      ledger_version: version,
      selection_version: selectionVersion,
      operations: [],
      amounts: [],
      next_cursor: null,
    };
  const wanted = keys.slice(0, query.limit);
  const {
    cursor: _cursor,
    ledger_version: _version,
    selection_version: _selection,
    ...filters
  } = selection;
  void _cursor;
  void _version;
  void _selection;
  const load = (ids: string[]) =>
    readJournal(trx, spaceId, { ...filters, limit: ids.length }, owners.assets, {
      summary: false,
      entryIds: ids,
    });
  let details = await load(wanted.map((row) => row.id));
  if (!details.operations.some((row) => row.id === wanted[0]!.id))
    details = await load([wanted[0]!.id]);
  const byId = new Map(details.operations.map((row) => [row.id, row]));
  const page = [] as typeof wanted;
  for (const row of wanted) {
    if (!byId.has(row.id)) break;
    page.push(row);
  }
  if (!page.length) throw new Error('sorted report operation unavailable');
  const last = page.at(-1)!;
  return {
    ledger_version: version,
    selection_version: selectionVersion,
    operations: page.map((row) => byId.get(row.id)!),
    amounts: page.map((row) => ({
      id: row.id,
      amount:
        row.atoms === null
          ? null
          : formatAtomicQuantity(BigInt(row.atoms), converted.target.decimalPlaces),
    })),
    next_cursor: keys.length > page.length ? `${last.atoms ?? 'u'}~${last.date}~${last.id}` : null,
  };
}
