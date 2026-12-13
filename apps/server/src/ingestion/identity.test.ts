import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { createImportIdentity, addedImportFiles } from './identity.js';

it('separates spaces, purposes, directional labels and identical decoded ordinals', () => {
  const key = randomBytes(32);
  try {
    const a = createImportIdentity(key, 'space-a');
    const b = createImportIdentity(key, 'space-b');
    const digest = 'a'.repeat(64);
    expect(a('file', digest) === b('file', digest)).toBe(false);
    expect(a('file', digest) === a('occurrence', digest)).toBe(false);
    expect(
      a('label', ['category', 'expense', 'Synthetic']) ===
        a('label', ['category', 'income', 'Synthetic']),
    ).toBe(false);
    expect(a('occurrence', [digest, 1]) === a('occurrence', [digest, 2])).toBe(false);
  } finally {
    key.fill(0);
  }
});

it('accepts only added byte-identical file identities and preserves manifest multiplicity', () => {
  const a = { identity: 'a'.repeat(64), rows: 2 };
  const b = { identity: 'b'.repeat(64), rows: 3 };
  expect(addedImportFiles([b, a], [[a]])).toEqual(new Set([b.identity]));
  expect(addedImportFiles([a], [[a]])).toEqual(new Set());
  expect(() => addedImportFiles([b], [[a]])).toThrow('idempotency_conflict');
  expect(() => addedImportFiles([{ ...a, rows: 3 }], [[a]])).toThrow('idempotency_conflict');
  expect(() => addedImportFiles([a], [[a, a]])).toThrow('idempotency_conflict');
});
