// tenancy-family: ledger
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';

/** Read current, owner-authored decisions only; revisions and deleted entries never train defaults. */
export async function readCategoryExamples(
  trx: Transaction<DatabaseSchema>,
  space: string,
  actor: string,
) {
  return trx
    .selectFrom('journal_entries as e')
    .innerJoin('journal_entry_revisions as r', (j) =>
      j
        .onRef('r.financial_space_id', '=', 'e.financial_space_id')
        .onRef('r.journal_entry_id', '=', 'e.id')
        .onRef('r.id', '=', 'e.current_revision_id'),
    )
    .innerJoin('categories as c', (j) =>
      j
        .onRef('c.financial_space_id', '=', 'r.financial_space_id')
        .onRef('c.id', '=', 'r.transaction_category_id'),
    )
    .select(['r.comment', 'r.entry_kind', 'c.id as category_id'])
    .where('e.financial_space_id', '=', space)
    .where('r.actor_id', '=', actor)
    .where('r.state', '=', 'posted')
    .where('c.archived_at', 'is', null)
    .where('r.comment', 'is not', null)
    .orderBy('r.committed_at', 'desc')
    .limit(2000)
    .execute();
}
