// tenancy-family: ledger
import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { createAuditWriter } from '../audit/service.js';
import { createOutboxWriter } from '../events/outbox.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import type { AccountAuthentication } from './accounts.js';
import { writeRevisionTags } from './tags.js';
import { appendJournalChange } from './events.js';
import {
  acquireLedgerWriteLock,
  allocateConfigurationVersion,
  allocateLedgerVersions,
} from './journal.js';
import { writeJournalDrafts, type JournalDraft } from './writer.js';

/** Authorized coordinator supplies a dedicated account and its durable command reservation.
 * Owns all Ledger writes in the caller's transaction. Complete history is processed in
 * bounded batches under the same lock as funding/import/corrections; never page commits.
 */
export async function deleteAccountActivity(
  trx: Transaction<DatabaseSchema>,
  command: {
    financialSpaceId: string;
    actorId: string;
    accountId: string;
    correlationId: string;
    occurredAt: Date;
  },
  authentication: AccountAuthentication,
) {
  const { financialSpaceId: space, accountId, actorId, correlationId, occurredAt } = command;
  await acquireLedgerWriteLock(trx, space);
  const account = await trx
    .selectFrom('accounts')
    .where('deleted_at', 'is', null)
    .select(['id', 'version', 'archived_at'])
    .where('financial_space_id', '=', space)
    .where('id', '=', accountId)
    .where('visibility', '=', 'user')
    .executeTakeFirst();
  if (!account) throw new ConfigurationFailure('not_found');
  const owners = { audit: createAuditWriter(), outbox: createOutboxWriter() };
  for (;;) {
    const rows = await trx
      .selectFrom('journal_entry_revisions as r')
      .innerJoin('journal_entries as e', (j) =>
        j
          .onRef('e.financial_space_id', '=', 'r.financial_space_id')
          .onRef('e.id', '=', 'r.journal_entry_id')
          .onRef('e.current_revision_id', '=', 'r.id'),
      )
      .selectAll('r')
      .select(sql<string>`r.effective_date::text`.as('effective_date'))
      .where('r.financial_space_id', '=', space)
      .where('r.state', '=', 'posted')
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('postings as p')
            .select('p.id')
            .whereRef('p.financial_space_id', '=', 'r.financial_space_id')
            .whereRef('p.revision_id', '=', 'r.id')
            .where('p.account_id', '=', accountId),
        ),
      )
      .orderBy('e.id')
      .limit(200)
      .execute();
    if (!rows.length) break;
    const tags = await trx
      .selectFrom('journal_revision_tags')
      .select(['revision_id', 'tag_id'])
      .where('financial_space_id', '=', space)
      .where(
        'revision_id',
        'in',
        rows.map((row) => row.id),
      )
      .execute();
    const lastVersion = BigInt(await allocateLedgerVersions(trx, space, occurredAt, rows.length));
    const drafts: JournalDraft[] = rows.map((row, index) => ({
      revision: {
        id: randomUUID(),
        financial_space_id: space,
        journal_entry_id: row.journal_entry_id,
        previous_revision_id: row.id,
        revision_number: row.revision_number + 1,
        operation: 'delete',
        state: 'deleted',
        entry_kind: row.entry_kind,
        opening_account_id: row.opening_account_id,
        transaction_category_id: row.transaction_category_id,
        transfer_source_account_id: row.transfer_source_account_id,
        transfer_destination_account_id: row.transfer_destination_account_id,
        effective_date: row.effective_date,
        timezone: row.timezone,
        merchant: row.merchant,
        comment: row.comment,
        actor_id: actorId,
        correlation_id: correlationId,
        committed_at: occurredAt,
        ledger_version: (lastVersion - BigInt(rows.length - index - 1)).toString(),
        execution_source_asset_id: row.execution_source_asset_id,
        execution_source_quantity: row.execution_source_quantity,
        execution_destination_asset_id: row.execution_destination_asset_id,
        execution_destination_quantity: row.execution_destination_quantity,
        execution_rate_numerator: row.execution_rate_numerator,
        execution_rate_denominator: row.execution_rate_denominator,
        fee_quantity: row.fee_quantity,
        fee_asset_id: row.fee_asset_id,
        fee_category_id: row.fee_category_id,
        fee_included_in_source: row.fee_included_in_source,
      },
      postings: [],
    }));
    await writeJournalDrafts(trx, space, drafts);
    for (const draft of drafts) {
      await writeRevisionTags(
        trx,
        space,
        draft.revision.id,
        [],
        tags
          .filter((tag) => tag.revision_id === draft.revision.previous_revision_id)
          .map((tag) => tag.tag_id),
      );
      await appendJournalChange(trx, owners, draft.revision, authentication);
    }
  }
  // Prevent a queued ordinary funding/repayment from writing after deletion.
  // The account and immutable history remain addressable for explicit audit/history reads.
  await trx
    .updateTable('accounts')
    .set({
      archived_at: account.archived_at ?? occurredAt,
      version: account.version + 1,
      updated_at: occurredAt,
    })
    .where('financial_space_id', '=', space)
    .where('id', '=', accountId)
    .execute();
  await allocateConfigurationVersion(trx, space, occurredAt);
  const ref = { financialSpaceId: space, actorId, correlationId, occurredAt, authentication };
  await owners.audit.append(trx, { ...ref, kind: 'account.archived', targetId: accountId });
  await owners.outbox.append(trx, { ...ref, resourceId: accountId, archived: true });
}
