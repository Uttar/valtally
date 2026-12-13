import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { afterEach, expect, it, vi } from 'vitest';
import { IdentityReauthentication, IdentitySettings } from './identity.js';

const state = vi.hoisted((): { identity: unknown } => ({ identity: undefined }));
vi.mock('./session.js', () => ({
  useSession: () => ({ data: { data: { identity_provider: state.identity } } }),
}));
// Node renders do not use the production FormatJS Babel transform.
vi.mock('react-intl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-intl')>();
  return {
    ...actual,
    defineMessages: (messages: Record<string, { defaultMessage: string }>) =>
      Object.fromEntries(
        Object.entries(messages).map(([key, value]) => [
          key,
          { ...value, id: value.defaultMessage },
        ]),
      ),
  };
});
const links = {
  profile: 'https://identity.synthetic.invalid/profile',
  security: 'https://identity.synthetic.invalid/security',
  sessions: 'https://identity.synthetic.invalid/sessions',
  connections: 'https://identity.synthetic.invalid/connections',
};
const identity = {
  managed_account: true,
  account_url: 'https://identity.synthetic.invalid/account',
  account_links: links,
};
afterEach(() => {
  state.identity = undefined;
});
function render(reauthenticate = false) {
  return renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: 'en' },
      reauthenticate
        ? createElement(IdentityReauthentication, { returnTo: '/settings' })
        : createElement(IdentitySettings),
    ),
  );
}
it('opens the advertised account destinations in the current tab', () => {
  state.identity = identity;
  const html = render();
  for (const url of Object.values(links)) expect(html).toContain(`href="${url}"`);
  expect(html).not.toContain('target="_blank"');
});
it('keeps the account link available for providers without separate destinations', () => {
  state.identity = { managed_account: true, account_url: identity.account_url };
  expect(render()).toContain(`href="${identity.account_url}"`);
});
it('does not offer hosted account controls for local accounts', () => {
  state.identity = { ...identity, managed_account: false };
  expect(render()).toBe('');
});
it('takes authenticator setup directly to security while retaining explicit confirmation', () => {
  state.identity = identity;
  const html = render(true);
  expect(html).toContain(`href="${links.security}"`);
  expect(html).toContain('Confirm your identity');
});
