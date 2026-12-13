import type { FastifyRequest } from 'fastify';
import type { DemoSession } from '../access/demo-sessions.js';

export const demoRequests = new WeakMap<FastifyRequest, DemoSession>();

const actorReads = new Set(['getSession', 'listSpaces', 'getPreferences', 'listAccountPlugins']);
const spaceReads = new Set([
  'getSpace',
  'listTags',
  'listCategories',
  'getTag',
  'getCategory',
  'listJournalHistory',
  'listJournal',
  'exportJournal',
  'listTransactions',
  'listTransfers',
  'getOverview',
  'getOverviewPeriod',
  'listAccounts',
  'getAccount',
  'getAccountBalance',
  'getAccountBalances',
  'getAccountGroupSummary',
  'getValuation',
  'listAssets',
  'listEntryChoices',
  'listServiceProviders',
  'listServices',
  'getService',
  'listWallets',
  'getWallet',
  'listWalletReferences',
  'getWalletReference',
  'getHousehold',
  'getAccountOwners',
  'getWalletOwners',
  'listPropertyObjects',
  'listPropertyValuations',
  'getPropertyOwners',
  'listSchedules',
  'listDebts',
  'getBudgetOverview',
  'listBudgets',
  'getBudgetActivity',
  'getReportAnalysis',
  'getReportTagExpenses',
  'getReportOperations',
  'getPeriodReport',
]);

/** New and unclassified handlers have no demo authority. */
export function allowsDemoRequest(request: FastifyRequest, spaceId: string): boolean {
  const operation = (request.routeOptions.schema as { operationId?: string } | undefined)
    ?.operationId;
  if (!operation) return false;
  if (request.method === 'DELETE') return operation === 'logOut';
  if (request.method !== 'GET') return false;
  if (actorReads.has(operation)) return true;
  const params = request.params as { space_id?: string } | undefined;
  return spaceReads.has(operation) && params?.space_id === spaceId;
}
