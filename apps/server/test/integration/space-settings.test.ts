import { readFile } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';

import { refreshSetupAuthority } from '../../src/access/setup-authority.js';
import { createMigrationDatabase } from '../../src/database.js';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from '../../src/http/cookies.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, type TestDatabase } from './helpers/postgres.js';
import { startTestServer, type TestServerFixture } from './helpers/server.js';

/**
 * A space's settings are editable, so the space is a mutable resource and carries the
 * concurrency contract every mutable resource does: a strong entity tag, a mandatory
 * precondition, and a stale write refused rather than applied.
 *
 * The primary reporting asset is editable without rewriting original ledger amounts.
 *
 * Nothing here claims anything about `effective_date`. That is a calendar-date value, no
 * resource in this release stores one, and `created_at` is an instant rather than a stand-in
 * for one. The slice that first stores a business date owns proving that changing a
 * timezone does not reinterpret it.
 */

const discardDatabaseErrors = { error() {} };

const ORIGIN = 'https://valtally.test';
const HOST = 'valtally.test';
const USERNAME = 'owner';
const PASSWORD = 'synthetic-owner-passphrase';

const ABSENT_SPACE = '00000000-0000-4000-8000-000000000000';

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
  return fixture.server.inject({ ...options, headers: { host: HOST, ...options.headers } });
}

interface Established {
  readonly session: string;
  readonly csrf: string;
  readonly csrfCookie: string;
}

async function bootstrapOwner(): Promise<Established> {
  const opened = await request({ method: 'GET', url: '/api/v1/auth/session' });
  await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);
  const secret = (await readFile(fixture.setupSecretPath, 'utf8')).trim();

  const response = await request({
    method: 'POST',
    url: '/api/v1/setup/owner',
    headers: { origin: ORIGIN, [CSRF_HEADER]: opened.json<{ csrf_token: string }>().csrf_token },
    cookies: cookiesOf(opened),
    payload: { username: USERNAME, password: PASSWORD, setup_secret: secret },
  });
  const issued = cookiesOf(response);
  return {
    session: issued[SESSION_COOKIE] ?? '',
    csrf: response.json<{ csrf_token: string }>().csrf_token,
    csrfCookie: issued[CSRF_COOKIE] ?? '',
  };
}

function asOwner(
  established: Established,
  options: InjectOptions,
): Promise<LightMyRequestResponse> {
  const stateChanging = options.method !== undefined && options.method !== 'GET';
  return request({
    ...options,
    cookies: { [SESSION_COOKIE]: established.session, [CSRF_COOKIE]: established.csrfCookie },
    headers: {
      ...(stateChanging ? { origin: ORIGIN, [CSRF_HEADER]: established.csrf } : {}),
      ...options.headers,
    },
  });
}

interface SpaceView {
  readonly id: string;
  readonly name: string;
  readonly timezone: string;
  readonly default_locale: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly base_asset: { readonly id: string; readonly code: string };
}

interface Held {
  readonly established: Established;
  readonly space: SpaceView;
  readonly tag: string;
}

/** An owner with one space, and the precondition tag that currently represents it. */
async function ownerWithSpace(): Promise<Held> {
  const established = await bootstrapOwner();
  const created = await asOwner(established, {
    method: 'POST',
    url: '/api/v1/spaces',
    payload: {
      name: 'Household',
      timezone: 'Pacific/Auckland',
      default_locale: 'ru',
      base_asset: { code: 'RUB' },
    },
  });
  const space = created.json<SpaceView>();
  const read = await asOwner(established, { method: 'GET', url: `/api/v1/spaces/${space.id}` });
  return { established, space, tag: String(read.headers['etag'] ?? '') };
}

function change(
  held: Held,
  settings: Record<string, unknown>,
  tag: string | undefined,
): Promise<LightMyRequestResponse> {
  return asOwner(held.established, {
    method: 'PATCH',
    url: `/api/v1/spaces/${held.space.id}`,
    ...(tag === undefined ? {} : { headers: { 'if-match': tag } }),
    payload: settings,
  });
}

describe('GET /api/v1/spaces/{space_id}', () => {
  it('reports the space with a strong precondition tag', async () => {
    const held = await ownerWithSpace();

    const response = await asOwner(held.established, {
      method: 'GET',
      url: `/api/v1/spaces/${held.space.id}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['etag']).toMatch(/^"[^"]+"$/);
    expect(response.json<SpaceView>().timezone).toBe('Pacific/Auckland');
  });

  it('reports nothing for a space this owner does not belong to', async () => {
    const held = await ownerWithSpace();

    const response = await asOwner(held.established, {
      method: 'GET',
      url: `/api/v1/spaces/${ABSENT_SPACE}`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json<{ code: string }>().code).toBe('not_found');
  });

  it('refuses an anonymous caller', async () => {
    const held = await ownerWithSpace();

    const response = await request({ method: 'GET', url: `/api/v1/spaces/${held.space.id}` });

    expect(response.statusCode).toBe(401);
  });
});

describe('PATCH /api/v1/spaces/{space_id}', () => {
  it('changes the settings named and leaves the rest alone', async () => {
    const held = await ownerWithSpace();

    const response = await change(held, { timezone: 'Europe/Moscow', name: 'Home' }, held.tag);

    expect(response.statusCode).toBe(200);
    const updated = response.json<SpaceView>();
    expect(updated.timezone).toBe('Europe/Moscow');
    expect(updated.name).toBe('Home');
    // Untouched: the language of the space and the asset it reports in are separate
    // settings from the zone its days are counted in.
    expect(updated.default_locale).toBe('ru');
    expect(updated.base_asset.code).toBe('RUB');
  });

  it('preserves the name exactly through an update and a subsequent read', async () => {
    const held = await ownerWithSpace();
    const exactName = '  Synthetic home  ';

    const response = await change(held, { name: exactName }, held.tag);

    expect(response.statusCode).toBe(200);
    expect(response.json<SpaceView>().name).toBe(exactName);

    const read = await asOwner(held.established, {
      method: 'GET',
      url: `/api/v1/spaces/${held.space.id}`,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json<SpaceView>().name).toBe(exactName);
  });

  it('advances the precondition tag and the update time, never the creation time', async () => {
    const held = await ownerWithSpace();

    const response = await change(held, { timezone: 'Europe/Moscow' }, held.tag);

    const updated = response.json<SpaceView>();
    expect(response.headers['etag']).toMatch(/^"[^"]+"$/);
    expect(response.headers['etag']).not.toBe(held.tag);
    expect(updated.created_at).toBe(held.space.created_at);
    expect(Date.parse(updated.updated_at)).toBeGreaterThanOrEqual(
      Date.parse(held.space.updated_at),
    );
  });

  it('refuses a change that states no precondition at all', async () => {
    const held = await ownerWithSpace();

    const response = await change(held, { name: 'Home' }, undefined);

    expect(response.statusCode).toBe(428);
    expect(response.json<{ code: string }>().code).toBe('precondition_required');
  });

  it('refuses a change against a precondition that is no longer current', async () => {
    const held = await ownerWithSpace();
    await change(held, { name: 'Home' }, held.tag);

    const response = await change(held, { name: 'Somewhere else' }, held.tag);

    expect(response.statusCode).toBe(412);
    expect(response.json<{ code: string }>().code).toBe('precondition_failed');
    const current = await asOwner(held.established, {
      method: 'GET',
      url: `/api/v1/spaces/${held.space.id}`,
    });
    expect(current.json<SpaceView>().name).toBe('Home');
  });

  it('lets exactly one of two simultaneous changes through', async () => {
    const held = await ownerWithSpace();

    const [first, second] = await Promise.all([
      change(held, { name: 'One' }, held.tag),
      change(held, { name: 'Two' }, held.tag),
    ]);

    expect([first.statusCode, second.statusCode].sort((a, b) => a - b)).toEqual([200, 412]);
  });

  it('reports nothing for a space this owner does not belong to', async () => {
    const held = await ownerWithSpace();

    const response = await asOwner(held.established, {
      method: 'PATCH',
      url: `/api/v1/spaces/${ABSENT_SPACE}`,
      headers: { 'if-match': held.tag },
      payload: { name: 'Home' },
    });

    expect(response.statusCode).toBe(404);
  });

  it('refuses an unknown timezone with a field pointer', async () => {
    const held = await ownerWithSpace();

    const response = await change(held, { timezone: 'Mars/Olympus' }, held.tag);

    expect(response.statusCode).toBe(422);
    const problem = response.json<{ code: string; errors: { pointer: string }[] }>();
    expect(problem.code).toBe('validation_failed');
    expect(problem.errors.map((issue) => issue.pointer)).toEqual(['/timezone']);
  });

  it('refuses to be handed a setting it does not own', async () => {
    const held = await ownerWithSpace();

    const response = await change(held, { base_asset: { code: 'USD' } }, held.tag);

    expect(response.statusCode).toBe(400);
    expect(response.json<{ code: string }>().code).toBe('malformed_request');
  });

  it('changes the language without touching the timezone or the reporting asset', async () => {
    const held = await ownerWithSpace();

    // The complement of the test above, so independence is proven in both directions
    // rather than assumed to be symmetric.
    await change(held, { default_locale: 'en' }, held.tag);
    const current = await asOwner(held.established, {
      method: 'GET',
      url: `/api/v1/spaces/${held.space.id}`,
    });

    const space = current.json<SpaceView>();
    expect(space.default_locale).toBe('en');
    expect(space.timezone).toBe('Pacific/Auckland');
    expect(space.base_asset.code).toBe('RUB');
  });
});

describe('native crypto reporting currency', () => {
  it.each([
    { network: 'bitcoin', contract: null, status: 200 },
    { network: 'ethereum', contract: 'synthetic-token', status: 422 },
  ])(
    'validates BTC reporting identity $network and preserves balances',
    async ({ network, contract, status }) => {
      // Codes are unique within a space; each case gets its own isolated fixture.
      const held = await ownerWithSpace();
      const response = await asOwner(held.established, {
        method: 'POST',
        url: `/api/v1/spaces/${held.space.id}/accounts`,
        headers: { 'idempotency-key': crypto.randomUUID() },
        payload: {
          name: 'Synthetic crypto',
          account_type: 'generic',
          accounting_role: 'asset',
          asset_policy: {
            kind: 'single_asset',
            asset: {
              code: 'BTC',
              kind: 'crypto',
              decimal_places: 8,
              display_precision: 8,
              network,
              contract_address: contract,
            },
          },
        },
      });
      expect(response.statusCode).toBe(201);
      const id = response.json<{ account_id: string }>().account_id;
      const account = await asOwner(held.established, {
        method: 'GET',
        url: `/api/v1/spaces/${held.space.id}/accounts/${id}`,
      });
      const asset = account.json<{ asset_policy: { asset: { id: string } } }>().asset_policy.asset
        .id;
      const readBalance = () =>
        asOwner(held.established, {
          method: 'GET',
          url: `/api/v1/spaces/${held.space.id}/accounts/${id}/balance`,
        });
      const before: unknown = (await readBalance()).json();
      const updated = await change(held, { base_asset_id: asset }, held.tag);
      expect(updated.statusCode).toBe(status);
      const current = await asOwner(held.established, {
        method: 'GET',
        url: `/api/v1/spaces/${held.space.id}`,
      });
      expect(current.json<SpaceView>().base_asset.code).toBe(
        status === 200 ? 'BTC' : held.space.base_asset.code,
      );
      expect((await readBalance()).json()).toEqual(before);
    },
  );
});
