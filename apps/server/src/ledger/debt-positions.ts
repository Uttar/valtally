// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { currentPostedRevisions } from './current-revisions.js';

/** All current account effects, including opening balances and corrections. No plugin writes postings. */
export async function readDebtPositions(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  accountIds: string[],
) {
  if (!accountIds.length) return [];
  return trx
    .with(
      (cte) => cte('debt_revisions').materialized(),
      () => currentPostedRevisions(trx, spaceId),
    )
    .selectFrom('postings as p')
    .innerJoin('debt_revisions as r', 'r.id', 'p.revision_id')
    .select(['p.account_id'])
    .select([
      sql<string>`coalesce(sum(greatest(p.quantity,0)),0)::text`.as('debits'),
      sql<string>`coalesce(sum(greatest(-p.quantity,0)),0)::text`.as('credits'),
      sql<string | null>`min(r.effective_date)::text`.as('first_date'),
      sql<boolean>`bool_or(r.entry_kind NOT IN ('opening','transfer'))`.as(
        'non_principal_activity',
      ),
    ])
    .where('p.financial_space_id', '=', spaceId)
    .where('p.account_id', 'in', accountIds)
    .groupBy('p.account_id')
    .execute();
}
