import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';

import { refreshSetupAuthority } from '../../src/access/setup-authority.js';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from '../../src/http/cookies.js';
import { CONTENT_SECURITY_POLICY, SECURITY_HEADERS } from '../../src/http/security-headers.js';
import { LIMITS } from '../../src/limits.js';
import { createMigrationDatabase } from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { startTestServer, type TestServerFixture } from './helpers/server.js';
import { createTestDatabase, type TestDatabase } from './helpers/postgres.js';

const discardDatabaseErrors = { error() {} };

const ORIGIN = 'https://valtally.test';
const HOST = 'valtally.test';
const FOREIGN_ORIGIN = 'https://attacker.test';
const USERNAME = 'owner';
const PASSWORD = 'synthetic-owner-passphrase';

let database: TestDatabase;
let fixture: TestServerFixture;

beforeEach(async () => {
  database = await createTestDatabase();
  const migration = createMigrationDatabase(database.migrationUrl, discardDatabaseErrors);
  try {
    await migrateToLatest(
      migration.db,
      await loadMigrationCatalog(productionMigrationsDirectory()),
    );
  } finally {
    await migration.close();
  }
  fixture = await startTestServer({ database });
});

afterEach(async () => {
  await fixture.close();
  await database.drop();
});

async function request(options: InjectOptions): Promise<LightMyRequestResponse> {
  return fixture.server.inject({ ...options, headers: { host: HOST, ...options.headers } });
}

function cookiesOf(response: LightMyRequestResponse): Record<string, string> {
  return Object.fromEntries(response.cookies.map((cookie) => [cookie.name, cookie.value]));
}

async function openSession(): Promise<{ csrf: string; cookies: Record<string, string> }> {
  const response = await request({ method: 'GET', url: '/api/v1/auth/session' });
  return { csrf: response.json<{ csrf_token: string }>().csrf_token, cookies: cookiesOf(response) };
}

interface Established {
  readonly session: string;
  readonly csrf: string;
  readonly csrfCookie: string;
}

async function bootstrapOwner(): Promise<Established> {
  await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);
  const secret = (await readFile(fixture.setupSecretPath, 'utf8')).trim();
  const { csrf, cookies } = await openSession();
  const response = await request({
    method: 'POST',
    url: '/api/v1/setup/owner',
    headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
    cookies,
    payload: { username: USERNAME, password: PASSWORD, setup_secret: secret },
  });
  const issued = cookiesOf(response);
  return {
    session: issued[SESSION_COOKIE] ?? '',
    csrf: response.json<{ csrf_token: string }>().csrf_token,
    csrfCookie: issued[CSRF_COOKIE] ?? '',
  };
}

describe('security headers', () => {
  it.each(['/', '/login', '/assets/app-0000.js', '/health/live', '/api/v1/auth/session'])(
    'carries every default header on %s',
    async (url) => {
      const response = await request({ method: 'GET', url });

      for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
        expect(response.headers[name]).toBe(value);
      }
    },
  );

  it('carries the Content-Security-Policy on the shell document itself', async () => {
    const response = await request({ method: 'GET', url: '/' });

    expect(response.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
    expect(response.headers['content-type']).toContain('text/html');
  });

  it('carries them on an error response too', async () => {
    const response = await request({ method: 'GET', url: '/api/v1/nothing-here' });

    expect(response.statusCode).toBe(404);
    expect(response.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
  });
});

describe('caching', () => {
  it.each(['/', '/login', '/api/v1/auth/session', '/health/ready'])(
    'refuses to let %s be stored',
    async (url) => {
      const response = await request({ method: 'GET', url });

      expect(response.headers['cache-control']).toBe('no-store');
    },
  );

  it('lets a fingerprinted asset be cached indefinitely', async () => {
    const response = await request({ method: 'GET', url: '/assets/app-0000.js' });

    expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('negotiates the same immutable bytes across encodings and leaves private routes alone', async () => {
    const url = '/assets/large-0000.js';
    const headers = { 'accept-encoding': 'br, GZip; q=0.8' };
    const plain = await request({ method: 'GET', url });
    const compressed = await request({ method: 'GET', url, headers });
    expect(plain.headers.vary).toBe('Accept-Encoding');
    expect(compressed.headers.vary).toBe('Accept-Encoding');
    expect(compressed.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(compressed.headers['content-encoding']).toBe('gzip');
    expect(compressed.rawPayload.length).toBeLessThan(plain.rawPayload.length);
    expect(gunzipSync(compressed.rawPayload)).toEqual(plain.rawPayload);
    for (const encoding of ['br', 'gzip;q=0, *', 'gzip;q=0.4, identity;q=0.8']) {
      const response = await request({
        method: 'GET',
        url,
        headers: { 'accept-encoding': encoding },
      });
      expect(response.headers['content-encoding']).toBeUndefined();
      expect(response.rawPayload).toEqual(plain.rawPayload);
    }
    for (const path of ['/', '/login', '/api/v1/auth/session']) {
      const response = await request({ method: 'GET', url: path, headers });
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['content-encoding']).toBeUndefined();
    }
  });

  it('marks an authentication response uncacheable', async () => {
    const established = await bootstrapOwner();

    const response = await request({
      method: 'POST',
      url: '/api/v1/auth/session',
      headers: { origin: ORIGIN, [CSRF_HEADER]: established.csrf },
      cookies: { [SESSION_COOKIE]: established.session, [CSRF_COOKIE]: established.csrfCookie },
      payload: { username: USERNAME, password: PASSWORD },
    });

    expect(response.headers['cache-control']).toBe('no-store');
  });
});

describe('cross-origin sharing', () => {
  it('grants no allowance to a foreign origin on a readable request', async () => {
    const response = await request({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: { origin: FOREIGN_ORIGIN },
    });

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('answers a preflight with nothing a browser can act on', async () => {
    const response = await request({
      method: 'OPTIONS',
      url: '/api/v1/auth/session',
      headers: {
        origin: FOREIGN_ORIGIN,
        'access-control-request-method': 'POST',
        'access-control-request-headers': CSRF_HEADER,
      },
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(response.headers['access-control-allow-methods']).toBeUndefined();
  });
});

describe('credential confusion', () => {
  it('refuses a request that carries both a session cookie and a bearer token', async () => {
    const established = await bootstrapOwner();

    const response = await request({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: { authorization: 'Bearer synthetic-token-value' },
      cookies: { [SESSION_COOKIE]: established.session },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json<{ code: string }>().code).toBe('credential_confusion');
  });

  it('refuses it before the session is resolved, so neither credential is honoured', async () => {
    const established = await bootstrapOwner();

    const response = await request({
      method: 'DELETE',
      url: '/api/v1/auth/session',
      headers: {
        origin: ORIGIN,
        [CSRF_HEADER]: established.csrf,
        authorization: 'Bearer synthetic-token-value',
      },
      cookies: { [SESSION_COOKIE]: established.session, [CSRF_COOKIE]: established.csrfCookie },
    });

    expect(response.statusCode).toBe(400);
    const stillValid = await request({
      method: 'GET',
      url: '/api/v1/auth/session',
      cookies: { [SESSION_COOKIE]: established.session },
    });
    expect(stillValid.json<{ authenticated: boolean }>().authenticated).toBe(true);
  });
});

describe('origin validation', () => {
  it.each([
    ['a foreign origin', FOREIGN_ORIGIN],
    ['an origin that is not a URL', 'not-an-origin'],
    ['a look-alike host', 'https://valtally.test.attacker.test'],
  ])('refuses a state-changing request with %s', async (_label, origin) => {
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin, [CSRF_HEADER]: csrf },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: { username: USERNAME, password: PASSWORD },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json<{ code: string }>().code).toBe('origin_not_allowed');
  });

  it('refuses a state-changing request with no origin at all', async () => {
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { [CSRF_HEADER]: csrf },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: { username: USERNAME, password: PASSWORD },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json<{ code: string }>().code).toBe('origin_not_allowed');
  });

  it('does not demand an origin for a readable request', async () => {
    const response = await request({ method: 'GET', url: '/api/v1/auth/session' });

    expect(response.statusCode).toBe(200);
  });
});

describe('CSRF protection', () => {
  it('refuses a state-changing request with no token', async () => {
    const { cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: { username: USERNAME, password: PASSWORD },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json<{ code: string }>().code).toBe('csrf_token_invalid');
  });

  it('refuses a token that does not match the cookie it was issued with', async () => {
    const { cookies } = await openSession();
    const other = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: other.csrf },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: { username: USERNAME, password: PASSWORD },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json<{ code: string }>().code).toBe('csrf_token_invalid');
  });

  it('refuses a token minted before sign-in against the session that replaced it', async () => {
    const established = await bootstrapOwner();
    const stale = await openSession();

    const response = await request({
      method: 'DELETE',
      url: '/api/v1/auth/session',
      headers: { origin: ORIGIN, [CSRF_HEADER]: stale.csrf },
      cookies: { [SESSION_COOKIE]: established.session, [CSRF_COOKIE]: stale.csrf },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json<{ code: string }>().code).toBe('csrf_token_invalid');
  });
});

describe('request limits and shapes', () => {
  it('refuses a body beyond the configured maximum', async () => {
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf, 'content-type': 'application/json' },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: `{"username":"${'a'.repeat(LIMITS.requestBodyBytes)}"}`,
    });

    expect(response.statusCode).toBe(413);
    expect(response.json<{ code: string }>().code).toBe('payload_too_large');
  });

  it.each(['text/plain', 'application/xml', 'application/x-www-form-urlencoded'])(
    'refuses %s, because this API speaks JSON only',
    async (contentType) => {
      const { csrf, cookies } = await openSession();

      const response = await request({
        method: 'POST',
        url: '/api/v1/setup/owner',
        headers: { origin: ORIGIN, [CSRF_HEADER]: csrf, 'content-type': contentType },
        cookies,
        remoteAddress: '127.0.0.1',
        payload: 'username=owner',
      });

      expect(response.statusCode).toBe(415);
      expect(response.json<{ code: string }>().code).toBe('unsupported_media_type');
    },
  );

  it('returns a correlation identifier that matches the response header', async () => {
    const response = await request({ method: 'GET', url: '/api/v1/nothing-here' });

    const body = response.json<{ correlation_id: string }>();
    expect(body.correlation_id).toBe(response.headers['x-correlation-id']);
    expect(body.correlation_id.length > 0).toBe(true);
  });
});

describe('log privacy', () => {
  it('keeps a submitted password out of the log and out of every response', async () => {
    const marker = 'synthetic-password-marker-4a19c2';
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: { username: USERNAME, password: marker },
    });

    expect(response.statusCode).toBe(201);
    expect(response.body.includes(marker)).toBe(false);
    expect(fixture.captured.text().includes(marker)).toBe(false);
  });

  it('keeps the setup secret out of the log and out of every response', async () => {
    await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);
    const secret = (await readFile(fixture.setupSecretPath, 'utf8')).trim();
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      payload: { username: USERNAME, password: PASSWORD, setup_secret: secret },
    });

    expect(response.statusCode).toBe(201);
    expect(response.body.includes(secret)).toBe(false);
    expect(fixture.captured.text().includes(secret)).toBe(false);
  });

  it('keeps an issued session token out of the log', async () => {
    const established = await bootstrapOwner();

    await request({
      method: 'GET',
      url: '/api/v1/auth/session',
      cookies: { [SESSION_COOKIE]: established.session },
    });

    expect(fixture.captured.text().includes(established.session)).toBe(false);
    expect(fixture.captured.text().includes(established.csrf)).toBe(false);
  });
});
