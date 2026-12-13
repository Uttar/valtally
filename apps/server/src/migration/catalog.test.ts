import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BASELINE, loadMigrationCatalog } from './catalog.js';
import { ORIGINAL_HISTORY } from './history.js';
import { classifySchemaState } from './state.js';

const production = fileURLToPath(new URL('../../migrations/', import.meta.url));
const file = '0053_baseline.sql';

it('ships the pinned baseline equivalent to the entire original ledger', async () => {
  const catalog = await loadMigrationCatalog(production);
  expect(catalog[0]).toMatchObject({ version: 53, name: 'baseline', checksum: BASELINE.checksum });
  expect(catalog.map((entry) => entry.version)).toEqual(catalog.map((_, index) => 53 + index));
  expect(ORIGINAL_HISTORY).toHaveLength(BASELINE.version);
  // Independently recorded SHA-256 of ordered version|name|checksum lines, including LF.
  const lines = ORIGINAL_HISTORY.map(
    ({ version, name, checksum }) => [version, name, checksum].join('|') + '\n',
  ).join('');
  expect(createHash('sha256').update(lines).digest('hex')).toBe(
    'bf60974e69c95e9541c1d67529aae86c0a5bb73d16ff0ac10858e29b98d83208',
  );
  expect(classifySchemaState(catalog.slice(0, 1), ORIGINAL_HISTORY)).toBe('current');
  expect(classifySchemaState(catalog, [...ORIGINAL_HISTORY, ...catalog.slice(1)])).toBe('current');
});

it('refuses partial, mixed or rewritten original history, even at the expected version', () => {
  const known = [BASELINE];
  for (const [index, identity] of ORIGINAL_HISTORY.entries()) {
    expect(classifySchemaState(known, ORIGINAL_HISTORY.slice(0, index))).toBe('diverged');
    for (const change of [{ version: 9999 }, { name: 'other' }, { checksum: 'other' }]) {
      const altered = ORIGINAL_HISTORY.with(index, { ...identity, ...change });
      expect(classifySchemaState(known, altered)).toBe('diverged');
    }
  }
  expect(classifySchemaState(known, ORIGINAL_HISTORY.slice(1))).toBe('diverged');
  expect(classifySchemaState(known, ORIGINAL_HISTORY.with(-1, BASELINE))).toBe('diverged');
  expect(classifySchemaState([{ ...BASELINE, checksum: 'other' }], ORIGINAL_HISTORY)).toBe(
    'diverged',
  );
});

it('checks all later identities equally on both installation paths', () => {
  const next = { version: 54, name: 'next', checksum: 'original' };
  const known = [BASELINE, next];
  for (const prefix of [[BASELINE], ORIGINAL_HISTORY]) {
    expect(classifySchemaState(known, prefix)).toBe('behind');
    expect(classifySchemaState(known, [...prefix, next])).toBe('current');
    expect(classifySchemaState([BASELINE], [...prefix, next])).toBe('ahead');
    expect(classifySchemaState(known, [...prefix, { ...next, checksum: 'other' }])).toBe(
      'diverged',
    );
  }
});

describe('loadMigrationCatalog', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'valtally-catalog-'));
    await copyFile(join(production, file), join(directory, file));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const write = (name: string, sql = 'SELECT 1;') => writeFile(join(directory, name), sql, 'utf8');

  it('orders subsequent versions, checksums exact SQL and ignores other files', async () => {
    const sql = "-- café\r\nSELECT '€';\r\n";
    await write('README.md', 'notes');
    await write('0055_second.sql');
    await write('0054_first.sql', sql);
    const catalog = await loadMigrationCatalog(directory);
    expect(catalog.map((entry) => entry.version)).toEqual([53, 54, 55]);
    expect(catalog[1]).toEqual({
      version: 54,
      name: 'first',
      checksum: createHash('sha256').update(sql).digest('hex'),
      sql,
    });
  });

  it('rejects missing, renamed and modified baselines', async () => {
    await rename(join(directory, file), join(directory, '0053_other.sql'));
    await expect(loadMigrationCatalog(directory)).rejects.toThrow(/baseline/);
    await rm(join(directory, '0053_other.sql'));
    await expect(loadMigrationCatalog(directory)).rejects.toThrow(/no migration/);
    await write('0054_first.sql');
    await expect(loadMigrationCatalog(directory)).rejects.toThrow(/expected migration version 53/);
    await write(file);
    await expect(loadMigrationCatalog(directory)).rejects.toThrow(/baseline/);
  });

  it.each(['ad-hoc.sql', '0000_zero.sql', '0001_baseline.sql', '0053_again.sql', '0055_gap.sql'])(
    'refuses a malformed, repeated or out-of-sequence version %s',
    async (name) => {
      await write(name);
      await expect(loadMigrationCatalog(directory)).rejects.toThrow(/migration/);
    },
  );

  it.each(['  ', '-- valtally-migration-bundle: 1 1\nSELECT 1;'])(
    'rejects empty SQL or a retired bundle',
    async (sql) => {
      await write('0054_first.sql', sql);
      await expect(loadMigrationCatalog(directory)).rejects.toThrow(/nonempty SQL migration/);
    },
  );

  it('refuses invalid UTF-8 instead of hashing replacement characters', async () => {
    await writeFile(join(directory, '0054_first.sql'), Buffer.from([0xff]));
    await expect(loadMigrationCatalog(directory)).rejects.toThrow(/UTF-8/);
  });

  it('refuses a directory that does not exist', async () => {
    await expect(loadMigrationCatalog(join(directory, 'missing'))).rejects.toThrow();
  });
});
