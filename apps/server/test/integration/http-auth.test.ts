import { readFile } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';

import { bootstrapLocalOwner, createAccessService } from '../../src/access/service.js';
import { refreshSetupAuthority } from '../../src/access/setup-authority.js';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from '../../src/http/cookies.js';
import { LIMITS } from '../../src/limits.js';
import { createMigrationDatabase } from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { startTestServer, type TestServerFixture } from './helpers/server.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

const discardDatabaseErrors = { error() {} };

const ORIGIN = 'https://valtally.test';
const HOST = 'valtally.test';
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

function cookiesOf(response: LightMyRequestResponse): Record<string, string> {
  const jar: Record<string, string> = {};
  for (const cookie of response.cookies) {
    jar[cookie.name] = cookie.value;
  }
  return jar;
}

async function request(options: InjectOptions): Promise<LightMyRequestResponse> {
  return fixture.server.inject({
    ...options,
    headers: { host: HOST, ...options.headers },
  });
}

/** The pre-authentication CSRF token, as the shell obtains it on first load. */
async function openSession(): Promise<{ csrf: string; cookies: Record<string, string> }> {
  const response = await request({ method: 'GET', url: '/api/v1/auth/session' });
  const body = response.json<{ csrf_token: string }>();
  return { csrf: body.csrf_token, cookies: cookiesOf(response) };
}

async function issuedSetupSecret(): Promise<string> {
  await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);
  return (await readFile(fixture.setupSecretPath, 'utf8')).trim();
}

interface Established {
  readonly session: string;
  readonly csrf: string;
  readonly csrfCookie: string;
}

async function bootstrapOwner(): Promise<Established> {
  const { csrf, cookies } = await openSession();
  const response = await request({
    method: 'POST',
    url: '/api/v1/setup/owner',
    headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
    cookies,
    payload: { username: USERNAME, password: PASSWORD, setup_secret: await issuedSetupSecret() },
  });
  const issued = cookiesOf(response);
  return {
    session: issued[SESSION_COOKIE] ?? '',
    csrf: response.json<{ csrf_token: string }>().csrf_token,
    csrfCookie: issued[CSRF_COOKIE] ?? '',
  };
}

describe('GET /api/v1/auth/session', () => {
  it('reports that setup is required and issues a CSRF token', async () => {
    const response = await request({ method: 'GET', url: '/api/v1/auth/session' });

    expect(response.statusCode).toBe(200);
    const body = response.json<{
      authenticated: boolean;
      setup_required: boolean;
      csrf_token: string;
    }>();
    expect(body.authenticated).toBe(false);
    expect(body.setup_required).toBe(true);
    expect(body.csrf_token.length > 0).toBe(true);
    expect(cookiesOf(response)[CSRF_COOKIE]).toBe(body.csrf_token);
  });

  it('reports the signed-in owner', async () => {
    const established = await bootstrapOwner();

    const response = await request({
      method: 'GET',
      url: '/api/v1/auth/session',
      cookies: { [SESSION_COOKIE]: established.session, [CSRF_COOKIE]: established.csrfCookie },
    });

    const body = response.json<{
      authenticated: boolean;
      setup_required: boolean;
      user: { username: string };
    }>();
    expect(body.authenticated).toBe(true);
    expect(body.setup_required).toBe(false);
    expect(body.user.username).toBe(USERNAME);
  });

  it('reports no owner requirement once one exists, even when signed out', async () => {
    await bootstrapOwner();

    const response = await request({ method: 'GET', url: '/api/v1/auth/session' });

    const body = response.json<{ authenticated: boolean; setup_required: boolean }>();
    expect(body.authenticated).toBe(false);
    expect(body.setup_required).toBe(false);
  });
});

describe('POST /api/v1/setup/owner', () => {
  it('creates the owner and issues both credentials', async () => {
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      payload: { username: USERNAME, password: PASSWORD, setup_secret: await issuedSetupSecret() },
    });

    expect(response.statusCode).toBe(201);
    const issued = cookiesOf(response);
    expect((issued[SESSION_COOKIE] ?? '').length > 0).toBe(true);
    expect(response.json<{ user: { username: string } }>().user.username).toBe(USERNAME);
  });

  it('sets the session cookie with every attribute the __Host- prefix requires', async () => {
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      payload: { username: USERNAME, password: PASSWORD, setup_secret: await issuedSetupSecret() },
    });

    const cookie = response.cookies.find((candidate) => candidate.name === SESSION_COOKIE);
    expect(cookie?.secure).toBe(true);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.['path']).toBe('/');
    expect(cookie?.sameSite?.toLowerCase()).toBe('lax');
    expect(cookie?.['domain']).toBeUndefined();
  });

  it('refuses a non-loopback caller that presents no secret, and creates nothing', async () => {
    const { csrf, cookies } = await openSession();
    await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      remoteAddress: '203.0.113.9',
      payload: { username: USERNAME, password: PASSWORD },
    });

    expect(response.statusCode).toBe(401);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json<{ code: string }>().code).toBe('setup_authority_required');
    expect(response.headers['www-authenticate']).toBeDefined();
    const users = await withSuperuser(database.superuserUrl, async (client) =>
      client.query('SELECT 1 FROM public.users'),
    );
    expect(users.rowCount).toBe(0);
  });

  it('accepts a loopback caller with no secret', async () => {
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: { username: USERNAME, password: PASSWORD },
    });

    expect(response.statusCode).toBe(201);
  });

  it('does not accept a forwarded loopback claim from an untrusted peer', async () => {
    const { csrf, cookies } = await openSession();
    await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf, 'x-forwarded-for': '127.0.0.1' },
      cookies,
      remoteAddress: '203.0.113.9',
      payload: { username: USERNAME, password: PASSWORD },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json<{ code: string }>().code).toBe('setup_authority_required');
  });

  it('answers a closed route with a conflict', async () => {
    await bootstrapOwner();
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: { username: 'second', password: PASSWORD },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json<{ code: string }>().code).toBe('bootstrap_closed');
  });

  it('reports a rejected field by JSON Pointer', async () => {
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: { username: USERNAME, password: 'short' },
    });

    expect(response.statusCode).toBe(422);
    const body = response.json<{ code: string; errors: { pointer: string; code: string }[] }>();
    expect(body.code).toBe('validation_failed');
    expect(body.errors).toEqual([{ pointer: '/password', code: 'invalid' }]);
  });

  it('rejects a body that does not match the schema before any domain rule runs', async () => {
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: { username: USERNAME },
    });

    expect(response.statusCode).toBe(400);
    const body = response.json<{ code: string; errors: { pointer: string; code: string }[] }>();
    expect(body.code).toBe('malformed_request');
    expect(body.errors).toEqual([{ pointer: '/password', code: 'required' }]);
  });

  it('rejects a value of the wrong type rather than converting it', async () => {
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: { username: 12345, password: PASSWORD },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json<{ errors: { pointer: string }[] }>().errors).toEqual([
      { pointer: '/username', code: 'invalid' },
    ]);
  });

  it('rejects a property the contract does not declare', async () => {
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      remoteAddress: '127.0.0.1',
      payload: { username: USERNAME, password: PASSWORD, is_owner: false },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json<{ errors: { pointer: string }[] }>().errors).toEqual([
      { pointer: '/is_owner', code: 'unexpected' },
    ]);
  });
});

describe('POST /api/v1/auth/session', () => {
  it('signs the owner in and rotates the presented session', async () => {
    const established = await bootstrapOwner();

    const response = await request({
      method: 'POST',
      url: '/api/v1/auth/session',
      headers: { origin: ORIGIN, [CSRF_HEADER]: established.csrf },
      cookies: { [SESSION_COOKIE]: established.session, [CSRF_COOKIE]: established.csrfCookie },
      payload: { username: USERNAME, password: PASSWORD },
    });

    expect(response.statusCode).toBe(200);
    const issued = cookiesOf(response);
    expect(issued[SESSION_COOKIE] === established.session).toBe(false);

    const withOldCookie = await request({
      method: 'GET',
      url: '/api/v1/auth/session',
      cookies: { [SESSION_COOKIE]: established.session },
    });
    expect(withOldCookie.json<{ authenticated: boolean }>().authenticated).toBe(false);
  });

  it('answers wrong credentials without saying which part was wrong', async () => {
    await bootstrapOwner();
    const { csrf, cookies } = await openSession();

    const response = await request({
      method: 'POST',
      url: '/api/v1/auth/session',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      payload: { username: USERNAME, password: 'synthetic-wrong-passphrase' },
    });

    expect(response.statusCode).toBe(401);
    const body = response.json<{ code: string }>();
    expect(body.code).toBe('authentication_failed');
    expect(JSON.stringify(body).includes(USERNAME)).toBe(false);
  });

  it('answers a throttled caller with a retry hint', async () => {
    await bootstrapOwner();
    const { csrf, cookies } = await openSession();
    for (let attempt = 0; attempt <= LIMITS.loginFailures.limit; attempt += 1) {
      await request({
        method: 'POST',
        url: '/api/v1/auth/session',
        headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
        cookies,
        payload: { username: USERNAME, password: 'synthetic-wrong-passphrase' },
      });
    }

    const response = await request({
      method: 'POST',
      url: '/api/v1/auth/session',
      headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
      cookies,
      payload: { username: USERNAME, password: PASSWORD },
    });

    expect(response.statusCode).toBe(429);
    expect(response.json<{ code: string }>().code).toBe('login_rate_limited');
    expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('DELETE /api/v1/auth/session', () => {
  it('revokes the session and clears both cookies', async () => {
    const established = await bootstrapOwner();

    const response = await request({
      method: 'DELETE',
      url: '/api/v1/auth/session',
      headers: { origin: ORIGIN, [CSRF_HEADER]: established.csrf },
      cookies: { [SESSION_COOKIE]: established.session, [CSRF_COOKIE]: established.csrfCookie },
    });

    expect(response.statusCode).toBe(204);
    for (const name of [SESSION_COOKIE, CSRF_COOKIE]) {
      const cleared = response.cookies.find((candidate) => candidate.name === name);
      expect(cleared?.value).toBe('');
      expect(cleared?.maxAge).toBe(0);
    }
  });

  it('leaves the revoked session unusable', async () => {
    const established = await bootstrapOwner();
    await request({
      method: 'DELETE',
      url: '/api/v1/auth/session',
      headers: { origin: ORIGIN, [CSRF_HEADER]: established.csrf },
      cookies: { [SESSION_COOKIE]: established.session, [CSRF_COOKIE]: established.csrfCookie },
    });

    const response = await request({
      method: 'GET',
      url: '/api/v1/auth/session',
      cookies: { [SESSION_COOKIE]: established.session },
    });

    expect(response.json<{ authenticated: boolean }>().authenticated).toBe(false);
  });
});

describe('console-only local owner bootstrap', () => {
  const access = () =>
    createAccessService({ db: fixture.runtime.db, setupSecretPath: fixture.setupSecretPath });
  const bootstrap = () =>
    bootstrapLocalOwner({ db: fixture.runtime.db, setupSecretPath: fixture.setupSecretPath });

  it('keeps ordinary password validation and creates one login-capable local owner without a session', async () => {
    expect(
      await access().bootstrapOwner({ username: 'admin', password: 'admin', loopback: true }),
    ).toMatchObject({ ok: false, failure: { kind: 'validation_failed' } });
    await issuedSetupSecret();
    expect(await bootstrap()).toBe(true);
    const financialRows = await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        'SELECT (SELECT count(*) FROM financial_spaces)::text AS spaces, (SELECT count(*) FROM accounts)::text AS accounts, (SELECT count(*) FROM journal_entries)::text AS entries',
      ),
    );
    expect(financialRows.rows).toEqual([{ spaces: '0', accounts: '0', entries: '0' }]);
    expect(await fixture.runtime.db.selectFrom('sessions').select('id').execute()).toHaveLength(0);
    expect(
      await fixture.runtime.db.selectFrom('setup_secrets').select('id').execute(),
    ).toHaveLength(0);
    await expect(readFile(fixture.setupSecretPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(
      await access().logIn({ username: 'admin', password: 'admin', clientAddress: '127.0.0.1' }),
    ).toMatchObject({ ok: true, user: { username: 'admin' } });
    expect(await bootstrap()).toBe(false);
  });

  it('preserves an existing owner and password', async () => {
    await bootstrapOwner();
    const before = await fixture.runtime.db.selectFrom('users').selectAll().execute();
    expect(await bootstrap()).toBe(false);
    expect(await fixture.runtime.db.selectFrom('users').selectAll().execute()).toEqual(before);
    expect(
      await access().logIn({ username: USERNAME, password: PASSWORD, clientAddress: '127.0.0.1' }),
    ).toMatchObject({ ok: true, user: { username: USERNAME } });
  });

  it('admits one owner under concurrent local bootstrap', async () => {
    expect((await Promise.all([bootstrap(), bootstrap()])).sort()).toEqual([false, true]);
    expect(await fixture.runtime.db.selectFrom('users').select('id').execute()).toHaveLength(1);
  });
});
