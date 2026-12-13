import { canonicalItems, type TransactionItem } from '../ledger/transaction-items.js';
import { canonicalFieldSelections, type FieldSelection } from '../ledger/transaction-fields.js';
import { createHash } from 'node:crypto';

import {
  isCanonicalTimestamp,
  isLedgerVersion,
  isReceiptDigest,
  isReceiptUuid,
  isReceiptVersion,
  readPreviewReceipt,
  receiptExpiryFailure,
  signPreviewReceipt,
  type PreviewReceiptCodec,
} from './preview-receipt.js';

const RECEIPT_PREFIX = 'vlt_transaction_preview_1';
export const TRANSACTION_RECEIPT_PATTERN =
  '^vlt_transaction_preview_1\\.([A-Za-z0-9_-]{1,768})\\.([A-Za-z0-9_-]{43})$';
export const TRANSACTION_RECEIPT_MAX_LENGTH = 844;

export interface TransactionDigestCommand {
  readonly items?: readonly TransactionItem[];
  readonly direction: 'expense' | 'income';
  readonly accountId: string;
  readonly categoryId: string;
  readonly assetId: string;
  readonly quantity: string;
  readonly effectiveDate: string;
  readonly merchant?: string | null;
  readonly comment?: string;
  readonly tags?: readonly string[];
  readonly participantId?: string | null;
  readonly customFields?: readonly FieldSelection[];
  readonly tagIds?: readonly string[];
}

export interface TransactionResourceDigestInput {
  readonly itemCategories?: readonly (readonly (string | number | boolean)[])[];
  readonly accountAccountingRole: string;
  readonly accountAssetPolicy: string;
  readonly accountAssetId: string;
  readonly categoryDirection: string;
  readonly assetId: string;
  readonly assetCode: string;
  readonly assetKind: string;
  readonly assetDecimalPlaces: number;
  readonly assetNetwork: string | null;
  readonly assetContractAddress: string | null;
}

export interface TransactionReceiptBinding {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly commandDigest: string;
  readonly resourceDigest: string;
  readonly accountVersion: number;
  readonly categoryVersion: number;
  readonly ledgerVersion: string;
}

export interface TransactionReceiptPayload extends TransactionReceiptBinding {
  readonly expiresAt: Date;
}

export type TransactionReceiptVerification =
  | { readonly kind: 'valid' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'stale' };

type EncodedReceiptPayload = readonly [
  version: 1,
  operation: 'createTransaction',
  actorId: string,
  financialSpaceId: string,
  commandDigest: string,
  resourceDigest: string,
  accountVersion: number,
  categoryVersion: number,
  ledgerVersion: string,
  expiresAt: string,
];

function isEncodedPayload(value: unknown): value is EncodedReceiptPayload {
  return (
    Array.isArray(value) &&
    value.length === 10 &&
    value[0] === 1 &&
    value[1] === 'createTransaction' &&
    isReceiptUuid(value[2]) &&
    isReceiptUuid(value[3]) &&
    isReceiptDigest(value[4]) &&
    isReceiptDigest(value[5]) &&
    isReceiptVersion(value[6]) &&
    isReceiptVersion(value[7]) &&
    isLedgerVersion(value[8]) &&
    isCanonicalTimestamp(value[9])
  );
}

const CODEC: PreviewReceiptCodec<EncodedReceiptPayload> = {
  prefix: RECEIPT_PREFIX,
  pattern: new RegExp(TRANSACTION_RECEIPT_PATTERN),
  maximumLength: TRANSACTION_RECEIPT_MAX_LENGTH,
  keyInfo: Buffer.from('valtally/transaction-preview-receipt/v1', 'utf8'),
  isPayload: isEncodedPayload,
};

export function createTransactionCommandDigest(command: TransactionDigestCommand): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        1,
        command.direction,
        command.accountId,
        command.categoryId,
        command.assetId,
        command.quantity,
        command.effectiveDate,
        ...(command.items === undefined ? [] : [['items', canonicalItems(command.items)]]),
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
      ]),
    )
    .digest('hex');
}

export function createTransactionResourceDigest(resource: TransactionResourceDigestInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        1,
        resource.accountAccountingRole,
        resource.accountAssetPolicy,
        resource.accountAssetId,
        resource.categoryDirection,
        resource.assetId,
        resource.assetCode,
        resource.assetKind,
        resource.assetDecimalPlaces,
        resource.assetNetwork,
        resource.assetContractAddress,
        ...(resource.itemCategories === undefined ? [] : [resource.itemCategories]),
      ]),
    )
    .digest('hex');
}

export function createTransactionPreviewReceipt(
  masterKey: Buffer,
  payload: TransactionReceiptPayload,
): string {
  return signPreviewReceipt(masterKey, payload.financialSpaceId, CODEC, [
    1,
    'createTransaction',
    payload.actorId,
    payload.financialSpaceId,
    payload.commandDigest,
    payload.resourceDigest,
    payload.accountVersion,
    payload.categoryVersion,
    payload.ledgerVersion,
    payload.expiresAt.toISOString(),
  ]);
}

export function verifyTransactionPreviewReceipt(
  masterKey: Buffer,
  receipt: string,
  expected: TransactionReceiptBinding,
  databaseNow: Date,
): TransactionReceiptVerification {
  const payload = readPreviewReceipt(masterKey, receipt, expected.financialSpaceId, CODEC);
  if (
    payload === undefined ||
    payload[2] !== expected.actorId ||
    payload[3] !== expected.financialSpaceId ||
    payload[4] !== expected.commandDigest
  ) {
    return { kind: 'invalid' };
  }
  const expiry = receiptExpiryFailure(payload[9], databaseNow);
  if (expiry !== undefined) return expiry;
  if (
    payload[5] !== expected.resourceDigest ||
    payload[6] !== expected.accountVersion ||
    payload[7] !== expected.categoryVersion ||
    payload[8] !== expected.ledgerVersion
  ) {
    return { kind: 'stale' };
  }
  return { kind: 'valid' };
}
