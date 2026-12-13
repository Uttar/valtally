import { describe, expect, it } from 'vitest';

import { generateToken, hashToken, tokensMatch } from './tokens.js';

describe('session and setup token material', () => {
  it('generates 256 bits of entropy per token', () => {
    const token = generateToken();

    expect(Buffer.from(token, 'base64url').byteLength).toBe(32);
    expect(/^[A-Za-z0-9_-]+$/.test(token)).toBe(true);
  });

  it('never generates the same token twice', () => {
    const tokens = new Set(Array.from({ length: 64 }, () => generateToken()));

    expect(tokens.size).toBe(64);
  });

  it('stores a token only as a stable digest that does not contain it', () => {
    const token = generateToken();
    const digest = hashToken(token);

    expect(digest).toBe(hashToken(token));
    expect(/^[0-9a-f]{64}$/.test(digest)).toBe(true);
    expect(digest.includes(token)).toBe(false);
  });

  it('gives different tokens different digests', () => {
    expect(hashToken(generateToken()) === hashToken(generateToken())).toBe(false);
  });

  it('matches equal values and rejects unequal ones without throwing on length', () => {
    const token = generateToken();

    expect(tokensMatch(token, token)).toBe(true);
    expect(tokensMatch(token, generateToken())).toBe(false);
    expect(tokensMatch(token, '')).toBe(false);
    expect(tokensMatch('', '')).toBe(true);
  });
});
