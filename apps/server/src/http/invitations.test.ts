import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { buildServer, type ServerOptions } from './server.js';
import { createLogger } from '../logging.js';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from './cookies.js';
import { hashToken } from '../access/tokens.js';
function unavailable<T extends object>(): T {
  return new Proxy({} as T, {
    get() {
      throw new Error('Unexpected domain access');
    },
  });
}
it('rejects anonymous, bearer, mixed-credential, cross-origin and missing-CSRF invitations without disclosing payloads', async () => {
  const logs: string[] = [];
  const server = buildServer({
    db: unavailable<ServerOptions['db']>(),
    access: {
      authenticate: vi.fn(async () =>
        Promise.resolve({
          sessionId: randomUUID(),
          userId: randomUUID(),
          csrfTokenHash: hashToken('synthetic-csrf'),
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
    logger: createLogger('info', {
      write: (line) => {
        logs.push(line);
      },
    }),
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
    expect((await server.inject('/api/v1/invitations')).statusCode).toBe(401);
    expect(
      (
        await server.inject({
          url: '/api/v1/invitations',
          headers: { authorization: 'Bearer synthetic' },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await server.inject({
          url: '/api/v1/invitations',
          headers: { authorization: 'Bearer synthetic' },
          cookies: { [SESSION_COOKIE]: 'synthetic' },
        })
      ).statusCode,
    ).toBe(400);
    const url = `/api/v1/spaces/${randomUUID()}/invitations/${randomUUID()}`;
    const payload = { email: 'private-recipient@example.invalid' };
    expect(
      (
        await server.inject({
          method: 'POST',
          url,
          payload,
          headers: { host: 'app.synthetic.invalid', origin: 'https://foreign.synthetic.invalid' },
          cookies: { [SESSION_COOKIE]: 'synthetic' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await server.inject({
          method: 'POST',
          url,
          payload,
          headers: { host: 'app.synthetic.invalid', origin: 'https://app.synthetic.invalid' },
          cookies: { [SESSION_COOKIE]: 'synthetic' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await server.inject({
          method: 'POST',
          url,
          payload,
          headers: {
            host: 'app.synthetic.invalid',
            origin: 'https://app.synthetic.invalid',
            [CSRF_HEADER]: 'synthetic-csrf',
          },
          cookies: { [CSRF_COOKIE]: 'synthetic-csrf' },
        })
      ).statusCode,
    ).toBe(401);
    expect(logs.join('')).not.toContain(payload.email);
  } finally {
    await server.close();
  }
});
