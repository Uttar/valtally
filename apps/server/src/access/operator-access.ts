import { addTrialMonths, ensureSpacePlan, spacePlanPolicy } from './space-plan.js';
import { acquireLedgerWriteLock } from '../ledger/journal.js';
import { enterSpaceContext } from '../tenancy.js';
// tenancy-family: foundation
import { sql, type Insertable, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { enterActorContext } from '../tenancy.js';
import type { InstalledPlugin } from '../plugins/sdk.js';
import type { AuthenticatedSession } from './sessions.js';
import { OperatorRefused, type createOperatorMonitoring } from './operator-monitoring.js';
import {
  defaultPluginPolicy,
  pluginAvailability,
  type PluginAccessService,
} from './plugin-access.js';

export class AccessVersionConflict extends Error {}
type Trx = Transaction<DatabaseSchema>;
type Session = AuthenticatedSession | undefined;

export function createOperatorAccess(
  monitoring: ReturnType<typeof createOperatorMonitoring>,
  access: PluginAccessService,
  installed: readonly InstalledPlugin[],
) {
  function plugin(id: string) {
    const found = installed.find((entry) => entry.manifest.id === id);
    if (!found) throw new OperatorRefused('not_found');
    return found;
  }
  async function target(trx: Trx, actor: AuthenticatedSession, userId: string) {
    const user = await trx
      .selectFrom('users')
      .select('id')
      .where('id', '=', userId)
      .where('identity_issuer', '=', actor.identityIssuer!)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (!user) throw new OperatorRefused('not_found');
    await enterActorContext(trx, userId);
    const live = await sql<{
      live: boolean;
    }>`select public.valtally_lock_live_actor(${userId}::uuid,false) as live`.execute(trx);
    if (!live.rows[0]?.live) throw new OperatorRefused('not_found');
  }
  async function audit(
    trx: Trx,
    operator: string,
    values: Partial<Insertable<DatabaseSchema['operator_access_audit']>> & {
      action: DatabaseSchema['operator_access_audit']['action'];
    },
  ) {
    await enterActorContext(trx, operator);
    await trx
      .insertInto('operator_access_audit')
      .values({
        operator_user_id: operator,
        target_user_id: null,
        plugin_id: null,
        version: null,
        enabled: null,
        requires_pro: null,
        restricted: null,
        ...values,
      })
      .execute();
  }
  async function grantExpiry(trx: Trx, enabled: boolean, durationMonths?: number | null) {
    if (!enabled || durationMonths == null) return null;
    if (!Number.isSafeInteger(durationMonths) || durationMonths < 1 || durationMonths > 120)
      throw new OperatorRefused('insufficient_scope');
    const clock = await sql<{ now: Date }>`select clock_timestamp() as now`.execute(trx);
    return addTrialMonths(clock.rows[0]!.now, durationMonths);
  }
  async function spaceTarget(trx: Trx, actor: AuthenticatedSession, spaceId: string) {
    if (!spacePlanPolicy(trx)) throw new OperatorRefused('not_found');
    await enterSpaceContext(trx, spaceId);
    const root = await trx
      .selectFrom('financial_spaces')
      .select('id')
      .where('id', '=', spaceId)
      .forShare()
      .executeTakeFirst();
    if (!root) throw new OperatorRefused('not_found');
    await acquireLedgerWriteLock(trx, spaceId);
    const owner = await trx
      .selectFrom('financial_space_members as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .select('u.identity_issuer')
      .where('m.financial_space_id', '=', spaceId)
      .where('m.role', '=', 'owner')
      .executeTakeFirst();
    if (!owner || owner.identity_issuer !== actor.identityIssuer)
      throw new OperatorRefused('not_found');
    return ensureSpacePlan(trx, spaceId);
  }
  return {
    spacePro(session: Session, spaceId: string) {
      return monitoring.authorized(session, async (trx, actor) => {
        const row = await spaceTarget(trx, actor, spaceId);
        return {
          enabled: row.complimentary_pro,
          version: row.version,
          expires_at: row.complimentary_until?.toISOString() ?? null,
        };
      });
    },
    setSpacePro(
      session: Session,
      spaceId: string,
      enabled: boolean,
      version: number,
      durationMonths?: number | null,
    ) {
      return monitoring.authorized(session, async (trx, actor) => {
        await spaceTarget(trx, actor, spaceId);
        const expiresAt = await grantExpiry(trx, enabled, durationMonths);
        const row = await trx
          .updateTable('space_plans')
          .set({
            complimentary_pro: enabled,
            complimentary_until: expiresAt,
            version: sql<number>`version+1`,
          })
          .where('financial_space_id', '=', spaceId)
          .where('version', '=', version)
          .returning(['complimentary_pro', 'version', 'complimentary_until'])
          .executeTakeFirst();
        if (!row) throw new AccessVersionConflict();
        await trx
          .insertInto('space_plan_events')
          .values({
            financial_space_id: spaceId,
            actor_id: actor.userId,
            action: 'operator.grant.changed',
            enabled,
            expires_at: expiresAt,
          })
          .execute();
        return {
          enabled: row.complimentary_pro,
          version: row.version,
          expires_at: row.complimentary_until?.toISOString() ?? null,
        };
      });
    },
    policies(session: Session) {
      return monitoring.authorized(session, async (trx, actor) => {
        const rows = await trx.selectFrom('plugin_access_policies').selectAll().execute();
        await audit(trx, actor.userId, { action: 'policies.read' });
        return {
          plugins: installed.map(({ manifest }) => {
            const policy =
              rows.find((row) => row.plugin_id === manifest.id) ??
              defaultPluginPolicy(manifest.defaultRequiresPro);
            return {
              id: manifest.id,
              name: manifest.name,
              requires_pro: policy.requires_pro,
              restricted: policy.restricted,
              version: policy.version,
            };
          }),
        };
      });
    },
    account(session: Session, userId: string) {
      return monitoring.authorized(session, async (trx, actor) => {
        await target(trx, actor, userId);
        const current = await access.readInContext(trx, userId);
        await audit(trx, actor.userId, { action: 'account.read', target_user_id: userId });
        return {
          pro: current.pro,
          paid_pro: current.paid_pro,
          pro_grant: { ...current.pro_grant, expires_at: current.pro_grant.expires_at ?? null },
          plugins: installed.map(({ manifest }) => ({
            id: manifest.id,
            name: manifest.name,
            ...pluginAvailability(manifest.id, current, manifest.defaultRequiresPro),
            grant: current.grants.get(manifest.id) ?? { allowed: false, version: 0 },
          })),
        };
      });
    },
    setPro(
      session: Session,
      userId: string,
      enabled: boolean,
      version: number,
      durationMonths?: number | null,
    ) {
      return monitoring.authorized(session, async (trx, actor) => {
        await target(trx, actor, userId);
        if (spacePlanPolicy(trx) && enabled) throw new OperatorRefused('insufficient_scope');
        const expiresAt = await grantExpiry(trx, enabled, durationMonths);
        const row =
          version === 0
            ? await trx
                .insertInto('account_pro_grants')
                .values({ user_id: userId, enabled, expires_at: expiresAt })
                .onConflict((c) => c.column('user_id').doNothing())
                .returning(['enabled', 'version', 'expires_at'])
                .executeTakeFirst()
            : await trx
                .updateTable('account_pro_grants')
                .set({ enabled, expires_at: expiresAt, version: sql<number>`version + 1` })
                .where('user_id', '=', userId)
                .where('version', '=', version)
                .returning(['enabled', 'version', 'expires_at'])
                .executeTakeFirst();
        if (!row) throw new AccessVersionConflict();
        await audit(trx, actor.userId, {
          action: 'pro.changed',
          expires_at: expiresAt,
          target_user_id: userId,
          enabled,
          version: row.version,
        });
        return { ...row, expires_at: row.expires_at?.toISOString() ?? null };
      });
    },
    setPolicy(
      session: Session,
      pluginId: string,
      policy: { requires_pro: boolean; restricted: boolean },
      version: number,
    ) {
      return monitoring.authorized(session, async (trx, actor) => {
        plugin(pluginId);
        if (spacePlanPolicy(trx) && policy.requires_pro)
          throw new OperatorRefused('insufficient_scope');
        const row =
          version === 0
            ? await trx
                .insertInto('plugin_access_policies')
                .values({ plugin_id: pluginId, ...policy })
                .onConflict((c) => c.column('plugin_id').doNothing())
                .returning(['requires_pro', 'restricted', 'version'])
                .executeTakeFirst()
            : await trx
                .updateTable('plugin_access_policies')
                .set({ ...policy, version: sql<number>`version + 1` })
                .where('plugin_id', '=', pluginId)
                .where('version', '=', version)
                .returning(['requires_pro', 'restricted', 'version'])
                .executeTakeFirst();
        if (!row) throw new AccessVersionConflict();
        await audit(trx, actor.userId, { action: 'policy.changed', plugin_id: pluginId, ...row });
        return row;
      });
    },
    setGrant(
      session: Session,
      userId: string,
      pluginId: string,
      allowed: boolean,
      version: number,
    ) {
      return monitoring.authorized(session, async (trx, actor) => {
        plugin(pluginId);
        await target(trx, actor, userId);
        const row =
          version === 0
            ? await trx
                .insertInto('account_plugin_grants')
                .values({ user_id: userId, plugin_id: pluginId, allowed })
                .onConflict((c) => c.columns(['user_id', 'plugin_id']).doNothing())
                .returning(['allowed', 'version'])
                .executeTakeFirst()
            : await trx
                .updateTable('account_plugin_grants')
                .set({ allowed, version: sql<number>`version + 1` })
                .where('user_id', '=', userId)
                .where('plugin_id', '=', pluginId)
                .where('version', '=', version)
                .returning(['allowed', 'version'])
                .executeTakeFirst();
        if (!row) throw new AccessVersionConflict();
        await audit(trx, actor.userId, {
          action: 'grant.changed',
          target_user_id: userId,
          plugin_id: pluginId,
          enabled: allowed,
          version: row.version,
        });
        return row;
      });
    },
  };
}
