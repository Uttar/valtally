import { projectedOperationCount } from './read-projection-queries.js';
// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import {
  admitsOperationDelta,
  readSpaceEntitlement,
  spacePlanPolicy,
  type SpacePlanState,
} from '../access/space-plan.js';

type Trx = Transaction<DatabaseSchema>;
const deltas = new WeakMap<Trx, Map<string, bigint>>();
interface QuotaRevision {
  readonly state: 'posted' | 'deleted';
  readonly entry_kind: string;
  readonly previous_revision_id?: string | null | undefined;
}
const counted = (revision: QuotaRevision) =>
  revision.state === 'posted' && ['expense', 'income', 'transfer'].includes(revision.entry_kind);
export interface OperationQuotaDetails {
  readonly financial_space_id: string;
  readonly usage: string;
  readonly operation_limit: string;
  readonly state: SpacePlanState;
  readonly trial_ends_at: string;
}
export class OperationLimitReached extends Error {
  constructor(readonly quota: OperationQuotaDetails) {
    super('operation_limit_reached');
  }
}
export async function readOperationUsage(trx: Trx, spaceId: string): Promise<bigint> {
  const canonical = trx
    .selectFrom('journal_entries as e')
    .innerJoin('journal_entry_revisions as r', (j) =>
      j
        .onRef('r.financial_space_id', '=', 'e.financial_space_id')
        .onRef('r.journal_entry_id', '=', 'e.id')
        .onRef('r.id', '=', 'e.current_revision_id'),
    )
    .select(sql<string>`count(*)::text`.as('count'))
    .where('e.financial_space_id', '=', spaceId)
    .where('r.state', '=', 'posted')
    .where('e.entry_kind', 'in', ['expense', 'income', 'transfer']);
  const row = (
    await sql<{
      count: string;
    }>`SELECT ${projectedOperationCount(trx, spaceId, canonical)} AS count`.execute(trx)
  ).rows[0]!;
  return BigInt(row.count);
}
/** Record each batch under Ledger's exclusive space lock, before its writes. */
export async function beginOperationQuota(
  trx: Trx,
  spaceId: string,
  revisions: readonly QuotaRevision[],
) {
  if (!spacePlanPolicy(trx)) return;
  let delta = BigInt(revisions.filter(counted).length);
  const previousIds = [
    ...new Set(
      revisions.flatMap((revision) =>
        revision.previous_revision_id ? [revision.previous_revision_id] : [],
      ),
    ),
  ];
  // Immutable predecessors make correction deltas exact without rereading all
  // current entries. Invalid/missing predecessors still fail the writer's FKs.
  for (let offset = 0; offset < previousIds.length; offset += 1000) {
    const previous = await trx
      .selectFrom('journal_entry_revisions')
      .select(['state', 'entry_kind'])
      .where('financial_space_id', '=', spaceId)
      .where('id', 'in', previousIds.slice(offset, offset + 1000))
      .execute();
    delta -= BigInt(previous.filter(counted).length);
  }
  const spaces = deltas.get(trx) ?? new Map<string, bigint>();
  spaces.set(spaceId, (spaces.get(spaceId) ?? 0n) + delta);
  deltas.set(trx, spaces);
}
/** Finalize once after every internal chunk/correction and before the enclosing commit. */
export async function finalizeOperationQuota(trx: Trx) {
  const spaces = deltas.get(trx);
  if (!spaces) return;
  const policy = spacePlanPolicy(trx)!;
  for (const [spaceId, delta] of spaces) {
    if (delta <= 0n) continue;
    await sql`select set_config('valtally.space_id',${spaceId},true)`.execute(trx);
    const entitlement = await readSpaceEntitlement(trx, spaceId);
    if (entitlement.admissionState !== 'free') continue;
    const after = await readOperationUsage(trx, spaceId);
    // The same exclusive lock covers every chunk and quota finalization. Other
    // transactions cannot change usage between the original state and this read.
    const before = after - delta;
    if (
      !admitsOperationDelta(
        entitlement.admissionState,
        before,
        after,
        BigInt(policy.operationLimit),
      )
    )
      throw new OperationLimitReached({
        financial_space_id: spaceId,
        usage: before.toString(),
        operation_limit: policy.operationLimit,
        state: entitlement.state,
        trial_ends_at: entitlement.plan.trial_ends_at.toISOString(),
      });
  }
  deltas.delete(trx);
}
