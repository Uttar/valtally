// tenancy-family: ledger
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { sha256 } from '../commands/results.js';
import type { FieldSelection } from './transaction-fields.js';

/** Bind only selected metadata, so unrelated configuration does not cancel a preview. */
export async function bindPreviewMetadata(
  trx: Transaction<DatabaseSchema>,
  space: string,
  financialDigest: string,
  command: {
    readonly participantId?: string | null;
    readonly customFields?: readonly FieldSelection[];
  },
): Promise<string> {
  const fieldIds = [...new Set((command.customFields ?? []).map((field) => field.field_id))].sort();
  if (command.participantId == null && !fieldIds.length) return financialDigest;
  const participant =
    command.participantId == null
      ? null
      : await trx
          .selectFrom('household_people')
          .select(['id', 'version', 'archived'])
          .where('financial_space_id', '=', space)
          .where('id', '=', command.participantId)
          .executeTakeFirst();
  const fields = !fieldIds.length
    ? []
    : await trx
        .selectFrom('transaction_fields')
        .select(['id', 'version', 'archived'])
        .where('financial_space_id', '=', space)
        .where('id', 'in', fieldIds)
        .orderBy('id')
        .execute();
  return sha256(JSON.stringify([financialDigest, participant ?? null, fields]));
}
