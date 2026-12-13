import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export interface MigrationIdentity {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
}

export interface KnownMigration extends MigrationIdentity {
  readonly sql: string;
}

// Only this exact schema is equivalent to the original 53 migrations.
export const BASELINE: MigrationIdentity = {
  version: 53,
  name: 'baseline',
  checksum: '342403658c65005b40c5ae8bff11fdc603bf5fcfa5e6146e3eeceb457df94b77',
};

export function sameMigration(
  expected: MigrationIdentity,
  actual: MigrationIdentity | undefined,
): boolean {
  return (
    actual !== undefined &&
    expected.version === actual.version &&
    expected.name === actual.name &&
    expected.checksum === actual.checksum
  );
}

const MIGRATION_FILE_NAME = /^(\d{4})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/;

/** The baseline and each subsequent numbered SQL file run in their own transaction. */
export async function loadMigrationCatalog(directory: string): Promise<KnownMigration[]> {
  const files = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  if (files.length === 0) throw new Error(`no migration found in ${directory}`);

  const migrations: KnownMigration[] = [];
  for (const file of files) {
    const match = MIGRATION_FILE_NAME.exec(file);
    if (match === null) throw new Error(`invalid migration file name: ${file}`);
    const [, number, name = ''] = match;
    const version = Number(number);
    const expected = BASELINE.version + migrations.length;
    if (version !== expected) {
      throw new Error(`expected migration version ${expected}, found ${file}`);
    }

    const bytes = await readFile(join(directory, file));
    if (!isUtf8(bytes)) throw new Error(`invalid UTF-8 migration: ${file}`);
    const sql = bytes.toString('utf8');
    if (!sql.trim() || sql.includes('-- valtally-migration-bundle:')) {
      throw new Error(`expected one nonempty SQL migration: ${file}`);
    }
    const checksum = createHash('sha256').update(bytes).digest('hex');
    const migration = { version, name, checksum, sql };
    if (migrations.length === 0 && !sameMigration(BASELINE, migration)) {
      throw new Error(`invalid migration baseline: ${file}`);
    }
    migrations.push(migration);
  }
  return migrations;
}
