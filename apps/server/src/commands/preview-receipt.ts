import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

export interface PreviewReceiptCodec<T> {
  readonly prefix: string;
  readonly pattern: RegExp;
  readonly maximumLength: number;
  readonly keyInfo: Buffer;
  isPayload(value: unknown): value is T;
}

const MAX_RECEIPT_LIFETIME_MS = 5 * 60 * 1_000;

function deriveKey(masterKey: Buffer, financialSpaceId: string, info: Buffer): Buffer {
  return Buffer.from(
    hkdfSync('sha256', masterKey, Buffer.from(financialSpaceId, 'utf8'), info, 32),
  );
}

export function signPreviewReceipt<T>(
  masterKey: Buffer,
  financialSpaceId: string,
  codec: PreviewReceiptCodec<T>,
  payload: T,
): string {
  const payloadBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const key = deriveKey(masterKey, financialSpaceId, codec.keyInfo);
  const signature = createHmac('sha256', key).update(payloadBytes).digest();
  try {
    return `${codec.prefix}.${payloadBytes.toString('base64url')}.${signature.toString('base64url')}`;
  } finally {
    payloadBytes.fill(0);
    signature.fill(0);
    key.fill(0);
  }
}

export function readPreviewReceipt<T>(
  masterKey: Buffer,
  receipt: string,
  financialSpaceId: string,
  codec: PreviewReceiptCodec<T>,
): T | undefined {
  if (receipt.length > codec.maximumLength) return undefined;
  const matched = codec.pattern.exec(receipt);
  if (matched === null) return undefined;
  const [, encoded = '', encodedSignature = ''] = matched;
  const payloadBytes = Buffer.from(encoded, 'base64url');
  const candidateSignature = Buffer.from(encodedSignature, 'base64url');
  const key = deriveKey(masterKey, financialSpaceId, codec.keyInfo);
  const calculatedSignature = createHmac('sha256', key).update(payloadBytes).digest();
  try {
    if (
      payloadBytes.toString('base64url') !== encoded ||
      candidateSignature.byteLength !== calculatedSignature.byteLength ||
      candidateSignature.toString('base64url') !== encodedSignature ||
      !timingSafeEqual(candidateSignature, calculatedSignature)
    ) {
      return undefined;
    }
    const text = payloadBytes.toString('utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return undefined;
    }
    return codec.isPayload(parsed) && JSON.stringify(parsed) === text ? parsed : undefined;
  } finally {
    payloadBytes.fill(0);
    candidateSignature.fill(0);
    calculatedSignature.fill(0);
    key.fill(0);
  }
}

export function receiptExpiryFailure(
  expiry: string,
  databaseNow: Date,
): { readonly kind: 'expired' | 'invalid' } | undefined {
  const expiresAt = Date.parse(expiry);
  if (expiresAt <= databaseNow.getTime()) return { kind: 'expired' };
  if (expiresAt - databaseNow.getTime() > MAX_RECEIPT_LIFETIME_MS) return { kind: 'invalid' };
  return undefined;
}

export function isReceiptUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}

export function isReceiptDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export function isReceiptVersion(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 1;
}

export function isLedgerVersion(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,18})$/.test(value);
}

export function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const timestamp = Date.parse(value);
  return !Number.isNaN(timestamp) && new Date(timestamp).toISOString() === value;
}
