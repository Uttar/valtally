// tenancy-family: imports
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';

/** Saved connections include disconnected/expired records; no provider call or credential read. */
export async function readBankConnectionCount(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  actorId: string,
) {
  const row = await trx
    .selectFrom('bank_connections')
    .select(sql<string>`count(*)::text`.as('count'))
    .where('financial_space_id', '=', spaceId)
    .where('owner_user_id', '=', actorId)
    .executeTakeFirstOrThrow();
  return row.count;
}
