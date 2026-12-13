import { describe, expect, it } from 'vitest';

import type { MigrationIdentity } from './catalog.js';
import { classifySchemaState } from './state.js';

const identity = (
  version: number,
  name = `m${version}`,
  checksum = `c${version}`,
): MigrationIdentity => ({
  version,
  name,
  checksum,
});

describe('classifySchemaState', () => {
  it('reports an uninitialised schema when the migration ledger does not exist', () => {
    expect(classifySchemaState([identity(1)], null)).toBe('uninitialized');
  });

  it('reports a diverged schema when the ledger exists but records nothing', () => {
    // An absent ledger is a database awaiting its first migration. A ledger that
    // exists and is empty is a database whose history was erased: the baseline
    // creates the ledger and records itself in one transaction, so no observer can
    // ever legitimately see the table without its first row. Treating that as
    // `behind` would reapply the whole history over an unknown schema.
    expect(classifySchemaState([identity(1)], [])).toBe('diverged');
  });

  it('reports a current schema when neither the artifact nor the ledger has migrations', () => {
    expect(classifySchemaState([], [])).toBe('current');
  });

  it('reports a schema behind the artifact when only a prefix has been applied', () => {
    expect(classifySchemaState([identity(1), identity(2)], [identity(1)])).toBe('behind');
  });

  it('reports a current schema when the applied ledger matches the artifact exactly', () => {
    expect(classifySchemaState([identity(1), identity(2)], [identity(1), identity(2)])).toBe(
      'current',
    );
  });

  it('reports an ahead schema when the database carries a migration the artifact does not know', () => {
    expect(classifySchemaState([identity(1)], [identity(1), identity(2)])).toBe('ahead');
  });

  it('reports a diverged schema when an applied version is out of order', () => {
    expect(classifySchemaState([identity(1), identity(2)], [identity(2)])).toBe('diverged');
  });

  it('reports a diverged schema when an applied version is missing from the middle', () => {
    expect(
      classifySchemaState([identity(1), identity(2), identity(3)], [identity(1), identity(3)]),
    ).toBe('diverged');
  });

  it('reports a diverged schema when an applied checksum no longer matches the artifact', () => {
    expect(classifySchemaState([identity(1)], [identity(1, 'm1', 'tampered')])).toBe('diverged');
  });

  it('reports a diverged schema when an applied name no longer matches the artifact', () => {
    expect(classifySchemaState([identity(1)], [identity(1, 'renamed')])).toBe('diverged');
  });

  it('prefers divergence over ahead when the shared prefix already disagrees', () => {
    expect(classifySchemaState([identity(1)], [identity(1, 'm1', 'tampered'), identity(2)])).toBe(
      'diverged',
    );
  });
});
