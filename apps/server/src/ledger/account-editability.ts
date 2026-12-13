// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { ConfigurationFailure } from '../commands/configuration.js';

/** Check retained history, not only the current balance; caller owns authorization/lock. */
export async function readAccountEditability(
  trx: Transaction<DatabaseSchema>,
  space: string,
  id: string,
) {
  const result = await sql<{
    version: number;
    reason: 'history' | 'linked' | null;
    has_explicit_owners: boolean;
  }>`
    SELECT a.version,
      public.valtally_account_usage_reason(${space}::uuid,a.id) AS reason,
      EXISTS (SELECT 1 FROM public.account_owners o WHERE o.financial_space_id=${space} AND o.account_id=a.id) AS has_explicit_owners
    FROM public.accounts a
    WHERE a.financial_space_id=${space} AND a.id=${id} AND a.visibility='user' AND a.deleted_at IS NULL
  `.execute(trx);
  const row = result.rows[0];
  if (!row) throw new ConfigurationFailure('not_found');
  const reason = row.reason;
  return {
    version: row.version,
    can_change_currency: reason === null,
    can_delete: reason === null,
    reason,
    has_explicit_owners: row.has_explicit_owners,
  };
}
