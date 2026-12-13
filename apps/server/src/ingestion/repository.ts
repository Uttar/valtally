// tenancy-family: imports
import { sql, type Transaction, type Updateable } from 'kysely';
import type { DatabaseSchema } from '../database.js';

export function readDraftRows(trx: Transaction<DatabaseSchema>, spaceId: string) {
  return trx
    .selectFrom('import_drafts')
    .selectAll()
    .where('financial_space_id', '=', spaceId)
    .where('expires_at', '>', sql<Date>`clock_timestamp()`)
    .where((eb) =>
      eb.or([
        eb('session_id', 'is', null),
        eb.exists(
          eb
            .selectFrom('import_sessions')
            .select('import_sessions.id')
            .whereRef('import_sessions.financial_space_id', '=', 'import_drafts.financial_space_id')
            .whereRef('import_sessions.id', '=', 'import_drafts.session_id')
            .where('import_sessions.expires_at', '>', sql<Date>`clock_timestamp()`),
        ),
      ]),
    )
    .where('status', '!=', 'cancelled')
    .orderBy('created_at', 'desc')
    .orderBy('id')
    .limit(20)
    .execute();
}
export function readDraft(trx: Transaction<DatabaseSchema>, spaceId: string, id: string) {
  return trx
    .selectFrom('import_drafts')
    .selectAll()
    .where('financial_space_id', '=', spaceId)
    .where('id', '=', id)
    .where('expires_at', '>', sql<Date>`clock_timestamp()`)
    .where((eb) =>
      eb.or([
        eb('session_id', 'is', null),
        eb.exists(
          eb
            .selectFrom('import_sessions')
            .select('import_sessions.id')
            .whereRef('import_sessions.financial_space_id', '=', 'import_drafts.financial_space_id')
            .whereRef('import_sessions.id', '=', 'import_drafts.session_id')
            .where('import_sessions.expires_at', '>', sql<Date>`clock_timestamp()`),
        ),
      ]),
    )
    .forUpdate()
    .executeTakeFirst();
}
export function readCandidates(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  id: string,
  offset = 0,
  limit = 100000,
) {
  return trx
    .selectFrom('import_candidates')
    .select('candidate')
    .where('financial_space_id', '=', spaceId)
    .where('draft_id', '=', id)
    .where('ordinal', '>=', offset)
    .orderBy('ordinal')
    .limit(limit)
    .execute();
}
export function readProposals(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  id: string,
  offset = 0,
  limit = 20000,
) {
  return trx
    .selectFrom('import_proposals')
    .select(['id', 'source', 'decision'])
    .where('financial_space_id', '=', spaceId)
    .where('draft_id', '=', id)
    .where('ordinal', '>=', offset)
    .orderBy('ordinal')
    .limit(limit)
    .execute();
}
export function updateDraft(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  id: string,
  changes: Updateable<DatabaseSchema['import_drafts']>,
) {
  return trx
    .updateTable('import_drafts')
    .set(changes)
    .where('financial_space_id', '=', spaceId)
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** Opening identities only: file membership is resolved by import manifests. */
export async function readLinkedImportSources(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  sourceIds: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(sourceIds)];
  const linked = new Set<string>();
  for (let offset = 0; offset < unique.length; offset += 1000) {
    const rows = await trx
      .selectFrom('import_source_links')
      .select('source_identity')
      .where('financial_space_id', '=', spaceId)
      .where('source_identity', 'in', unique.slice(offset, offset + 1000))
      .execute();
    for (const row of rows) linked.add(row.source_identity);
  }
  return linked;
}
