// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { projectionReady, readProjectionReady } from './read-projections.js';
import { acquireLedgerReadLock } from './journal.js';

/** Coverage is the earliest recorded date, not an assertion that imports are complete. */
export async function readOverviewContext(trx: Transaction<DatabaseSchema>, spaceId: string) {
  await acquireLedgerReadLock(trx, spaceId);
  // Net zero days still establish coverage, even when every amount cancels out.
  const coverage = (await readProjectionReady(trx, spaceId))
    ? await trx
        .selectFrom('ledger_account_day_totals')
        .select(sql<string | null>`min(effective_date)::text`.as('history_start'))
        .where('financial_space_id', '=', spaceId)
        .where('row_count', '>', '0')
        .where(projectionReady(trx, spaceId))
        .executeTakeFirstOrThrow()
    : await trx
        .selectFrom('journal_entries as e')
        .innerJoin('journal_entry_revisions as r', (j) =>
          j
            .onRef('r.financial_space_id', '=', 'e.financial_space_id')
            .onRef('r.journal_entry_id', '=', 'e.id')
            .onRef('r.id', '=', 'e.current_revision_id')
            .on('r.state', '=', 'posted'),
        )
        .where('e.financial_space_id', '=', spaceId)
        .select(sql<string | null>`min(r.effective_date)::text`.as('history_start'))
        .executeTakeFirstOrThrow();
  const categories = await trx
    .selectFrom('categories')
    .select(['id', 'parent_id', 'name'])
    .where('financial_space_id', '=', spaceId)
    .execute();
  return { ...coverage, categories };
}
