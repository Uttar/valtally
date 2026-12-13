import type { ListJournalHistory200RevisionsItem } from '../api/generated/valtally.js';
import { transferInputQuantity } from './transfer-fee.js';

/** Values for a new draft, deliberately excluding journal and write-attempt identity. */
export type DuplicateEntrySeed = Pick<
  ListJournalHistory200RevisionsItem,
  | 'effective_date'
  | 'category_id'
  | 'category_name'
  | 'merchant'
  | 'comment'
  | 'participant'
  | 'custom_fields'
  | 'items'
  | 'tags'
  | 'legs'
  | 'fee'
  | 'fee_asset'
  | 'fee_category_name'
> & {
  kind: 'expense' | 'income' | 'transfer';
  sourceQuantity: string;
};

export function duplicateEntrySeed(
  revision: ListJournalHistory200RevisionsItem,
): DuplicateEntrySeed | undefined {
  if (revision.state !== 'posted' || revision.kind === 'opening') return undefined;
  return {
    kind: revision.kind,
    effective_date: revision.effective_date,
    sourceQuantity: transferInputQuantity(revision),
    category_id: revision.category_id,
    category_name: revision.category_name,
    ...(revision.merchant !== undefined ? { merchant: revision.merchant } : {}),
    comment: revision.comment,
    ...(revision.participant !== undefined
      ? { participant: revision.participant ? { ...revision.participant } : revision.participant }
      : {}),
    ...(revision.custom_fields !== undefined
      ? { custom_fields: revision.custom_fields.map((field) => ({ ...field })) }
      : {}),
    ...(revision.items !== undefined ? { items: revision.items.map((item) => ({ ...item })) } : {}),
    tags: revision.tags.map((tag) => ({ ...tag })),
    legs: revision.legs.map((leg) => ({ ...leg, asset: { ...leg.asset } })),
    ...(revision.fee !== undefined
      ? { fee: revision.fee ? { ...revision.fee } : revision.fee }
      : {}),
    ...(revision.fee_asset !== undefined
      ? { fee_asset: revision.fee_asset ? { ...revision.fee_asset } : revision.fee_asset }
      : {}),
    ...(revision.fee_category_name !== undefined
      ? { fee_category_name: revision.fee_category_name }
      : {}),
  };
}
