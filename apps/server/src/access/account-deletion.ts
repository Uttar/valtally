// tenancy-family: foundation
import { BillingConflict, type BillingService } from './billing.js';
import { sql, type Kysely } from 'kysely';
import type { IdentityProvider } from '../../identity-provider.js';
import type { DatabaseSchema } from '../database.js';
import { withTenantContext } from '../tenancy.js';
import type { AuthenticatedSession } from './sessions.js';

export type AccountDeletionCode =
  | 'authentication_required'
  | 'recent_authentication_required'
  | 'account_deletion_unavailable'
  | 'account_deletion_transfer_required'
  | 'account_deletion_billing_active'
  | 'not_found'
  | 'validation_failed';
export class AccountDeletionFailure extends Error {
  constructor(readonly code: AccountDeletionCode) {
    super(code);
  }
}

export function createAccountDeletion(
  db: Kysely<DatabaseSchema>,
  provider?: IdentityProvider,
  billing?: BillingService,
) {
  let pendingCursor: string | undefined;
  return {
    async availability(actor: AuthenticatedSession) {
      const identityEnabled =
        !actor.identityIssuer ||
        Boolean(provider?.issuer === actor.identityIssuer && provider.deleteAccount);
      if (!identityEnabled) return { enabled: false };
      return withTenantContext(db, { actorId: actor.userId }, async (trx) => {
        const state = await trx
          .selectFrom('account_billing')
          .select('customer_id')
          .where('user_id', '=', actor.userId)
          .executeTakeFirst();
        const spaceCustomer = await trx
          .selectFrom('space_billing')
          .select('customer_id')
          .where('payer_id', '=', actor.userId)
          .where('customer_id', 'is not', null)
          .limit(1)
          .executeTakeFirst();
        const history = await trx
          .selectFrom('payer_billing_history')
          .select('customer_id')
          .where('user_id', '=', actor.userId)
          .where('customer_id', 'is not', null)
          .limit(1)
          .executeTakeFirst();
        return {
          enabled:
            !(state?.customer_id || spaceCustomer || history) ||
            Boolean(billing?.supportsAccountDeletion),
        };
      });
    },
    async erase(actor: AuthenticatedSession) {
      if (!(await this.availability(actor)).enabled)
        throw new AccountDeletionFailure('account_deletion_unavailable');
      // Resolve a provider snapshot before acquiring the actor/billing transaction.
      const deletionBilling = await billing?.accountDeletion().catch(() => undefined);
      return withTenantContext(db, { actorId: actor.userId }, async (trx) => {
        // Same subject -> actor -> billing order as admission and the lifecycle SQL.
        const identity = await trx
          .selectFrom('users')
          .select(['identity_issuer', 'identity_subject'])
          .where('id', '=', actor.userId)
          .executeTakeFirstOrThrow();
        if (identity.identity_subject)
          await sql`select pg_advisory_xact_lock(hashtextextended(jsonb_build_array(${identity.identity_issuer}::text,'subject',${identity.identity_subject}::text)::text,0))`.execute(
            trx,
          );
        const live = await sql<{
          live: boolean;
        }>`select public.valtally_lock_live_actor(${actor.userId}::uuid,true) as live`.execute(trx);
        if (!live.rows[0]?.live) throw new AccountDeletionFailure('authentication_required');
        const state = await trx
          .selectFrom('account_billing')
          .selectAll()
          .where('user_id', '=', actor.userId)
          .forUpdate()
          .executeTakeFirst();
        if (state) {
          if (!state.customer_id)
            throw new AccountDeletionFailure('account_deletion_billing_active');
          try {
            if (!deletionBilling) throw new AccountDeletionFailure('account_deletion_unavailable');
            await deletionBilling.assertAccountDeletion(
              state.customer_id,
              state.checkout_id,
              state.checkout_attempt,
            );
          } catch (error) {
            throw new AccountDeletionFailure(
              error instanceof BillingConflict &&
                error.message === 'account_deletion_billing_active'
                ? 'account_deletion_billing_active'
                : 'account_deletion_unavailable',
            );
          }
          // A known completed/expired checkout cannot accept a future payment.
          await trx
            .updateTable('account_billing')
            .set({ checkout_attempt: null, checkout_started_at: null, checkout_id: null })
            .where('user_id', '=', actor.userId)
            .execute();
        }
        const result = await sql<{
          outcome: string;
        }>`select public.valtally_delete_account(${actor.userId}::uuid, ${actor.sessionId}::uuid, ${billing?.supportsAccountDeletion ?? false}) as outcome`.execute(
          trx,
        );
        const outcome = result.rows[0]?.outcome;
        if (outcome !== 'deleted' && outcome !== 'pending')
          throw new AccountDeletionFailure(outcome as AccountDeletionCode);
        return { status: outcome } as const;
      });
    },
    async transfer(actor: AuthenticatedSession, financialSpaceId: string, successor: string) {
      return withTenantContext(db, { actorId: actor.userId, financialSpaceId }, async (trx) => {
        const result = await sql<{
          outcome: string;
        }>`select public.valtally_transfer_space_owner(${actor.userId}::uuid, ${actor.sessionId}::uuid, ${financialSpaceId}::uuid, ${successor}::uuid) as outcome`.execute(
          trx,
        );
        if (result.rows[0]?.outcome !== 'transferred')
          throw new AccountDeletionFailure(result.rows[0]?.outcome as AccountDeletionCode);
        return { status: 'transferred' as const };
      });
    },
    async completePending() {
      if (!provider?.deleteAccount && !billing?.supportsAccountDeletion) return;
      // Bounded batch; protocol records carry no financial data. Replica workers
      // serialize per actor and replay the idempotent adapter after uncertain exits.
      const actors = await db
        .selectFrom('users')
        .select('id')
        .where('deleted_at', 'is not', null)
        .$if(pendingCursor !== undefined, (query) => query.where('id', '>', pendingCursor!))
        .orderBy('id')
        .limit(5)
        .execute();
      pendingCursor = actors.length === 5 ? actors.at(-1)!.id : undefined;
      for (const actor of actors) {
        try {
          const deletionBilling = await billing?.accountDeletion().catch(() => undefined);
          await withTenantContext(db, { actorId: actor.id }, async (trx) => {
            const lock = await sql<{
              locked: boolean;
            }>`select pg_try_advisory_xact_lock(hashtextextended(${`account-erasure:${actor.id}`},0)) as locked`.execute(
              trx,
            );
            if (!lock.rows[0]?.locked) return;
            const job = await trx
              .selectFrom('account_deletion_jobs')
              .selectAll()
              .where('user_id', '=', actor.id)
              .where('completed_at', 'is', null)
              .forUpdate()
              .executeTakeFirst();
            if (
              !job ||
              (job.subject && (!provider?.deleteAccount || job.issuer !== provider.issuer)) ||
              ((job.customer_id || job.billing_customers.length) &&
                (!billing?.supportsAccountDeletion || !deletionBilling))
            )
              return;
            if (job.customer_id) await deletionBilling!.deleteCustomer(job.customer_id);
            for (const customer of job.billing_customers)
              await deletionBilling!.deleteCustomer(customer);
            await trx
              .updateTable('payer_billing_history')
              .set({ customer_id: null })
              .where('user_id', '=', actor.id)
              .execute();
            if (job.subject)
              await provider!.deleteAccount!({
                issuer: job.issuer!,
                subject: job.subject,
                signal: AbortSignal.timeout(20_000),
              });
            await trx
              .updateTable('account_deletion_jobs')
              .set({
                issuer: null,
                subject: null,
                customer_id: null,
                billing_customers: [],
                completed_at: sql<Date>`clock_timestamp()`,
              })
              .where('user_id', '=', actor.id)
              .execute();
            await trx
              .insertInto('identity_audit_events')
              .values({ user_id: actor.id, action: 'account.erasure_completed' })
              .execute();
          });
        } catch {
          /* Durable job stays pending; no provider/identity diagnostics are logged. */
        }
      }
    },
  };
}
export function startAccountDeletionWorker(
  service: ReturnType<typeof createAccountDeletion>,
  isCurrent: () => Promise<boolean>,
) {
  let stopped = false;
  let running: Promise<void> | undefined;
  const run = () => {
    if (!stopped && !running)
      running = isCurrent()
        .then((current) => (current ? service.completePending() : undefined))
        .catch(() => undefined)
        .finally(() => {
          running = undefined;
        });
  };
  const timer = setInterval(run, 30_000);
  timer.unref();
  run();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await running;
  };
}
