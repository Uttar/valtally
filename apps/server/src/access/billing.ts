import { createSpaceBillingService } from './space-billing.js';
import { spacePlanPolicy } from './space-plan.js';
// tenancy-family: foundation
import { billingMetadata } from './billing-compatibility.js';
import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import type {
  BillingProvider,
  BillingSnapshot,
  DeferredBillingProvider,
} from '../../billing-provider.js';
import type { DatabaseSchema } from '../database.js';
import { withTenantContext } from '../tenancy.js';
import type { UiLocale } from '../locales.js';

type Row = Selectable<DatabaseSchema['account_billing']>;
type Context = Transaction<DatabaseSchema>;
export class BillingConflict extends Error {}
export function billingPlan(status: string, paidUntil: Date | null, now = Date.now()) {
  return status === 'active' && paidUntil !== null && paidUntil.getTime() > now
    ? ('pro' as const)
    : ('free' as const);
}

export function createBillingService(
  db: Kysely<DatabaseSchema>,
  provider: BillingProvider | DeferredBillingProvider,
) {
  const spaces = createSpaceBillingService(db, provider);
  const resolveProvider = async () => ('resolve' in provider ? provider.resolve() : provider);
  const concrete = async () => createResolvedBillingService(db, await resolveProvider());
  return {
    spaces,
    priceId: 'resolve' in provider ? provider.priceId : provider.price.id,
    supportsAccountDeletion:
      'resolve' in provider ? provider.supportsAccountDeletion : Boolean(provider.deleteCustomer),
    read: async (actor: string) => (await concrete()).read(actor),
    refresh: async (actor: string) => (await concrete()).refresh(actor),
    isPro: async (actor: string) => (await concrete()).isPro(actor),
    checkout: async (actor: string, locale?: UiLocale) => {
      if (spacePlanPolicy(db)) throw new BillingConflict('legacy_checkout_closed');
      return (await concrete()).checkout(actor, locale);
    },
    portal: async (actor: string, locale?: UiLocale) => (await concrete()).portal(actor, locale),
    webhook: async (
      raw: Buffer,
      headers: Readonly<Record<string, string | string[] | undefined>> | string,
    ) => {
      const selected = await resolveProvider();
      if (typeof headers !== 'string' && (await spaces.webhook(raw, headers, selected))) return;
      return createResolvedBillingService(db, selected).webhook(raw, headers);
    },
    async accountDeletion() {
      const resolved = await concrete();
      return {
        assertAccountDeletion: resolved.assertAccountDeletion.bind(resolved),
        deleteCustomer: resolved.deleteCustomer.bind(resolved),
      };
    },
  };
}
function createResolvedBillingService(db: Kysely<DatabaseSchema>, provider: BillingProvider) {
  async function row(trx: Context, actorId: string) {
    const found = await trx
      .selectFrom('account_billing')
      .selectAll()
      .where('user_id', '=', actorId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    return found;
  }
  function locked<T>(actorId: string, run: (trx: Context, state: Row) => Promise<T>) {
    return withTenantContext(db, { actorId }, async (trx) => {
      const actor = await sql<{
        live: boolean;
      }>`select public.valtally_lock_live_actor(${actorId}::uuid,false) as live`.execute(trx);
      if (!actor.rows[0]?.live) throw new BillingConflict('account_closed');
      return run(trx, await row(trx, actorId));
    });
  }
  function audit(
    trx: Context,
    actorId: string,
    eventId: string,
    eventType: 'customer.created' | 'checkout.created' | 'subscription.observed',
    status: string,
    paidUntil: Date | null,
  ) {
    return trx
      .insertInto('account_billing_events')
      .values({
        user_id: actorId,
        event_id: eventId,
        event_type: eventType,
        status,
        paid_until: paidUntil,
      })
      .execute();
  }
  async function observe(trx: Context, state: Row, eventId: string) {
    if (!state.customer_id) return;
    const duplicate = await trx
      .selectFrom('account_billing_events')
      .select('event_id')
      .where('user_id', '=', state.user_id)
      .where('event_id', '=', eventId)
      .executeTakeFirst();
    if (duplicate) return;
    // Lock is held through the authoritative read: concurrent or old deliveries cannot
    // commit a snapshot read before a newer observation.
    const current: BillingSnapshot = await provider.read(state.customer_id);
    const until = current.paidUntil === null ? null : new Date(current.paidUntil);
    if (until !== null && (!Number.isFinite(until.getTime()) || current.status !== 'active'))
      throw new Error('invalid_billing_snapshot');
    await trx
      .updateTable('account_billing')
      .set({
        subscription_id: current.subscriptionId,
        status: current.status,
        paid_until: until,
        cancel_at_period_end: current.cancelAtPeriodEnd,
        updated_at: new Date(),
      })
      .where('user_id', '=', state.user_id)
      .execute();
    await audit(trx, state.user_id, eventId, 'subscription.observed', current.status, until);
  }
  async function customer(actorId: string) {
    // Persist the intent BEFORE the external mutation. A rollback or timeout retains
    // the same provider idempotency key; never silently retry an unknown old outcome.
    await withTenantContext(db, { actorId }, (trx) =>
      trx
        .insertInto('account_billing')
        .values({ user_id: actorId, price_id: provider.price.id })
        .onConflict((c) => c.column('user_id').doNothing())
        .execute(),
    );
    return locked(actorId, async (trx, state) => {
      if (state.customer_id) return state.customer_id;
      if (Date.now() - state.created_at.getTime() > 23 * 3600_000)
        throw new BillingConflict('billing_reconciliation_required');
      const id = await provider.createCustomer(actorId, state.customer_attempt);
      await trx
        .updateTable('account_billing')
        .set({ customer_id: id })
        .where('user_id', '=', actorId)
        .execute();
      await audit(trx, actorId, `local:${randomUUID()}`, 'customer.created', 'none', null);
      return id;
    });
  }
  return {
    supportsAccountDeletion: Boolean(provider.deleteCustomer),
    async assertAccountDeletion(
      customerId: string,
      checkoutId: string | null,
      checkoutAttempt: string | null,
    ) {
      if (!provider.deleteCustomer) throw new BillingConflict('account_deletion_unavailable');
      if (checkoutAttempt && !checkoutId)
        throw new BillingConflict('account_deletion_billing_active');
      if (checkoutId && (await provider.checkoutState(checkoutId, customerId)).status === 'open')
        throw new BillingConflict('account_deletion_billing_active');
      if (!['none', 'canceled'].includes((await provider.read(customerId)).status))
        throw new BillingConflict('account_deletion_billing_active');
    },
    async deleteCustomer(customerId: string) {
      if (!provider.deleteCustomer) throw new BillingConflict('account_deletion_unavailable');
      await provider.deleteCustomer(customerId);
    },
    price: provider.price,
    async read(actorId: string) {
      const state = await withTenantContext(db, { actorId }, (trx) =>
        trx
          .selectFrom('account_billing')
          .selectAll()
          .where('user_id', '=', actorId)
          .executeTakeFirst(),
      );
      const valid = state;
      return {
        configured: true as const,
        mode: billingMetadata(provider).mode,
        price: provider.price,
        plan: billingPlan(valid?.status ?? 'none', valid?.paid_until ?? null),
        status: valid?.status ?? 'none',
        paid_until: valid?.paid_until?.toISOString() ?? null,
        cancel_at_period_end: valid?.cancel_at_period_end ?? false,
        can_manage: Boolean(valid?.customer_id),
      };
    },
    async isPro(actorId: string) {
      return (await this.read(actorId)).plan === 'pro';
    },
    async checkout(actorId: string, locale?: UiLocale) {
      await customer(actorId);
      await locked(actorId, async (trx, state) => {
        if (state.checkout_id) {
          const previous = await provider.checkoutState(state.checkout_id, state.customer_id!);
          if (previous.status === 'open') return;
        } else if (state.checkout_attempt) {
          if (Date.now() - state.checkout_started_at!.getTime() > 23 * 3600_000)
            throw new BillingConflict('billing_reconciliation_required');
          return;
        }
        const current = await provider.read(state.customer_id!);
        if (!['none', 'canceled'].includes(current.status))
          throw new BillingConflict('billing_subscription_exists');
        await trx
          .updateTable('account_billing')
          .set({
            checkout_attempt: randomUUID(),
            checkout_started_at: new Date(),
            checkout_id: null,
            checkout_locale: locale ?? null,
          })
          .where('user_id', '=', actorId)
          .execute();
      });
      return locked(actorId, async (trx, state) => {
        if (state.checkout_id) {
          const previous = await provider.checkoutState(state.checkout_id, state.customer_id!);
          if (previous.status !== 'open' || !previous.url)
            throw new BillingConflict('billing_refresh_required');
          return previous.url;
        }
        // The first attempt owns locale; a changed UI preference must not alter a replay.
        const session =
          state.checkout_locale == null
            ? await provider.checkout(state.customer_id!, state.checkout_attempt!)
            : await provider.checkout(
                state.customer_id!,
                state.checkout_attempt!,
                state.checkout_locale,
              );
        await trx
          .updateTable('account_billing')
          .set({ checkout_id: session.id })
          .where('user_id', '=', actorId)
          .execute();
        await audit(
          trx,
          actorId,
          `local:${randomUUID()}`,
          'checkout.created',
          state.status,
          state.paid_until,
        );
        return session.url;
      });
    },
    async refresh(actorId: string) {
      const existing = await withTenantContext(db, { actorId }, (trx) =>
        trx
          .selectFrom('account_billing')
          .select('user_id')
          .where('user_id', '=', actorId)
          .executeTakeFirst(),
      );
      if (existing)
        await locked(actorId, (trx, state) => observe(trx, state, `local:${randomUUID()}`));
      return this.read(actorId);
    },
    async portal(actorId: string, locale?: UiLocale) {
      return locked(actorId, async (_trx, state) => {
        if (!state.customer_id) throw new BillingConflict('billing_customer_missing');
        return locale === undefined
          ? provider.portal(state.customer_id)
          : provider.portal(state.customer_id, locale);
      });
    },
    async webhook(
      raw: Buffer,
      headers: Readonly<Record<string, string | string[] | undefined>> | string,
    ) {
      // Select metadata and verify with this same resolved credential revision.
      const signature =
        typeof headers === 'string' ? headers : headers[billingMetadata(provider).signatureHeader];
      if (typeof signature !== 'string' || !signature) throw new Error('billing_signature_invalid');
      const event = await provider.event(raw, signature);
      if (!event) return;
      await locked(event.actorId, async (trx, state) => {
        if (state.customer_id !== event.customerId) throw new Error('billing_customer_mismatch');
        await observe(trx, state, event.id);
      });
    },
  };
}
export type BillingService = Omit<ReturnType<typeof createBillingService>, 'spaces'> & {
  readonly spaces?: ReturnType<typeof createSpaceBillingService>;
};
