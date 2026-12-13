// tenancy-family: ledger
import { sql, type Expression, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { projectionReady } from './read-projections.js';

/** CASE prevents evaluation of the historical scalar subquery on an exact ready version. */
export function projectedAccountAtoms(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  account: Expression<string>,
  canonical: Expression<unknown>,
) {
  return sql<string>`CASE WHEN ${projectionReady(trx, spaceId)} THEN
    coalesce((SELECT sum(quantity) FROM ledger_account_day_totals
      WHERE financial_space_id=${spaceId} AND account_id=${account}),0)
    ELSE (${canonical}) END`;
}
export function projectedOperationCount(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  canonical: Expression<unknown>,
) {
  return sql<string>`CASE WHEN ${projectionReady(trx, spaceId)} THEN
    (SELECT operation_count::text FROM ledger_read_state WHERE financial_space_id=${spaceId})
    ELSE (${canonical}) END`;
}

/** Day buckets already hold signed flows, including only the transfer fee leg. */
export function projectedSummaryPostings(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: import('./workspace.js').JournalQuery,
  eligibleAccounts: Expression<unknown>,
  balancesOnly: boolean,
) {
  return trx
    .selectFrom('ledger_account_day_totals as day')
    .select([
      'day.account_id',
      'day.quantity',
      'day.income',
      'day.expense',
      'day.effective_date',
      sql<boolean>`true`.as('balance'),
    ])
    .select(
      (balancesOnly
        ? sql<boolean>`false`
        : sql<boolean>`day.effective_date>=${query.from ?? '0001-01-01'}`
      ).as('matches'),
    )
    .where('day.financial_space_id', '=', spaceId)
    .where('day.effective_date', '<=', query.to ?? '9999-12-31')
    .where(sql<boolean>`day.account_id IN (${eligibleAccounts})`)
    .where(projectionReady(trx, spaceId));
}
