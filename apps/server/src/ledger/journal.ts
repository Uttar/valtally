import { projectedAccountAtoms } from './read-projection-queries.js';
import { beginProjectionWrite, projectionReady } from './read-projections.js';
// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';

import type { DatabaseSchema } from '../database.js';
import {
  boundedCurrentRevisionIds,
  currentPostedRevisions,
  currentRevisionIds,
} from './current-revisions.js';

/** Shared with metadata guards; changing this string would break their serialization graph. */
export const LEDGER_WRITE_LOCK_NAMESPACE = 'valtally/opening-ledger/v1';

export interface LedgerClock {
  readonly now: Date;
  readonly expiresAt: Date;
  readonly localDate: string;
}

export async function readLedgerClock(
  trx: Transaction<DatabaseSchema>,
  timezone: string,
): Promise<LedgerClock> {
  const result = await sql<{ now: Date; expires_at: Date; local_date: string }>`
    SELECT statement_timestamp() AS now,
           statement_timestamp() + interval '5 minutes' AS expires_at,
           (current_timestamp AT TIME ZONE ${timezone})::date::text AS local_date
  `.execute(trx);
  const row = result.rows[0];
  if (row === undefined) throw new Error('database clock unavailable');
  return { now: row.now, expiresAt: row.expires_at, localDate: row.local_date };
}

export async function acquireLedgerExclusiveLock(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
): Promise<void> {
  await sql`
    SELECT pg_advisory_xact_lock(
      hashtextextended(
        ${financialSpaceId},
        hashtextextended(${LEDGER_WRITE_LOCK_NAMESPACE}, 0)
      )
    )
  `.execute(trx);
}

/** Financial writers capture the baseline before any version reservation. */
export async function acquireLedgerWriteLock(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
): Promise<void> {
  await acquireLedgerExclusiveLock(trx, financialSpaceId);
  await beginProjectionWrite(trx, financialSpaceId);
}

/** Read-only units may coexist; writer units must acquire exclusive before any read. */
export async function acquireLedgerReadLock(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock_shared(
    hashtextextended(${financialSpaceId}, hashtextextended(${LEDGER_WRITE_LOCK_NAMESPACE}, 0))
  )`.execute(trx);
}

export async function allocateLedgerVersion(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  occurredAt: Date,
): Promise<string> {
  return allocateLedgerVersions(trx, financialSpaceId, occurredAt, 1);
}

/** Reserve a contiguous range under the Ledger write lock; returns its final version. */
export async function allocateLedgerVersions(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  occurredAt: Date,
  count: number,
): Promise<string> {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('invalid_ledger_version_count');
  const row = await trx
    .insertInto('ledger_versions')
    .values({
      financial_space_id: financialSpaceId,
      version: String(count),
      updated_at: occurredAt,
    })
    .onConflict((conflict) =>
      conflict.column('financial_space_id').doUpdateSet({
        version: sql<string>`ledger_versions.version + ${String(count)}::bigint`,
        updated_at: occurredAt,
      }),
    )
    .returning('version')
    .executeTakeFirstOrThrow();
  return row.version;
}

/** Metadata can change report selection without changing booked money. */
export async function allocateConfigurationVersion(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  occurredAt: Date,
): Promise<void> {
  await trx
    .insertInto('ledger_versions')
    .values({
      financial_space_id: financialSpaceId,
      version: '1',
      configuration_version: '1',
      updated_at: occurredAt,
    })
    .onConflict((conflict) =>
      conflict.column('financial_space_id').doUpdateSet({
        version: sql<string>`ledger_versions.version + 1`,
        configuration_version: sql<string>`ledger_versions.configuration_version + 1`,
        updated_at: occurredAt,
      }),
    )
    .execute();
}

/** Receipt validation under the Ledger lock needs versions, not historical balances. */
export async function readLedgerVersions(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
): Promise<{ readonly ledgerVersion: string; readonly financialVersion: string }> {
  const row = await trx
    .selectFrom('ledger_versions')
    .select([
      'version',
      sql<string>`(version - configuration_version)::text`.as('financial_version'),
    ])
    .where('financial_space_id', '=', financialSpaceId)
    .executeTakeFirst();
  return {
    ledgerVersion: String(row?.version ?? '0'),
    financialVersion: String(row?.financial_version ?? '0'),
  };
}

export async function readAccountBalanceSnapshot(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  accountId: string,
): Promise<{
  readonly atoms: bigint;
  readonly ledgerVersion: string;
  readonly financialVersion: string;
}> {
  const row = await trx
    .selectFrom('accounts as balance_account')
    .where('balance_account.deleted_at', 'is', null)
    .select((expression) => [
      projectedAccountAtoms(
        trx,
        financialSpaceId,
        sql<string>`${accountId}`,
        expression
          .selectFrom('postings as posting')
          // Immutable postings can only belong to posted revisions; a deleted
          // current revision has none. Resolve the current pointer set once.
          .where(
            (eb) =>
              sql<boolean>`${eb('posting.revision_id', 'in', currentRevisionIds(trx, financialSpaceId))} IS TRUE`,
          )
          .select((inner) =>
            inner.fn.coalesce(inner.fn.sum<string>('posting.quantity'), sql<string>`0`).as('atoms'),
          )
          .where('posting.financial_space_id', '=', financialSpaceId)
          .where('posting.account_id', '=', accountId),
      ).as('atoms'),
      expression
        .selectFrom('ledger_versions')
        .select('version')
        .where('financial_space_id', '=', financialSpaceId)
        .as('ledger_version'),
      expression
        .selectFrom('ledger_versions')
        .select(sql<string>`(version - configuration_version)::text`.as('financial_version'))
        .where('financial_space_id', '=', financialSpaceId)
        .as('financial_version'),
    ])
    .where('balance_account.financial_space_id', '=', financialSpaceId)
    .where('balance_account.id', '=', accountId)
    .executeTakeFirstOrThrow();
  return {
    atoms: BigInt(row.atoms ?? '0'),
    ledgerVersion: String(row.ledger_version ?? '0'),
    financialVersion: String(row.financial_version ?? '0'),
  };
}

export interface LedgerFinancialSnapshot {
  readonly ledgerVersion: string;
  readonly positions: readonly { readonly assetId: string; readonly atoms: bigint }[];
  readonly recentActivity: readonly {
    readonly id: string;
    readonly kind: 'opening' | 'expense' | 'income' | 'transfer';
    readonly effectiveDate: string;
    readonly accountIds: readonly string[];
    readonly ledgerVersion: string;
  }[];
}

async function readFinancialPositions(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  ledgerVersion: string,
  useProjection: boolean,
): Promise<readonly { readonly asset_id: string; readonly atoms: string }[]> {
  if (useProjection)
    return trx
      .selectFrom('ledger_account_day_totals as day')
      .select(['day.asset_id', sql<string>`sum(day.quantity)::text`.as('atoms')])
      .where('day.financial_space_id', '=', financialSpaceId)
      .where(projectionReady(trx, financialSpaceId))
      .where(
        (eb) =>
          sql<boolean>`${eb('day.account_id', 'in', trx.selectFrom('accounts as account').where('account.financial_space_id', '=', financialSpaceId).where('account.visibility', '=', 'user').where('account.accounting_role', 'in', ['asset', 'liability']).select('account.id'))} IS TRUE`,
      )
      .groupBy('day.asset_id')
      .having(sql<string>`sum(day.quantity)::text`, '<>', '0')
      .orderBy('day.asset_id')
      .execute();
  return trx
    .selectFrom('postings as posting')
    .select(['posting.asset_id', sql<string>`sum(posting.quantity)::text`.as('atoms')])
    .where('posting.financial_space_id', '=', financialSpaceId)
    .where(
      (eb) =>
        sql<boolean>`${eb(
          'posting.revision_id',
          'in',
          currentPostedRevisions(trx, financialSpaceId)
            .where('current_revision.ledger_version', '<=', ledgerVersion)
            .clearSelect()
            .select('current_revision.id'),
        )} IS TRUE`,
    )
    .where(
      (eb) =>
        sql<boolean>`${eb(
          'posting.account_id',
          'in',
          trx
            .selectFrom('accounts as account')
            .where('account.financial_space_id', '=', financialSpaceId)
            .where('account.visibility', '=', 'user')
            .where('account.accounting_role', 'in', ['asset', 'liability'])
            .select('account.id'),
        )} IS TRUE`,
    )
    .groupBy('posting.asset_id')
    .having(sql<string>`sum(posting.quantity)::text`, '<>', '0')
    .orderBy('posting.asset_id')
    .execute();
}

async function readRecentFinancialActivity(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  ledgerVersion: string,
  activityLimit: number,
): Promise<
  readonly {
    readonly id: string;
    readonly kind: 'opening' | 'expense' | 'income' | 'transfer';
    readonly effective_date: string;
    readonly account_ids: string[];
    readonly ledger_version: string;
  }[]
> {
  if (activityLimit === 0) return [];
  let currentIds: string[] | undefined;
  if (activityLimit > 0 && activityLimit <= 1000) {
    currentIds = [];
    let before: string | undefined;
    let complete = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      let candidatesQuery = trx
        .selectFrom('journal_entry_revisions as candidate')
        .select(['candidate.id', 'candidate.journal_entry_id', 'candidate.ledger_version'])
        .where('candidate.financial_space_id', '=', financialSpaceId)
        .where('candidate.state', '=', 'posted')
        .where('candidate.ledger_version', '<=', ledgerVersion)
        .orderBy('candidate.ledger_version', 'desc')
        .limit(activityLimit);
      if (before) candidatesQuery = candidatesQuery.where('candidate.ledger_version', '<', before);
      const candidates = await candidatesQuery.execute();
      if (candidates.length) {
        const members = await boundedCurrentRevisionIds(
          trx,
          financialSpaceId,
          candidates.map((r) => r.journal_entry_id),
          candidates.map((r) => r.id),
        ).execute();
        const ids = new Set(members.map((r) => r.current_revision_id));
        currentIds.push(...candidates.filter((r) => ids.has(r.id)).map((r) => r.id));
      }
      if (currentIds.length >= activityLimit || candidates.length < activityLimit) {
        currentIds = currentIds.slice(0, activityLimit);
        complete = true;
        break;
      }
      before = candidates.at(-1)!.ledger_version;
    }
    if (!complete) currentIds = undefined;
  }
  if (currentIds?.length === 0) return [];
  const recent = currentPostedRevisions(trx, financialSpaceId)
    .where('current_revision.ledger_version', '<=', ledgerVersion)
    .clearSelect()
    .select('current_revision.id')
    .orderBy('current_revision.ledger_version', 'desc')
    .limit(activityLimit);
  return trx
    .selectFrom('journal_entry_revisions as revision')
    .where('revision.financial_space_id', '=', financialSpaceId)
    .where('revision.id', 'in', currentIds ?? recent)
    .innerJoin('postings as posting', (join) =>
      join
        .on('posting.financial_space_id', '=', financialSpaceId)
        .onRef('posting.revision_id', '=', 'revision.id'),
    )
    .innerJoin('accounts as account', (join) =>
      join
        .on('account.financial_space_id', '=', financialSpaceId)
        .onRef('account.id', '=', 'posting.account_id'),
    )
    .select([
      'revision.journal_entry_id as id',
      'revision.entry_kind as kind',
      sql<string>`revision.effective_date::text`.as('effective_date'),
      sql<string[]>`
        array_agg(DISTINCT posting.account_id::text ORDER BY posting.account_id::text)
          FILTER (WHERE account.visibility = 'user')
      `.as('account_ids'),
      sql<string>`revision.ledger_version::text`.as('ledger_version'),
    ])
    .where('revision.ledger_version', '<=', ledgerVersion)
    .groupBy([
      'revision.journal_entry_id',
      'revision.entry_kind',
      'revision.effective_date',
      'revision.ledger_version',
    ])
    .orderBy('revision.ledger_version', 'desc')
    .limit(activityLimit)
    .execute();
}

/** One version-pinned, user-account-only financial read for tableless Reporting. */
export async function readFinancialSnapshot(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  activityLimit: number,
): Promise<LedgerFinancialSnapshot> {
  await acquireLedgerReadLock(trx, financialSpaceId);
  const versionRow = await trx
    .selectFrom('ledger_versions')
    .select('version')
    .select(projectionReady(trx, financialSpaceId).as('projection_ready'))
    .where('financial_space_id', '=', financialSpaceId)
    .executeTakeFirst();
  const ledgerVersion = String(versionRow?.version ?? '0');
  const [positions, activity] = await Promise.all([
    readFinancialPositions(
      trx,
      financialSpaceId,
      ledgerVersion,
      versionRow?.projection_ready ?? false,
    ),
    readRecentFinancialActivity(trx, financialSpaceId, ledgerVersion, activityLimit),
  ]);
  return {
    ledgerVersion,
    positions: positions.map((row) => ({ assetId: row.asset_id, atoms: BigInt(row.atoms) })),
    recentActivity: activity.map((row) => ({
      id: row.id,
      kind: row.kind,
      effectiveDate: row.effective_date,
      accountIds: row.account_ids,
      ledgerVersion: row.ledger_version,
    })),
  };
}
