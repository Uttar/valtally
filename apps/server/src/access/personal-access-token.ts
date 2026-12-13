import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export const PAT_SCOPES = [
  'space:read',
  'accounts:read',
  'accounts:write',
  'transactions:read',
  'transactions:write',
  'configuration:read',
  'configuration:write',
  'imports:read',
  'imports:stage',
  'imports:commit',
  'budgets:read',
  'budgets:write',
] as const;

export type PatScope = (typeof PAT_SCOPES)[number];

export const DEFAULT_PAT_SCOPES: readonly PatScope[] = [
  'space:read',
  'accounts:read',
  'transactions:read',
  'configuration:read',
  'imports:read',
];

export type PatScopeFailure = 'empty' | 'duplicate' | 'malformed' | 'unknown';
export type PatScopeOutcome =
  | { readonly ok: true; readonly scopes: readonly PatScope[] }
  | { readonly ok: false; readonly reason: PatScopeFailure };

const PAT_SCOPE_SET = new Set<string>(PAT_SCOPES);
const SCOPE_LEXEME = /^[a-z]+:(?:read|write|stage|commit)$/;

export function normalizePatScopes(scopes: readonly string[] | undefined): PatScopeOutcome {
  if (scopes === undefined) {
    return { ok: true, scopes: DEFAULT_PAT_SCOPES };
  }
  if (scopes.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  if (scopes.some((scope) => !SCOPE_LEXEME.test(scope))) {
    return { ok: false, reason: 'malformed' };
  }
  if (new Set(scopes).size !== scopes.length) {
    return { ok: false, reason: 'duplicate' };
  }
  if (scopes.some((scope) => !PAT_SCOPE_SET.has(scope))) {
    return { ok: false, reason: 'unknown' };
  }
  const selected = new Set(scopes);
  return { ok: true, scopes: PAT_SCOPES.filter((scope) => selected.has(scope)) };
}

const TOKEN_PREFIX = 'vlt_pat_1';
const LOOKUP_PREFIX_BYTES = 12;
const SECRET_BYTES = 32;
const UUID_TEXT_LENGTH = 36;
const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const BASE64URL_CHARACTER = '[A-Za-z0-9_-]';
const SECRET_TEXT_LENGTH = 43;
export const PAT_PUBLIC_PREFIX_LENGTH = 16;
const PAT_PUBLIC_PREFIX_BODY = `${BASE64URL_CHARACTER}{${PAT_PUBLIC_PREFIX_LENGTH}}`;
export const PAT_PUBLIC_PREFIX_PATTERN = `^${PAT_PUBLIC_PREFIX_BODY}$`;
const PAT_SECRET_BODY = `${BASE64URL_CHARACTER}{${SECRET_TEXT_LENGTH}}`;
export const PAT_CREDENTIAL_PATTERN = `^${TOKEN_PREFIX}\\.(${UUID_PATTERN})\\.(${PAT_PUBLIC_PREFIX_BODY})\\.(${PAT_SECRET_BODY})$`;
export const PAT_CREDENTIAL_LENGTH =
  TOKEN_PREFIX.length + UUID_TEXT_LENGTH + PAT_PUBLIC_PREFIX_LENGTH + SECRET_TEXT_LENGTH + 3;
const TOKEN_PATTERN = new RegExp(PAT_CREDENTIAL_PATTERN);
const PAT_DIGEST_INFO = Buffer.from('valtally/personal-access-token/digest/v1', 'utf8');

export interface ParsedPatCredential {
  readonly spaceId: string;
  readonly prefix: string;
  readonly secret: Buffer;
}

export interface IssuedPatCredential {
  readonly token: string;
  readonly prefix: string;
  readonly digest: Buffer;
}

export function parsePatCredential(token: string): ParsedPatCredential | undefined {
  const matched = TOKEN_PATTERN.exec(token);
  if (matched === null) {
    return undefined;
  }
  const [, spaceId = '', prefix = '', encodedSecret = ''] = matched;
  const secret = Buffer.from(encodedSecret, 'base64url');
  if (secret.byteLength !== SECRET_BYTES || secret.toString('base64url') !== encodedSecret) {
    return undefined;
  }
  return { spaceId, prefix, secret };
}

export function digestPatSecret(masterKey: Buffer, spaceId: string, secret: Buffer): Buffer {
  const key = Buffer.from(
    hkdfSync('sha256', masterKey, Buffer.from(spaceId, 'utf8'), PAT_DIGEST_INFO, 32),
  );
  try {
    return createHmac('sha256', key).update(secret).digest();
  } finally {
    key.fill(0);
  }
}

export function issuePatCredential(masterKey: Buffer, spaceId: string): IssuedPatCredential {
  const prefix = randomBytes(LOOKUP_PREFIX_BYTES).toString('base64url');
  const secret = randomBytes(SECRET_BYTES);
  try {
    return {
      token: `${TOKEN_PREFIX}.${spaceId}.${prefix}.${secret.toString('base64url')}`,
      prefix,
      digest: digestPatSecret(masterKey, spaceId, secret),
    };
  } finally {
    secret.fill(0);
  }
}

export function patDigestsMatch(stored: Buffer, candidate: Buffer): boolean {
  const fixedCandidate = Buffer.alloc(32);
  candidate.copy(fixedCandidate, 0, 0, fixedCandidate.byteLength);
  const comparableStored = stored.byteLength === 32 ? stored : Buffer.alloc(32);
  try {
    const equal = timingSafeEqual(comparableStored, fixedCandidate);
    return stored.byteLength === 32 && candidate.byteLength === 32 && equal;
  } finally {
    fixedCandidate.fill(0);
    if (comparableStored !== stored) comparableStored.fill(0);
  }
}
