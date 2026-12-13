import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadMigrationCatalog, type KnownMigration } from '../../../src/migration/catalog.js';
import { ORIGINAL_HISTORY } from '../../../src/migration/history.js';
import { withSuperuser, type TestDatabase } from './postgres.js';

/** The forward migrations carried by the deployed artifact. */
export function productionMigrationsDirectory(): string {
  return fileURLToPath(new URL('../../../migrations/', import.meta.url));
}

/**
 * Simulate an existing installation on a disposable, uninitialized database.
 * Return the version 53 catalog so transition tests stay independent of later SQL.
 */
export async function createOriginalInstallation(
  database: TestDatabase,
): Promise<KnownMigration[]> {
  const [baseline] = await loadMigrationCatalog(productionMigrationsDirectory());
  if (!baseline) throw new Error('missing baseline');
  await withSuperuser(database.migrationUrl, async (client) => {
    await client.query('BEGIN');
    await client.query(baseline.sql);
    await client.query(
      `INSERT INTO public.schema_migrations(version, name, checksum, applied_at)
       SELECT version, name, checksum, timestamptz '2025-01-01 UTC' + version * interval '1 day'
       FROM jsonb_to_recordset($1) AS history(version integer, name text, checksum text)`,
      [JSON.stringify(ORIGINAL_HISTORY)],
    );
    await client.query('COMMIT');
  });
  return [baseline];
}

/** One migration a hypothetical later release would add, named without its version. */
export interface FixtureMigration {
  readonly name: string;
  readonly sql: string;
}

export interface FixtureCatalog {
  readonly directory: string;
  readonly migrations: KnownMigration[];
  /** The highest version the artifact itself carries, before any fixture is added. */
  readonly lastProductionVersion: number;
  remove(): Promise<void>;
}

/**
 * A throwaway catalog: the artifact's real migrations followed by the supplied extra
 * ones, exactly as a later release would extend them. Behaviour the artifact's own
 * migrations cannot yet express — ordering across several migrations, or a migration
 * that fails halfway — is proven against real PostgreSQL with these instead of by
 * adding migrations to the product that nothing needs.
 *
 * Versions are assigned here rather than written into each caller, so adding a real
 * migration to the artifact cannot collide with a fixture that happened to claim the
 * same number.
 */
export async function createFixtureCatalog(
  extra: readonly FixtureMigration[],
): Promise<FixtureCatalog> {
  const production = await loadMigrationCatalog(productionMigrationsDirectory());
  const lastProductionVersion = production[production.length - 1]?.version ?? 0;

  const directory = await mkdtemp(join(tmpdir(), 'valtally-migrations-'));
  await cp(productionMigrationsDirectory(), directory, { recursive: true });
  for (const [index, migration] of extra.entries()) {
    const version = String(lastProductionVersion + index + 1).padStart(4, '0');
    await writeFile(join(directory, `${version}_${migration.name}.sql`), migration.sql, 'utf8');
  }

  return {
    directory,
    migrations: await loadMigrationCatalog(directory),
    lastProductionVersion,
    remove: () => rm(directory, { recursive: true, force: true }),
  };
}
