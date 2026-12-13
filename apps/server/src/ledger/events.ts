import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { AuditWriter, JournalEntryCreatedAuditReference } from '../audit/service.js';
import type { OutboxWriter, JournalEntryEvent } from '../events/outbox.js';
import type { AccountAuthentication } from './accounts.js';
import type { JournalDraft } from './writer.js';

/** Closed, payload-free event projection shared by every Ledger producer. */
export function journalChangeReferences(
  revision: Pick<
    JournalDraft['revision'],
    | 'operation'
    | 'financial_space_id'
    | 'actor_id'
    | 'journal_entry_id'
    | 'correlation_id'
    | 'committed_at'
  >,
  authentication: AccountAuthentication,
): { audit: JournalEntryCreatedAuditReference; event: JournalEntryEvent } {
  const common = {
    financialSpaceId: revision.financial_space_id,
    actorId: revision.actor_id,
    correlationId: revision.correlation_id,
    occurredAt: revision.committed_at,
  };
  const kind = {
    create: 'journal_entry.created',
    edit: 'journal_entry.edited',
    delete: 'journal_entry.deleted',
    restore: 'journal_entry.restored',
  } as const;
  return {
    audit: {
      ...common,
      kind: kind[revision.operation],
      targetId: revision.journal_entry_id,
      authentication,
    },
    event: {
      ...common,
      kind:
        revision.operation === 'create'
          ? 'journal_entry.created'
          : revision.operation === 'delete'
            ? 'journal_entry.deleted'
            : 'journal_entry.updated',
      resourceId: revision.journal_entry_id,
    },
  };
}

export async function appendJournalChange(
  trx: Transaction<DatabaseSchema>,
  owners: { audit: AuditWriter; outbox: OutboxWriter },
  revision: JournalDraft['revision'],
  authentication: AccountAuthentication,
): Promise<void> {
  const reference = journalChangeReferences(revision, authentication);
  await owners.audit.append(trx, reference.audit);
  await owners.outbox.append(trx, reference.event);
}
