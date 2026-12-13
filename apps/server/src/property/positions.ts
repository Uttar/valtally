// tenancy-family: foundation
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';

export interface PropertyPosition {
  object_id: string;
  category: string;
  asset_id: string;
  date: string;
  atoms: string;
}

/** Ascending observations, including at most one opening value per object. */
export async function readPropertyPositions(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  from: string,
  to: string,
) {
  const result = await sql<PropertyPosition>`
    SELECT o.id AS object_id, o.category, o.asset_id,
           v.effective_date::text AS date, v.quantity::text AS atoms
    FROM public.property_objects o
    CROSS JOIN LATERAL (
      (SELECT effective_date, quantity
       FROM public.property_valuations
       WHERE financial_space_id=o.financial_space_id AND object_id=o.id AND effective_date<=${from}::date
       ORDER BY effective_date DESC LIMIT 1)
      UNION ALL
      SELECT effective_date, quantity
      FROM public.property_valuations
      WHERE financial_space_id=o.financial_space_id AND object_id=o.id
        AND effective_date>${from}::date AND effective_date<=${to}::date
    ) v
    WHERE o.financial_space_id=${spaceId}
    ORDER BY v.effective_date, o.id
  `.execute(trx);
  return result.rows;
}
