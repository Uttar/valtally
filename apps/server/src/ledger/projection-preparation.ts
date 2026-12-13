// tenancy-family: ledger
import type { Kysely } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { ledgerReadProjectionsEnabled, prepareLedgerReadProjection } from './read-projections.js';
export interface ProjectionScope {
  readonly actorId: string;
  readonly financialSpaceId: string;
}
const IDENTIFIER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An explicit scope is required; this command never discovers every customer's finances. */
export function parseProjectionScopes(input: unknown): ProjectionScope[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 1000)
    throw new Error('invalid_ledger_projection_scopes');
  const seen = new Set<string>();
  return input.map((value: unknown) => {
    if (
      !value ||
      typeof value !== 'object' ||
      Object.keys(value).sort().join(',') !== 'actorId,financialSpaceId' ||
      !('actorId' in value) ||
      !('financialSpaceId' in value) ||
      typeof value.actorId !== 'string' ||
      typeof value.financialSpaceId !== 'string' ||
      !IDENTIFIER.test(value.actorId) ||
      !IDENTIFIER.test(value.financialSpaceId)
    )
      throw new Error('invalid_ledger_projection_scopes');
    const result = {
      actorId: value.actorId.toLowerCase(),
      financialSpaceId: value.financialSpaceId.toLowerCase(),
    };
    const key = result.actorId + ':' + result.financialSpaceId;
    if (seen.has(key)) throw new Error('invalid_ledger_projection_scopes');
    seen.add(key);
    return result;
  });
}
export interface ProjectionPreparationProgress {
  readonly total: number;
  processed: number;
  prepared: number;
  already_ready: number;
  deferred: number;
  denied: number;
  disabled: number;
  mismatches: number;
}
/** Bounded actor metadata batches, then one independently committed owned space at a time. */
export async function prepareLedgerReadScopes(
  db: Kysely<DatabaseSchema>,
  input: unknown,
  options: {
    readonly signal?: AbortSignal;
    readonly onProgress?: (progress: Readonly<ProjectionPreparationProgress>) => void;
  } = {},
) {
  const scopes = parseProjectionScopes(input);
  const progress: ProjectionPreparationProgress = {
    total: scopes.length,
    processed: 0,
    prepared: 0,
    already_ready: 0,
    deferred: 0,
    denied: 0,
    disabled: 0,
    mismatches: 0,
  };
  for (let offset = 0; offset < scopes.length; offset += 50) {
    const batch = scopes.slice(offset, offset + 50);
    const active =
      ledgerReadProjectionsEnabled(db) && !options.signal?.aborted
        ? new Set(
            (
              await db
                .selectFrom('users')
                .select('id')
                .where('id', 'in', [...new Set(batch.map((s) => s.actorId))])
                .where('deleted_at', 'is', null)
                .execute()
            ).map((r) => r.id),
          )
        : new Set<string>();
    for (const scope of batch) {
      try {
        const result = !ledgerReadProjectionsEnabled(db)
          ? { status: 'disabled' as const }
          : options.signal?.aborted
            ? { status: 'deferred' as const }
            : !active.has(scope.actorId)
              ? { status: 'denied' as const }
              : await prepareLedgerReadProjection(db, {
                  ...scope,
                  ...(options.signal ? { signal: options.signal } : {}),
                });
        progress[result.status]++;
        progress.processed++;
        options.onProgress?.({ ...progress });
      } catch (error) {
        if (error instanceof Error && error.message === 'ledger_projection_equivalence_failed') {
          progress.mismatches++;
          options.onProgress?.({ ...progress });
        }
        throw error;
      }
    }
  }
  return progress;
}
