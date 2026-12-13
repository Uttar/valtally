import { BASELINE, sameMigration, type MigrationIdentity } from './catalog.js';
import { ORIGINAL_HISTORY } from './history.js';

export type SchemaState = 'uninitialized' | 'behind' | 'current' | 'ahead' | 'diverged';

/**
 * Only a verified prefix may advance. The original history and fresh baseline
 * share a schema at version 53, and must match the same migrations after that.
 */
export function classifySchemaState(
  known: readonly MigrationIdentity[],
  applied: readonly MigrationIdentity[] | null,
): SchemaState {
  if (applied === null) return 'uninitialized';
  // The baseline creates and fills the ledger atomically. An empty table is damage.
  if (applied.length === 0 && known.length > 0) return 'diverged';

  let history = applied;
  if (sameMigration(BASELINE, known[0]) && applied[0]?.version === 1) {
    if (!ORIGINAL_HISTORY.every((entry, index) => sameMigration(entry, applied[index]))) {
      return 'diverged';
    }
    // Normalize only for this comparison. The stored rows and dates stay immutable.
    history = [BASELINE, ...applied.slice(ORIGINAL_HISTORY.length)];
  }

  for (const [index, expected] of known.entries()) {
    if (index >= history.length) return 'behind';
    if (!sameMigration(expected, history[index])) return 'diverged';
  }
  return history.length > known.length ? 'ahead' : 'current';
}
