import type { UiLocale } from '../locales.js';
// tenancy-family: foundation
import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import type {
  BillingOffer,
  BillingOfferKey,
  BillingProvider,
  DeferredBillingProvider,
  SpaceBillingBinding,
  SpaceBillingProvider,
  SpaceBillingSnapshot,
} from '../../billing-provider.js';
import type { DatabaseSchema } from '../database.js';
import { withTenantContext } from '../tenancy.js';
import { acquireLedgerWriteLock } from '../ledger/journal.js';
import { readOperationUsage } from '../ledger/operation-quota.js';
import {
  readSpaceEntitlement,
  ensureSpacePlan,
  spacePlanPolicy,
  complimentaryActive,
} from './space-plan.js';
import { billingMetadata } from './billing-compatibility.js';

type Trx = Transaction<DatabaseSchema>;
type Row = Selectable<DatabaseSchema['space_billing']>;
export class SpaceBillingFailure extends Error {
  constructor(
    readonly code: 'not_found' | 'insufficient_scope' | 'billing_conflict' | 'billing_unavailable',
  ) {
    super(code);
  }
}
export function billingPermissions(owner: boolean, payer: boolean, hasSubscription: boolean) {
  return {
    can_checkout: owner && !hasSubscription,
    can_cancel: hasSubscription && (owner || payer),
    can_change_interval: hasSubscription && owner && payer,
    can_open_portal: payer,
  };
}
function binding(row: Row): SpaceBillingBinding {
  if (!row.customer_id) throw new SpaceBillingFailure('billing_conflict');
  return {
    actorId: row.payer_id,
    spaceId: row.financial_space_id,
    customerId: row.customer_id,
    subscriptionId: row.subscription_id,
  };
}
function retryable(start: Date | null) {
  if (!start || Date.now() - start.getTime() > 23 * 3600_000)
    throw new SpaceBillingFailure('billing_conflict');
}
export function createSpaceBillingService(
  db: Kysely<DatabaseSchema>,
  provider?: BillingProvider | DeferredBillingProvider,
) {
  async function resolved(selected?: BillingProvider) {
    if (!provider) throw new SpaceBillingFailure('billing_unavailable');
    const full = selected ?? ('resolve' in provider ? await provider.resolve() : provider);
    const capability = full.spaceSubscriptions;
    if (
      !capability ||
      capability.apiVersion !== 1 ||
      !Array.isArray(capability.offers) ||
      capability.offers.length !== 2 ||
      new Set(capability.offers.map((o: BillingOffer) => o.key)).size !== 2 ||
      capability.offers.some(
        (o: BillingOffer) =>
          !['monthly', 'yearly'].includes(o.key) ||
          o.interval !== (o.key === 'monthly' ? 'month' : 'year') ||
          !o.id ||
          !/^[0-9]+\.[0-9]{2}$/.test(o.amount) ||
          !/^[A-Z]{3}$/.test(o.currency),
      )
    )
      throw new SpaceBillingFailure('billing_unavailable');
    return { full, capability, mode: billingMetadata(full).mode };
  }
  async function membership(trx: Trx, actor: string, space: string) {
    return trx
      .selectFrom('financial_space_members')
      .select('role')
      .where('financial_space_id', '=', space)
      .where('user_id', '=', actor)
      .executeTakeFirst();
  }
  async function state(trx: Trx, space: string) {
    return trx
      .selectFrom('space_billing')
      .selectAll()
      .where('financial_space_id', '=', space)
      .forUpdate()
      .executeTakeFirst();
  }
  async function locked<T>(
    actor: string,
    space: string,
    run: (trx: Trx, row: Row | undefined, owner: boolean) => Promise<T>,
    payerOnly = false,
  ): Promise<T> {
    if (!spacePlanPolicy(db)) throw new SpaceBillingFailure('not_found');
    return withTenantContext(db, { actorId: actor, financialSpaceId: space }, async (trx) => {
      const live = await sql<{
        live: boolean;
      }>`select public.valtally_lock_live_actor(${actor}::uuid,false) as live`.execute(trx);
      if (!live.rows[0]?.live) throw new SpaceBillingFailure('not_found');
      const root = await trx
        .selectFrom('financial_spaces')
        .select('id')
        .where('id', '=', space)
        .forShare()
        .executeTakeFirst();
      if (!root) throw new SpaceBillingFailure('not_found');
      await acquireLedgerWriteLock(trx, space);
      const member = await membership(trx, actor, space);
      const row = await state(trx, space);
      if (payerOnly ? row?.payer_id !== actor : !member) throw new SpaceBillingFailure('not_found');
      return run(trx, row, member?.role === 'owner');
    });
  }
  async function audit(
    trx: Trx,
    space: string,
    actor: string,
    action: string,
    id = `local:${randomUUID()}`,
  ) {
    await trx
      .insertInto('space_billing_events')
      .values({ financial_space_id: space, event_id: id, actor_id: actor, action })
      .onConflict((c) => c.columns(['financial_space_id', 'event_id']).doNothing())
      .execute();
  }
  async function observe(trx: Trx, row: Row, capability: SpaceBillingProvider, eventId?: string) {
    if (!row.customer_id) return;
    if (
      eventId &&
      (await trx
        .selectFrom('space_billing_events')
        .select('event_id')
        .where('financial_space_id', '=', row.financial_space_id)
        .where('event_id', '=', eventId)
        .executeTakeFirst())
    )
      return;
    if (!row.subscription_id && row.checkout_id) {
      const checkout = await capability.checkoutState(row.checkout_id, binding(row));
      if (checkout.status === 'complete') {
        if (!checkout.subscriptionId) throw new SpaceBillingFailure('billing_conflict');
        await trx
          .updateTable('space_billing')
          .set({ subscription_id: checkout.subscriptionId })
          .where('financial_space_id', '=', row.financial_space_id)
          .execute();
        row = { ...row, subscription_id: checkout.subscriptionId };
      }
    }
    if (row.checkout_id) {
      const completed = await capability.checkoutState(row.checkout_id, binding(row));
      if (completed.status !== 'open') {
        await trx
          .updateTable('space_billing')
          .set({ checkout_attempt: null, checkout_started_at: null, checkout_id: null })
          .where('financial_space_id', '=', row.financial_space_id)
          .execute();
      }
    }
    const snapshot: SpaceBillingSnapshot = await capability.read(binding(row));
    if (row.subscription_id && snapshot.subscriptionId !== row.subscription_id)
      throw new SpaceBillingFailure('billing_conflict');
    const from = snapshot.paidFrom === null ? null : new Date(snapshot.paidFrom);
    const until = snapshot.paidUntil === null ? null : new Date(snapshot.paidUntil);
    if (
      (from && !Number.isFinite(from.getTime())) ||
      (until && (!from || !Number.isFinite(until.getTime()) || until <= from)) ||
      (snapshot.entitlementState === 'confirmed' && (!until || !snapshot.subscriptionId))
    )
      throw new SpaceBillingFailure('billing_unavailable');
    await trx
      .updateTable('space_billing')
      .set({
        subscription_id: snapshot.subscriptionId,
        status: snapshot.status,
        paid_from: from,
        paid_until: until,
        entitlement_state: snapshot.entitlementState,
        current_interval: snapshot.currentInterval,
        next_interval: snapshot.nextInterval,
        cancel_at_period_end: snapshot.cancelAtPeriodEnd,
        updated_at: new Date(),
      })
      .where('financial_space_id', '=', row.financial_space_id)
      .execute();
    await audit(trx, row.financial_space_id, row.payer_id, 'subscription.observed', eventId);
  }
  async function archived(actor: string, space: string) {
    return withTenantContext(db, { actorId: actor }, async (trx) => {
      const current = await trx
        .selectFrom('space_billing')
        .select('financial_space_id')
        .where('payer_id', '=', actor)
        .where('financial_space_id', '=', space)
        .executeTakeFirst();
      if (current) return undefined;
      return trx
        .selectFrom('payer_billing_history')
        .selectAll()
        .where('user_id', '=', actor)
        .where('space_reference', '=', space)
        .executeTakeFirst();
    });
  }
  const service = {
    async read(actor: string, space: string, payerOnly = false) {
      if (!spacePlanPolicy(db)) throw new SpaceBillingFailure('not_found');
      const configured = await resolved().catch(() => undefined);
      if (payerOnly) {
        const old = await archived(actor, space);
        if (old)
          return {
            financial_space_id: space,
            status: old.status,
            paid_until: old.paid_until?.toISOString() ?? null,
            // An archived billing record no longer grants access to a space.
            entitlement_state: 'none' as const,
            cancel_at_period_end: old.cancel_at_period_end,
            current_interval: old.current_interval,
            next_interval: old.next_interval,
            mode: old.mode,
            can_cancel: false,
            can_open_portal: Boolean(old.customer_id && configured?.mode === old.mode),
          };
      }
      return locked(
        actor,
        space,
        async (trx, row, owner) => {
          const active = Boolean(
            row?.subscription_id &&
            (!['none', 'canceled'].includes(row.status) ||
              (row.paid_until && row.paid_until > new Date())),
          );
          const permissions = billingPermissions(owner, row?.payer_id === actor, active);
          if (payerOnly)
            return {
              financial_space_id: space,
              status: row!.status,
              paid_until: row!.paid_until?.toISOString() ?? null,
              entitlement_state: row!.entitlement_state,
              cancel_at_period_end: row!.cancel_at_period_end,
              current_interval: row!.current_interval,
              next_interval: row!.next_interval,
              mode: row!.mode,
              can_cancel: Boolean(configured && active),
              can_open_portal: Boolean(configured && row!.customer_id),
            };
          const entitlement = await readSpaceEntitlement(trx, space);
          return {
            financial_space_id: space,
            configured: Boolean(configured),
            checkout_available: Boolean(
              configured &&
              configured.capability.checkoutAvailable !== false &&
              permissions.can_checkout,
            ),
            mode: configured?.mode ?? row?.mode ?? null,
            plan: entitlement.state === 'pro' ? ('pro' as const) : ('free' as const),
            state: entitlement.state,
            usage: (await readOperationUsage(trx, space)).toString(),
            operation_limit: spacePlanPolicy(trx)!.operationLimit,
            trial_started_at: entitlement.plan.trial_started_at.toISOString(),
            trial_ends_at: entitlement.plan.trial_ends_at.toISOString(),
            paid_until: row?.paid_until?.toISOString() ?? null,
            entitlement_state: row?.entitlement_state ?? 'none',
            status: row?.status ?? 'none',
            cancel_at_period_end: row?.cancel_at_period_end ?? false,
            current_interval: row?.current_interval ?? null,
            next_interval: row?.next_interval ?? null,
            offers:
              configured?.capability.offers.map(({ key, amount, currency, interval }) => ({
                key,
                amount,
                currency,
                interval,
              })) ?? [],
            permissions: {
              ...Object.fromEntries(
                Object.entries({
                  ...permissions,
                  can_refresh: true,
                }).map(([key, value]) => [key, Boolean(configured && value)]),
              ),
              can_map_legacy:
                owner &&
                (entitlement.legacyComplimentary ||
                  Boolean(configured && entitlement.legacySubscription)),
            },
            complimentary_pro: entitlement.complimentary,
            complimentary_until: entitlement.plan.complimentary_until?.toISOString() ?? null,
          };
        },
        payerOnly,
      );
    },
    async listForPayer(actor: string) {
      if (!spacePlanPolicy(db)) throw new SpaceBillingFailure('not_found');
      const rows = await withTenantContext(db, { actorId: actor }, (trx) =>
        trx
          .selectFrom('space_billing')
          .select('financial_space_id')
          .where('payer_id', '=', actor)
          .orderBy('financial_space_id')
          .limit(200)
          .execute(),
      );
      const history = await withTenantContext(db, { actorId: actor }, (trx) =>
        trx
          .selectFrom('payer_billing_history')
          .select('space_reference')
          .where('user_id', '=', actor)
          .orderBy('space_reference')
          .limit(200)
          .execute(),
      );
      const subscriptions = [];
      for (const row of [
        ...rows,
        ...history
          .filter((old) => !rows.some((row) => row.financial_space_id === old.space_reference))
          .map((old) => ({ financial_space_id: old.space_reference })),
      ])
        subscriptions.push(await service.read(actor, row.financial_space_id, true));
      return { subscriptions };
    },
    async refresh(actor: string, space: string, payerOnly = false) {
      if (!spacePlanPolicy(db)) throw new SpaceBillingFailure('not_found');
      if (payerOnly && (await archived(actor, space))) return service.read(actor, space, true);
      const { capability, mode } = await resolved();
      await locked(
        actor,
        space,
        async (trx, row) => {
          if (row) {
            if (row.mode !== mode) throw new SpaceBillingFailure('billing_conflict');
            await observe(trx, row, capability);
          }
        },
        payerOnly,
      );
      return service.read(actor, space, payerOnly);
    },
    async checkout(actor: string, space: string, offerKey: BillingOfferKey, locale?: UiLocale) {
      const { full, capability, mode } = await resolved();
      if (capability.checkoutAvailable === false)
        throw new SpaceBillingFailure('billing_unavailable');
      const offer = capability.offers.find((o) => o.key === offerKey);
      if (!offer) throw new SpaceBillingFailure('billing_conflict');
      await locked(actor, space, async (trx, row, owner) => {
        if (!owner) throw new SpaceBillingFailure('insufficient_scope');
        if (!row) {
          await ensureSpacePlan(trx, space);
          await trx
            .insertInto('space_billing')
            .values({ financial_space_id: space, payer_id: actor, mode })
            .execute();
        } else if (row.payer_id !== actor) {
          // A new payer can explicitly consent only after old access and renewal end.
          if (
            !['none', 'canceled'].includes(row.status) ||
            (row.paid_until && row.paid_until > new Date()) ||
            row.checkout_attempt ||
            row.action_attempt
          )
            throw new SpaceBillingFailure('billing_conflict');
          const previous = await trx
            .selectFrom('payer_billing_history')
            .select(['customer_id', 'mode'])
            .where('user_id', '=', actor)
            .where('space_reference', '=', space)
            .executeTakeFirst();
          if (previous && previous.mode !== mode) throw new SpaceBillingFailure('billing_conflict');
          await sql`select public.valtally_archive_space_billing(${space}::uuid)`.execute(trx);
          await trx
            .updateTable('space_billing')
            .set({
              payer_id: actor,
              customer_id: previous?.customer_id ?? null,
              customer_attempt: randomUUID(),
              subscription_id: null,
              created_at: new Date(),
              mode,
            })
            .where('financial_space_id', '=', space)
            .execute();
        }
      });
      await locked(actor, space, async (trx, row, owner) => {
        if (!row || !owner || row.payer_id !== actor || row.mode !== mode)
          throw new SpaceBillingFailure('billing_conflict');
        if (!row.customer_id) {
          retryable(row.created_at);
          const customer = await full.createCustomer(actor, row.customer_attempt);
          await trx
            .updateTable('space_billing')
            .set({ customer_id: customer })
            .where('financial_space_id', '=', space)
            .execute();
          await audit(trx, space, actor, 'customer.created');
        }
      });
      await locked(actor, space, async (trx, row, owner) => {
        if (!row || !owner || row.payer_id !== actor)
          throw new SpaceBillingFailure('billing_conflict');
        if (row.action_attempt) throw new SpaceBillingFailure('billing_conflict');
        if (row.checkout_attempt) {
          if (!row.checkout_id) {
            retryable(row.checkout_started_at);
            if (row.offer_key !== offerKey) throw new SpaceBillingFailure('billing_conflict');
            return;
          }
          const previous = await capability.checkoutState(row.checkout_id, binding(row));
          if (previous.status === 'open') {
            if (row.offer_key !== offerKey) throw new SpaceBillingFailure('billing_conflict');
            return;
          }
        }
        await observe(trx, row, capability);
        const current = (await state(trx, space))!;
        if (
          !['none', 'canceled'].includes(current.status) ||
          (current.paid_until && current.paid_until > new Date())
        )
          throw new SpaceBillingFailure('billing_conflict');
        await trx
          .updateTable('space_billing')
          .set({
            subscription_id: null,
            checkout_attempt: randomUUID(),
            checkout_started_at: new Date(),
            checkout_id: null,
            checkout_locale: locale ?? null,
            offer_key: offerKey,
            offer_price_id: offer.id,
            offer_amount: offer.amount,
            offer_currency: offer.currency,
            offer_interval: offer.interval,
          })
          .where('financial_space_id', '=', space)
          .execute();
      });
      return locked(actor, space, async (trx, row, owner) => {
        if (
          !row ||
          !owner ||
          row.payer_id !== actor ||
          row.offer_key !== offerKey ||
          row.offer_price_id !== offer.id ||
          row.offer_amount !== offer.amount ||
          row.offer_currency !== offer.currency ||
          row.mode !== mode
        )
          throw new SpaceBillingFailure('billing_conflict');
        if (row.checkout_id) {
          const prior = await capability.checkoutState(row.checkout_id, binding(row));
          if (prior.status !== 'open' || !prior.url)
            throw new SpaceBillingFailure('billing_conflict');
          return { url: prior.url };
        }
        retryable(row.checkout_started_at);
        const session = await (row.checkout_locale
          ? capability.checkout(binding(row), offerKey, row.checkout_attempt!, row.checkout_locale)
          : capability.checkout(binding(row), offerKey, row.checkout_attempt!));
        await trx
          .updateTable('space_billing')
          .set({ checkout_id: session.id })
          .where('financial_space_id', '=', space)
          .execute();
        await audit(trx, space, actor, 'checkout.created');
        return { url: session.url };
      });
    },
    async action(
      actor: string,
      space: string,
      kind: 'cancel' | 'interval',
      offerKey: BillingOfferKey | null = null,
      payerOnly = false,
    ) {
      const { capability, mode } = await resolved();
      const actionKind = kind === 'cancel' ? 'cancel' : `interval:${offerKey ?? 'none'}`;
      await locked(
        actor,
        space,
        async (trx, row, owner) => {
          if (!row?.subscription_id || row.mode !== mode)
            throw new SpaceBillingFailure('billing_conflict');
          if (
            kind === 'cancel' ? !owner && row.payer_id !== actor : !owner || row.payer_id !== actor
          )
            throw new SpaceBillingFailure('insufficient_scope');
          if (row.action_attempt) {
            if (row.action_kind !== actionKind) throw new SpaceBillingFailure('billing_conflict');
            retryable(row.action_started_at);
            return;
          }
          await trx
            .updateTable('space_billing')
            .set({
              action_attempt: randomUUID(),
              action_kind: actionKind,
              action_started_at: new Date(),
            })
            .where('financial_space_id', '=', space)
            .execute();
        },
        payerOnly,
      );
      await locked(
        actor,
        space,
        async (trx, row, owner) => {
          if (
            !row?.action_attempt ||
            row.action_kind !== actionKind ||
            (kind === 'cancel'
              ? !owner && row.payer_id !== actor
              : !owner || row.payer_id !== actor)
          )
            throw new SpaceBillingFailure('insufficient_scope');
          if (kind === 'cancel') await capability.cancel(binding(row), row.action_attempt);
          else await capability.changeInterval(binding(row), offerKey, row.action_attempt);
          await observe(trx, row, capability);
          await trx
            .updateTable('space_billing')
            .set({ action_attempt: null, action_kind: null, action_started_at: null })
            .where('financial_space_id', '=', space)
            .execute();
          await audit(trx, space, actor, actionKind);
        },
        payerOnly,
      );
      return service.read(actor, space, payerOnly);
    },
    async portal(actor: string, space: string, payerOnly = false, locale?: UiLocale) {
      if (!spacePlanPolicy(db)) throw new SpaceBillingFailure('not_found');
      const { capability, mode } = await resolved();
      const old = payerOnly ? await archived(actor, space) : undefined;
      if (old) {
        if (!old.customer_id || old.mode !== mode)
          throw new SpaceBillingFailure('billing_unavailable');
        return {
          url: await capability.portal(
            {
              actorId: actor,
              spaceId: space,
              customerId: old.customer_id,
              subscriptionId: old.subscription_id,
            },
            locale,
          ),
        };
      }
      return locked(
        actor,
        space,
        async (_trx, row) => {
          if (!row || row.payer_id !== actor || row.mode !== mode)
            throw new SpaceBillingFailure('insufficient_scope');
          return { url: await capability.portal(binding(row), locale) };
        },
        payerOnly,
      );
    },
    async mapLegacy(actor: string, space: string, kind: 'subscription' | 'complimentary') {
      const resolvedProvider = kind === 'subscription' ? await resolved() : undefined;
      await locked(actor, space, async (trx, row, owner) => {
        if (!owner) throw new SpaceBillingFailure('insufficient_scope');
        // The unique actor/kind key arbitrates across different space locks.
        // Reserve it before entitlement effects; a failed mapping rolls it back.
        const reserved = await trx
          .insertInto('account_billing_mappings')
          .values({
            user_id: actor,
            kind,
            target_space_id: space,
            ...(kind === 'complimentary' ? { completed_at: new Date() } : {}),
          })
          .onConflict((c) => c.columns(['user_id', 'kind']).doNothing())
          .returning('target_space_id')
          .executeTakeFirst();
        if (!reserved) {
          // A separate statement sees the winner after the conflicting INSERT waits.
          const prior = await trx
            .selectFrom('account_billing_mappings')
            .select('target_space_id')
            .where('user_id', '=', actor)
            .where('kind', '=', kind)
            .executeTakeFirstOrThrow();
          if (prior.target_space_id !== space) throw new SpaceBillingFailure('billing_conflict');
          return;
        }
        await ensureSpacePlan(trx, space);
        if (kind === 'subscription') {
          const legacy = await trx
            .selectFrom('account_billing')
            .selectAll()
            .where('user_id', '=', actor)
            .forUpdate()
            .executeTakeFirst();
          if (
            !legacy?.customer_id ||
            !legacy.subscription_id ||
            !resolvedProvider?.capability.adoptLegacy ||
            row
          )
            throw new SpaceBillingFailure('billing_conflict');
          await trx
            .insertInto('space_billing')
            .values({
              financial_space_id: space,
              payer_id: actor,
              customer_id: legacy.customer_id,
              subscription_id: legacy.subscription_id,
              mode: resolvedProvider.mode,
              status: legacy.status,
            })
            .execute();
        } else {
          const grant = await trx
            .selectFrom('account_pro_grants')
            .select(['enabled', 'expires_at'])
            .where('user_id', '=', actor)
            .executeTakeFirst();
          if (!grant || !complimentaryActive(grant.enabled, grant.expires_at, new Date()))
            throw new SpaceBillingFailure('billing_conflict');
          await trx
            .updateTable('space_plans')
            .set({
              complimentary_pro: true,
              complimentary_until: grant.expires_at,
              version: sql<number>`version + 1`,
            })
            .where('financial_space_id', '=', space)
            .execute();
          await trx
            .insertInto('space_plan_events')
            .values({
              financial_space_id: space,
              actor_id: actor,
              action: 'legacy.complimentary.mapped',
              enabled: true,
              expires_at: grant.expires_at,
            })
            .execute();
        }
      });
      if (kind === 'subscription')
        await locked(actor, space, async (trx, row, owner) => {
          if (!row || !owner || row.payer_id !== actor)
            throw new SpaceBillingFailure('insufficient_scope');
          const mapping = await trx
            .selectFrom('account_billing_mappings')
            .selectAll()
            .where('user_id', '=', actor)
            .where('kind', '=', kind)
            .executeTakeFirstOrThrow();
          if (mapping.completed_at) return;
          await resolvedProvider!.capability.adoptLegacy!(binding(row), mapping.attempt);
          await observe(trx, row, resolvedProvider!.capability);
          await trx
            .updateTable('account_billing_mappings')
            .set({ completed_at: new Date() })
            .where('user_id', '=', actor)
            .where('kind', '=', kind)
            .execute();
          await audit(trx, space, actor, 'legacy.subscription.mapped');
        });
      return service.read(actor, space);
    },
    async webhook(
      raw: Buffer,
      headers: Readonly<Record<string, string | string[] | undefined>>,
      selected?: BillingProvider,
    ): Promise<boolean> {
      if (!spacePlanPolicy(db) || !provider) return false;
      const revision = selected ?? ('resolve' in provider ? await provider.resolve() : provider);
      // Capability absence is the v1 compatibility path; a malformed declaration is an error.
      if (revision.spaceSubscriptions === undefined) return false;
      const { full, capability, mode } = await resolved(revision);
      const signature = headers[billingMetadata(full).signatureHeader];
      if (typeof signature !== 'string' || !signature) throw new Error('billing_signature_invalid');
      const event = await capability.event(raw, signature);
      if (!event) return false;
      await withTenantContext(
        db,
        { actorId: event.actorId, financialSpaceId: event.spaceId },
        async (trx) => {
          await acquireLedgerWriteLock(trx, event.spaceId);
          const row = await state(trx, event.spaceId);
          if (
            !row ||
            row.payer_id !== event.actorId ||
            row.customer_id !== event.customerId ||
            row.mode !== mode ||
            (row.subscription_id !== null && event.subscriptionId !== row.subscription_id)
          )
            throw new SpaceBillingFailure('billing_conflict');
          // First subscription must be linked by the persisted checkout, never metadata alone.
          if (!row.subscription_id) {
            if (!row.checkout_id) throw new SpaceBillingFailure('billing_conflict');
            const checkout = await capability.checkoutState(row.checkout_id, binding(row));
            if (
              checkout.status !== 'complete' ||
              !checkout.subscriptionId ||
              checkout.subscriptionId !== event.subscriptionId
            )
              throw new SpaceBillingFailure('billing_conflict');
          }
          await observe(trx, row, capability, event.id);
        },
      );
      return true;
    },
  };
  return service;
}
export type SpaceBillingService = ReturnType<typeof createSpaceBillingService>;
