// tenancy-family: foundation
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { readBankConnectionCount } from '../ingestion/banking/usage.js';
import { readLedgerUsage } from '../ledger/usage.js';
import { enterActorContext, enterSpaceContext } from '../tenancy.js';
import {
  createPluginAccessService,
  pluginAvailability,
  type PluginAccessService,
} from './plugin-access.js';

export interface OperatorUsage {
  active_spaces: number;
  operations: number;
  accounts: number;
  financial_services: number;
  owned_spaces: number;
  owned_operations: number;
  owned_accounts: number;
  owned_financial_services: number;
  enabled_modules: number;
  bank_connections: number;
}
export interface MonitoringModule {
  readonly id: string;
  readonly defaultEnabled: boolean;
  readonly defaultRequiresPro?: boolean;
}

/** Refuse overflow instead of returning an inexact aggregate. */
export function addUsageCount(current: number, count: string): number {
  if (!/^\d+$/.test(count)) throw new Error('operator_usage_unavailable');
  const total = BigInt(current) + BigInt(count);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('operator_usage_unavailable');
  return Number(total);
}

/** Called only inside the operator's authorized, timed and audited read transaction. */
export async function readOperatorUsage(
  trx: Transaction<DatabaseSchema>,
  actorId: string,
  modules: readonly MonitoringModule[],
  access: PluginAccessService = createPluginAccessService(trx),
  countedOwnedSpaces?: Set<string>,
) {
  await enterActorContext(trx, actorId);
  const memberships = await trx
    .selectFrom('financial_space_members')
    .select(['financial_space_id', 'role'])
    .where('user_id', '=', actorId)
    .orderBy('financial_space_id')
    .limit(101)
    .execute();
  if (memberships.length > 100) throw new Error('operator_usage_unavailable');
  const preferences = await trx
    .selectFrom('user_plugins')
    .select(['plugin_id', 'enabled'])
    .where('user_id', '=', actorId)
    .execute();
  const saved = new Map(preferences.map((row) => [row.plugin_id, row.enabled]));
  const current = await access.readInContext(trx, actorId);
  const usage: OperatorUsage = {
    active_spaces: 0,
    operations: 0,
    accounts: 0,
    financial_services: 0,
    owned_spaces: 0,
    owned_operations: 0,
    owned_accounts: 0,
    owned_financial_services: 0,
    enabled_modules: modules.filter(
      (module) =>
        pluginAvailability(module.id, current, module.defaultRequiresPro).available &&
        (saved.get(module.id) ?? module.defaultEnabled),
    ).length,
    bank_connections: 0,
  };
  for (const membership of memberships) {
    const spaceId = membership.financial_space_id;
    await enterSpaceContext(trx, spaceId);
    const active = await trx
      .selectFrom('financial_spaces')
      .select('id')
      .where('id', '=', spaceId)
      .where('archived_at', 'is', null)
      .forShare()
      .executeTakeFirst();
    if (!active) continue;
    usage.active_spaces += 1;
    const ledger = await readLedgerUsage(trx, spaceId);
    usage.operations = addUsageCount(usage.operations, ledger.operations);
    usage.accounts = addUsageCount(usage.accounts, ledger.accounts);
    usage.financial_services = addUsageCount(usage.financial_services, ledger.financial_services);
    if (membership.role === 'owner' && !countedOwnedSpaces?.has(spaceId)) {
      countedOwnedSpaces?.add(spaceId);
      usage.owned_spaces += 1;
      usage.owned_operations = addUsageCount(usage.owned_operations, ledger.operations);
      usage.owned_accounts = addUsageCount(usage.owned_accounts, ledger.accounts);
      usage.owned_financial_services = addUsageCount(
        usage.owned_financial_services,
        ledger.financial_services,
      );
    }
    usage.bank_connections = addUsageCount(
      usage.bank_connections,
      await readBankConnectionCount(trx, spaceId, actorId),
    );
  }
  // Membership discovery has SELECT-only runtime privileges. Refuse removals observed
  // during the aggregate read without granting UPDATE merely to acquire row locks.
  if (memberships.length) {
    const retained = await trx
      .selectFrom('financial_space_members')
      .select('financial_space_id')
      .where('user_id', '=', actorId)
      .where(
        'financial_space_id',
        'in',
        memberships.map((row) => row.financial_space_id),
      )
      .execute();
    if (retained.length !== memberships.length) throw new Error('operator_usage_unavailable');
  }
  return { usage, hasMembership: memberships.length > 0 };
}
