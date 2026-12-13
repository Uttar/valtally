import { afterEach, expect, it, vi } from 'vitest';
import { buildServer, type ServerOptions } from './server.js';
import { createLogger } from '../logging.js';
import { hashToken } from '../access/tokens.js';
import type { IdentityProvider } from '../../identity-provider.js';
import { feedbackImage } from './feedback.js';

const apps: ReturnType<typeof buildServer>[] = [];
afterEach(async () => {
  await Promise.all(apps.map((app) => app.close()));
  apps.length = 0;
  vi.restoreAllMocks();
});
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const headers = {
  host: 'localhost',
  origin: 'http://localhost',
  'x-valtally-csrf': 'synthetic-csrf',
  cookie: '__Host-valtally_session=synthetic; __Host-valtally_csrf=synthetic-csrf',
};

function fixture(enabled = true, verifiedEmail: string | null = 'sender@example.invalid') {
  const send = vi.fn((): Promise<void> => Promise.resolve(undefined));
  const lines: string[] = [];
  const unavailable = new Proxy(
    {},
    {
      get() {
        throw new Error('No domain access expected');
      },
    },
  );
  const options = Object.fromEntries(
    [
      'db',
      'imports',
      'personalAccessTokens',
      'spaces',
      'accounts',
      'categories',
      'openings',
      'transactions',
      'transfers',
      'overview',
      'preferences',
    ].map((name) => [name, unavailable]),
  );
  const app = buildServer({
    ...options,
    access: {
      authenticate: (token: string) =>
        Promise.resolve(
          token === 'expired'
            ? undefined
            : {
                userId: token,
                sessionId: token,
                csrfTokenHash: hashToken('synthetic-csrf'),
                ...(verifiedEmail ? { verifiedEmail } : {}),
              },
        ),
    },
    identityProvider: {
      ...(enabled ? { feedback: { recipient: 'support@example.invalid', send } } : {}),
    } as unknown as IdentityProvider,
    knownMigrations: [],
    trustedProxies: [],
    logger: createLogger('info', {
      write: (line) => {
        lines.push(line);
      },
    }),
  } as unknown as ServerOptions);
  apps.push(app);
  const post = (payload: unknown, extra = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/feedback',
      headers,
      payload: payload as object,
      ...extra,
    });
  return { app, send, post, lines };
}

it('sends submitted content, verified sender email and the UI build to the fixed adapter', async () => {
  const { app, send, post, lines } = fixture();
  const config = await app.inject({ url: '/api/v1/feedback', headers });
  expect(config.json()).toEqual({ enabled: true, recipient: 'support@example.invalid' });
  const result = await post({
    message: '  synthetic-private-report  ',
    application: { version: '0.1.0', commit: 'a'.repeat(40) },
    screenshot: { content_type: 'image/png', data: png },
  });
  expect(result.statusCode).toBe(200);
  expect(result.json()).toEqual({ delivery: 'sent' });
  expect(send).toHaveBeenCalledWith({
    userId: 'synthetic',
    userEmail: 'sender@example.invalid',
    application: { version: '0.1.0', commit: 'a'.repeat(40) },
    message: 'synthetic-private-report',
    screenshot: { contentType: 'image/png', content: Buffer.from(png, 'base64') },
  });
  expect(lines.join('')).not.toContain('synthetic-private-report');
  expect(lines.join('')).not.toContain(png);
  expect(lines.join('')).not.toContain('sender@example.invalid');
  expect((await post({ message: 'again' })).statusCode).toBe(429);
  expect(send).toHaveBeenCalledTimes(1);
});

it('keeps older clients and sessions without a verified email working', async () => {
  const { post, send } = fixture(true, null);
  expect((await post({ message: 'older client' })).statusCode).toBe(200);
  expect(send).toHaveBeenCalledWith({ userId: 'synthetic', message: 'older client' });
});

it('accepts an explicitly unavailable UI commit', async () => {
  const { post, send } = fixture();
  expect(
    (await post({ message: 'source archive', application: { version: '0.1.0', commit: null } }))
      .statusCode,
  ).toBe(200);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      application: { version: '0.1.0', commit: null },
    }),
  );
});

it('refuses anonymous, expired, cross-origin, bearer and missing-CSRF requests before email delivery', async () => {
  const { app, post, send } = fixture();
  expect((await app.inject('/api/v1/feedback')).statusCode).toBe(401);
  for (const [requestHeaders, status] of [
    [{ ...headers, cookie: '__Host-valtally_csrf=synthetic-csrf' }, 401],
    [
      {
        ...headers,
        cookie: '__Host-valtally_session=expired; __Host-valtally_csrf=synthetic-csrf',
      },
      401,
    ],
    [{ ...headers, origin: 'https://other.invalid' }, 403],
    [{ ...headers, 'x-valtally-csrf': '' }, 403],
    [{ authorization: 'Bearer synthetic' }, 401],
  ] as const)
    expect((await post({ message: 'x' }, { headers: requestHeaders })).statusCode).toBe(status);
  expect(send).not.toHaveBeenCalled();
});

it('rejects blank text, recipient injection, invalid image bytes and oversized uploads', async () => {
  const { post, send } = fixture();
  for (const payload of [
    { message: '   ' },
    { message: 'x'.repeat(5001) },
    { message: 'x', recipient: 'attacker@example.invalid' },
    { message: 'x', user_email: 'attacker@example.invalid' },
    { message: 'x', application: { version: '0.1.0\nEmail: forged', commit: null } },
    { message: 'x', application: { version: '0.1.0', commit: 'not-a-commit' } },
    { message: 'x', application: { version: '0.1.0', commit: null, email: 'forged' } },
    { message: 'x', screenshot: { content_type: 'image/png', data: 'aHRtbA==' } },
    { message: 'x', screenshot: { content_type: 'image/svg+xml', data: png } },
    { message: 'x', screenshot: { content_type: 'image/jpeg', data: png } },
  ])
    expect([400, 422]).toContain((await post(payload)).statusCode);
  expect(
    (
      await post({
        message: 'x',
        screenshot: { content_type: 'image/png', data: 'A'.repeat(8 * 1024 * 1024) },
      })
    ).statusCode,
  ).toBe(413);
  expect(send).not.toHaveBeenCalled();
  expect(feedbackImage('image/png', png + '\n')).toBeUndefined();
  expect(
    feedbackImage(
      'image/png',
      Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(5 * 1024 * 1024)]).toString('base64'),
    ),
  ).toBeUndefined();
});

it('reports disabled and failed delivery truthfully without exposing provider errors', async () => {
  const disabled = fixture(false);
  expect((await disabled.post({ message: 'x' })).json()).toMatchObject({
    code: 'feedback_unavailable',
    status: 503,
  });
  const { post, send, lines } = fixture();
  send.mockRejectedValueOnce(new Error('synthetic-sensitive-smtp-detail'));
  const result = await post({ message: 'x' });
  expect(result.json()).toMatchObject({ code: 'feedback_delivery_failed', status: 503 });
  expect(result.body + lines.join('')).not.toContain('synthetic-sensitive-smtp-detail');
});

it('bounds concurrent delivery and releases the slot after settlement', async () => {
  const { app, post, send } = fixture();
  await app.ready();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  send.mockImplementation(() => wait);
  const requests = Array.from({ length: 4 }, (_, i) =>
    post(
      { message: 'x' },
      {
        headers: {
          ...headers,
          cookie: `__Host-valtally_session=user-${i}; __Host-valtally_csrf=synthetic-csrf`,
        },
      },
    ).then((response) => response),
  );
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(4));
  expect((await post({ message: 'x' })).statusCode).toBe(429);
  release();
  await Promise.all(requests);
  expect((await post({ message: 'x' })).statusCode).toBe(200);
});
