import { withTenantContext } from '../tenancy.js';
// tenancy-family: foundation
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';

import type { SpacePlanPolicy } from '../../billing-provider.js';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
const policies = new WeakMap<object, SpacePlanPolicy>();
export function spacePlanPolicy(db: object) {
  return policies.get(db);
}
export function configureSpacePlanPolicy(db: object, policy: SpacePlanPolicy | undefined) {
  if (policy) policies.set(db, policy);
  else policies.delete(db);
}
export async function loadSpacePlanPolicy(
  env: Readonly<Record<string, string | undefined>>,
): Promise<SpacePlanPolicy | undefined> {
  const path = env['VALTALLY_SPACE_PLAN_POLICY_PATH'];
  if (!path) return undefined;
  if (!isAbsolute(path) || !/\.m?js$/u.test(path))
    throw new Error('invalid_space_plan_policy_path');
  const { default: policy } = (await import(pathToFileURL(path).href)) as {
    default: SpacePlanPolicy;
  };
  if (
    policy?.apiVersion !== 1 ||
    !/^[1-9][0-9]{0,17}$/.test(policy.operationLimit) ||
    ![policy.trialCalendarMonths, policy.existingSpaceGraceCalendarMonths].every(
      (n) => Number.isSafeInteger(n) && n >= 0 && n <= 120,
    )
  )
    throw new Error('invalid_space_plan_policy');
  return Object.freeze({ ...policy });
}
export type SpacePlanState = 'unlimited' | 'trial' | 'free' | 'pro';
export function addTrialMonths(start: Date, months: number): Date {
  const end = new Date(start);
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + months);
  const last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(start.getUTCDate(), last));
  return end;
}
export function complimentaryActive(
  enabled: boolean,
  expiresAt: Date | null | undefined,
  now: Date,
) {
  return enabled && (expiresAt == null || expiresAt > now);
}
export function effectiveSpacePlan(
  input: {
    trialEndsAt: Date;
    paidUntil: Date | null;
    paidFrom: Date | null;
    entitlementState: string;
    complimentary: boolean;
    complimentaryUntil?: Date | null;
  },
  now: Date,
): Exclude<SpacePlanState, 'unlimited'> {
  if (
    complimentaryActive(input.complimentary, input.complimentaryUntil, now) ||
    (input.entitlementState === 'confirmed' &&
      input.paidFrom !== null &&
      input.paidFrom <= now &&
      input.paidUntil !== null &&
      input.paidUntil > now)
  )
    return 'pro';
  return now < input.trialEndsAt ? 'trial' : 'free';
}
export function admitsOperationDelta(
  state: SpacePlanState,
  before: bigint,
  after: bigint,
  limit: bigint,
) {
  return state !== 'free' || after <= before || after <= limit;
}
export async function activateOperationQuota(db: Kysely<DatabaseSchema>) {
  if (!spacePlanPolicy(db)) return;
  if (
    await db
      .selectFrom('operation_quota_policy')
      .select('id')
      .where('id', '=', true)
      .executeTakeFirst()
  )
    return;
  let subscriptions = 0n,
    grants = 0n;
  let cursor: string | undefined;
  do {
    const actors = await db
      .selectFrom('users')
      .select('id')
      .where('deleted_at', 'is', null)
      .$if(cursor !== undefined, (query) => query.where('id', '>', cursor!))
      .orderBy('id')
      .limit(50)
      .execute();
    for (const actor of actors) {
      const result = await withTenantContext(db, { actorId: actor.id }, async (trx) => ({
        paid: await trx
          .selectFrom('account_billing')
          .select('user_id')
          .where('user_id', '=', actor.id)
          .where('subscription_id', 'is not', null)
          .executeTakeFirst(),
        grant: await trx
          .selectFrom('account_pro_grants')
          .select('enabled')
          .where('user_id', '=', actor.id)
          .where('enabled', '=', true)
          .executeTakeFirst(),
      }));
      if (result.paid) subscriptions++;
      if (result.grant) grants++;
    }
    cursor = actors.length === 50 ? actors.at(-1)!.id : undefined;
  } while (cursor !== undefined);
  await db
    .insertInto('operation_quota_policy')
    .values({
      id: true,
      legacy_subscription_count: subscriptions.toString(),
      legacy_grant_count: grants.toString(),
    })
    .onConflict((c) => c.column('id').doNothing())
    .execute();
}
export async function ensureSpacePlan(trx: Transaction<DatabaseSchema>, spaceId: string) {
  const policy = spacePlanPolicy(trx);
  if (!policy) throw new Error('space_plan_not_configured');
  const existing = await trx
    .selectFrom('space_plans')
    .selectAll()
    .where('financial_space_id', '=', spaceId)
    .executeTakeFirst();
  if (existing) return existing;
  const space = await trx
    .selectFrom('financial_spaces')
    .select('created_at')
    .where('id', '=', spaceId)
    .executeTakeFirstOrThrow();
  const activation = await trx
    .selectFrom('operation_quota_policy')
    .select('activated_at')
    .where('id', '=', true)
    .executeTakeFirst();
  const original = addTrialMonths(space.created_at, policy.trialCalendarMonths);
  const grace =
    activation && space.created_at <= activation.activated_at
      ? addTrialMonths(activation.activated_at, policy.existingSpaceGraceCalendarMonths)
      : original;
  await trx
    .insertInto('space_plans')
    .values({
      financial_space_id: spaceId,
      trial_started_at: space.created_at,
      trial_ends_at: grace > original ? grace : original,
    })
    .onConflict((c) => c.column('financial_space_id').doNothing())
    .execute();
  return trx
    .selectFrom('space_plans')
    .selectAll()
    .where('financial_space_id', '=', spaceId)
    .executeTakeFirstOrThrow();
}
export async function readSpaceEntitlement(trx: Transaction<DatabaseSchema>, spaceId: string) {
  const plan = await ensureSpacePlan(trx, spaceId);
  const billing = await trx
    .selectFrom('space_billing')
    .selectAll()
    .where('financial_space_id', '=', spaceId)
    .executeTakeFirst();
  const clock = await sql<{
    now: Date;
    actor_id: string | null;
  }>`select clock_timestamp() as now, public.valtally_actor_context() as actor_id`.execute(trx);
  const now = clock.rows[0]!.now;
  let legacyComplimentary = false;
  let legacySubscription = false;
  const actor = clock.rows[0]!.actor_id;
  if (actor) {
    const mappings = await trx
      .selectFrom('account_billing_mappings')
      .select('kind')
      .where('user_id', '=', actor)
      .where('completed_at', 'is not', null)
      .execute();
    if (!mappings.some((m) => m.kind === 'complimentary')) {
      const grant = await trx
        .selectFrom('account_pro_grants')
        .select(['enabled', 'expires_at'])
        .where('user_id', '=', actor)
        .executeTakeFirst();
      legacyComplimentary = complimentaryActive(grant?.enabled === true, grant?.expires_at, now);
    }
    if (!mappings.some((m) => m.kind === 'subscription')) {
      const paid = await trx
        .selectFrom('account_billing')
        .select(['status', 'paid_until'])
        .where('user_id', '=', actor)
        .executeTakeFirst();
      legacySubscription = Boolean(paid?.paid_until && paid.paid_until > now);
    }
  }
  const state = effectiveSpacePlan(
    {
      trialEndsAt: plan.trial_ends_at,
      paidUntil: billing?.paid_until ?? null,
      paidFrom: billing?.paid_from ?? null,
      entitlementState: billing?.entitlement_state ?? 'none',
      complimentary: plan.complimentary_pro,
      complimentaryUntil: plan.complimentary_until,
    },
    now,
  );
  return {
    plan,
    billing,
    now,
    state,
    legacy: legacyComplimentary || legacySubscription,
    complimentary: complimentaryActive(plan.complimentary_pro, plan.complimentary_until, now),
    legacyComplimentary,
    legacySubscription,
    admissionState: legacyComplimentary || legacySubscription ? ('unlimited' as const) : state,
  };
}
