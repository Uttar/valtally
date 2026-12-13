import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';

/** Owner-approved promotion-only envelope. Ordinary operations retain their timeout profile. */
export const IMPORT_PROMOTION_BUDGET = Object.freeze({
  totalMs: 30_000,
  transactionMs: 25_000,
  responseHeadroomMs: 5_000,
});

export async function armImportTransactionDeadline(
  trx: Transaction<DatabaseSchema>,
  deadline?: number,
): Promise<void> {
  // PostgreSQL does not re-arm an active timer on a positive-to-positive GUC
  // change. Reset and re-arm in one server statement, retaining the absolute
  // deadline across owner calls. SET LOCAL keeps pooled transactions separate.
  await sql`DO $import_deadline$
    DECLARE
      observed_at timestamptz := clock_timestamp();
      prior_deadline timestamptz := nullif(current_setting('valtally.import_deadline', true), '')::timestamptz;
      configured interval := nullif(current_setting('transaction_timeout')::interval, interval '0');
      deadline timestamptz;
    BEGIN
      deadline := least(
            to_timestamp(${sql.lit(deadline === undefined ? null : (deadline - IMPORT_PROMOTION_BUDGET.responseHeadroomMs) / 1000)}),
    transaction_timestamp() + ${sql.lit(IMPORT_PROMOTION_BUDGET.transactionMs)} * interval '1 millisecond',
    coalesce(prior_deadline, transaction_timestamp() + configured),
    observed_at + configured);
      IF deadline <= clock_timestamp() THEN
    RAISE EXCEPTION 'import_transaction_deadline_exceeded' USING ERRCODE = '57014';
      END IF;
      PERFORM set_config('valtally.import_deadline', deadline::text, true);
      PERFORM set_config('transaction_timeout', '0', true);
      PERFORM set_config('transaction_timeout', greatest(1, floor(extract(epoch FROM
    (deadline - clock_timestamp())) * 1000))::bigint::text, true);
    END
  $import_deadline$`.execute(trx);
}
