import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BillingProviderFactory } from '../../billing-provider.js';
import type { IntegrationRegistry } from '../../integration-settings.js';

/** Explicit operator-installed code, using the same trust boundary as identity adapters. */
export async function loadBillingProvider(
  env: Readonly<Record<string, string | undefined>>,
  integrations?: IntegrationRegistry,
) {
  const path = env['VALTALLY_BILLING_PROVIDER_PATH'];
  if (!path) return undefined;
  if (!isAbsolute(path) || !/\.m?js$/u.test(path)) throw new Error('invalid_billing_path');
  const loaded = (await import(pathToFileURL(path).href)) as { default: BillingProviderFactory };
  const provider = await loaded.default(env, integrations);
  if ('resolve' in provider) {
    if (
      provider.apiVersion !== 1 ||
      typeof provider.resolve !== 'function' ||
      !provider.priceId ||
      typeof provider.supportsAccountDeletion !== 'boolean'
    )
      throw new Error('invalid_billing_provider');
    return provider;
  }
  if (
    provider.apiVersion !== 1 ||
    (provider.mode !== undefined && !['test', 'live'].includes(provider.mode)) ||
    (provider.webhookSignatureHeader !== undefined &&
      !/^[a-z][a-z0-9-]{0,63}$/.test(provider.webhookSignatureHeader)) ||
    !provider.price.id ||
    (provider.deleteCustomer !== undefined && typeof provider.deleteCustomer !== 'function') ||
    !['createCustomer', 'checkout', 'checkoutState', 'portal', 'read', 'event'].every(
      (key) => typeof (provider as unknown as Record<string, unknown>)[key] === 'function',
    )
  )
    throw new Error('invalid_billing_provider');
  return provider;
}
