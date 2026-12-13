import {
  configureLedgerReadProjections,
  ledgerReadProjectionsEnabled,
  finalizeLedgerReadProjections,
} from './ledger/read-projections.js';
import { configureSpacePlanPolicy, spacePlanPolicy } from './access/space-plan.js';
import { finalizeOperationQuota } from './ledger/operation-quota.js';
import { delegation } from './access/delegation.js';
import { armImportTransactionDeadline } from './ingestion/promotion-budget.js';
import { sql, type Kysely, type Transaction } from 'kysely';

import type { DatabaseSchema } from './database.js';

/**
 * Tenant context for one unit of work.
 *
 * Every space-owned read and write runs inside a transaction that has said which space,
 * and on whose behalf, it is acting. The settings are transaction-local, so a pooled
 * connection handed to the next request inherits nothing, and a repository that forgets
 * to ask is refused here rather than quietly seeing another space's rows.
 */

const IDENTIFIER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const readOnlyContexts = new WeakSet<object>();

export function isReadOnlyTenantContext(context: object): boolean {
  return readOnlyContexts.has(context);
}

export interface TenantContext {
  readonly readOnly?: boolean | undefined;
  readonly financialSpaceId?: string | undefined;
  readonly promotionDeadline?: number | undefined;
  readonly actorId?: string | undefined;
}

/**
 * A context value reaches the database as a setting rather than as a parameter, so it is
 * checked against the one shape an identifier can have before it gets there.
 */
function identifier(name: string, value: string): string {
  if (!IDENTIFIER.test(value)) {
    throw new Error(`${name} context must be an identifier`);
  }
  return value;
}

async function applySetting(
  trx: Transaction<DatabaseSchema>,
  setting: string,
  value: string,
): Promise<void> {
  // `set_config(..., true)` is `SET LOCAL`: it is discarded when this transaction ends.
  await sql`select set_config(${setting}, ${value}, true)`.execute(trx);
}

/** Moves an open unit of work into a space, once its identity is known. */
export async function enterSpaceContext(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
): Promise<void> {
  await applySetting(trx, 'valtally.space_id', identifier('space', financialSpaceId));
}

/** Adds the underlying human actor once an in-transaction credential has resolved it. */
export async function enterActorContext(
  trx: Transaction<DatabaseSchema>,
  actorId: string,
): Promise<void> {
  await applySetting(trx, 'valtally.actor_id', identifier('actor', actorId));
}

export async function withTenantContext<T>(
  db: Kysely<DatabaseSchema>,
  context: TenantContext,
  run: (trx: Transaction<DatabaseSchema>) => Promise<T>,
): Promise<T> {
  if (context.financialSpaceId === undefined && context.actorId === undefined) {
    throw new Error('a space-owned repository call always carries a tenant context');
  }
  const delegated = delegation();
  if (delegated) {
    if (
      (context.actorId !== undefined && context.actorId !== delegated.principal.actorId) ||
      (context.financialSpaceId !== undefined &&
        context.financialSpaceId !== delegated.principal.financialSpaceId)
    )
      throw new Error('delegation_context_mismatch');
    if (context.promotionDeadline !== undefined)
      await armImportTransactionDeadline(delegated.trx, context.promotionDeadline);
    return run(delegated.trx);
  }
  const transaction = db.transaction();
  return (context.readOnly ? transaction.setAccessMode('read only') : transaction).execute(
    async (trx) => {
      if (context.readOnly) readOnlyContexts.add(trx);
      configureSpacePlanPolicy(trx, spacePlanPolicy(db));
      configureLedgerReadProjections(trx, ledgerReadProjectionsEnabled(db));
      if (context.promotionDeadline !== undefined)
        await armImportTransactionDeadline(trx, context.promotionDeadline);
      if (context.financialSpaceId !== undefined) {
        await enterSpaceContext(trx, context.financialSpaceId);
      }
      if (context.actorId !== undefined) {
        await enterActorContext(trx, context.actorId);
      }
      const result = await run(trx);
      await finalizeLedgerReadProjections(trx);
      await finalizeOperationQuota(trx);
      return result;
    },
  );
}
