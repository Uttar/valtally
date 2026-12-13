import { feeDigest, type TransferFee } from '../ledger/transfer-fee.js';
import { canonicalFieldSelections, type FieldSelection } from '../ledger/transaction-fields.js';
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

const RECEIPT_PREFIX = 'vlt_transfer_preview_1';
export const TRANSFER_RECEIPT_PATTERN =
  '^vlt_transfer_preview_1\\.([A-Za-z0-9_-]{1,768})\\.([A-Za-z0-9_-]{43})$';
export const TRANSFER_RECEIPT_MAX_LENGTH = 841;

export interface TransferDigestCommand {
  readonly fee?: TransferFee | null;
  readonly sourceAccountId: string;
  readonly destinationAccountId: string;
  readonly sourceAssetId: string;
  readonly sourceQuantity: string;
  readonly destinationAssetId: string;
  readonly destinationQuantity: string;
  readonly effectiveDate: string;
  readonly merchant?: string | null;
  readonly comment?: string;
  readonly tags?: readonly string[];
  readonly participantId?: string | null;
  readonly customFields?: readonly FieldSelection[];
  readonly tagIds?: readonly string[];
}

export interface TransferResourceDigestInput {
  readonly feeCategory?: {
    readonly id: string;
    readonly version: number;
    readonly direction: string;
  };
  readonly sourceAccountRole: string;
  readonly sourceAccountVersion: number;
  readonly sourceAssetId: string;
  readonly sourceAssetCode: string;
  readonly sourceAssetKind: string;
  readonly sourceAssetDecimalPlaces: number;
  readonly sourceAssetNetwork: string | null;
  readonly sourceAssetContractAddress: string | null;
  readonly destinationAccountRole: string;
  readonly destinationAccountVersion: number;
  readonly destinationAssetId: string;
  readonly destinationAssetCode: string;
  readonly destinationAssetKind: string;
  readonly destinationAssetDecimalPlaces: number;
  readonly destinationAssetNetwork: string | null;
  readonly destinationAssetContractAddress: string | null;
}

export interface TransferReceiptBinding {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly commandDigest: string;
  readonly resourceDigest: string;
  readonly ledgerVersion: string;
}

export interface TransferReceiptPayload extends TransferReceiptBinding {
  readonly expiresAt: Date;
}

export type TransferReceiptVerification =
  | { readonly kind: 'valid' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'stale' };

type EncodedReceiptPayload = readonly [
  version: 1,
  operation: 'createTransfer',
  actorId: string,
  financialSpaceId: string,
  commandDigest: string,
  resourceDigest: string,
  ledgerVersion: string,
  expiresAt: string,
];

function isEncodedPayload(value: unknown): value is EncodedReceiptPayload {
  return (
    Array.isArray(value) &&
    value.length === 8 &&
    value[0] === 1 &&
    value[1] === 'createTransfer' &&
    isReceiptUuid(value[2]) &&
    isReceiptUuid(value[3]) &&
    isReceiptDigest(value[4]) &&
    isReceiptDigest(value[5]) &&
    isLedgerVersion(value[6]) &&
    isCanonicalTimestamp(value[7])
  );
}

const CODEC: PreviewReceiptCodec<EncodedReceiptPayload> = {
  prefix: RECEIPT_PREFIX,
  pattern: new RegExp(TRANSFER_RECEIPT_PATTERN),
  maximumLength: TRANSFER_RECEIPT_MAX_LENGTH,
  keyInfo: Buffer.from('valtally/transfer-preview-receipt/v1', 'utf8'),
  isPayload: isEncodedPayload,
};

export function createTransferCommandDigest(command: TransferDigestCommand): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        1,
        command.sourceAccountId,
        command.destinationAccountId,
        command.sourceAssetId,
        command.sourceQuantity,
        command.destinationAssetId,
        command.destinationQuantity,
        command.effectiveDate,
        ...(command.merchant === undefined ? [] : [['merchant', command.merchant]]),
        ...(command.comment === undefined &&
        command.tags === undefined &&
        command.tagIds === undefined
          ? []
          : [command.comment ?? null, command.tags ?? []]),
        ...(command.tagIds === undefined ? [] : [command.tagIds]),
        ...(command.participantId === undefined ? [] : [['participant', command.participantId]]),
        ...(command.customFields === undefined
          ? []
          : [canonicalFieldSelections(command.customFields)]),
        ...feeDigest(command.fee),
      ]),
    )
    .digest('hex');
}

export function createTransferResourceDigest(resource: TransferResourceDigestInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        1,
        resource.sourceAccountRole,
        resource.sourceAccountVersion,
        resource.sourceAssetId,
        resource.sourceAssetCode,
        resource.sourceAssetKind,
        resource.sourceAssetDecimalPlaces,
        resource.sourceAssetNetwork,
        resource.sourceAssetContractAddress,
        resource.destinationAccountRole,
        resource.destinationAccountVersion,
        resource.destinationAssetId,
        resource.destinationAssetCode,
        resource.destinationAssetKind,
        resource.destinationAssetDecimalPlaces,
        resource.destinationAssetNetwork,
        resource.destinationAssetContractAddress,
        ...(resource.feeCategory
          ? [
              [
                'fee_category',
                resource.feeCategory.id,
                resource.feeCategory.version,
                resource.feeCategory.direction,
              ],
            ]
          : []),
      ]),
    )
    .digest('hex');
}

export function createTransferPreviewReceipt(
  masterKey: Buffer,
  payload: TransferReceiptPayload,
): string {
  return signPreviewReceipt(masterKey, payload.financialSpaceId, CODEC, [
    1,
    'createTransfer',
    payload.actorId,
    payload.financialSpaceId,
    payload.commandDigest,
    payload.resourceDigest,
    payload.ledgerVersion,
    payload.expiresAt.toISOString(),
  ]);
}

export function verifyTransferPreviewReceipt(
  masterKey: Buffer,
  receipt: string,
  expected: TransferReceiptBinding,
  databaseNow: Date,
): TransferReceiptVerification {
  const payload = readPreviewReceipt(masterKey, receipt, expected.financialSpaceId, CODEC);
  if (
    payload === undefined ||
    payload[2] !== expected.actorId ||
    payload[3] !== expected.financialSpaceId ||
    payload[4] !== expected.commandDigest
  ) {
    return { kind: 'invalid' };
  }
  const expiry = receiptExpiryFailure(payload[7], databaseNow);
  if (expiry !== undefined) return expiry;
  if (payload[5] !== expected.resourceDigest || payload[6] !== expected.ledgerVersion) {
    return { kind: 'stale' };
  }
  return { kind: 'valid' };
}
