// tenancy-family: imports
import { createMutationResults, sha256 } from '../../commands/results.js';
import { sql, type Kysely } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { withTenantContext } from '../../tenancy.js';
import type { AccountsService } from '../../ledger/accounts.js';
import { acquireLedgerReadLock, readAccountBalanceSnapshot } from '../../ledger/journal.js';
import { formatAtomicQuantity } from '../../ledger/opening-amount.js';
import { createAuditWriter } from '../../audit/service.js';
import { createOutboxWriter } from '../../events/outbox.js';
import { bankTargetMatches } from './history.js';
import { requireBankOwner, BankConfigurationFailure, type BankOwner } from './credentials.js';

export function bankBalanceDifference(
  bankAtoms: string,
  bankScale: number,
  ledgerAtoms: bigint,
  ledgerScale: number,
) {
  const scale = Math.max(bankScale, ledgerScale);
  const difference =
    BigInt(bankAtoms) * 10n ** BigInt(scale - bankScale) -
    ledgerAtoms * 10n ** BigInt(scale - ledgerScale);
  return { matches: difference === 0n, difference: formatAtomicQuantity(difference, scale) };
}
export function createBankWorkflowService(db: Kysely<DatabaseSchema>, accounts: AccountsService) {
  const mutations = createMutationResults();
  return {
    async configure(
      owner: BankOwner,
      id: string,
      input: { account_id: string; sync_interval_hours: number | null; expected_version: number },
    ) {
      if (
        input.sync_interval_hours !== null &&
        ![6, 12, 24, 168].includes(input.sync_interval_hours)
      )
        throw new BankConfigurationFailure('validation_failed');
      return withTenantContext(db, owner, async (trx) => {
        await requireBankOwner(trx, owner);
        const source = await trx
          .selectFrom('bank_account_links')
          .selectAll()
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst();
        if (!source) throw new BankConfigurationFailure('not_found');
        await acquireLedgerReadLock(trx, owner.financialSpaceId);
        const target = await accounts.readInContext(
          trx,
          owner.actorId,
          owner.financialSpaceId,
          input.account_id,
        );
        if (
          !target ||
          (target.archived && input.sync_interval_hours !== null) ||
          !bankTargetMatches(target.assetPolicy.asset, source.currency)
        )
          throw new BankConfigurationFailure('validation_failed');
        if (
          source.account_id === target.id &&
          source.sync_interval_hours === input.sync_interval_hours
        )
          return { version: source.settings_version };
        if (
          source.settings_version !== input.expected_version ||
          (source.account_id !== null && source.account_id !== target.id)
        )
          throw new BankConfigurationFailure('idempotency_conflict');
        await trx
          .updateTable('bank_account_links')
          .set({
            account_id: target.id,
            sync_interval_hours: input.sync_interval_hours,
            settings_version: source.settings_version + 1,
            next_sync_at: input.sync_interval_hours === null ? null : new Date(),
            sync_failed: false,
          })
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', id)
          .execute();
        // The source row lock and expected version serialize this naturally idempotent PUT.
        // Outbox correlation must reference its durable result in this same transaction.
        const { correlationId } = await mutations.reserve(
          trx,
          {
            ...owner,
            operationId: 'setBankAccountSettings',
            idempotencyKeyHash: sha256(JSON.stringify([source.id, source.settings_version])),
            requestDigest: sha256(JSON.stringify([target.id, input.sync_interval_hours])),
          },
          source.connection_id,
        );
        const common = { ...owner, correlationId, occurredAt: new Date() };
        await createAuditWriter().append(trx, {
          ...common,
          kind: 'bank_connection.configured',
          targetId: source.connection_id,
          authentication: { mechanism: 'owner_session' },
        });
        await createOutboxWriter().append(trx, {
          ...common,
          kind: 'bank_connection.updated',
          resourceId: source.connection_id,
        });
        return { version: source.settings_version + 1 };
      });
    },
    async list(owner: BankOwner, cursor?: string, accountId?: string) {
      return withTenantContext(db, owner, async (trx) => {
        await requireBankOwner(trx, owner);
        await acquireLedgerReadLock(trx, owner.financialSpaceId);
        const sources = await trx
          .selectFrom('bank_account_links as a')
          .innerJoin('bank_connections as c', (j) =>
            j
              .onRef('c.financial_space_id', '=', 'a.financial_space_id')
              .onRef('c.owner_user_id', '=', 'a.owner_user_id')
              .onRef('c.id', '=', 'a.connection_id'),
          )
          .selectAll('a')
          .select(['c.institution_name', 'c.valid_until'])
          .where('a.financial_space_id', '=', owner.financialSpaceId)
          .where('a.owner_user_id', '=', owner.actorId)
          .$if(!!cursor, (q) => q.where('a.id', '>', cursor!))
          .$if(!!accountId, (q) => q.where('a.account_id', '=', accountId!))
          .orderBy('a.id')
          .limit(51)
          .execute();
        const items = [];
        for (const source of sources.slice(0, 50)) {
          const count = await trx
            .selectFrom('bank_history_rows as r')
            .innerJoin('bank_history_runs as h', (join) =>
              join
                .onRef('h.financial_space_id', '=', 'r.financial_space_id')
                .onRef('h.owner_user_id', '=', 'r.owner_user_id')
                .onRef('h.id', '=', 'r.run_id'),
            )
            .leftJoin('bank_history_links as l', (join) =>
              join
                .onRef('l.financial_space_id', '=', 'r.financial_space_id')
                .onRef('l.owner_user_id', '=', 'r.owner_user_id')
                .onRef('l.source_identity', '=', 'r.source_identity'),
            )
            .select(sql<string>`count(distinct r.source_identity)::text`.as('count'))
            .where('r.financial_space_id', '=', owner.financialSpaceId)
            .where('r.owner_user_id', '=', owner.actorId)
            .where('h.account_link_id', '=', source.id)
            .where('h.state', '=', 'ready')
            .where(sql<boolean>`r.payload->>'status' = 'BOOK'`)
            .where('l.source_identity', 'is', null)
            .executeTakeFirstOrThrow();
          const incomplete = await trx
            .selectFrom('bank_history_runs')
            .select('id')
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('account_link_id', '=', source.id)
            .where('state', '!=', 'ready')
            .limit(1)
            .executeTakeFirst();
          const target = source.account_id
            ? await accounts.readInContext(
                trx,
                owner.actorId,
                owner.financialSpaceId,
                source.account_id,
              )
            : undefined;
          const balance = await trx
            .selectFrom('bank_balances')
            .selectAll()
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('account_link_id', '=', source.id)
            .where('currency', '=', source.currency)
            .where('balance_type', 'in', ['ITBD', 'CLBD'])
            .orderBy('observed_at', 'desc')
            .orderBy('balance_type', 'desc')
            .limit(1)
            .executeTakeFirst();
          const ledger = target
            ? await readAccountBalanceSnapshot(trx, owner.financialSpaceId, target.id)
            : undefined;
          const comparison =
            balance && target && ledger
              ? {
                  ...bankBalanceDifference(
                    balance.amount_atoms,
                    balance.decimal_places,
                    ledger.atoms,
                    target.assetPolicy.asset.decimalPlaces,
                  ),
                  bank_quantity: formatAtomicQuantity(
                    BigInt(balance.amount_atoms),
                    balance.decimal_places,
                  ),
                  ledger_quantity: formatAtomicQuantity(
                    ledger.atoms,
                    target.assetPolicy.asset.decimalPlaces,
                  ),
                  observed_at: balance.observed_at,
                  type: balance.balance_type,
                }
              : null;
          items.push({
            id: source.id,
            connection_id: source.connection_id,
            name: source.name,
            currency: source.currency,
            institution_name: source.institution_name,
            account_id: source.account_id,
            account_name: target?.name ?? null,
            available: source.available,
            expired: source.valid_until.getTime() <= Date.now(),
            sync_interval_hours: source.sync_interval_hours,
            version: source.settings_version,
            last_synced_at: source.last_synced_at,
            next_sync_at: source.next_sync_at,
            sync_failed: source.sync_failed,
            history_incomplete: !!incomplete,
            pending_count: count.count,
            comparison,
          });
        }
        return { items, next_cursor: sources.length > 50 ? sources[49]!.id : null };
      });
    },
  };
}
export type BankWorkflowService = ReturnType<typeof createBankWorkflowService>;
