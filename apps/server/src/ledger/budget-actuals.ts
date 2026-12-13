// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';

// Income is credited to the category. Preserve opposite-signed corrections in both directions.
export function budgetTotal(
  quantity: 'p.quantity' | 'bp.quantity',
  direction: 'c.direction' | 'budget_category.direction',
) {
  const atoms = sql.ref(quantity);
  return sql<string>`sum(case when ${sql.ref(direction)} = 'income' then -${atoms} else ${atoms} end)::text`;
}

/** Current category postings, including split allocations, refunds and transfer fees. */
export function budgetPostings(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  members: readonly string[],
  start: string,
  end: string,
) {
  return trx
    .selectFrom('journal_entries as e')
    .innerJoin('journal_entry_revisions as r', (j) =>
      j
        .onRef('r.financial_space_id', '=', 'e.financial_space_id')
        .onRef('r.id', '=', 'e.current_revision_id')
        .onRef('r.journal_entry_id', '=', 'e.id'),
    )
    .innerJoin('postings as p', (j) =>
      j
        .onRef('p.financial_space_id', '=', 'e.financial_space_id')
        .onRef('p.revision_id', '=', 'r.id'),
    )
    .innerJoin('category_backing_accounts as cb', (j) =>
      j
        .onRef('cb.financial_space_id', '=', 'p.financial_space_id')
        .onRef('cb.account_id', '=', 'p.account_id'),
    )
    .innerJoin('categories as c', (j) =>
      j
        .onRef('c.financial_space_id', '=', 'cb.financial_space_id')
        .onRef('c.id', '=', 'cb.category_id'),
    )
    .where('e.financial_space_id', '=', spaceId)
    .where('r.state', '=', 'posted')
    .where('c.id', 'in', members)
    .where('r.effective_date', '>=', start)
    .where('r.effective_date', '<', end);
}
export async function readBudgetActuals(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  members: readonly string[],
  start: string,
  end: string,
) {
  return budgetPostings(trx, spaceId, members, start, end)
    .select('p.asset_id')
    .select(sql<string>`r.effective_date::text`.as('effective_date'))
    .select(budgetTotal('p.quantity', 'c.direction').as('atoms'))
    .groupBy(['e.id', 'r.effective_date', 'p.asset_id'])
    .execute();
}
export async function readBudgetActivity(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  members: readonly string[],
  start: string,
  end: string,
  cursor?: string,
) {
  return budgetPostings(trx, spaceId, members, start, end)
    .select(['e.id', 'p.asset_id'])
    .select(sql<string>`r.effective_date::text`.as('effective_date'))
    .select(budgetTotal('p.quantity', 'c.direction').as('atoms'))
    .$if(!!cursor, (q) => q.where('e.id', '>', cursor!))
    .groupBy(['e.id', 'r.effective_date', 'p.asset_id'])
    .orderBy('e.id')
    .limit(51)
    .execute();
}

/** Complete category allocations, retaining their identity for union scopes and one-time FX rounding. */
export async function readBudgetOverviewFlows(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  members: readonly string[],
  start: string,
  end: string,
) {
  if (!members.length) return [];
  return budgetPostings(trx, spaceId, members, start, end)
    .select(['e.id as entry_id', 'p.asset_id', 'c.id as category_id'])
    .select(sql<string>`r.effective_date::text`.as('date'))
    .select(budgetTotal('p.quantity', 'c.direction').as('atoms'))
    .groupBy(['e.id', 'r.effective_date', 'p.asset_id', 'c.id'])
    .execute();
}
