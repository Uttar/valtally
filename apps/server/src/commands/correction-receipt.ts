import { createHash } from 'node:crypto';
import {
  isCanonicalTimestamp,
  isLedgerVersion,
  isReceiptDigest,
  isReceiptUuid,
  readPreviewReceipt,
  receiptExpiryFailure,
  signPreviewReceipt,
  type PreviewReceiptCodec,
} from './preview-receipt.js';
import { createTransactionCommandDigest } from './transaction-receipt.js';
import { createTransferCommandDigest } from './transfer-receipt.js';
import type { JournalCorrectionCommand } from '../ledger/corrections.js';

export const CORRECTION_RECEIPT_PATTERN =
  '^vlt_correction_preview_1\\.([A-Za-z0-9_-]{1,768})\\.([A-Za-z0-9_-]{43})$';
export const CORRECTION_RECEIPT_MAX_LENGTH = 844;
type Payload = readonly [1, string, string, string, string, string, string];
const codec: PreviewReceiptCodec<Payload> = {
  prefix: 'vlt_correction_preview_1',
  pattern: new RegExp(CORRECTION_RECEIPT_PATTERN),
  maximumLength: CORRECTION_RECEIPT_MAX_LENGTH,
  keyInfo: Buffer.from('valtally/journal-correction-receipt/v1'),
  isPayload(value): value is Payload {
    return (
      Array.isArray(value) &&
      value.length === 7 &&
      value[0] === 1 &&
      isReceiptUuid(value[1]) &&
      isReceiptUuid(value[2]) &&
      isReceiptDigest(value[3]) &&
      isReceiptDigest(value[4]) &&
      isLedgerVersion(value[5]) &&
      isCanonicalTimestamp(value[6])
    );
  },
};
export interface CorrectionBinding {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly commandDigest: string;
  readonly resourceDigest: string;
  readonly ledgerVersion: string;
}
export function correctionDigest(command: JournalCorrectionCommand): string {
  const t = command.transaction;
  const x = command.transfer;
  return createHash('sha256')
    .update(
      JSON.stringify([
        1,
        command.entryId,
        command.expectedRevisionId,
        command.action,
        command.restoreRevisionId ?? null,
        // Creation digests may equate omitted tags with an empty selection.
        // Corrections must distinguish preserve from explicit replacement even
        // when a comment is also supplied.
        [t, x].map((value) =>
          value
            ? [
                value.comment !== undefined,
                value.tags !== undefined,
                value.tagIds !== undefined,
                ...(value.customFields === undefined ? [] : [true]),
              ]
            : null,
        ),
        t
          ? createTransactionCommandDigest({
              ...t,
              assetId: t.amount.assetId,
              quantity: t.amount.quantity,
            })
          : null,
        x
          ? createTransferCommandDigest({
              ...x,
              sourceAssetId: x.sourceAmount.assetId,
              sourceQuantity: x.sourceAmount.quantity,
              destinationAssetId: x.destinationAmount.assetId,
              destinationQuantity: x.destinationAmount.quantity,
            })
          : null,
      ]),
    )
    .digest('hex');
}
export function signCorrectionReceipt(
  masterKey: Buffer,
  binding: CorrectionBinding,
  expiresAt: Date,
): string {
  return signPreviewReceipt(masterKey, binding.financialSpaceId, codec, [
    1,
    binding.actorId,
    binding.financialSpaceId,
    binding.commandDigest,
    binding.resourceDigest,
    binding.ledgerVersion,
    expiresAt.toISOString(),
  ]);
}
export function verifyCorrectionReceipt(
  masterKey: Buffer,
  receipt: string,
  binding: CorrectionBinding,
  now: Date,
): 'valid' | 'invalid' | 'expired' | 'stale' {
  const value = readPreviewReceipt(masterKey, receipt, binding.financialSpaceId, codec);
  if (
    !value ||
    value[1] !== binding.actorId ||
    value[2] !== binding.financialSpaceId ||
    value[3] !== binding.commandDigest
  )
    return 'invalid';
  const expiry = receiptExpiryFailure(value[6], now);
  if (expiry) return expiry.kind;
  return value[4] === binding.resourceDigest && value[5] === binding.ledgerVersion
    ? 'valid'
    : 'stale';
}
