// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';

/** Aggregate-only operator projection. Caller has authorized membership and entered the space. */
export async function readLedgerUsage(trx: Transaction<DatabaseSchema>, spaceId: string) {
  const result = await trx
    .selectNoFrom((eb) => [
      eb
        .selectFrom('journal_entries as e')
        .innerJoin('journal_entry_revisions as r', (join) =>
          join
            .onRef('r.financial_space_id', '=', 'e.financial_space_id')
            .onRef('r.journal_entry_id', '=', 'e.id')
            .onRef('r.id', '=', 'e.current_revision_id'),
        )
        .select(sql<string>`count(*)::text`.as('total'))
        .where('e.financial_space_id', '=', spaceId)
        .where('r.state', '=', 'posted')
        .where('e.entry_kind', 'in', ['expense', 'income', 'transfer'])
        .as('operations'),
      eb
        .selectFrom('accounts')
        .where('deleted_at', 'is', null)
        .select(sql<string>`count(*)::text`.as('total'))
        .where('financial_space_id', '=', spaceId)
        .where('visibility', '=', 'user')
        .where('archived_at', 'is', null)
        .as('accounts'),
      eb
        .selectFrom('financial_services')
        .select(sql<string>`count(*)::text`.as('total'))
        .where('financial_space_id', '=', spaceId)
        .where('archived', '=', false)
        .as('financial_services'),
    ])
    .executeTakeFirstOrThrow();
  const { operations, accounts, financial_services } = result;
  if (operations === null || accounts === null || financial_services === null)
    throw new Error('usage aggregate returned null');
  return { operations, accounts, financial_services };
}
