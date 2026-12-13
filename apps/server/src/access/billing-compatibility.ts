import type { BillingProvider } from '../../billing-provider.js';

/** Deprecated v1 defaults for already installed adapters. New adapters declare metadata. */
export function billingMetadata(provider: BillingProvider) {
  const mode = provider.mode ?? 'test';
  const signatureHeader = provider.webhookSignatureHeader ?? 'stripe-signature';
  if (!['test', 'live'].includes(mode) || !/^[a-z][a-z0-9-]{0,63}$/.test(signatureHeader))
    throw new Error('invalid_billing_provider');
  return { mode, signatureHeader };
}
