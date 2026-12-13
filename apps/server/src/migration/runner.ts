// tenancy-family: foundation
import { sql, type Kysely } from 'kysely';

import type { DatabaseSchema } from '../database.js';
import type { KnownMigration, MigrationIdentity } from './catalog.js';
import { classifySchemaState, type SchemaState } from './state.js';

/**
 * An arbitrary 64-bit constant, chosen once and never changed. Its only requirement is
 * that every starter of every Valtally instance uses the same one, so that exactly one
 * of them can be applying forward migrations to a database at any moment. Changing it
 * would let two processes migrate the same database concurrently.
 */
export const MIGRATION_ADVISORY_LOCK_KEY = '6215263203417178969';

export type MigrationRefusalReason = 'schema_ahead' | 'schema_diverged';

export class MigrationRefusedError extends Error {
  readonly reason: MigrationRefusalReason;

  constructor(reason: MigrationRefusalReason) {
    super(`migration refused: ${reason}`);
    this.name = 'MigrationRefusedError';
    this.reason = reason;
  }
}

export interface MigrationResult {
  readonly stateBefore: SchemaState;
  readonly appliedVersions: readonly number[];
}

/**
 * Returns the ledger contents, or `null` when the ledger itself does not exist yet.
 * The two cases differ: an absent ledger is an empty database awaiting its first
 * migration, while an empty ledger is a database whose history was erased.
 */
export async function readAppliedMigrations(
  db: Kysely<DatabaseSchema>,
): Promise<MigrationIdentity[] | null> {
  const ledger = await sql<{
    present: string | null;
  }>`select to_regclass('public.schema_migrations')::text as present`.execute(db);

  if (ledger.rows[0]?.present == null) {
    return null;
  }

  return db
    .selectFrom('schema_migrations')
    .select(['version', 'name', 'checksum'])
    .orderBy('version', 'asc')
    .execute();
}

export async function readSchemaState(
  db: Kysely<DatabaseSchema>,
  known: readonly KnownMigration[],
): Promise<SchemaState> {
  return classifySchemaState(known, await readAppliedMigrations(db));
}

export type ReadinessSchemaState = SchemaState | 'migrating';

/**
 * Takes a non-blocking, transaction-scoped shared migration lock and classifies the
 * schema while that lock is held. An exclusive migrator therefore produces one fixed
 * observation instead of letting an older artifact mistake a committed prefix for its
 * current schema. The shared lock ends with the transaction and needs no unlock path.
 */
export async function readSchemaStateForReadiness(
  db: Kysely<DatabaseSchema>,
  known: readonly KnownMigration[],
): Promise<ReadinessSchemaState> {
  return db.transaction().execute(async (trx) => {
    const lock = await sql<{ acquired: boolean }>`
      select pg_try_advisory_xact_lock_shared(
        ${sql.lit(MIGRATION_ADVISORY_LOCK_KEY)}::bigint
      ) as acquired
    `.execute(trx);
    if (lock.rows[0]?.acquired !== true) {
      return 'migrating';
    }
    return readSchemaState(trx, known);
  });
}

/**
 * Applies every forward migration the database is missing, under a PostgreSQL
 * advisory lock held for the whole run. A concurrent starter waits for the lock and
 * then observes the committed result instead of applying anything a second time, so
 * no process can serve a partially migrated schema.
 *
 * An unknown, newer, or rewritten history is refused rather than repaired.
 */
export async function migrateToLatest(
  db: Kysely<DatabaseSchema>,
  known: readonly KnownMigration[],
): Promise<MigrationResult> {
  return db.connection().execute(async (connection) => {
    await sql`select pg_advisory_lock(${sql.lit(MIGRATION_ADVISORY_LOCK_KEY)}::bigint)`.execute(
      connection,
    );
    try {
      const applied = await readAppliedMigrations(connection);
      const stateBefore = classifySchemaState(known, applied);
      if (stateBefore === 'ahead' || stateBefore === 'diverged') {
        throw new MigrationRefusedError(
          stateBefore === 'ahead' ? 'schema_ahead' : 'schema_diverged',
        );
      }

      const appliedVersions: number[] = [];
      // A verified version 53 can occupy either one or 53 ledger rows.
      const lastVersion = applied?.at(-1)?.version ?? 0;
      for (const migration of known) {
        if (migration.version <= lastVersion) continue;
        await applyMigration(connection, migration);
        appliedVersions.push(migration.version);
      }
      return { stateBefore, appliedVersions };
    } finally {
      await sql`select pg_advisory_unlock(${sql.lit(MIGRATION_ADVISORY_LOCK_KEY)}::bigint)`.execute(
        connection,
      );
    }
  });
}

/**
 * One migration is one transaction: its statements and the ledger row recording them
 * commit together, so a failure can never leave applied SQL the ledger does not know
 * about, nor a ledger row for SQL that was rolled back.
 */
async function applyMigration(
  connection: Kysely<DatabaseSchema>,
  migration: KnownMigration,
): Promise<void> {
  await connection.transaction().execute(async (trx) => {
    await sql.raw(migration.sql).execute(trx);
    await trx
      .insertInto('schema_migrations')
      .values({
        version: migration.version,
        name: migration.name,
        checksum: migration.checksum,
      })
      .execute();
  });
}
