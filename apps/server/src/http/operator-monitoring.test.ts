import { expect, it, vi } from 'vitest';
import { buildServer, type ServerOptions } from './server.js';
import { createLogger } from '../logging.js';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from './cookies.js';

function unavailable<T extends object>(): T {
  return new Proxy({} as T, {
    get() {
      throw new Error('Unexpected domain access');
    },
  });
}
it('rejects anonymous, PAT, local-owner and cross-origin directory requests without reading users', async () => {
  const logs: string[] = [];
  const provider = {
    apiVersion: 1 as const,
    issuer: 'https://identity.synthetic.invalid/realms/valtally',
    publicOrigin: 'https://app.synthetic.invalid',
    accountUrl: 'https://identity.synthetic.invalid/account',
    logoutUrl: 'https://identity.synthetic.invalid/logout',
    begin: vi.fn(),
    complete: vi.fn(),
    verifyLogout: vi.fn(),
    operatorDirectory: { authorize: vi.fn(), users: vi.fn() },
  };
  const server = buildServer({
    identityProvider: provider,
    db: unavailable<ServerOptions['db']>(),
    access: {
      authenticate: vi.fn(async () =>
        Promise.resolve({
          sessionId: 'synthetic',
          userId: 'synthetic',
          csrfTokenHash: 'synthetic',
        }),
      ),
    } as unknown as ServerOptions['access'],
    imports: unavailable<ServerOptions['imports']>(),
    personalAccessTokens: unavailable<ServerOptions['personalAccessTokens']>(),
    spaces: unavailable<ServerOptions['spaces']>(),
    accounts: unavailable<ServerOptions['accounts']>(),
    categories: unavailable<ServerOptions['categories']>(),
    openings: unavailable<ServerOptions['openings']>(),
    transactions: unavailable<ServerOptions['transactions']>(),
    transfers: unavailable<ServerOptions['transfers']>(),
    overview: unavailable<ServerOptions['overview']>(),
    preferences: unavailable<ServerOptions['preferences']>(),
    knownMigrations: [],
    logger: createLogger('info', { write: (line) => logs.push(line) }),
    trustedProxies: [],
    shell: {
      index: {
        body: Buffer.from('<html></html>'),
        contentType: 'text/html',
        cacheControl: 'no-store',
      },
      asset: () => undefined,
    },
  });
  try {
    const anonymous = await server.inject('/api/v1/operator/access');
    expect(anonymous.statusCode).toBe(401);
    const pat = await server.inject({
      url: '/api/v1/operator/access',
      headers: { authorization: 'Bearer synthetic' },
    });
    expect(pat.statusCode).toBe(401);
    const local = await server.inject({
      url: '/api/v1/operator/access',
      cookies: { [SESSION_COOKIE]: 'synthetic' },
    });
    expect(local.statusCode).toBe(403);
    const payload = {
      search: 'private-search@example.invalid',
      offset: 0,
      cohort: 'customers',
      status: 'all',
    };
    const cross = await server.inject({
      method: 'POST',
      url: '/api/v1/operator/users/search',
      headers: { host: 'app.synthetic.invalid', origin: 'https://foreign.synthetic.invalid' },
      payload,
    });
    expect(cross.statusCode).toBe(403);
    const missingCsrf = await server.inject({
      method: 'POST',
      url: '/api/v1/operator/users/search',
      headers: { host: 'app.synthetic.invalid', origin: provider.publicOrigin },
      payload,
    });
    expect(missingCsrf.statusCode).toBe(403);
    const search = await server.inject({
      method: 'POST',
      url: '/api/v1/operator/users/search',
      headers: {
        host: 'app.synthetic.invalid',
        origin: provider.publicOrigin,
        [CSRF_HEADER]: 'synthetic',
      },
      cookies: { [CSRF_COOKIE]: 'synthetic' },
      payload,
    });
    expect(search.statusCode).toBe(401);
    expect(search.headers['cache-control']).toBe('no-store');
    expect(provider.operatorDirectory.users).not.toHaveBeenCalled();
    expect(provider.operatorDirectory.authorize).not.toHaveBeenCalled();
    expect(logs.join('')).not.toContain(payload.search);
  } finally {
    await server.close();
  }
});
