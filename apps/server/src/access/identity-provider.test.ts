import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { loadIdentityProvider } from './identity-provider.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function load(accountLinks?: Record<string, string>) {
  const directory = await mkdtemp(join(tmpdir(), 'valtally-provider-links-'));
  directories.push(directory);
  const file = join(directory, 'provider.mjs');
  await writeFile(
    file,
    `export default async () => ({
    apiVersion: 1,
    issuer: 'https://identity.synthetic.invalid/realm',
    publicOrigin: 'https://app.synthetic.invalid',
    accountUrl: 'https://identity.synthetic.invalid/account',
    logoutUrl: 'https://identity.synthetic.invalid/logout',
    begin() {}, complete() {}, verifyLogout() {},
    ${accountLinks ? `accountLinks: ${JSON.stringify(accountLinks)},` : ''}
  });`,
  );
  return loadIdentityProvider(file, new Uint8Array(32), {});
}
const links = {
  profile: 'https://identity.synthetic.invalid/account/profile',
  security: 'https://identity.synthetic.invalid/account/security',
  sessions: 'https://identity.synthetic.invalid/account/sessions',
  connections: 'https://identity.synthetic.invalid/account/connections',
};
it('preserves adapters without account destinations and accepts complete HTTPS destinations', async () => {
  expect((await load())?.accountLinks).toBeUndefined();
  expect((await load(links))?.accountLinks).toEqual(links);
});
it.each([
  'http://identity.synthetic.invalid/security',
  'javascript:alert(1)',
  '/account/security',
  'https://synthetic:fixture@identity.synthetic.invalid/security',
])('refuses an unsafe account destination: %s', async (security) => {
  await expect(load({ ...links, security })).rejects.toThrow();
});
it('refuses an incomplete set of advertised destinations', async () => {
  await expect(load({ profile: links.profile })).rejects.toThrow();
});
