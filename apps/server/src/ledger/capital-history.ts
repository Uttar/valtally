// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { acquireLedgerReadLock } from './journal.js';

export interface CapitalMovement {
  account_id: string;
  asset_id: string;
  date: string;
  atoms: string;
}

export function capitalSnapshots(rows: readonly CapitalMovement[], from: string, to: string) {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
  const step = days <= 31 ? 1 : 7;
  const dates: string[] = [];
  for (let day = 0; day < days; day += step)
    dates.push(new Date(Date.parse(from) + day * 86400000).toISOString().slice(0, 10));
  dates.push(to);
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  const balances = new Map<string, { asset_id: string; atoms: bigint }>();
  let cursor = 0;
  return dates.map((date) => {
    while (cursor < sorted.length && sorted[cursor]!.date <= date) {
      const row = sorted[cursor++]!;
      balances.set(row.account_id, {
        asset_id: row.asset_id,
        atoms: (balances.get(row.account_id)?.atoms ?? 0n) + BigInt(row.atoms),
      });
    }
    return { date, positions: [...balances.values()].map((position) => ({ ...position })) };
  });
}

/** Read cumulative recorded balances, never reconstruct positions from income minus expense. */
export async function readCapitalHistory(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  from: string,
  to: string,
  firstOtherPositionDate: string | null = null,
) {
  await acquireLedgerReadLock(trx, spaceId);
  const rows = await sql<CapitalMovement & { first_date: string }>`
    SELECT p.account_id, p.asset_id, greatest(r.effective_date, ${from}::date)::text AS date,
      sum(p.quantity)::text AS atoms, min(r.effective_date)::text AS first_date
    FROM public.postings p
    JOIN public.journal_entries e ON e.financial_space_id=p.financial_space_id
      AND e.id=p.journal_entry_id AND e.current_revision_id=p.revision_id
    JOIN public.journal_entry_revisions r ON r.financial_space_id=p.financial_space_id
      AND r.journal_entry_id=p.journal_entry_id AND r.id=p.revision_id AND r.state='posted'
    JOIN public.accounts a ON a.financial_space_id=p.financial_space_id AND a.id=p.account_id
      AND a.visibility='user' AND a.accounting_role IN ('asset','liability')
    WHERE p.financial_space_id=${spaceId} AND r.effective_date<=${to}::date
    GROUP BY p.account_id, p.asset_id, 3
    ORDER BY date, p.account_id
  `.execute(trx);
  const earliest = rows.rows.reduce<string | null>(
    (first, row) => (first === null || row.first_date < first ? row.first_date : first),
    firstOtherPositionDate,
  );
  const start = earliest && earliest > from ? earliest : from;
  return { from: start, to, points: earliest ? capitalSnapshots(rows.rows, start, to) : [] };
}
