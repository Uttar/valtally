import { captureProjectionPredecessors, applyProjectionDrafts } from './read-projections.js';
import { beginOperationQuota } from './operation-quota.js';
// tenancy-family: ledger
import type { Insertable, Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { isEffectiveDate } from './effective-date.js';

type Revision = Insertable<DatabaseSchema['journal_entry_revisions']> & { readonly id: string };
type Entry = Insertable<DatabaseSchema['journal_entries']> & { readonly id: string };

/** Complete domain-prepared snapshot. Only Ledger may supply these drafts. */
export interface JournalDraft {
  readonly entry?: Entry;
  readonly revision: Revision;
  readonly postings: readonly Insertable<DatabaseSchema['postings']>[];
}

/** Validate the whole batch before its first insert; PostgreSQL remains authoritative. */
export function validateJournalDrafts(spaceId: string, drafts: readonly JournalDraft[]): void {
  const entries = new Set<string>();
  const revisions = new Set<string>();
  for (const { entry, revision, postings } of drafts) {
    const invalid = () => {
      throw new Error('invalid_journal_draft');
    };
    if (
      revision.financial_space_id !== spaceId ||
      entries.has(revision.journal_entry_id) ||
      revisions.has(revision.id) ||
      !isEffectiveDate(revision.effective_date) ||
      !/^[1-9][0-9]*$/.test(revision.ledger_version)
    )
      invalid();
    entries.add(revision.journal_entry_id);
    revisions.add(revision.id);
    if (entry) {
      if (
        entry.financial_space_id !== spaceId ||
        entry.id !== revision.journal_entry_id ||
        entry.current_revision_id !== revision.id ||
        entry.entry_kind !== revision.entry_kind ||
        entry.opening_account_id !== (revision.opening_account_id ?? null) ||
        revision.operation !== 'create' ||
        revision.revision_number !== 1 ||
        revision.previous_revision_id != null
      )
        invalid();
    } else if (
      revision.operation === 'create' ||
      revision.revision_number < 2 ||
      !revision.previous_revision_id
    )
      invalid();
    if (revision.state === 'deleted') {
      if (revision.operation !== 'delete' || postings.length !== 0) invalid();
    } else if (revision.operation === 'delete' || postings.length < 2) invalid();
    const totals = new Map<string, bigint>();
    for (const [index, posting] of postings.entries()) {
      if (
        posting.financial_space_id !== spaceId ||
        posting.journal_entry_id !== revision.journal_entry_id ||
        posting.revision_id !== revision.id ||
        posting.posting_index !== index ||
        !/^-?[1-9][0-9]{0,77}$/.test(posting.quantity)
      )
        invalid();
      totals.set(posting.asset_id, (totals.get(posting.asset_id) ?? 0n) + BigInt(posting.quantity));
    }
    if ([...totals.values()].some((total) => total !== 0n)) invalid();
  }
}

/**
 * The single persistence path for create/edit/delete/restore and import.
 * Caller holds the exclusive Ledger lock and owns the surrounding tenant transaction,
 * receipt/reservation, metadata and audit/outbox. Never catches a persistence failure:
 * even a compare-and-set miss must roll back the entire unit of work.
 * Batching keeps import's statement triggers and query count bounded.
 */
export async function writeJournalDrafts(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  drafts: readonly JournalDraft[],
): Promise<void> {
  validateJournalDrafts(spaceId, drafts);
  if (drafts.length === 0) return;
  await beginOperationQuota(
    trx,
    spaceId,
    drafts.map((draft) => draft.revision),
  );
  const previous = await captureProjectionPredecessors(trx, spaceId, drafts);
  const entries = drafts.flatMap((draft) => (draft.entry ? [draft.entry] : []));
  if (entries.length) await trx.insertInto('journal_entries').values(entries).execute();
  await trx
    .insertInto('journal_entry_revisions')
    .values(drafts.map((draft) => draft.revision))
    .execute();
  const postings = drafts.flatMap((draft) => [...draft.postings]);
  if (postings.length) await trx.insertInto('postings').values(postings).execute();
  for (const { entry, revision } of drafts) {
    if (entry) continue;
    await trx
      .updateTable('journal_entries')
      .set({ current_revision_id: revision.id })
      .where('financial_space_id', '=', spaceId)
      .where('id', '=', revision.journal_entry_id)
      .where('current_revision_id', '=', revision.previous_revision_id!)
      .returning('id')
      .executeTakeFirstOrThrow();
  }
  await applyProjectionDrafts(trx, spaceId, drafts, previous);
}
