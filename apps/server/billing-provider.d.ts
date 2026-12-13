/** Optional trusted SaaS adapter. Core Access owns all account records. */
import type { IntegrationRegistry } from './integration-settings.js';
export interface BillingPrice {
  readonly id: string;
  readonly amount: string;
  readonly currency: string;
  readonly interval: 'month' | 'year';
}
export interface BillingSnapshot {
  readonly subscriptionId: string | null;
  readonly status: 'none' | 'active' | 'past_due' | 'canceled' | 'incomplete' | 'unpaid';
  readonly paidUntil: string | null;
  readonly cancelAtPeriodEnd: boolean;
}
export type BillingOfferKey = 'monthly' | 'yearly';
/** Optional application policy installed by an edition. Core supplies no commercial defaults. */
export interface SpacePlanPolicy {
  readonly apiVersion: 1;
  readonly operationLimit: string;
  readonly trialCalendarMonths: number;
  readonly existingSpaceGraceCalendarMonths: number;
}
export interface BillingOffer extends BillingPrice {
  readonly key: BillingOfferKey;
}
/** Persisted identity supplied by Access, never reconstructed from client metadata. */
export interface SpaceBillingBinding {
  readonly actorId: string;
  readonly spaceId: string;
  readonly customerId: string;
  readonly subscriptionId: string | null;
}
export interface SpaceBillingSnapshot extends BillingSnapshot {
  readonly priceId: string | null;
  readonly currentInterval: 'month' | 'year' | null;
  readonly nextInterval: 'month' | 'year' | null;
  readonly paidFrom: string | null;
  /** Applies to the finite confirmed paid period; independent grants survive. */
  readonly entitlementState: 'confirmed' | 'suspended' | 'revoked' | 'none';
}
/** Additive capability. All provider reads verify customer, payer, space and subscription. */
export interface SpaceBillingProvider {
  /** Disable new checkout while retaining existing subscription management. */
  readonly checkoutAvailable?: boolean;
  readonly apiVersion: 1;
  readonly offers: readonly BillingOffer[];
  /** Explicit owner/payer migration only. Verify the legacy binding before assigning a space. */
  readonly adoptLegacy?: (binding: SpaceBillingBinding, attempt: string) => Promise<void>;
  checkout(
    binding: SpaceBillingBinding,
    offerKey: BillingOfferKey,
    attempt: string,
    locale?: 'en' | 'ru' | 'fr',
  ): Promise<{ id: string; url: string }>;
  checkoutState(
    sessionId: string,
    binding: SpaceBillingBinding,
  ): Promise<{
    status: 'open' | 'complete' | 'expired';
    url: string | null;
    subscriptionId?: string | null;
  }>;
  /** Reconcile authoritative paid invoices/refunds/disputes, not the latest event payload. */
  read(binding: SpaceBillingBinding): Promise<SpaceBillingSnapshot>;
  cancel(binding: SpaceBillingBinding, attempt: string): Promise<void>;
  /** null cancels a pending change; changes take effect only at the next renewal. */
  changeInterval(
    binding: SpaceBillingBinding,
    offerKey: BillingOfferKey | null,
    attempt: string,
  ): Promise<void>;
  /** Payment methods/invoices only; subscription updates must use the bound methods. */
  portal(binding: SpaceBillingBinding, locale?: 'en' | 'ru' | 'fr'): Promise<string>;
  event(
    raw: Buffer,
    signature: string,
  ): Promise<
    | {
        id: string;
        actorId: string;
        spaceId: string;
        customerId: string;
        subscriptionId: string | null;
      }
    | undefined
  >;
}
export interface BillingProvider {
  readonly apiVersion: 1;
  /** Optional v1 metadata; older adapters retain their original sandbox transport. */
  readonly mode?: 'test' | 'live';
  readonly webhookSignatureHeader?: string;
  readonly spaceSubscriptions?: SpaceBillingProvider;
  /** Idempotently remove a closed customer's profile; already absent is success.
   * Provider-retained statutory invoices are outside application erasure. */
  readonly deleteCustomer?: (customerId: string) => Promise<void>;
  readonly price: BillingPrice;
  createCustomer(actorId: string, attempt: string): Promise<string>;
  checkout(
    customerId: string,
    attempt: string,
    locale?: 'en' | 'ru' | 'fr',
  ): Promise<{ id: string; url: string }>;
  checkoutState(
    sessionId: string,
    customerId: string,
  ): Promise<{ status: 'open' | 'complete' | 'expired'; url: string | null }>;
  portal(customerId: string, locale?: 'en' | 'ru' | 'fr'): Promise<string>;
  read(customerId: string): Promise<BillingSnapshot>;
  event(
    raw: Buffer,
    signature: string,
  ): Promise<{ id: string; actorId: string; customerId: string } | undefined>;
}
export type BillingProviderFactory = (
  env: Readonly<Record<string, string | undefined>>,
  integrations?: IntegrationRegistry,
) => Promise<BillingProvider | DeferredBillingProvider>;

/** Additive API v1 capability: select a credential revision once per operation. */
export interface DeferredBillingProvider {
  readonly apiVersion: 1;
  readonly priceId: string;
  readonly supportsAccountDeletion: boolean;
  readonly supportsSpaceSubscriptions?: boolean;
  resolve(): Promise<BillingProvider>;
}
