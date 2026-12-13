import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 256 bits, which is why the stored digest needs no key stretching. */
const TOKEN_BYTES = 32;

/**
 * A bearer-shaped credential: the session cookie value, the per-session CSRF token,
 * and the one-time setup secret. `base64url` keeps it safe both in a cookie value and
 * in a file an operator reads.
 */
export function generateToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/**
 * SHA-256 is sufficient here and deliberately not Argon2id: these tokens carry full
 * machine entropy, so there is no low-entropy guess space for a memory-hard function
 * to defend, and a lookup must stay cheap enough to run on every request.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Compares two token-shaped values without leaking their common prefix through
 * timing. Different lengths are a mismatch rather than an exception.
 */
export function tokensMatch(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8');
  const rightBytes = Buffer.from(right, 'utf8');
  if (leftBytes.byteLength !== rightBytes.byteLength) {
    return false;
  }
  return timingSafeEqual(leftBytes, rightBytes);
}
