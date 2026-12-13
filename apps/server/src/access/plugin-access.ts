import { complimentaryActive, spacePlanPolicy } from './space-plan.js';
// tenancy-family: foundation
import type { Kysely, Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { withTenantContext } from '../tenancy.js';
import { billingPlan } from './billing.js';

export interface PluginPolicy {
  requires_pro: boolean;
  restricted: boolean;
  version: number;
}
export interface AccountPluginAccess {
  pro: boolean;
  paid_pro: boolean;
  pro_grant: { enabled: boolean; version: number; expires_at?: string | null };
  policies: ReadonlyMap<string, PluginPolicy>;
  grants: ReadonlyMap<string, { allowed: boolean; version: number }>;
}
export const defaultPluginPolicy = (requiresPro = false): PluginPolicy => ({
  requires_pro: requiresPro,
  restricted: false,
  version: 0,
});

/** Restriction is an additional condition, never an alternative to Pro. */
export function pluginAvailability(
  id: string,
  access: AccountPluginAccess,
  defaultRequiresPro = false,
) {
  const policy = access.policies.get(id) ?? defaultPluginPolicy(defaultRequiresPro);
  const restricted = policy.restricted && access.grants.get(id)?.allowed !== true;
  return {
    requires_pro: policy.requires_pro,
    restricted: policy.restricted,
    version: policy.version,
    available: !restricted && (!policy.requires_pro || access.pro),
    access_reason: restricted
      ? ('restricted' as const)
      : policy.requires_pro && !access.pro
        ? ('pro_required' as const)
        : null,
  };
}

export function createPluginAccessService(db: Kysely<DatabaseSchema>, priceId?: string) {
  async function readInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
  ): Promise<AccountPluginAccess> {
    const actor = await trx
      .selectFrom('users')
      .select('id')
      .where('id', '=', actorId)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (!actor) throw new Error('account_closed');
    const grant = await trx
      .selectFrom('account_pro_grants')
      .select(['enabled', 'version', 'expires_at'])
      .where('user_id', '=', actorId)
      .executeTakeFirst();
    const paid = priceId
      ? await trx
          .selectFrom('account_billing')
          .select(['status', 'paid_until'])
          .where('user_id', '=', actorId)
          .executeTakeFirst()
      : undefined;
    const policies = await trx.selectFrom('plugin_access_policies').selectAll().execute();
    const grants = await trx
      .selectFrom('account_plugin_grants')
      .select(['plugin_id', 'allowed', 'version'])
      .where('user_id', '=', actorId)
      .execute();
    const paidPro = billingPlan(paid?.status ?? 'none', paid?.paid_until ?? null) === 'pro';
    if (spacePlanPolicy(db)) for (const policy of policies) policy.requires_pro = false;
    return {
      pro: paidPro || complimentaryActive(grant?.enabled === true, grant?.expires_at, new Date()),
      paid_pro: paidPro,
      pro_grant: grant
        ? { ...grant, expires_at: grant.expires_at?.toISOString() ?? null }
        : { enabled: false, version: 0, expires_at: null },
      policies: new Map(policies.map((row) => [row.plugin_id, row])),
      grants: new Map(grants.map((row) => [row.plugin_id, row])),
    };
  }
  return {
    readInContext,
    read: (actorId: string) =>
      withTenantContext(db, { actorId }, (trx) => readInContext(trx, actorId)),
  };
}
export type PluginAccessService = ReturnType<typeof createPluginAccessService>;
