// tenancy-family: ledger
import { acquireLedgerReadLock } from './journal.js';
import { projectionReady, readProjectionReady } from './read-projections.js';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';

export const accountGroups = [
  'money',
  'receivables',
  'liabilities',
  'investments',
  'property',
] as const;
export type AccountGroup = (typeof accountGroups)[number];

export function defaultAccountGroup(role: string): AccountGroup {
  return role === 'liability' ? 'liabilities' : 'money';
}

export function validAccountGroup(group: AccountGroup, role: string): boolean {
  return (
    accountGroups.includes(group) &&
    (role === 'liability' ? group === 'liabilities' : role === 'asset' && group !== 'liabilities')
  );
}

/** One SQL snapshot covers every current user position, including zero/archived accounts. */
export async function readAccountGroupPositions(trx: Transaction<DatabaseSchema>, spaceId: string) {
  await acquireLedgerReadLock(trx, spaceId);
  // Keep the per-account rounding boundary. Select the query under the Ledger
  // lock so a prepared plan never has to include an unused history scan.
  const balances = (await readProjectionReady(trx, spaceId))
    ? sql`SELECT account_id, sum(quantity) AS atoms
      FROM public.ledger_account_day_totals
      WHERE financial_space_id=${spaceId} AND ${projectionReady(trx, spaceId)}
      GROUP BY account_id`
    : sql`SELECT p.account_id, sum(p.quantity) AS atoms
      FROM public.postings p
      JOIN public.journal_entries e ON e.financial_space_id=p.financial_space_id
        AND e.id=p.journal_entry_id AND e.current_revision_id=p.revision_id
      JOIN public.journal_entry_revisions r ON r.financial_space_id=p.financial_space_id
        AND r.journal_entry_id=p.journal_entry_id AND r.id=p.revision_id AND r.state='posted'
      WHERE p.financial_space_id=${spaceId}
      GROUP BY p.account_id`;
  const result = await sql<{
    account_group: AccountGroup;
    asset_id: string;
    atoms: string;
    account_count: string;
    archived_count: string;
  }>`
    WITH balances AS (
      ${balances}
    )
    SELECT coalesce(a.account_group, CASE WHEN a.accounting_role='liability' THEN 'liabilities' ELSE 'money' END) AS account_group,
      a.asset_id, coalesce(b.atoms,0)::text AS atoms,
      '1'::text AS account_count,
      CASE WHEN a.archived_at IS NULL THEN '0' ELSE '1' END AS archived_count
    FROM public.accounts a LEFT JOIN balances b ON b.account_id=a.id
    WHERE a.financial_space_id=${spaceId} AND a.visibility='user' AND a.deleted_at IS NULL AND a.accounting_role IN ('asset','liability')
    ORDER BY a.id
  `.execute(trx);
  return result.rows;
}
