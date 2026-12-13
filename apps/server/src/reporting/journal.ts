// Reporting composes Ledger and Assets; it has no domain table access.
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import type { AssetsService } from '../assets/service.js';
import {
  readJournalReport,
  readReportVersion,
  readExportSelectionVersion,
  type JournalReportQuery,
} from '../ledger/reports.js';
import { readJournal, type JournalQuery } from '../ledger/workspace.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';

interface ReportOwners {
  readonly spaces: Pick<SpacesService, 'isMember'>;
  readonly assets: Pick<AssetsService, 'readAsset' | 'readAssets'>;
}
export async function readPeriodReport(
  trx: Transaction<DatabaseSchema>,
  owners: ReportOwners,
  actorId: string,
  spaceId: string,
  query: JournalReportQuery,
) {
  if (!(await owners.spaces.isMember(trx, actorId, spaceId))) return undefined;
  const asset = await owners.assets.readAsset(trx, {
    financialSpaceId: spaceId,
    id: query.asset_id,
  });
  if (!asset) return undefined;
  const report = await readJournalReport(trx, spaceId, query);
  if (!report) return undefined;
  const quantity = (atoms: string) => formatAtomicQuantity(BigInt(atoms), asset.decimalPlaces);
  return {
    asset,
    ledger_version: report.ledgerVersion,
    totals: {
      opening: quantity(report.totals.opening),
      change: quantity(report.totals.change),
      closing: quantity(report.totals.closing),
      income: quantity(report.totals.income),
      expense: quantity(report.totals.expense),
    },
    categories: report.categories.map((row) => ({ ...row, expense: quantity(row.expense) })),
    months: report.months.map((row) => ({
      month: row.month,
      income: quantity(row.income),
      expense: quantity(row.expense),
      change: quantity(row.change),
      closing: quantity(row.closing),
    })),
    next_cursor: report.nextCursor,
  };
}
export async function readSelectedExport(
  trx: Transaction<DatabaseSchema>,
  owners: ReportOwners,
  actorId: string,
  spaceId: string,
  query: JournalQuery & {
    readonly ledger_version?: string | undefined;
    readonly selection_version?: string | undefined;
  },
) {
  if (!(await owners.spaces.isMember(trx, actorId, spaceId))) return undefined;
  const version = await readReportVersion(trx, spaceId, query.ledger_version);
  const selectionVersion = await readExportSelectionVersion(
    trx,
    spaceId,
    query,
    version,
    query.selection_version,
  );
  const page = await readJournal(trx, spaceId, query, owners.assets, {
    summary: false,
    export: true,
  });
  return {
    ledger_version: version,
    selection_version: selectionVersion,
    operations: page.operations,
    next_cursor: page.next_cursor,
  };
}
