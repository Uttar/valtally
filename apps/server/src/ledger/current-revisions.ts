// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';

/** The composite current-pointer FK binds each identifier to this space/entry. */
export function currentRevisionIds(trx: Transaction<DatabaseSchema>, spaceId: string) {
  return trx
    .selectFrom('journal_entries as current_entry')
    .where('current_entry.financial_space_id', '=', spaceId)
    .select('current_entry.current_revision_id');
}

/**
 * Resolve current pointers as one hashed membership set. A join between two
 * tenant-filtered UUID relations loses their correlation in PostgreSQL's global
 * statistics. IS TRUE keeps this uncorrelated IN as a subplan, so the snapshot
 * does not turn into thousands of repeated scans after further joins/filters.
 * A bounded writer delta instead probes its revision keys and entry primary keys;
 * it must never reconstruct the whole retained pointer set for one changed revision.
 */
export function currentPostedRevisions(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  revisionIds?: readonly string[],
) {
  if (revisionIds && (!revisionIds.length || revisionIds.length > 1000))
    throw new Error('projection_revision_batch_too_large');
  return trx
    .selectFrom('journal_entry_revisions as current_revision')
    .where('current_revision.financial_space_id', '=', spaceId)
    .$if(revisionIds !== undefined, (q) => q.where('current_revision.id', 'in', revisionIds!))
    .where((eb) =>
      revisionIds
        ? sql<boolean>`${eb.exists(eb.selectFrom('journal_entries as changed_entry').select('changed_entry.id').where('changed_entry.financial_space_id', '=', spaceId).whereRef('changed_entry.id', '=', 'current_revision.journal_entry_id').whereRef('changed_entry.current_revision_id', '=', 'current_revision.id'))} IS TRUE`
        : sql<boolean>`${eb('current_revision.id', 'in', currentRevisionIds(trx, spaceId))} IS TRUE`,
    )
    .where('current_revision.state', '=', 'posted')
    .select([
      'current_revision.financial_space_id',
      'current_revision.id',
      'current_revision.journal_entry_id',
      'current_revision.effective_date',
      'current_revision.entry_kind',
      'current_revision.fee_quantity',
      'current_revision.fee_category_id',
      'current_revision.execution_source_asset_id',
    ]);
}

/** A tenant-bounded posting set; consumers materialize it before multi-key joins. */
export function spacePostings(trx: Transaction<DatabaseSchema>, spaceId: string) {
  return trx
    .selectFrom('postings')
    .where('financial_space_id', '=', spaceId)
    .select([
      'financial_space_id',
      'journal_entry_id',
      'revision_id',
      'posting_index',
      'account_id',
      'asset_id',
      'quantity',
    ]);
}

/** Shared bounded membership owner for paged journal and recent financial activity. */
export function boundedCurrentRevisionIds(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  entries: readonly string[],
  revisions: readonly string[],
) {
  if (!entries.length || !revisions.length || entries.length > 1001 || revisions.length > 1001)
    throw new Error('journal_candidate_bound');
  return trx
    .selectFrom('journal_entries as page_entry')
    .select('page_entry.current_revision_id')
    .where('page_entry.financial_space_id', '=', spaceId)
    .where('page_entry.id', 'in', entries)
    .where('page_entry.current_revision_id', 'in', revisions);
}
