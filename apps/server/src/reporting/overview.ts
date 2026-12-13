import { readPeriodReport, readSelectedExport } from './journal.js';
import type { JournalReportQuery } from '../ledger/reports.js';
import type { JournalQuery } from '../ledger/workspace.js';
// Tableless reporting composes space and Ledger owners without accessing domain tables directly.
import type { Kysely, Transaction } from 'kysely';

import type { SpacesService } from '../access/spaces.js';
import type { AssetIdentity, AssetsService } from '../assets/service.js';
import type { DatabaseSchema } from '../database.js';
import { readFinancialSnapshot } from '../ledger/journal.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';
import { withTenantContext } from '../tenancy.js';

export interface OverviewPosition {
  readonly asset: AssetIdentity;
  readonly quantity: string;
}

export interface FinancialOverview {
  readonly ledgerVersion: string;
  readonly reportingAsset: AssetIdentity;
  readonly positions: readonly OverviewPosition[];
  readonly knownSubtotal: OverviewPosition;
  readonly unvaluedPositions: readonly OverviewPosition[];
  readonly valuationComplete: boolean;
  readonly recentActivity: readonly {
    readonly id: string;
    readonly kind: 'opening' | 'expense' | 'income' | 'transfer';
    readonly effectiveDate: string;
    readonly accountIds: readonly string[];
    readonly ledgerVersion: string;
  }[];
}

export interface OverviewService {
  reportInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    spaceId: string,
    query: JournalReportQuery,
  ): ReturnType<typeof readPeriodReport>;
  exportInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    spaceId: string,
    query: JournalQuery & {
      readonly ledger_version?: string | undefined;
      readonly selection_version?: string | undefined;
    },
  ): ReturnType<typeof readSelectedExport>;
  read(
    actorId: string,
    financialSpaceId: string,
    options: { readonly activityLimit: number },
  ): Promise<FinancialOverview | undefined>;
  readInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    options: { readonly activityLimit: number },
  ): Promise<FinancialOverview | undefined>;
}

export function createOverviewService(options: {
  readonly db: Kysely<DatabaseSchema>;
  readonly spaces: Pick<SpacesService, 'isMember' | 'readInContext'>;
  readonly assets: Pick<AssetsService, 'readAsset' | 'readAssets'>;
}): OverviewService {
  async function readInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    request: { readonly activityLimit: number },
  ): Promise<FinancialOverview | undefined> {
    if (!(await options.spaces.isMember(trx, actorId, financialSpaceId))) return undefined;
    const space = await options.spaces.readInContext(trx, financialSpaceId);
    if (space === undefined) return undefined;
    const snapshot = await readFinancialSnapshot(trx, financialSpaceId, request.activityLimit);
    const identities = await options.assets.readAssets(
      trx,
      financialSpaceId,
      snapshot.positions.map((position) => position.assetId),
    );
    const positions = snapshot.positions.map((position): OverviewPosition => {
      const asset = identities.get(position.assetId);
      if (!asset) throw new Error('overview asset identity is incomplete');
      return { asset, quantity: formatAtomicQuantity(position.atoms, asset.decimalPlaces) };
    });
    positions.sort((left, right) =>
      left.asset.code === right.asset.code
        ? left.asset.id.localeCompare(right.asset.id)
        : left.asset.code.localeCompare(right.asset.code),
    );
    const knownSubtotal =
      positions.find((position) => position.asset.id === space.baseAsset.id) ??
      ({ asset: space.baseAsset, quantity: '0' } satisfies OverviewPosition);
    const unvaluedPositions = positions.filter(
      (position) => position.asset.id !== space.baseAsset.id && position.quantity !== '0',
    );
    return {
      ledgerVersion: snapshot.ledgerVersion,
      reportingAsset: space.baseAsset,
      positions,
      knownSubtotal,
      unvaluedPositions,
      valuationComplete: unvaluedPositions.length === 0,
      recentActivity: snapshot.recentActivity,
    };
  }

  return {
    reportInContext: (trx, actorId, spaceId, query) =>
      readPeriodReport(trx, options, actorId, spaceId, query),
    exportInContext: (trx, actorId, spaceId, query) =>
      readSelectedExport(trx, options, actorId, spaceId, query),
    readInContext,
    async read(actorId, financialSpaceId, request) {
      return withTenantContext(options.db, { actorId, financialSpaceId }, (trx) =>
        readInContext(trx, actorId, financialSpaceId, request),
      );
    },
  };
}
