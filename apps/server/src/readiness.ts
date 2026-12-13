import type { Kysely } from 'kysely';

import { sqlstateOf, type DatabaseSchema } from './database.js';
import type { KnownMigration } from './migration/catalog.js';
import { readSchemaStateForReadiness, type ReadinessSchemaState } from './migration/runner.js';

/** Just enough of a logger to record why a process is out of rotation. */
interface ReadinessLogger {
  warn(fields: Record<string, unknown>, message: string): void;
}

export type NotReadyReason =
  | 'database_unavailable'
  | 'schema_migrating'
  | 'schema_uninitialized'
  | 'schema_behind'
  | 'schema_ahead'
  | 'schema_diverged';

export type Readiness =
  { readonly ready: true } | { readonly ready: false; readonly reason: NotReadyReason };

const NOT_READY_REASONS: Readonly<
  Record<Exclude<ReadinessSchemaState, 'current'>, NotReadyReason>
> = {
  migrating: 'schema_migrating',
  uninitialized: 'schema_uninitialized',
  behind: 'schema_behind',
  ahead: 'schema_ahead',
  diverged: 'schema_diverged',
};

/**
 * A process is ready only when the schema in front of it is exactly the schema this
 * artifact knows. Anything else — no schema, an older one, a newer one, or a rewritten
 * one — keeps the process out of rotation rather than letting it guess.
 */
export async function probeReadiness(
  db: Kysely<DatabaseSchema>,
  known: readonly KnownMigration[],
  logger: ReadinessLogger,
): Promise<Readiness> {
  let state: ReadinessSchemaState;
  try {
    state = await readSchemaStateForReadiness(db, known);
  } catch (error) {
    // The error class is enough to act on and cannot carry a value or a credential.
    logger.warn(
      { event: 'database_unavailable', sqlstate: sqlstateOf(error) },
      'database unavailable',
    );
    return { ready: false, reason: 'database_unavailable' };
  }
  return state === 'current' ? { ready: true } : { ready: false, reason: NOT_READY_REASONS[state] };
}
