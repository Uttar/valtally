import { describe, expect, it } from 'vitest';

import { readPrecondition, versionTag } from './preconditions.js';

describe('version precondition tags', () => {
  it.each([
    ['zero', 0, '"0"'],
    ['a positive version', 42, '"42"'],
    ['a ten-digit PostgreSQL integer', 1_000_000_000, '"1000000000"'],
    ['the largest PostgreSQL integer', 2_147_483_647, '"2147483647"'],
  ])('round-trips %s canonically', (_case, version, tag) => {
    expect(versionTag(version)).toBe(tag);
    expect(readPrecondition(tag)).toEqual({ kind: 'version', version });
  });

  it('distinguishes a missing precondition from one that cannot be used', () => {
    expect(readPrecondition(undefined)).toEqual({ kind: 'absent' });
  });

  it.each([
    ['a leading-zero alias', '"01"'],
    ['a leading-zero alias for zero', '"00"'],
    ['a value beyond PostgreSQL integer storage', '"2147483648"'],
    ['a weak tag', 'W/"1"'],
    ['a validator list', '"1", "2"'],
    ['a wildcard', '*'],
    ['a positive sign', '"+1"'],
    ['a negative sign', '"-1"'],
    ['leading whitespace inside the opaque value', '" 1"'],
    ['trailing whitespace inside the opaque value', '"1 "'],
    ['a decimal representation', '"1.0"'],
    ['an exponential representation', '"1e0"'],
  ])('rejects %s', (_case, tag) => {
    expect(readPrecondition(tag)).toEqual({ kind: 'unusable' });
  });

  it('rejects repeated validators even when each value is canonical', () => {
    expect(readPrecondition(['"1"', '"1"'])).toEqual({ kind: 'unusable' });
  });
});
