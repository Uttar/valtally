import { createHmac, randomBytes, randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import { parseLocalSetup, requireLocalAgent } from './local-agent.js';

import {
  DEFAULT_PAT_SCOPES,
  PAT_CREDENTIAL_LENGTH,
  PAT_CREDENTIAL_PATTERN,
  PAT_PUBLIC_PREFIX_LENGTH,
  PAT_PUBLIC_PREFIX_PATTERN,
  PAT_SCOPES,
  digestPatSecret,
  issuePatCredential,
  normalizePatScopes,
  parsePatCredential,
  patDigestsMatch,
} from './personal-access-token.js';

describe('personal access token scopes', () => {
  it('defines only the EasyFinance MVP scope vocabulary', () => {
    expect(PAT_SCOPES).toEqual([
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
    ]);
  });

  it('defaults an omitted scope set to the five read scopes', () => {
    expect(normalizePatScopes(undefined)).toEqual({ ok: true, scopes: DEFAULT_PAT_SCOPES });
    expect(DEFAULT_PAT_SCOPES).toEqual([
      'space:read',
      'accounts:read',
      'transactions:read',
      'configuration:read',
      'imports:read',
    ]);
  });

  it('preserves a valid explicit owner selection in canonical vocabulary order', () => {
    expect(normalizePatScopes(['imports:commit', 'space:read', 'accounts:write'])).toEqual({
      ok: true,
      scopes: ['space:read', 'accounts:write', 'imports:commit'],
    });
  });

  it.each([
    [[], 'empty'],
    [['space:read', 'space:read'], 'duplicate'],
    [['space:read', 'space:write'], 'unknown'],
    [[' space:read'], 'malformed'],
    [['SPACE:READ'], 'malformed'],
  ])('rejects the explicit scope set %j as %s', (scopes, reason) => {
    expect(normalizePatScopes(scopes)).toEqual({ ok: false, reason });
  });
});

describe('personal access token credential', () => {
  it('owns one exact public-prefix and full-credential lexical contract', () => {
    expect(PAT_PUBLIC_PREFIX_LENGTH).toBe(16);
    expect(PAT_CREDENTIAL_LENGTH).toBe(107);

    const issued = issuePatCredential(randomBytes(32), randomUUID());
    expect(new RegExp(PAT_PUBLIC_PREFIX_PATTERN).test(issued.prefix)).toBe(true);
    expect(issued.token.length, 'issued PAT length is not canonical').toBe(PAT_CREDENTIAL_LENGTH);
    expect(
      new RegExp(PAT_CREDENTIAL_PATTERN).test(issued.token),
      'issued PAT pattern is not canonical',
    ).toBe(true);
  });

  it('carries only a validated public lookup hint beside 256 random secret bits', () => {
    const masterKey = randomBytes(32);
    const spaceId = randomUUID();

    const issued = issuePatCredential(masterKey, spaceId);
    const parsed = parsePatCredential(issued.token);

    expect(parsed?.spaceId).toBe(spaceId);
    expect(parsed?.prefix).toBe(issued.prefix);
    expect(parsed?.secret.byteLength).toBe(32);
    expect(new RegExp(PAT_PUBLIC_PREFIX_PATTERN).test(issued.prefix)).toBe(true);
    expect(issued.digest.byteLength).toBe(32);
    expect(issued.digest.includes(parsed?.secret ?? Buffer.alloc(0))).toBe(false);
  });

  it('generates distinct credentials and digests', () => {
    const masterKey = randomBytes(32);
    const spaceId = randomUUID();
    const first = issuePatCredential(masterKey, spaceId);
    const second = issuePatCredential(masterKey, spaceId);

    expect(first.token === second.token).toBe(false);
    expect(first.prefix === second.prefix).toBe(false);
    expect(first.digest.equals(second.digest)).toBe(false);
  });

  function mutatedToken(part: number, value: string): string {
    const parts = issuePatCredential(randomBytes(32), randomUUID()).token.split('.');
    parts[part] = value;
    return parts.join('.');
  }

  it.each([
    { label: 'empty', makeToken: () => '' },
    { label: 'authorization header', makeToken: () => 'Bearer anything' },
    { label: 'version only', makeToken: () => 'vlt_pat_1' },
    { label: 'wrong version', makeToken: () => mutatedToken(0, 'vlt_pat_2') },
    { label: 'invalid space hint', makeToken: () => mutatedToken(1, 'not-a-uuid') },
    { label: 'short prefix', makeToken: () => mutatedToken(2, 'short') },
    { label: 'short secret', makeToken: () => mutatedToken(3, 'short') },
    {
      label: 'extra segment',
      makeToken: () => `${issuePatCredential(randomBytes(32), randomUUID()).token}.extra`,
    },
  ])('rejects the malformed lexical form without throwing: $label', ({ makeToken }) => {
    const token = makeToken();
    const parsed = parsePatCredential(token);
    const accepted = parsed !== undefined;
    parsed?.secret.fill(0);
    expect(accepted, 'malformed PAT input was accepted').toBe(false);
  });

  it('derives a purpose-separated keyed HMAC that changes across spaces', () => {
    const masterKey = randomBytes(32);
    const secret = randomBytes(32);
    const firstSpace = randomUUID();
    const secondSpace = randomUUID();

    const first = digestPatSecret(masterKey, firstSpace, secret);
    const second = digestPatSecret(masterKey, secondSpace, secret);
    const unseparated = createHmac('sha256', masterKey).update(secret).digest();

    expect(first.equals(second)).toBe(false);
    expect(first.equals(unseparated)).toBe(false);
  });

  it('compares digests without throwing or accepting a different-length candidate', () => {
    const digest = randomBytes(32);

    expect(patDigestsMatch(digest, Buffer.from(digest))).toBe(true);
    expect(patDigestsMatch(digest, randomBytes(32))).toBe(false);
    expect(patDigestsMatch(digest, randomBytes(31))).toBe(false);
    expect(patDigestsMatch(digest, Buffer.alloc(0))).toBe(false);
  });
});

describe('local console authority', () => {
  it('requires explicit enablement, with no localhost or token fallback', () => {
    for (const value of [undefined, '', '0', 'true', 'localhost'])
      expect(() => requireLocalAgent(value)).toThrow('local_agent_disabled');
    expect(() => requireLocalAgent('1')).not.toThrow();
  });
  it('requires explicit initial financial choices and never silently fills defaults', () => {
    expect(parseLocalSetup([])).toBeUndefined();
    expect(
      parseLocalSetup(['--currency', 'EUR', '--timezone', 'Europe/Paris', '--locale', 'ru']),
    ).toEqual({
      name: undefined,
      baseAssetCode: 'EUR',
      timezone: 'Europe/Paris',
      defaultLocale: 'ru',
    });
    expect(() => parseLocalSetup(['--currency', 'EUR'])).toThrow();
    expect(() => parseLocalSetup(['--name', 'One', '--name', 'Two'])).toThrow();
    expect(() => parseLocalSetup(['--token', 'synthetic'])).toThrow();
    expect(
      parseLocalSetup([
        '--name',
        'Synthetic',
        '--currency',
        'EUR',
        '--timezone',
        'Europe/Paris',
        '--locale',
        'ru',
      ]),
    ).toEqual({
      name: 'Synthetic',
      baseAssetCode: 'EUR',
      timezone: 'Europe/Paris',
      defaultLocale: 'ru',
    });
  });
});
