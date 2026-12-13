// Reporting composes bounded tag groups with Ledger and the shared valuation snapshot.
import { createHash } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import { convertAtoms } from '../assets/valuation.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';
import {
  readAnalysisTagExpenses,
  readExportSelectionVersion,
  readReportVersion,
} from '../ledger/reports.js';
import { readValuation, requireReportValuationSnapshot, resolveValuation } from './valuation.js';

export async function readReportTagExpenses(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember' | 'readInContext'>,
  actorId: string,
  spaceId: string,
  query: Parameters<typeof readAnalysisTagExpenses>[2] & {
    tag_cursor?: string;
    tag_snapshot?: string;
    report_valuation_snapshot?: string;
  },
) {
  if (!(await spaces.isMember(trx, actorId, spaceId))) return undefined;
  const { tag_cursor, tag_snapshot, report_valuation_snapshot, ...selection } = query;
  void tag_snapshot;
  void report_valuation_snapshot;
  const version = await readReportVersion(trx, spaceId);
  const selectionVersion = await readExportSelectionVersion(
    trx,
    spaceId,
    { ...selection, limit: 1 },
    version,
    undefined,
    true,
    true,
  );
  const page = await readAnalysisTagExpenses(trx, spaceId, selection, tag_cursor);
  const valuationInput = await readValuation(trx, spaces, actorId, spaceId);
  if (!valuationInput) return undefined;
  return { query, page, selectionVersion, valuationInput, version };
}

export async function resolveReportTagExpenses(
  input: Awaited<ReturnType<typeof readReportTagExpenses>>,
  resolved?: Awaited<ReturnType<typeof resolveValuation>>,
) {
  if (!input) return undefined;
  const valuation =
    resolved ?? (await resolveValuation(input.valuationInput, !!input.query.asset_id));
  if (!valuation) return undefined;
  const target = input.query.asset_id
    ? valuation.rates.find((row) => row.asset.id === input.query.asset_id)?.asset
    : valuation.asset;
  if (!target) return undefined;
  requireReportValuationSnapshot(
    input.query.report_valuation_snapshot,
    input.version,
    target,
    valuation,
  );
  const snapshot = createHash('sha256')
    .update(
      JSON.stringify([
        input.selectionVersion,
        target.id,
        target.decimalPlaces,
        valuation.rates
          .map((row) => [row.asset.id, row.asset.decimalPlaces, row.quote] as const)
          .sort((a, b) => a[0].localeCompare(b[0])),
      ]),
    )
    .digest('hex');
  if (input.query.tag_snapshot !== undefined && input.query.tag_snapshot !== snapshot)
    throw new ConfigurationFailure('precondition_failed');
  const tags = new Map<
    string | null,
    { id: string | null; name: string | null; amount: bigint; valued: boolean; incomplete: boolean }
  >();
  for (const row of input.page.rows) {
    const entry = valuation.rates.find((item) => item.asset.id === row.asset_id);
    if (!entry) throw new Error('analysis tag asset missing');
    const tag = tags.get(row.id) ?? {
      id: row.id,
      name: row.name,
      amount: 0n,
      valued: false,
      incomplete: false,
    };
    if (!input.query.asset_id && !entry.quote) tag.incomplete = true;
    else {
      const original = -BigInt(row.atoms);
      tag.amount += input.query.asset_id
        ? original
        : convertAtoms(
            original,
            entry.asset.decimalPlaces,
            target.decimalPlaces,
            entry.quote!.rate,
            entry.quote!.inverse,
            entry.quote!.basis,
          );
      tag.valued = true;
    }
    tags.set(row.id, tag);
  }
  return {
    asset: target,
    tag_expenses: [...tags.values()].map((tag) => ({
      id: tag.id,
      name: tag.name,
      expense: tag.valued ? formatAtomicQuantity(tag.amount, target.decimalPlaces) : null,
      incomplete: tag.incomplete,
    })),
    tag_next_cursor: input.page.nextCursor,
    tag_snapshot: snapshot,
  };
}
