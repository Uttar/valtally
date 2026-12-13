import { formatAtomicQuantity } from './opening-amount.js';

/** Explicit commission in the source account's asset; never inferred from a rate. */
export interface TransferFee {
  readonly asset_id: string;
  readonly quantity: string;
  readonly category_id: string;
  readonly included_in_source: boolean;
}

export interface RevisionFee {
  readonly fee_asset_id: string | null;
  readonly fee_quantity: string | null;
  readonly fee_category_id: string | null;
  readonly fee_included_in_source: boolean | null;
}

export function revisionFee(row: RevisionFee, decimalPlaces: number): TransferFee | null {
  if (row.fee_quantity === null) return null;
  if (
    row.fee_asset_id === null ||
    row.fee_category_id === null ||
    row.fee_included_in_source === null
  )
    throw new Error('incomplete revision fee');
  return {
    asset_id: row.fee_asset_id,
    quantity: formatAtomicQuantity(BigInt(row.fee_quantity), decimalPlaces),
    category_id: row.fee_category_id,
    included_in_source: row.fee_included_in_source,
  };
}

/** An omitted fee must retain the original command's digest bytes. */
export function feeDigest(fee: TransferFee | null | undefined): readonly unknown[] {
  return fee === undefined
    ? []
    : [
        [
          'fee',
          fee === null
            ? null
            : [fee.asset_id, fee.quantity, fee.category_id, fee.included_in_source],
        ],
      ];
}
