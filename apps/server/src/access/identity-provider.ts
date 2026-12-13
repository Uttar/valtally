import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { IdentityProvider, IdentityProviderFactory } from '../../identity-provider.js';
import type { IntegrationRegistry } from '../../integration-settings.js';

/** Trusted operator-installed code, loaded only from an explicit absolute file. */
export async function loadIdentityProvider(
  path: string | undefined,
  masterKey: Uint8Array,
  env: Readonly<Record<string, string | undefined>>,
  integrations?: IntegrationRegistry,
): Promise<IdentityProvider | undefined> {
  if (path === undefined || path === '') return undefined;
  if (!isAbsolute(path)) throw new Error('invalid_identity_provider_path');
  const resolved = await realpath(path);
  if (!(await stat(resolved)).isFile() || !/\.m?js$/.test(resolved))
    throw new Error('invalid_identity_provider_path');
  const loaded = (await import(pathToFileURL(resolved).href)) as {
    default?: IdentityProviderFactory;
  };
  if (typeof loaded.default !== 'function') throw new Error('invalid_identity_provider');
  const provider = await loaded.default({
    masterKey,
    env,
    ...(integrations ? { integrations } : {}),
  });
  if (
    provider.apiVersion !== 1 ||
    !provider.issuer ||
    typeof provider.begin !== 'function' ||
    typeof provider.complete !== 'function' ||
    typeof provider.verifyLogout !== 'function' ||
    (provider.onUserRegistered !== undefined && typeof provider.onUserRegistered !== 'function') ||
    (provider.deleteAccount !== undefined && typeof provider.deleteAccount !== 'function') ||
    (provider.mcp?.toolProfile !== undefined && provider.mcp.toolProfile !== 'financial')
  )
    throw new Error('invalid_identity_provider');
  const origin = new URL(provider.publicOrigin);
  if (origin.origin !== provider.publicOrigin || origin.protocol !== 'https:')
    throw new Error('invalid_identity_origin');
  for (const address of [
    provider.issuer,
    provider.accountUrl,
    provider.logoutUrl,
    ...(provider.accountLinks
      ? [
          provider.accountLinks.profile,
          provider.accountLinks.security,
          provider.accountLinks.sessions,
          provider.accountLinks.connections,
        ]
      : []),
  ]) {
    const url = new URL(address);
    if (url.protocol !== 'https:' || url.username || url.password)
      throw new Error('invalid_identity_url');
  }
  return provider;
}
