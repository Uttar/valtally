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

const RECEIPT_PREFIX = 'vlt_opening_preview_1';
export const OPENING_RECEIPT_PATTERN =
  '^vlt_opening_preview_1\\.([A-Za-z0-9_-]{1,768})\\.([A-Za-z0-9_-]{43})$';
export const OPENING_RECEIPT_MAX_LENGTH = 840;

export interface OpeningDigestCommand {
  readonly expectedRevisionId?: string;
  readonly accountId: string;
  readonly assetId: string;
  readonly quantity: string;
  readonly effectiveDate: string;
}

export interface OpeningResourceDigestInput {
  readonly accountAccountingRole: string;
  readonly accountAssetPolicy: string;
  readonly accountAssetId: string;
  readonly assetId: string;
  readonly assetCode: string;
  readonly assetKind: string;
  readonly assetDecimalPlaces: number;
  readonly assetNetwork: string | null;
  readonly assetContractAddress: string | null;
}

export interface OpeningReceiptBinding {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly accountId: string;
  readonly commandDigest: string;
  readonly resourceDigest: string;
  readonly accountVersion: number;
  readonly ledgerVersion: string;
}

export interface OpeningReceiptPayload extends OpeningReceiptBinding {
  readonly expiresAt: Date;
}

export type OpeningReceiptVerification =
  | { readonly kind: 'valid' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'stale' };

type EncodedReceiptPayload = readonly [
  version: 1,
  operation: 'createOpening',
  actorId: string,
  financialSpaceId: string,
  accountId: string,
  commandDigest: string,
  resourceDigest: string,
  accountVersion: number,
  ledgerVersion: string,
  expiresAt: string,
];

function isEncodedPayload(value: unknown): value is EncodedReceiptPayload {
  return (
    Array.isArray(value) &&
    value.length === 10 &&
    value[0] === 1 &&
    value[1] === 'createOpening' &&
    isReceiptUuid(value[2]) &&
    isReceiptUuid(value[3]) &&
    isReceiptUuid(value[4]) &&
    isReceiptDigest(value[5]) &&
    isReceiptDigest(value[6]) &&
    isReceiptVersion(value[7]) &&
    isLedgerVersion(value[8]) &&
    isCanonicalTimestamp(value[9])
  );
}

const CODEC: PreviewReceiptCodec<EncodedReceiptPayload> = {
  prefix: RECEIPT_PREFIX,
  pattern: new RegExp(OPENING_RECEIPT_PATTERN),
  maximumLength: OPENING_RECEIPT_MAX_LENGTH,
  keyInfo: Buffer.from('valtally/opening-preview-receipt/v1', 'utf8'),
  isPayload: isEncodedPayload,
};

export function createOpeningCommandDigest(command: OpeningDigestCommand): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        1,
        command.accountId,
        command.assetId,
        command.quantity,
        command.effectiveDate,
        ...(command.expectedRevisionId ? [command.expectedRevisionId] : []),
      ]),
    )
    .digest('hex');
}

export function createOpeningResourceDigest(resource: OpeningResourceDigestInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        1,
        resource.accountAccountingRole,
        resource.accountAssetPolicy,
        resource.accountAssetId,
        resource.assetId,
        resource.assetCode,
        resource.assetKind,
        resource.assetDecimalPlaces,
        resource.assetNetwork,
        resource.assetContractAddress,
      ]),
    )
    .digest('hex');
}

export function createOpeningPreviewReceipt(
  masterKey: Buffer,
  payload: OpeningReceiptPayload,
): string {
  return signPreviewReceipt(masterKey, payload.financialSpaceId, CODEC, [
    1,
    'createOpening',
    payload.actorId,
    payload.financialSpaceId,
    payload.accountId,
    payload.commandDigest,
    payload.resourceDigest,
    payload.accountVersion,
    payload.ledgerVersion,
    payload.expiresAt.toISOString(),
  ]);
}

export function verifyOpeningPreviewReceipt(
  masterKey: Buffer,
  receipt: string,
  expected: OpeningReceiptBinding,
  databaseNow: Date,
): OpeningReceiptVerification {
  const payload = readPreviewReceipt(masterKey, receipt, expected.financialSpaceId, CODEC);
  if (
    payload === undefined ||
    payload[2] !== expected.actorId ||
    payload[3] !== expected.financialSpaceId ||
    payload[4] !== expected.accountId ||
    payload[5] !== expected.commandDigest
  ) {
    return { kind: 'invalid' };
  }
  const expiry = receiptExpiryFailure(payload[9], databaseNow);
  if (expiry !== undefined) return expiry;
  if (
    payload[6] !== expected.resourceDigest ||
    payload[7] !== expected.accountVersion ||
    payload[8] !== expected.ledgerVersion
  ) {
    return { kind: 'stale' };
  }
  return { kind: 'valid' };
}
