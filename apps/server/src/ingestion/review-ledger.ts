// tenancy-family: imports
import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { createMutationResults } from '../commands/results.js';
import {
  applyImportLedger,
  type ImportLedgerEntry,
  type ImportLedgerContext,
} from '../ledger/import-batch.js';

/** Shared Ingestion-to-Ledger promotion for reviewed provider batches. */
export async function applyReviewedEntries(
  trx: Transaction<DatabaseSchema>,
  context: Omit<ImportLedgerContext, 'correlationId'> & {
    adapter: 'enable-banking.v1' | 'crypto.v1';
    sourceIdentity: string;
    keyHash: string;
  },
  entries: readonly ImportLedgerEntry[],
  owners: Parameters<typeof applyImportLedger>[3],
) {
  if (!entries.length) return [];
  const resultId = randomUUID();
  await trx
    .insertInto('import_results')
    .values({
      id: resultId,
      financial_space_id: context.financialSpaceId,
      adapter_version: context.adapter,
      source_set_identity: context.sourceIdentity,
      plan_digest: context.planDigest,
      file_manifest: sql`'[]'::jsonb`,
      entry_count: entries.length,
    })
    .execute();
  const reservation = await createMutationResults().reserve(
    trx,
    {
      ...context,
      operationId: 'applyImport',
      idempotencyKeyHash: context.keyHash,
      requestDigest: context.planDigest,
    },
    resultId,
  );
  return applyImportLedger(
    trx,
    { ...context, correlationId: reservation.correlationId },
    entries,
    owners,
  );
}
