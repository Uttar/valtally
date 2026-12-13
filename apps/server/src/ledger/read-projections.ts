// tenancy-family: ledger
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { withTenantContext } from '../tenancy.js';
import { acquireLedgerExclusiveLock } from './journal.js';
import { readProjectionContributions } from './projection-contributions.js';

type Trx = Transaction<DatabaseSchema>;
const modes = new WeakMap<object, boolean>();
export function configureLedgerReadProjections(db: object, enabled: boolean) {
  modes.set(db, enabled);
}
export function ledgerReadProjectionsEnabled(db: object): boolean {
  const configured = modes.get(db);
  if (configured !== undefined) return configured;
  const flag = process.env['VALTALLY_LEDGER_READ_PROJECTIONS'] ?? 'enabled';
  if (flag !== 'enabled' && flag !== 'disabled') throw new Error('invalid_ledger_read_projections');
  return flag === 'enabled';
}
/** Embed this guard in the very statement reading projected money. */
export function projectionReady(trx: Trx, spaceId: string) {
  return ledgerReadProjectionsEnabled(trx)
    ? sql<boolean>`EXISTS (
    SELECT 1 FROM ledger_read_state ready
    WHERE ready.financial_space_id=${spaceId} AND ready.format_version=1
      AND ready.financial_version=coalesce((SELECT version-configuration_version FROM ledger_versions
        WHERE financial_space_id=${spaceId}),0)
  )`
    : sql<boolean>`false`;
}
export async function readProjectionReady(trx: Trx, spaceId: string) {
  return (
    await sql<{ ready: boolean }>`SELECT ${projectionReady(trx, spaceId)} AS ready`.execute(trx)
  ).rows[0]!.ready;
}
export async function canonicalOperationCount(trx: Trx, spaceId: string): Promise<string> {
  const r = await sql<{ count: string }>`SELECT count(*)::text AS count FROM journal_entries e
    JOIN journal_entry_revisions r ON r.financial_space_id=e.financial_space_id AND r.id=e.current_revision_id
    WHERE e.financial_space_id=${spaceId} AND r.state='posted' AND e.entry_kind IN ('expense','income','transfer')`.execute(
    trx,
  );
  return r.rows[0]!.count;
}
async function financialVersion(trx: Trx, spaceId: string) {
  return (
    await sql<{
      version: string;
    }>`SELECT coalesce((SELECT version-configuration_version FROM ledger_versions
    WHERE financial_space_id=${spaceId}),0)::text AS version`.execute(trx)
  ).rows[0]!.version;
}
type Contributions = Awaited<ReturnType<typeof readProjectionContributions>>;
async function insertContributions(trx: Trx, spaceId: string, data: Contributions) {
  for (let i = 0; i < data.accounts.length; i += 500)
    await trx
      .insertInto('ledger_account_day_totals')
      .values(data.accounts.slice(i, i + 500).map((r) => ({ ...r, financial_space_id: spaceId })))
      .execute();
  for (let i = 0; i < data.flows.length; i += 500)
    await trx
      .insertInto('ledger_flow_day_totals')
      .values(
        data.flows
          .slice(i, i + 500)
          .map((r) => ({ ...r, category_id: r.category_id ?? null, financial_space_id: spaceId })),
      )
      .execute();
}
function normalized(rows: readonly object[]) {
  return rows
    .map((r) =>
      JSON.stringify(Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)))),
    )
    .sort();
}
async function verifyContributions(trx: Trx, spaceId: string, expected: Contributions) {
  const accounts = (
    await sql`SELECT account_id,asset_id,effective_date::text,quantity::text,income::text,expense::text,row_count::text
    FROM ledger_account_day_totals WHERE financial_space_id=${spaceId}`.execute(trx)
  ).rows;
  const flows = (
    await sql`SELECT account_id,asset_id,effective_date::text,category_id,flow_kind,quantity::text,row_count::text
    FROM ledger_flow_day_totals WHERE financial_space_id=${spaceId}`.execute(trx)
  ).rows;
  if (
    JSON.stringify(normalized(accounts as object[])) !==
      JSON.stringify(normalized(expected.accounts)) ||
    JSON.stringify(normalized(flows as object[])) !==
      JSON.stringify(
        normalized(expected.flows.map((r) => ({ ...r, category_id: r.category_id ?? null }))),
      )
  )
    throw new Error('ledger_projection_equivalence_failed');
}
class PreparationCancelled extends Error {}
export interface ProjectionPreparationRequest {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly signal?: AbortSignal;
}
/** Explicit per-owner/space operator work. No global startup reconstruction. */
export async function prepareLedgerReadProjection(
  db: Kysely<DatabaseSchema>,
  input: ProjectionPreparationRequest,
): Promise<{
  status: 'prepared' | 'already_ready' | 'deferred' | 'denied' | 'disabled';
  lockHeldMs?: number;
}> {
  if (!ledgerReadProjectionsEnabled(db)) return { status: 'disabled' };
  if (input.signal?.aborted) return { status: 'deferred' };
  let lockAt: number | undefined;
  let transactionFailureCode: string | undefined;
  const check = () => {
    if (input.signal?.aborted) throw new PreparationCancelled();
  };
  try {
    const status = await withTenantContext(db, input, async (trx) => {
      try {
        configureLedgerReadProjections(trx, true);
        await sql`SELECT set_config('lock_timeout','1000',true)`.execute(trx);
        const actor = await sql<{
          live: boolean;
        }>`SELECT public.valtally_lock_live_actor(${input.actorId}::uuid,false) AS live`.execute(
          trx,
        );
        if (!actor.rows[0]?.live) return 'denied' as const;
        // Access ownership transfer and departure serialize on the space root.
        const root = await trx
          .selectFrom('financial_spaces')
          .select('id')
          .where('id', '=', input.financialSpaceId)
          .where('archived_at', 'is', null)
          .forShare()
          .executeTakeFirst();
        if (!root) return 'denied' as const;
        const member = await trx
          .selectFrom('financial_space_members')
          .select('role')
          .where('financial_space_id', '=', input.financialSpaceId)
          .where('user_id', '=', input.actorId)
          .where('departed_at', 'is', null)
          .where('role', '=', 'owner')
          .executeTakeFirst();
        if (!member) return 'denied' as const;
        check();
        await acquireLedgerExclusiveLock(trx, input.financialSpaceId);
        lockAt = performance.now();
        // PG17 terminates the whole transaction on this deadline, including idle
        // gaps between statements. Reset/re-arm together, only after lock acquisition.
        await sql`DO $projection_deadline$ BEGIN
        PERFORM set_config('transaction_timeout','0',true);
        PERFORM set_config('transaction_timeout','5000',true);
        PERFORM set_config('statement_timeout','5000',true);
      END $projection_deadline$`.execute(trx);
        check();
        if (await readProjectionReady(trx, input.financialSpaceId)) return 'already_ready' as const;
        const version = await financialVersion(trx, input.financialSpaceId);
        const count = await canonicalOperationCount(trx, input.financialSpaceId);
        const data = await readProjectionContributions(trx, input.financialSpaceId);
        check();
        await trx
          .deleteFrom('ledger_account_day_totals')
          .where('financial_space_id', '=', input.financialSpaceId)
          .execute();
        await trx
          .deleteFrom('ledger_flow_day_totals')
          .where('financial_space_id', '=', input.financialSpaceId)
          .execute();
        await insertContributions(trx, input.financialSpaceId, data);
        check();
        await verifyContributions(trx, input.financialSpaceId, data);
        check();
        await trx
          .insertInto('ledger_read_state')
          .values({
            financial_space_id: input.financialSpaceId,
            format_version: 1,
            financial_version: version,
            operation_count: count,
          })
          .onConflict((c) =>
            c.column('financial_space_id').doUpdateSet({
              format_version: 1,
              financial_version: version,
              operation_count: count,
            }),
          )
          .execute();
        check();
        return 'prepared' as const;
      } catch (error) {
        transactionFailureCode = (error as { code?: string }).code;
        throw error;
      }
    });
    return {
      status,
      ...(lockAt === undefined ? {} : { lockHeldMs: Math.ceil(performance.now() - lockAt) }),
    };
  } catch (error) {
    // transaction().execute has awaited rollback/release before rejection.
    const code = transactionFailureCode ?? (error as { code?: string }).code;
    if (error instanceof PreparationCancelled || ['55P03', '57014', '25P04'].includes(code ?? ''))
      return {
        status: 'deferred',
        ...(lockAt === undefined ? {} : { lockHeldMs: Math.ceil(performance.now() - lockAt) }),
      };
    throw error;
  }
}

interface ProjectionWriteState {
  readonly baseline: string;
  readonly maintain: boolean;
  readonly initialize: boolean;
  count: bigint;
  touched: boolean;
}
const writes = new WeakMap<Trx, Map<string, ProjectionWriteState>>();
/** Called immediately after the first exclusive lock, before any version reservation. */
export async function beginProjectionWrite(trx: Trx, spaceId: string) {
  if (!ledgerReadProjectionsEnabled(trx)) return;
  let spaces = writes.get(trx);
  if (spaces?.has(spaceId)) return;
  const row = (
    await sql<{
      baseline: string;
      format_version: number | null;
      financial_version: string | null;
      operation_count: string | null;
      empty: boolean;
      no_totals: boolean;
    }>`
    SELECT coalesce(v.version-v.configuration_version,0)::text baseline,
      ready.format_version,ready.financial_version::text,ready.operation_count::text,
      CASE WHEN ready.financial_space_id IS NULL THEN
        (SELECT id FROM journal_entries WHERE financial_space_id=${spaceId} ORDER BY id LIMIT 1) IS NULL
        ELSE false END AS empty,
      CASE WHEN ready.financial_space_id IS NULL THEN
        (SELECT account_id FROM ledger_account_day_totals WHERE financial_space_id=${spaceId} ORDER BY account_id,asset_id,effective_date LIMIT 1) IS NULL AND
        (SELECT account_id FROM ledger_flow_day_totals WHERE financial_space_id=${spaceId} ORDER BY account_id,asset_id,effective_date,category_id,flow_kind LIMIT 1) IS NULL
        ELSE false END AS no_totals
    FROM (VALUES(${spaceId}::uuid)) AS selected(financial_space_id)
    LEFT JOIN ledger_versions v ON v.financial_space_id=selected.financial_space_id
    LEFT JOIN ledger_read_state ready ON ready.financial_space_id=selected.financial_space_id
  `.execute(trx)
  ).rows[0]!;
  const initialize = row.format_version === null && row.empty && row.no_totals;
  spaces ??= new Map();
  spaces.set(spaceId, {
    baseline: row.baseline,
    maintain: initialize || (row.format_version === 1 && row.financial_version === row.baseline),
    initialize,
    count: BigInt(row.operation_count ?? '0'),
    touched: false,
  });
  writes.set(trx, spaces);
}
interface ProjectionDraft {
  readonly revision: {
    readonly id: string;
    readonly state: 'posted' | 'deleted';
    readonly entry_kind: string;
    readonly previous_revision_id?: string | null | undefined;
  };
}
interface ProjectionPredecessors {
  readonly contributions: Contributions;
  readonly count: bigint;
}
/** Snapshot old current contributions before the writer changes entry pointers. */
export async function captureProjectionPredecessors(
  trx: Trx,
  spaceId: string,
  drafts: readonly ProjectionDraft[],
): Promise<ProjectionPredecessors | undefined> {
  if (!ledgerReadProjectionsEnabled(trx)) return undefined;
  const state = writes.get(trx)?.get(spaceId);
  if (!state) throw new Error('ledger_projection_write_lock_required');
  if (!state.maintain) return undefined;
  if (state.initialize && !state.touched)
    await trx
      .insertInto('ledger_read_state')
      .values({
        financial_space_id: spaceId,
        format_version: 1,
        financial_version: state.baseline,
        operation_count: '0',
      })
      .execute();
  state.touched = true;
  const ids = [
    ...new Set(
      drafts.flatMap((d) =>
        d.revision.previous_revision_id ? [d.revision.previous_revision_id] : [],
      ),
    ),
  ];
  const contributions: Contributions = { accounts: [], flows: [] };
  let count = 0n;
  for (let i = 0; i < ids.length; i += 1000) {
    const part = ids.slice(i, i + 1000),
      data = await readProjectionContributions(trx, spaceId, part);
    contributions.accounts.push(...data.accounts);
    contributions.flows.push(...data.flows);
    const r = await trx
      .selectFrom('journal_entry_revisions')
      .select(['state', 'entry_kind'])
      .where('financial_space_id', '=', spaceId)
      .where('id', 'in', part)
      .execute();
    count += BigInt(
      r.filter(
        (r) => r.state === 'posted' && ['income', 'expense', 'transfer'].includes(r.entry_kind),
      ).length,
    );
  }
  return { contributions, count };
}
async function applyContributionDelta(
  trx: Trx,
  spaceId: string,
  data: Contributions,
  sign: bigint,
) {
  for (let i = 0; i < data.accounts.length; i += 500) {
    const rows = data.accounts.slice(i, i + 500).map((r) => ({
      ...r,
      financial_space_id: spaceId,
      quantity: (sign * BigInt(r.quantity)).toString(),
      income: (sign * BigInt(r.income)).toString(),
      expense: (sign * BigInt(r.expense)).toString(),
      row_count: (sign * BigInt(r.row_count)).toString(),
    }));
    await trx
      .insertInto('ledger_account_day_totals')
      .values(rows)
      .onConflict((c) =>
        c.columns(['financial_space_id', 'account_id', 'asset_id', 'effective_date']).doUpdateSet({
          quantity: sql<string>`ledger_account_day_totals.quantity+excluded.quantity`,
          income: sql<string>`ledger_account_day_totals.income+excluded.income`,
          expense: sql<string>`ledger_account_day_totals.expense+excluded.expense`,
          row_count: sql<string>`ledger_account_day_totals.row_count+excluded.row_count`,
        }),
      )
      .execute();
  }
  for (let i = 0; i < data.flows.length; i += 500) {
    const rows = data.flows.slice(i, i + 500).map((r) => ({
      ...r,
      financial_space_id: spaceId,
      category_id: r.category_id ?? null,
      quantity: (sign * BigInt(r.quantity)).toString(),
      row_count: (sign * BigInt(r.row_count)).toString(),
    }));
    await trx
      .insertInto('ledger_flow_day_totals')
      .values(rows)
      .onConflict((c) =>
        c
          .columns([
            'financial_space_id',
            'account_id',
            'asset_id',
            'effective_date',
            'category_id',
            'flow_kind',
          ])
          .doUpdateSet({
            quantity: sql<string>`ledger_flow_day_totals.quantity+excluded.quantity`,
            row_count: sql<string>`ledger_flow_day_totals.row_count+excluded.row_count`,
          }),
      )
      .execute();
  }
}
/** Add only the new current revisions, then telescope with captured predecessors. */
export async function applyProjectionDrafts(
  trx: Trx,
  spaceId: string,
  drafts: readonly ProjectionDraft[],
  old: ProjectionPredecessors | undefined,
) {
  if (!old) return;
  const state = writes.get(trx)!.get(spaceId)!;
  // Add before subtract: proposed INSERT tuples must satisfy row_count >=0 even
  // when ON CONFLICT subsequently updates an existing bucket.
  for (let i = 0; i < drafts.length; i += 1000) {
    const data = await readProjectionContributions(
      trx,
      spaceId,
      drafts.slice(i, i + 1000).map((d) => d.revision.id),
    );
    await applyContributionDelta(trx, spaceId, data, 1n);
  }
  const removed = await subtractContributions(trx, spaceId, old.contributions);
  state.count +=
    BigInt(
      drafts.filter(
        (d) =>
          d.revision.state === 'posted' &&
          ['income', 'expense', 'transfer'].includes(d.revision.entry_kind),
      ).length,
    ) - old.count;
  // Only buckets whose predecessors were removed can become empty. Never
  // scan every day/category bucket on a new transaction or import batch.
  for (let i = 0; i < removed.accounts.length; i += 500)
    await trx
      .deleteFrom('ledger_account_day_totals')
      .where('financial_space_id', '=', spaceId)
      .where('id', 'in', removed.accounts.slice(i, i + 500))
      .where('row_count', '=', '0')
      .execute();
  for (let i = 0; i < removed.flows.length; i += 500)
    await trx
      .deleteFrom('ledger_flow_day_totals')
      .where('financial_space_id', '=', spaceId)
      .where('id', 'in', removed.flows.slice(i, i + 500))
      .where('row_count', '=', '0')
      .execute();
}
/** Subtraction updates existing rows, so no negative proposed INSERT bypasses checks. */
async function subtractContributions(trx: Trx, spaceId: string, data: Contributions) {
  const removed = { accounts: [] as string[], flows: [] as string[] };
  for (const r of data.accounts) {
    const changed = await trx
      .updateTable('ledger_account_day_totals')
      .set({
        quantity: sql<string>`quantity-${r.quantity}::numeric`,
        income: sql<string>`income-${r.income}::numeric`,
        expense: sql<string>`expense-${r.expense}::numeric`,
        row_count: sql<string>`row_count-${r.row_count}::bigint`,
      })
      .where('financial_space_id', '=', spaceId)
      .where('account_id', '=', r.account_id)
      .where('asset_id', '=', r.asset_id)
      .where('effective_date', '=', r.effective_date)
      .returning('id')
      .executeTakeFirstOrThrow();
    removed.accounts.push(changed.id);
  }
  for (const r of data.flows) {
    const changed = await trx
      .updateTable('ledger_flow_day_totals')
      .set({
        quantity: sql<string>`quantity-${r.quantity}::numeric`,
        row_count: sql<string>`row_count-${r.row_count}::bigint`,
      })
      .where('financial_space_id', '=', spaceId)
      .where('account_id', '=', r.account_id)
      .where('asset_id', '=', r.asset_id)
      .where('effective_date', '=', r.effective_date)
      .$if(r.category_id != null, (q) => q.where('category_id', '=', r.category_id!))
      .$if(r.category_id == null, (q) => q.where('category_id', 'is', null))
      .where('flow_kind', '=', r.flow_kind)
      .returning('id')
      .executeTakeFirstOrThrow();
    removed.flows.push(changed.id);
  }
  return removed;
}
/** Publish only after the outer command's final writer chunk; quota reads exact state. */
export async function finalizeLedgerReadProjections(trx: Trx) {
  const spaces = writes.get(trx);
  if (!spaces) return;
  for (const [spaceId, state] of spaces) {
    if (!state.touched || !state.maintain) continue;
    await sql`SELECT set_config('valtally.space_id',${spaceId},true)`.execute(trx);
    const version = await financialVersion(trx, spaceId);
    await trx
      .updateTable('ledger_read_state')
      .set({ financial_version: version, operation_count: state.count.toString() })
      .where('financial_space_id', '=', spaceId)
      .where('format_version', '=', 1)
      .where('financial_version', '=', state.baseline)
      .returning('id')
      .executeTakeFirstOrThrow();
  }
  writes.delete(trx);
}
