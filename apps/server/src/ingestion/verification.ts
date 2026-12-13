// tenancy-family: imports
import { createHash } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { AssetsService } from '../assets/service.js';
import { readJournal } from '../ledger/workspace.js';
import { readReportVersion } from '../ledger/reports.js';
import { ConfigurationFailure } from '../commands/configuration.js';

export interface VerificationOperation {
  effective_date: string;
  kind: string;
  category: { id: string } | null;
  merchant?: string | null;
  comment: string | null;
  tags: string[];
  legs: { account_id: string; asset: { id: string }; quantity: string }[];
}
/** Version 1: sorted multiset, preserving duplicates, both transfer sides and metadata. */
export function importOperationsDigest(operations: readonly VerificationOperation[]): string {
  const keys = operations
    .map((operation) =>
      JSON.stringify([
        operation.effective_date,
        operation.kind,
        operation.category?.id ?? null,
        operation.merchant ?? '',
        operation.comment ?? '',
        [...operation.tags].sort(),
        operation.legs.map((leg) => [leg.account_id, leg.asset.id, leg.quantity]).sort(),
      ]),
    )
    .sort();
  return createHash('sha256').update(JSON.stringify(keys)).digest('hex');
}

/** Current imported revisions only; no unrelated journal scan or source text in the response. */
export async function verifyImportResults(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  assets: AssetsService,
  requested: readonly { result_id: string; operations_digest: string }[],
  expectedVersion: string,
) {
  const version = await readReportVersion(trx, spaceId, expectedVersion);
  const results = [];
  let total = 0;
  for (const expected of requested) {
    const result = await trx
      .selectFrom('import_results')
      .select(['id', 'entry_count'])
      .where('financial_space_id', '=', spaceId)
      .where('id', '=', expected.result_id)
      .executeTakeFirst();
    if (!result) throw new ConfigurationFailure('not_found');
    total += result.entry_count;
    if (total > 100000) throw new ConfigurationFailure('validation_failed');
    const links = await trx
      .selectFrom('import_source_links')
      .select(['journal_entry_id', 'revision_id', 'source_identity'])
      .where('financial_space_id', '=', spaceId)
      .where('import_result_id', '=', result.id)
      .execute();
    const operations: Awaited<ReturnType<typeof readJournal>>['operations'] = [];
    for (let offset = 0; offset < links.length; offset += 1000) {
      const ids = links.slice(offset, offset + 1000).map((link) => link.journal_entry_id);
      let cursor: string | undefined;
      do {
        const page = await readJournal(trx, spaceId, { limit: 1000, cursor }, assets, {
          summary: false,
          entryIds: ids,
          export: true,
        });
        operations.push(...page.operations);
        cursor = page.next_cursor ?? undefined;
      } while (cursor);
    }
    const revisions = new Map(operations.map((operation) => [operation.id, operation.revision_id]));
    const unchanged = links.filter(
      (link) => revisions.get(link.journal_entry_id) === link.revision_id,
    ).length;
    const unique =
      new Set(links.map((link) => link.source_identity)).size === links.length &&
      new Set(links.map((link) => link.journal_entry_id)).size === links.length;
    const digest = importOperationsDigest(operations);
    results.push({
      result_id: result.id,
      entry_count: result.entry_count,
      current_count: operations.length,
      unchanged_count: unchanged,
      unique_sources: unique,
      operations_digest: digest,
      verified:
        unique &&
        result.entry_count === links.length &&
        unchanged === links.length &&
        operations.length === links.length &&
        digest === expected.operations_digest,
    });
  }
  return { ledger_version: version, verified: results.every((result) => result.verified), results };
}
