import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withTenantContext } from '../../src/tenancy.js';
import { refreshSetupAuthority } from '../../src/access/setup-authority.js';
import { idempotencyLockKey, sha256 } from '../../src/commands/results.js';
import { createMigrationDatabase } from '../../src/database.js';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from '../../src/http/cookies.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { serviceCatalog } from '../../src/ledger/service-catalog.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
import { startTestServer, type TestServerFixture } from './helpers/server.js';

const discardDatabaseErrors = { error() {} };
const ORIGIN = 'https://valtally.test';
const HOST = 'valtally.test';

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
  vi.restoreAllMocks();
  await fixture.close();
  await database.drop();
});

function cookiesOf(response: LightMyRequestResponse): Record<string, string> {
  return Object.fromEntries(response.cookies.map((cookie) => [cookie.name, cookie.value]));
}

async function request(options: InjectOptions): Promise<LightMyRequestResponse> {
  return fixture.server.inject({ ...options, headers: { host: HOST, ...options.headers } });
}

interface OwnerSession {
  readonly session: string;
  readonly csrf: string;
  readonly csrfCookie: string;
}

async function bootstrapOwner(): Promise<OwnerSession> {
  const opened = await request({ method: 'GET', url: '/api/v1/auth/session' });
  await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);
  const secret = (await readFile(fixture.setupSecretPath, 'utf8')).trim();
  const response = await request({
    method: 'POST',
    url: '/api/v1/setup/owner',
    headers: { origin: ORIGIN, [CSRF_HEADER]: opened.json<{ csrf_token: string }>().csrf_token },
    cookies: cookiesOf(opened),
    payload: {
      username: 'owner',
      password: 'synthetic-owner-passphrase',
      setup_secret: secret,
    },
  });
  const cookies = cookiesOf(response);
  return {
    session: cookies[SESSION_COOKIE] ?? '',
    csrf: response.json<{ csrf_token: string }>().csrf_token,
    csrfCookie: cookies[CSRF_COOKIE] ?? '',
  };
}

function asOwner(owner: OwnerSession, options: InjectOptions): Promise<LightMyRequestResponse> {
  const stateChanging = options.method !== undefined && options.method !== 'GET';
  return request({
    ...options,
    cookies: { [SESSION_COOKIE]: owner.session, [CSRF_COOKIE]: owner.csrfCookie },
    headers: {
      ...(stateChanging ? { origin: ORIGIN, [CSRF_HEADER]: owner.csrf } : {}),
      ...options.headers,
    },
  });
}

interface SpaceView {
  readonly id: string;
  readonly base_asset: { readonly id: string };
}

async function createSpace(owner: OwnerSession): Promise<SpaceView> {
  const response = await asOwner(owner, {
    method: 'POST',
    url: '/api/v1/spaces',
    payload: {
      name: 'Synthetic space',
      timezone: 'UTC',
      default_locale: 'en',
      base_asset: { code: 'EUR' },
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json<SpaceView>();
}

interface CreateAccountResult {
  readonly account_id: string;
}

interface AccountView {
  readonly id: string;
  readonly name: string;
  readonly account_type: string;
  readonly accounting_role: string;
  readonly normal_balance: string;
  readonly posting_sign_convention: string;
  readonly asset_policy: {
    readonly kind: string;
    readonly asset: {
      readonly id: string;
      readonly code: string;
      readonly kind: string;
      readonly decimal_places: number;
      readonly display_precision: number;
      readonly network: string | null;
      readonly contract_address: string | null;
    };
  };
  readonly version: number;
}

interface AccountPage {
  readonly accounts: readonly AccountView[];
  readonly next_cursor: string | null;
}

const ACCOUNT = {
  name: 'Synthetic account',
  account_type: 'bank',
  accounting_role: 'asset',
} as const;

it('organizes accounts atomically without changing financial identity and replays before stale checks', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const created = await createAccount(owner, space, 'organization-create');
  const id = created.json<CreateAccountResult>().account_id;
  const root = `/api/v1/spaces/${space.id}/accounts`;
  const payload = {
    expected_version: 1,
    name: 'Travel wallet',
    group_name: 'Trips',
    favorite: true,
  };
  const update = (key: string, body = payload, accountId = id) =>
    asOwner(owner, {
      method: 'POST',
      url: `${root}/${accountId}/organization`,
      headers: { 'idempotency-key': key },
      payload: body,
    });
  const saved = await update('organization-save');
  expect(saved.statusCode).toBe(200);
  expect((await update('organization-save')).json()).toEqual(saved.json());
  expect((await update('organization-stale')).statusCode).toBe(412);
  expect((await update('organization-save', { ...payload, name: 'Different' })).statusCode).toBe(
    409,
  );
  expect((await update('organization-foreign', payload, randomUUID())).statusCode).toBe(404);
  const otherSpace = await createArchivedSpaceForOwner();
  const foreignAccount = (
    await createAccount(owner, otherSpace, 'organization-other-space')
  ).json<CreateAccountResult>().account_id;
  expect((await update('organization-other', payload, foreignAccount)).statusCode).toBe(404);
  const account = (await asOwner(owner, { method: 'GET', url: `${root}/${id}` })).json<unknown>();
  expect(account).toMatchObject({
    id,
    name: 'Travel wallet',
    group_name: 'Trips',
    favorite: true,
    version: 2,
    accounting_role: 'asset',
    asset_policy: { asset: { id: space.base_asset.id } },
  });
  const list = await asOwner(owner, {
    method: 'GET',
    url: `${root}?search=Travel&favorite=true&group_name=Trips`,
  });
  expect(list.statusCode).toBe(200);
  expect(list.json<{ accounts: { id: string }[] }>().accounts.map((a) => a.id)).toEqual([id]);
  expect(
    (await asOwner(owner, { method: 'GET', url: `${root}?search=absent` })).json<{
      accounts: unknown[];
    }>().accounts,
  ).toEqual([]);
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query(
          'SELECT count(*)::text AS count FROM public.postings WHERE financial_space_id=$1',
          [space.id],
        )
      ).rows,
    ).toEqual([{ count: '0' }]);
    expect(
      (
        await client.query(
          "SELECT count(*)::text AS count FROM public.audit_events WHERE financial_space_id=$1 AND action='account.organization_updated'",
          [space.id],
        )
      ).rows,
    ).toEqual([{ count: '1' }]);
    expect(
      (
        await client.query(
          'SELECT count(*)::text AS count FROM public.outbox_events WHERE financial_space_id=$1',
          [space.id],
        )
      ).rows,
    ).toEqual([{ count: '2' }]);
  });
  for (let index = 0; index < 3; index++)
    await createAccount(owner, space, `organization-decoy-${index}`, { name: 'Unrelated account' });
  const second = (
    await createAccount(owner, space, 'organization-second')
  ).json<CreateAccountResult>().account_id;
  expect(
    (await update('organization-second-save', { ...payload, name: 'Travel reserve' }, second))
      .statusCode,
  ).toBe(200);
  const firstPage = (
    await asOwner(owner, {
      method: 'GET',
      url: `${root}?limit=1&search=travel&group_name=Trips&favorite=true`,
    })
  ).json<AccountPage>();
  expect(firstPage.accounts).toHaveLength(1);
  expect(firstPage.next_cursor).not.toBeNull();
  const secondPage = (
    await asOwner(owner, {
      method: 'GET',
      url: `${root}?limit=1&search=travel&group_name=Trips&favorite=true&cursor=${firstPage.next_cursor!}`,
    })
  ).json<AccountPage>();
  expect(secondPage.accounts).toHaveLength(1);
  expect(secondPage.next_cursor).toBeNull();
  expect([...firstPage.accounts, ...secondPage.accounts].map((a) => a.id)).toEqual(
    [id, second].sort(),
  );
  const clear = await asOwner(owner, {
    method: 'POST',
    url: `${root}/${id}/organization`,
    headers: { 'idempotency-key': 'organization-clear' },
    payload: { expected_version: 2, name: 'Travel wallet', group_name: null, favorite: false },
  });
  expect(clear.statusCode).toBe(200);
  expect(
    (await asOwner(owner, { method: 'GET', url: `${root}/${id}` })).json<unknown>(),
  ).toMatchObject({ group_name: null, favorite: false, version: 3 });
  const unfavorited = (
    await asOwner(owner, { method: 'GET', url: `${root}?search=travel&favorite=false` })
  ).json<AccountPage>();
  expect(unfavorited.accounts.map((a) => a.id)).toEqual([id]);
});

function createAccount(
  owner: OwnerSession,
  space: SpaceView,
  key: string,
  patch: Record<string, unknown> = {},
): Promise<LightMyRequestResponse> {
  return asOwner(owner, {
    method: 'POST',
    url: `/api/v1/spaces/${space.id}/accounts`,
    headers: { 'idempotency-key': key },
    payload: {
      ...ACCOUNT,
      asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
      ...patch,
    },
  });
}

async function ownerId(): Promise<string> {
  return withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<{ id: string }>(
      'SELECT id FROM public.users WHERE is_owner = true',
    );
    return result.rows[0]?.id ?? '';
  });
}

async function createArchivedSpaceForOwner(): Promise<SpaceView> {
  const spaceId = randomUUID();
  const assetId = randomUUID();
  const actorId = await ownerId();
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO public.assets
           (id, financial_space_id, code, kind, decimal_places, display_precision)
         VALUES ($1, $2, 'USD', 'fiat', 2, 2)`,
        [assetId, spaceId],
      );
      await client.query(
        `INSERT INTO public.financial_spaces
           (id, name, base_asset_id, timezone, default_locale, archived_at)
         VALUES ($1, 'Archived synthetic space', $2, 'UTC', 'en', now())`,
        [spaceId, assetId],
      );
      await client.query(
        `INSERT INTO public.financial_space_members (financial_space_id, user_id)
         VALUES ($1, $2)`,
        [spaceId, actorId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  });
  return { id: spaceId, base_asset: { id: assetId } };
}

async function assetCodes(): Promise<readonly string[]> {
  return withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<{ code: string }>(
      'SELECT code FROM public.assets ORDER BY code',
    );
    return result.rows.map((row) => row.code);
  });
}

async function producerCounts(): Promise<Record<string, string>> {
  return withSuperuser(database.superuserUrl, async (client) => {
    // The freshly created space contributes 58 template results and 58 audits.
    // Subtract only that fixed baseline so any later write remains visible.
    const result = await client.query<Record<string, string>>(
      `SELECT (SELECT count(*)::text FROM public.accounts) AS accounts,
              (SELECT (count(*) - 58)::text FROM public.mutation_results) AS results,
              (SELECT (count(*) - 58)::text FROM public.audit_events) AS audits,
              (SELECT count(*)::text FROM public.space_event_sequences) AS counters,
              (SELECT count(*)::text FROM public.outbox_events) AS events`,
    );
    return result.rows[0] ?? {};
  });
}

describe('account producer API', () => {
  it.each([
    ['cash', 'asset', 'debit'],
    ['bank', 'asset', 'debit'],
    ['generic', 'asset', 'debit'],
    ['generic', 'liability', 'credit'],
  ] as const)(
    'creates the allowed %s/%s pair and derives its %s normal balance',
    async (accountType, accountingRole, normalBalance) => {
      const owner = await bootstrapOwner();
      const space = await createSpace(owner);
      const created = await createAccount(
        owner,
        space,
        `account-pair-${accountType}-${accountingRole}`,
        {
          account_type: accountType,
          accounting_role: accountingRole,
        },
      );

      expect(created.statusCode).toBe(201);
      const result = created.json<CreateAccountResult>();
      const read = await asOwner(owner, {
        method: 'GET',
        url: `/api/v1/spaces/${space.id}/accounts/${result.account_id}`,
      });

      expect(read.statusCode).toBe(200);
      expect(read.json<AccountView>()).toMatchObject({
        account_type: accountType,
        accounting_role: accountingRole,
        normal_balance: normalBalance,
        posting_sign_convention: 'debit_positive',
      });
    },
  );

  it('identifies accounting_role when the requested type and role are incompatible', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);

    const response = await createAccount(owner, space, 'account-invalid-pair', {
      account_type: 'cash',
      accounting_role: 'liability',
    });

    expect(response.statusCode).toBe(422);
    expect(
      response.json<{ errors: readonly { pointer: string; code: string }[] }>().errors,
    ).toEqual([{ pointer: '/accounting_role', code: 'invalid' }]);
    expect(await producerCounts()).toEqual({
      accounts: '0',
      results: '0',
      audits: '0',
      counters: '0',
      events: '0',
    });
  });

  it('includes account type and role in the immutable command digest', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);
    const key = 'account-pair-digest';
    const first = await createAccount(owner, space, key, {
      account_type: 'generic',
      accounting_role: 'asset',
    });
    const changedRole = await createAccount(owner, space, key, {
      account_type: 'generic',
      accounting_role: 'liability',
    });

    expect([first.statusCode, changedRole.statusCode]).toEqual([201, 409]);
    expect(changedRole.json<{ code: string }>().code).toBe('idempotency_conflict');
  });

  it('lists accounts once in ascending UUID pages without producer effects', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);
    const created = await Promise.all([
      createAccount(owner, space, 'account-list-a', { name: 'List account A' }),
      createAccount(owner, space, 'account-list-b', { name: 'List account B' }),
      createAccount(owner, space, 'account-list-c', { name: 'List account C' }),
    ]);
    const expected = created
      .map((response) => response.json<CreateAccountResult>().account_id)
      .sort();
    const before = await producerCounts();

    const firstResponse = await asOwner(owner, {
      method: 'GET',
      url: `/api/v1/spaces/${space.id}/accounts?limit=2`,
    });
    expect(firstResponse.statusCode).toBe(200);
    const first = firstResponse.json<AccountPage>();
    expect(first.accounts.map(({ id }) => id)).toEqual(expected.slice(0, 2));
    expect(first.next_cursor).toBe(expected[1]);

    const secondResponse = await asOwner(owner, {
      method: 'GET',
      url: `/api/v1/spaces/${space.id}/accounts?limit=2&cursor=${first.next_cursor ?? ''}`,
    });
    expect(secondResponse.statusCode).toBe(200);
    const second = secondResponse.json<AccountPage>();
    expect(second.accounts.map(({ id }) => id)).toEqual(expected.slice(2));
    expect(second.next_cursor).toBeNull();
    expect(await producerCounts()).toEqual(before);
  });

  it('creates and reads one exact single-asset account through the public contract', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);

    const created = await asOwner(owner, {
      method: 'POST',
      url: `/api/v1/spaces/${space.id}/accounts`,
      headers: { 'idempotency-key': 'account-create-0001' },
      payload: {
        name: 'Synthetic account',
        account_type: 'bank',
        accounting_role: 'asset',
        asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
      },
    });

    expect(created.statusCode).toBe(201);
    const result = created.json<CreateAccountResult>();
    expect(Object.keys(result)).toEqual(['account_id']);
    expect(result.account_id).toMatch(/^[0-9a-f-]{36}$/);

    const read = await asOwner(owner, {
      method: 'GET',
      url: `/api/v1/spaces/${space.id}/accounts/${result.account_id}`,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json<AccountView>()).toMatchObject({
      id: result.account_id,
      name: 'Synthetic account',
      account_type: 'bank',
      accounting_role: 'asset',
      normal_balance: 'debit',
      posting_sign_convention: 'debit_positive',
      asset_policy: {
        kind: 'single_asset',
        asset: {
          id: space.base_asset.id,
          code: 'EUR',
          kind: 'fiat',
          decimal_places: 2,
          display_precision: 2,
          network: null,
          contract_address: null,
        },
      },
      version: 1,
    });
  });

  it('creates and reads an exact crypto identity with network and contract metadata', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);

    const created = await createAccount(owner, space, 'account-create-crypto', {
      name: 'Synthetic crypto account',
      asset_policy: {
        kind: 'single_asset',
        asset: {
          code: 'USDT',
          kind: 'crypto',
          decimal_places: 6,
          display_precision: 4,
          network: 'ethereum',
          contract_address: '0x1234567890abcdef',
        },
      },
    });

    expect(created.statusCode).toBe(201);
    const result = created.json<CreateAccountResult>();
    const read = await asOwner(owner, {
      method: 'GET',
      url: `/api/v1/spaces/${space.id}/accounts/${result.account_id}`,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json<AccountView>().asset_policy.asset).toMatchObject({
      code: 'USDT',
      kind: 'crypto',
      decimal_places: 6,
      display_precision: 4,
      network: 'ethereum',
      contract_address: '0x1234567890abcdef',
    });
    expect(await producerCounts()).toEqual({
      accounts: '1',
      results: '1',
      audits: '1',
      counters: '1',
      events: '1',
    });
  });

  it('rejects an invalid asset policy without any producer effect', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);

    const invalidPolicy = await createAccount(owner, space, 'account-create-invalid-policy', {
      asset_policy: { kind: 'multi_asset', asset_id: space.base_asset.id },
    });
    const invalidPrecision = await createAccount(owner, space, 'account-create-invalid-precision', {
      asset_policy: {
        kind: 'single_asset',
        asset: {
          code: 'BTC',
          kind: 'crypto',
          decimal_places: 8,
          display_precision: 9,
          network: 'bitcoin',
          contract_address: null,
        },
      },
    });

    expect(invalidPolicy.statusCode).toBe(400);
    expect(invalidPrecision.statusCode).toBe(422);
    expect(
      invalidPrecision.json<{ errors: readonly { pointer: string; code: string }[] }>().errors,
    ).toContainEqual({
      pointer: '/asset_policy/asset/display_precision',
      code: 'invalid',
    });
    expect(await producerCounts()).toEqual({
      accounts: '0',
      results: '0',
      audits: '0',
      counters: '0',
      events: '0',
    });
  });

  it('commits one safe result, audit reference, space sequence, and minimized event', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);

    const response = await createAccount(owner, space, 'account-create-producer');

    expect(response.statusCode).toBe(201);
    const result = response.json<CreateAccountResult>();
    expect(await producerCounts()).toEqual({
      accounts: '1',
      results: '1',
      audits: '1',
      counters: '1',
      events: '1',
    });
    const records = await withSuperuser(database.superuserUrl, async (client) => {
      const result = await client.query<{
        operation_id: string;
        request_digest: string;
        result_resource_type: string;
        result_resource_id: string;
        actor_type: string;
        action: string;
        target_type: string;
        target_id: string;
        source: string;
        safe_metadata: Record<string, unknown>;
        last_sequence: string;
        event_type: string;
        schema_version: number;
        sequence: string;
        resource_type: string;
        resource_id: string;
        payload: Record<string, unknown>;
      }>(
        `SELECT r.operation_id, r.request_digest, r.result_resource_type,
                r.result_resource_id, a.actor_type, a.action, a.target_type, a.target_id,
                a.source, a.safe_metadata, s.last_sequence::text, o.event_type,
                o.schema_version, o.sequence::text, o.resource_type,
                o.resource_id, o.payload
           FROM public.mutation_results r
           JOIN public.audit_events a
             ON a.financial_space_id = r.financial_space_id
            AND a.target_id = r.result_resource_id
           JOIN public.space_event_sequences s
             ON s.financial_space_id = r.financial_space_id
           JOIN public.outbox_events o
             ON o.financial_space_id = r.financial_space_id
            AND o.resource_id = r.result_resource_id`,
      );
      return result.rows[0];
    });
    expect(records).toMatchObject({
      operation_id: 'createAccount',
      result_resource_type: 'account',
      result_resource_id: result.account_id,
      actor_type: 'user',
      action: 'account.created',
      target_type: 'account',
      target_id: result.account_id,
      source: 'api',
      safe_metadata: { version: 1 },
      last_sequence: '1',
      event_type: 'account.updated',
      schema_version: 1,
      sequence: '1',
      resource_type: 'account',
      resource_id: result.account_id,
      payload: { state: 'active', version: 1 },
    });
    expect(records?.request_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(records?.safe_metadata ?? {}).sort()).toEqual(['version']);
    expect(Object.keys(records?.payload ?? {}).sort()).toEqual(['state', 'version']);
  });

  it('returns the recorded result for an identical replay without another effect', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);

    const first = await createAccount(owner, space, 'account-create-replay');
    const replay = await createAccount(owner, space, 'account-create-replay');

    expect([first.statusCode, replay.statusCode]).toEqual([201, 201]);
    expect(replay.json<CreateAccountResult>()).toEqual(first.json<CreateAccountResult>());
    expect(await producerCounts()).toEqual({
      accounts: '1',
      results: '1',
      audits: '1',
      counters: '1',
      events: '1',
    });
  });

  it('replays the immutable creation reference after current account and asset state change', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);
    const first = await createAccount(owner, space, 'account-create-original-result');
    const result = first.json<CreateAccountResult>();

    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        `UPDATE public.accounts
            SET name = 'Current synthetic account', version = version + 1, updated_at = now()
          WHERE financial_space_id = $1 AND id = $2`,
        [space.id, result.account_id],
      );
      await client.query(
        `UPDATE public.assets
            SET decimal_places = 4, display_precision = 4
          WHERE financial_space_id = $1 AND id = $2`,
        [space.id, space.base_asset.id],
      );
    });

    const replay = await createAccount(owner, space, 'account-create-original-result');
    expect(replay.statusCode).toBe(201);
    expect(replay.json<CreateAccountResult>()).toEqual(result);

    const current = await asOwner(owner, {
      method: 'GET',
      url: `/api/v1/spaces/${space.id}/accounts/${result.account_id}`,
    });
    expect(current.statusCode).toBe(200);
    expect(current.json<AccountView>()).toMatchObject({
      name: 'Current synthetic account',
      version: 2,
      asset_policy: { asset: { decimal_places: 4, display_precision: 4 } },
    });
    expect(await producerCounts()).toEqual({
      accounts: '1',
      results: '1',
      audits: '1',
      counters: '1',
      events: '1',
    });
  });

  it('lets concurrent identical commands converge on one recorded result', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);

    const [first, second] = await Promise.all([
      createAccount(owner, space, 'account-create-concurrent'),
      createAccount(owner, space, 'account-create-concurrent'),
    ]);

    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(second.json<CreateAccountResult>()).toEqual(first.json<CreateAccountResult>());
    expect(await producerCounts()).toEqual({
      accounts: '1',
      results: '1',
      audits: '1',
      counters: '1',
      events: '1',
    });
  });

  it('bounds a concurrent wait and identifies a command that is still in progress', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);
    const actorId = await ownerId();
    const key = 'account-create-held-lock';
    const lockKey = idempotencyLockKey({
      financialSpaceId: space.id,
      actorId,
      operationId: 'createAccount',
      idempotencyKeyHash: sha256(key),
    });
    const blocker = new pg.Client({ connectionString: database.runtimeUrl });
    await blocker.connect();
    await blocker.query('SELECT pg_advisory_lock($1::bigint)', [lockKey]);

    let response: LightMyRequestResponse;
    const startedAt = Date.now();
    try {
      response = await createAccount(owner, space, key);
    } finally {
      await blocker.query('SELECT pg_advisory_unlock($1::bigint)', [lockKey]);
      await blocker.end();
    }

    expect(Date.now() - startedAt).toBeLessThan(2_500);
    expect(response.statusCode).toBe(409);
    expect(response.headers['retry-after']).toBe('1');
    expect(response.json<{ code: string }>().code).toBe('idempotency_in_progress');
    expect(await producerCounts()).toEqual({
      accounts: '0',
      results: '0',
      audits: '0',
      counters: '0',
      events: '0',
    });
  });

  it('restores the transaction lock timeout before unrelated account work', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);
    const blocker = new pg.Client({ connectionString: database.superuserUrl });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM assets WHERE id = $1 FOR UPDATE', [space.base_asset.id]);

    let response: LightMyRequestResponse;
    try {
      const pending = createAccount(owner, space, 'account-create-unrelated-lock');
      await delay(1_250);
      await blocker.query('COMMIT');
      response = await pending;
    } finally {
      await blocker.query('ROLLBACK');
      await blocker.end();
    }

    expect(response.statusCode).toBe(201);
    expect(await producerCounts()).toEqual({
      accounts: '1',
      results: '1',
      audits: '1',
      counters: '1',
      events: '1',
    });
  });

  it('allocates one gap-free space sequence across concurrent distinct commands', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);

    const responses = await Promise.all([
      createAccount(owner, space, 'account-create-sequence-a', { name: 'Sequence account A' }),
      createAccount(owner, space, 'account-create-sequence-b', { name: 'Sequence account B' }),
    ]);

    expect(responses.map((response) => response.statusCode)).toEqual([201, 201]);
    const state = await withSuperuser(database.superuserUrl, async (client) => {
      const events = await client.query<{ sequence: string }>(
        'SELECT sequence::text FROM public.outbox_events ORDER BY sequence',
      );
      const counter = await client.query<{ last_sequence: string }>(
        'SELECT last_sequence::text FROM public.space_event_sequences WHERE financial_space_id = $1',
        [space.id],
      );
      return {
        sequences: events.rows.map((row) => row.sequence),
        lastSequence: counter.rows[0]?.last_sequence,
      };
    });
    expect(state).toEqual({ sequences: ['1', '2'], lastSequence: '2' });
    expect(await producerCounts()).toEqual({
      accounts: '2',
      results: '2',
      audits: '2',
      counters: '1',
      events: '2',
    });
  });

  it('scopes direct IDs and replay keys to their owning financial space', async () => {
    const owner = await bootstrapOwner();
    const active = await createSpace(owner);
    const archived = await createArchivedSpaceForOwner();
    const key = 'account-create-cross-space-scope';

    const first = await createAccount(owner, active, key);
    const second = await createAccount(owner, archived, key);
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    const firstResult = first.json<CreateAccountResult>();
    const secondResult = second.json<CreateAccountResult>();
    expect(secondResult.account_id).not.toBe(firstResult.account_id);

    const foreignReads = await Promise.all([
      asOwner(owner, {
        method: 'GET',
        url: `/api/v1/spaces/${active.id}/accounts/${secondResult.account_id}`,
      }),
      asOwner(owner, {
        method: 'GET',
        url: `/api/v1/spaces/${archived.id}/accounts/${firstResult.account_id}`,
      }),
    ]);
    expect(foreignReads.map((response) => response.statusCode)).toEqual([404, 404]);
    expect(await producerCounts()).toEqual({
      accounts: '2',
      results: '2',
      audits: '2',
      counters: '2',
      events: '2',
    });
  });

  it('rolls a losing concurrent asset prerequisite back on digest conflict', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);
    const definition = (code: string, network: string) => ({
      name: `${code} synthetic account`,
      asset_policy: {
        kind: 'single_asset',
        asset: {
          code,
          kind: 'crypto',
          decimal_places: 8,
          display_precision: 8,
          network,
          contract_address: null,
        },
      },
    });

    const responses = await Promise.all([
      createAccount(
        owner,
        space,
        'account-create-concurrent-conflict',
        definition('BTC', 'bitcoin'),
      ),
      createAccount(
        owner,
        space,
        'account-create-concurrent-conflict',
        definition('ETH', 'ethereum'),
      ),
    ]);

    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409]);
    expect(await producerCounts()).toEqual({
      accounts: '1',
      results: '1',
      audits: '1',
      counters: '1',
      events: '1',
    });
    const codes = await assetCodes();
    expect(codes).toHaveLength(2);
    expect(codes).toContain('EUR');
    expect(codes.filter((code) => code === 'BTC' || code === 'ETH')).toHaveLength(1);
  });

  it('rejects a reused key with a different digest without another effect', async () => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);
    await createAccount(owner, space, 'account-create-conflict');

    const conflict = await createAccount(owner, space, 'account-create-conflict', {
      name: 'Different synthetic account',
    });

    expect(conflict.statusCode).toBe(409);
    expect(conflict.json<{ code: string }>().code).toBe('idempotency_conflict');
    expect(await producerCounts()).toEqual({
      accounts: '1',
      results: '1',
      audits: '1',
      counters: '1',
      events: '1',
    });
  });

  it('rejects a foreign asset reference without any producer effect', async () => {
    const owner = await bootstrapOwner();
    const active = await createSpace(owner);
    const archived = await createArchivedSpaceForOwner();

    const response = await createAccount(owner, active, 'account-create-foreign-asset', {
      asset_policy: { kind: 'single_asset', asset: { id: archived.base_asset.id } },
    });

    expect(response.statusCode).toBe(422);
    expect(
      response.json<{ errors: readonly { pointer: string; code: string }[] }>().errors,
    ).toEqual([{ pointer: '/asset_policy/asset/id', code: 'invalid' }]);
    expect(await producerCounts()).toEqual({
      accounts: '0',
      results: '0',
      audits: '0',
      counters: '0',
      events: '0',
    });
  });

  it('database constraints reject foreign producer references and non-allowlisted data', async () => {
    const owner = await bootstrapOwner();
    const active = await createSpace(owner);
    const archived = await createArchivedSpaceForOwner();
    const first = await createAccount(owner, active, 'account-create-constraint-a');
    const second = await createAccount(owner, archived, 'account-create-constraint-b');
    const firstAccount = first.json<CreateAccountResult>().account_id;
    const secondAccount = second.json<CreateAccountResult>().account_id;

    await withSuperuser(database.superuserUrl, async (client) => {
      const actor = await ownerId();
      const outsider = await client.query<{ id: string }>(
        `INSERT INTO public.users (username, password_hash, is_owner)
         VALUES ('producer-outsider', '$argon2id$synthetic', false) RETURNING id`,
      );
      const results = await client.query<{ id: string; financial_space_id: string }>(
        `SELECT id, financial_space_id FROM public.mutation_results
          WHERE result_resource_id = ANY($1::uuid[])`,
        [[firstAccount, secondAccount]],
      );
      const firstResult = results.rows.find((row) => row.financial_space_id === active.id)?.id;
      const secondResult = results.rows.find((row) => row.financial_space_id === archived.id)?.id;
      expect(firstResult).toBeDefined();
      expect(secondResult).toBeDefined();

      const mutationSql = `
        INSERT INTO public.mutation_results
          (financial_space_id, actor_id, operation_id, idempotency_key_hash,
           request_digest, result_resource_type, result_resource_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7)`;
      const mutationBase = [
        active.id,
        actor,
        'createAccount',
        'a'.repeat(64),
        'b'.repeat(64),
        'account',
        firstAccount,
      ] as const;
      await expect(
        client.query(mutationSql, [...mutationBase.slice(0, 6), secondAccount]),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'mutation_results_account_fkey',
      });
      await expect(
        client.query(mutationSql, [active.id, outsider.rows[0]?.id, ...mutationBase.slice(2)]),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'mutation_results_actor_membership_fkey',
      });
      await expect(
        client.query(mutationSql, [
          active.id,
          actor,
          'unexpectedOperation',
          'c'.repeat(64),
          'd'.repeat(64),
          'account',
          firstAccount,
        ]),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'mutation_results_variant_check',
      });
      await expect(
        client.query(mutationSql, [
          active.id,
          actor,
          'createAccount',
          'e'.repeat(64),
          'f'.repeat(64),
          'unexpected_resource',
          firstAccount,
        ]),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'mutation_results_variant_check',
      });

      const auditSql = `
        INSERT INTO public.audit_events
          (financial_space_id, actor_type, actor_id, action, target_type, target_id,
           source, correlation_id, safe_metadata)
        VALUES ($1, 'user', $2, $3, 'account', $4, 'api', $5, $6)`;
      await expect(
        client.query(auditSql, [
          active.id,
          actor,
          'account.created',
          firstAccount,
          secondResult,
          { version: 1 },
        ]),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'audit_events_correlation_fkey',
      });
      await expect(
        client.query(auditSql, [
          active.id,
          actor,
          'account.created',
          secondAccount,
          firstResult,
          { version: 1 },
        ]),
      ).rejects.toMatchObject({ code: '23503', constraint: 'audit_events_account_fkey' });
      await expect(
        client.query(auditSql, [
          active.id,
          outsider.rows[0]?.id,
          'account.created',
          firstAccount,
          firstResult,
          { version: 1 },
        ]),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'audit_events_actor_membership_fkey',
      });
      await expect(
        client.query(auditSql, [
          active.id,
          actor,
          'unexpected.action',
          firstAccount,
          firstResult,
          { version: 1 },
        ]),
      ).rejects.toMatchObject({ code: '23514', constraint: 'audit_events_action_check' });
      await expect(
        client.query(auditSql, [
          active.id,
          actor,
          'account.created',
          firstAccount,
          firstResult,
          { version: 1, unexpected: true },
        ]),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'audit_events_safe_metadata_check',
      });

      const outboxSql = `
        INSERT INTO public.outbox_events
          (financial_space_id, event_type, schema_version, sequence, actor_id,
           correlation_id, resource_type, resource_id, payload)
        VALUES ($1, $2, 1, $3, $4, $5, 'account', $6, $7)`;
      await expect(
        client.query(outboxSql, [
          active.id,
          'account.updated',
          900,
          actor,
          secondResult,
          firstAccount,
          { state: 'active', version: 1 },
        ]),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'outbox_events_correlation_fkey',
      });
      await expect(
        client.query(outboxSql, [
          active.id,
          'account.updated',
          901,
          actor,
          firstResult,
          secondAccount,
          { state: 'active', version: 1 },
        ]),
      ).rejects.toMatchObject({ code: '23503', constraint: 'outbox_events_account_fkey' });
      await expect(
        client.query(outboxSql, [
          active.id,
          'account.updated',
          902,
          outsider.rows[0]?.id,
          firstResult,
          firstAccount,
          { state: 'active', version: 1 },
        ]),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'outbox_events_actor_membership_fkey',
      });
      await expect(
        client.query(outboxSql, [
          active.id,
          'unexpected.event',
          903,
          actor,
          firstResult,
          firstAccount,
          { state: 'active', version: 1 },
        ]),
      ).rejects.toMatchObject({ code: '23514', constraint: 'outbox_events_variant_check' });
      await expect(
        client.query(outboxSql, [
          active.id,
          'account.updated',
          904,
          actor,
          firstResult,
          firstAccount,
          { state: 'active', version: 1, unexpected: true },
        ]),
      ).rejects.toMatchObject({ code: '23514', constraint: 'outbox_events_variant_check' });
    });
  });

  it.each(['mutation_results', 'audit_events', 'space_event_sequences', 'outbox_events'])(
    'rolls every producer effect back when %s refuses its write',
    async (table) => {
      const owner = await bootstrapOwner();
      const space = await createSpace(owner);
      await withSuperuser(database.superuserUrl, async (client) => {
        await client.query(`REVOKE INSERT ON public.${table} FROM valtally_runtime`);
      });

      const refused = await createAccount(owner, space, `account-create-failed-${table}`, {
        asset_policy: {
          kind: 'single_asset',
          asset: {
            code: 'BTC',
            kind: 'crypto',
            decimal_places: 8,
            display_precision: 8,
            network: 'bitcoin',
            contract_address: null,
          },
        },
      });

      expect(refused.statusCode).toBe(500);
      expect(await producerCounts()).toEqual({
        accounts: '0',
        results: '0',
        audits: '0',
        counters: '0',
        events: '0',
      });
      expect(await assetCodes()).toEqual(['EUR']);
      expect(fixture.captured.text()).not.toContain(ACCOUNT.name);
      expect(fixture.captured.text()).not.toContain(`account-create-failed-${table}`);
    },
  );
});

it('labels assets and reversibly archives accounts with atomic replay and unchanged identities', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const created = await createAccount(owner, space, 'personal-setup');
  const id = created.json<{ account_id: string }>().account_id;
  const prefix = `/api/v1/spaces/${space.id}`;
  const label = { expected_version: 1, display_name: 'Travel unit', short_designation: 'TRV' };
  const labelRequest = {
    method: 'POST' as const,
    url: `${prefix}/assets/${space.base_asset.id}/presentation`,
    headers: { 'idempotency-key': 'label-1' },
    payload: label,
  };
  expect((await asOwner(owner, labelRequest)).statusCode).toBe(200);
  expect((await asOwner(owner, labelRequest)).statusCode).toBe(200);
  const assets = await asOwner(owner, { url: `${prefix}/assets` });
  expect(assets.json<{ assets: unknown[] }>().assets).toEqual([
    expect.objectContaining({
      id: space.base_asset.id,
      code: 'EUR',
      decimal_places: 2,
      display_name: 'Travel unit',
      short_designation: 'TRV',
      presentation_version: 2,
    }),
  ]);
  expect(
    (await asOwner(owner, { ...labelRequest, headers: { 'idempotency-key': 'label-stale' } }))
      .statusCode,
  ).toBe(412);
  const archive = {
    method: 'POST' as const,
    url: `${prefix}/accounts/${id}/archive`,
    headers: { 'idempotency-key': 'archive-1' },
    payload: { expected_version: 1, archived: true },
  };
  expect((await asOwner(owner, archive)).statusCode).toBe(200);
  expect((await asOwner(owner, archive)).statusCode).toBe(200);
  expect(
    (await asOwner(owner, { url: `${prefix}/accounts?state=active` })).json<{
      accounts: unknown[];
    }>().accounts,
  ).toEqual([]);
  expect(
    (await asOwner(owner, { url: `${prefix}/accounts?state=archived` })).json<{
      accounts: unknown[];
    }>().accounts,
  ).toEqual([expect.objectContaining({ id, archived: true, version: 2 })]);
  expect(
    (
      await asOwner(owner, {
        ...archive,
        headers: { 'idempotency-key': 'restore-1' },
        payload: { expected_version: 2, archived: false },
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await asOwner(owner, { url: `${prefix}/accounts?state=active` })).json<{
      accounts: unknown[];
    }>().accounts,
  ).toEqual([
    expect.objectContaining({
      id,
      archived: false,
      version: 3,
      asset_policy: expect.objectContaining({
        asset: expect.objectContaining({ code: 'EUR', display_name: 'Travel unit' }) as unknown,
      }) as unknown,
    }),
  ]);
  expect(await producerCounts()).toMatchObject({
    accounts: '1',
    results: '4',
    audits: '4',
    events: '4',
  });
});

it('rolls back label and archive changes when their atomic outbox write fails', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const id = (await createAccount(owner, space, 'rollback-setup')).json<{ account_id: string }>()
    .account_id;
  const before = await producerCounts();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      `CREATE FUNCTION public.synthetic_refuse_setup_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic event refusal'; END $$; CREATE TRIGGER synthetic_refuse_setup_event BEFORE INSERT ON public.outbox_events FOR EACH ROW EXECUTE FUNCTION public.synthetic_refuse_setup_event();`,
    ),
  );
  for (const [path, payload] of [
    [
      `assets/${space.base_asset.id}/presentation`,
      { expected_version: 1, display_name: 'Synthetic rejected label', short_designation: 'NO' },
    ],
    [`accounts/${id}/archive`, { expected_version: 1, archived: true }],
    [
      `accounts/${id}/organization`,
      {
        expected_version: 1,
        name: 'Synthetic rejected name',
        group_name: 'Rejected',
        favorite: true,
      },
    ],
  ] as const) {
    const response = await asOwner(owner, {
      method: 'POST',
      url: `/api/v1/spaces/${space.id}/${path}`,
      headers: { 'idempotency-key': 'rollback' },
      payload,
    });
    expect(response.statusCode).toBe(500);
    expect(await producerCounts()).toEqual(before);
  }
  const current = await asOwner(owner, { url: `/api/v1/spaces/${space.id}/accounts/${id}` });
  expect(current.json()).toMatchObject({
    archived: false,
    name: ACCOUNT.name,
    group_name: null,
    favorite: false,
    version: 1,
    asset_policy: { asset: { code: 'EUR', display_name: null, presentation_version: 1 } },
  });
});

it.each(['categories', 'tags'] as const)(
  'manages %s with versioned replay, archive filtering and atomic references',
  async (kind) => {
    const owner = await bootstrapOwner();
    const space = await createSpace(owner);
    const id = randomUUID();
    await withSuperuser(database.superuserUrl, async (client) => {
      if (kind === 'categories')
        await client.query(
          'INSERT INTO public.categories (id,financial_space_id,name,direction) VALUES ($1,$2,$3,$4)',
          [id, space.id, 'Synthetic reference', 'expense'],
        );
      else
        await client.query(
          'INSERT INTO public.tags (id,financial_space_id,name) VALUES ($1,$2,$3)',
          [id, space.id, 'Synthetic reference'],
        );
    });
    const root = `/api/v1/spaces/${space.id}/${kind}`;
    const payload = { expected_version: 1, name: 'Renamed % reference', archived: true };
    const update = (key: string, body = payload, resourceId = id) =>
      asOwner(owner, {
        method: 'POST',
        url: `${root}/${resourceId}/configuration`,
        headers: { 'idempotency-key': key },
        payload: body,
      });
    const saved = await update('reference-save');
    expect(saved.statusCode).toBe(200);
    expect((await update('reference-save')).json()).toEqual(saved.json());
    expect((await update('reference-stale')).statusCode).toBe(412);
    expect((await update('reference-save', { ...payload, name: 'Changed' })).statusCode).toBe(409);
    expect((await update('reference-missing', payload, randomUUID())).statusCode).toBe(404);
    const foreignSpace = await createArchivedSpaceForOwner();
    const foreignId = randomUUID();
    await withSuperuser(database.superuserUrl, async (client) => {
      if (kind === 'categories')
        await client.query(
          'INSERT INTO public.categories(id,financial_space_id,name,direction) VALUES($1,$2,$3,$4)',
          [foreignId, foreignSpace.id, 'Foreign reference', 'expense'],
        );
      else
        await client.query('INSERT INTO public.tags(id,financial_space_id,name) VALUES($1,$2,$3)', [
          foreignId,
          foreignSpace.id,
          'Foreign reference',
        ]);
    });
    expect((await update('reference-foreign', payload, foreignId)).statusCode).toBe(404);
    expect((await asOwner(owner, { url: `${root}/${foreignId}` })).statusCode).toBe(404);
    const archived = await asOwner(owner, { url: `${root}?state=archived&search=%25&limit=1` });
    expect(archived.json<Record<string, unknown[]>>()[kind]).toEqual([
      expect.objectContaining({ id, name: payload.name, archived: true, version: 2 }),
    ]);
    const active = (await asOwner(owner, { url: `${root}?state=active` })).json<
      Record<string, { id: string }[]>
    >()[kind];
    expect(active).toHaveLength(kind === 'categories' ? 58 : 0);
    expect(active).not.toContainEqual(expect.objectContaining({ id }));
    expect((await asOwner(owner, { url: `${root}/${id}` })).json()).toMatchObject({
      id,
      archived: true,
      version: 2,
    });
    expect(
      (await update('reference-return', { ...payload, expected_version: 2, archived: false }))
        .statusCode,
    ).toBe(200);
    await withSuperuser(database.superuserUrl, async (client) => {
      const result = await client.query(
        'SELECT count(*)::text AS count FROM public.outbox_events WHERE financial_space_id=$1 AND resource_id=$2',
        [space.id, id],
      );
      expect(result.rows).toEqual([{ count: '2' }]);
      await client.query(
        "CREATE FUNCTION public.fail_reference_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic outbox failure'; END $$",
      );
      await client.query(
        'CREATE TRIGGER fail_reference_outbox BEFORE INSERT ON public.outbox_events FOR EACH ROW EXECUTE FUNCTION public.fail_reference_outbox()',
      );
    });
    expect(
      (await update('reference-rollback', { ...payload, expected_version: 3 })).statusCode,
    ).toBe(500);
    expect((await asOwner(owner, { url: `${root}/${id}` })).json()).toMatchObject({
      id,
      archived: false,
      version: 3,
    });
  },
);

it('creates and moves direct service accounts without creating wallets or imposing wallet currency uniqueness', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const root = `/api/v1/spaces/${space.id}`;
  const save = (path: string, payload: object, key: string = randomUUID()) =>
    asOwner(owner, {
      method: 'POST',
      url: `${root}/${path}`,
      headers: { 'idempotency-key': key },
      payload,
    });
  const service = randomUUID(),
    wallet = randomUUID();
  const parent = { name: 'Synthetic bank', kind: 'bank', provider: 'kucoin', archived: false };
  expect(
    (await save(`services/${service}/configuration`, { ...parent, expected_version: 0 }))
      .statusCode,
  ).toBe(200);
  const body = {
    ...ACCOUNT,
    service_id: service,
    asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
  };
  const first = await save('accounts', body, 'direct-create');
  expect(first.statusCode).toBe(201);
  const id = first.json<CreateAccountResult>().account_id;
  expect((await save('accounts', body, 'direct-create')).json()).toEqual(first.json());
  expect(
    (await save('accounts', { ...body, service_id: randomUUID() }, 'direct-create')).statusCode,
  ).toBe(409);
  expect((await save('accounts', { ...body, name: 'Second EUR account' })).statusCode).toBe(201);
  expect((await asOwner(owner, { url: `${root}/wallets` })).json()).toMatchObject({ items: [] });
  const read = async () =>
    (await asOwner(owner, { url: `${root}/accounts/${id}` })).json<unknown>();
  expect(await read()).toMatchObject({
    wallet_id: null,
    service_id: service,
    icon_url: expect.any(String) as unknown,
  });
  const org = (expected_version: number, placement: object) =>
    save(`accounts/${id}/organization`, {
      expected_version,
      name: ACCOUNT.name,
      group_name: null,
      favorite: true,
      ...placement,
    });
  expect((await org(1, {})).statusCode).toBe(200);
  expect(await read()).toMatchObject({ service_id: service });
  expect(
    (
      await save(`wallets/${wallet}/configuration`, {
        expected_version: 0,
        name: 'Synthetic wallet',
        kind: 'bank',
        archived: false,
        service_id: service,
      })
    ).statusCode,
  ).toBe(200);
  expect((await org(2, { wallet_id: wallet, service_id: service })).statusCode).toBe(422);
  expect(
    (await save(`accounts/${id}/wallet`, { expected_version: 2, wallet_id: wallet })).statusCode,
  ).toBe(200);
  expect(await read()).toMatchObject({ wallet_id: wallet, service_id: null });
  expect((await org(3, { service_id: service })).statusCode).toBe(200);
  expect(await read()).toMatchObject({ wallet_id: null, service_id: service });
  expect((await org(4, { service_id: null })).statusCode).toBe(200);
  expect(await read()).toMatchObject({ wallet_id: null, service_id: null });
  expect(
    (
      await save(`services/${service}/configuration`, {
        ...parent,
        expected_version: 1,
        archived: true,
      })
    ).statusCode,
  ).toBe(200);
  expect((await save('accounts', body)).statusCode).toBe(422);
  expect((await org(5, { service_id: service })).statusCode).toBe(422);
  expect((await save('accounts', { ...body, service_id: randomUUID() })).statusCode).toBe(404);
});

it('creates a service and wallet, attaches an existing account without changing its asset, and replays structural commands', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const account = (await createAccount(owner, space, 'wallet-account')).json<CreateAccountResult>()
    .account_id;
  const root = `/api/v1/spaces/${space.id}`;
  const save = (path: string, payload: object, key: string = randomUUID()) =>
    asOwner(owner, {
      method: 'POST',
      url: `${root}/${path}`,
      headers: { 'idempotency-key': key },
      payload,
    });
  const serviceId = randomUUID();
  const service = {
    expected_version: 0,
    name: 'KuCoin personal',
    provider: 'kucoin',
    kind: 'exchange',
    archived: false,
  };
  const created = await save(`services/${serviceId}/configuration`, service, 'service-create');
  expect(created.statusCode).toBe(200);
  expect(
    (await save(`services/${serviceId}/configuration`, service, 'service-create')).json(),
  ).toEqual(created.json());
  expect((await save(`services/${serviceId}/configuration`, service)).statusCode).toBe(412);
  const walletId = randomUUID();
  expect(
    (
      await save(`wallets/${walletId}/configuration`, {
        expected_version: 0,
        name: 'Spot',
        service_id: serviceId,
        kind: 'custodial',
        archived: false,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await save(`accounts/${account}/wallet`, { expected_version: 1, wallet_id: walletId }))
      .statusCode,
  ).toBe(200);
  const read = await asOwner(owner, { method: 'GET', url: `${root}/accounts/${account}` });
  expect(read.json()).toMatchObject({
    id: account,
    wallet_id: walletId,
    icon_url: expect.stringMatching(/^\/assets\/service-icons\/[a-f0-9]{64}\.png$/) as unknown,
    version: 2,
    asset_policy: { asset: { id: space.base_asset.id } },
  });
  const wallets = await asOwner(owner, { method: 'GET', url: `${root}/wallets` });
  expect(wallets.statusCode).toBe(200);
  expect(wallets.json()).toMatchObject({
    items: [{ id: walletId, service_id: serviceId, name: 'Spot' }],
    next_cursor: null,
  });
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query(
          'SELECT count(*)::text AS count FROM public.postings WHERE financial_space_id=$1',
          [space.id],
        )
      ).rows,
    ).toEqual([{ count: '0' }]);
  });
  const unbound = await createAccount(owner, space, 'unbound-icon-account', {
    name: 'Synthetic cash',
    account_type: 'cash',
  });
  expect(unbound.statusCode).toBe(201);
  const unboundId = unbound.json<CreateAccountResult>().account_id;
  const command = {
    source_account_id: account,
    destination_account_id: unboundId,
    source_amount: { asset_id: space.base_asset.id, quantity: '12.34' },
    destination_amount: { asset_id: space.base_asset.id, quantity: '12.34' },
    effective_date: '2020-01-01',
  };
  const preview = await save('transfers/preview', command);
  expect(preview.statusCode).toBe(200);
  const committed = await save('transfers/commit', {
    command,
    receipt: preview.json<{ receipt: string }>().receipt,
  });
  expect(committed.statusCode).toBe(201);
  const icon = serviceCatalog.find((provider) => provider.code === 'kucoin')!.icon_url;
  const journal = await asOwner(owner, { url: `${root}/journal` });
  expect(journal.statusCode).toBe(200);
  const legs = [
    {
      account_id: account,
      account_icon_url: icon,
      asset: { id: space.base_asset.id },
      quantity: '-12.34',
    },
    {
      account_id: unboundId,
      account_icon_url: null,
      asset: { id: space.base_asset.id },
      quantity: '12.34',
    },
  ];
  expect(journal.json()).toMatchObject({ operations: [{ kind: 'transfer', legs }] });
  expect(
    (await save(`accounts/${account}/wallet`, { expected_version: 2, wallet_id: null })).statusCode,
  ).toBe(200);
  const detached = await asOwner(owner, { url: `${root}/journal` });
  expect(detached.statusCode).toBe(200);
  expect(detached.json()).toMatchObject({
    operations: [
      { kind: 'transfer', legs: legs.map((leg) => ({ ...leg, account_icon_url: null })) },
    ],
  });
});

it('rejects foreign and archived wallet parents, duplicate addresses and stale reference edits', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const foreignSpace = await createArchivedSpaceForOwner();
  const root = `/api/v1/spaces/${space.id}`;
  const save = (path: string, payload: object, prefix = root) =>
    asOwner(owner, {
      method: 'POST',
      url: `${prefix}/${path}`,
      headers: { 'idempotency-key': randomUUID() },
      payload,
    });
  const foreignId = randomUUID();
  const body = {
    expected_version: 0,
    name: 'Standalone',
    service_id: null,
    kind: 'self_custody',
    archived: false,
  };
  expect(
    (await save(`wallets/${foreignId}/configuration`, body, `/api/v1/spaces/${foreignSpace.id}`))
      .statusCode,
  ).toBe(200);
  const account = (
    await createAccount(owner, space, 'wallet-cross-space')
  ).json<CreateAccountResult>().account_id;
  expect(
    (await save(`accounts/${account}/wallet`, { expected_version: 1, wallet_id: foreignId }))
      .statusCode,
  ).toBe(404);
  const walletId = randomUUID();
  expect((await save(`wallets/${walletId}/configuration`, body)).statusCode).toBe(200);
  const address = {
    expected_version: 0,
    name: 'Public receiving address',
    wallet_id: walletId,
    kind: 'address',
    network: 'ethereum',
    address: '0x1111111111111111111111111111111111111111',
    last_four: null,
    archived: false,
  };
  const addressId = randomUUID();
  expect((await save(`wallet-references/${addressId}/configuration`, address)).statusCode).toBe(
    200,
  );
  expect((await save(`wallet-references/${randomUUID()}/configuration`, address)).statusCode).toBe(
    422,
  );
  expect(
    (
      await save(`wallet-references/${addressId}/configuration`, {
        ...address,
        expected_version: 9,
      })
    ).statusCode,
  ).toBe(412);
  expect(
    (
      await save(`wallet-references/${randomUUID()}/configuration`, {
        ...address,
        kind: 'card',
        last_four: '1234567890123456',
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await save(`wallets/${walletId}/configuration`, {
        ...body,
        expected_version: 1,
        archived: true,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await save(`accounts/${account}/wallet`, { expected_version: 1, wallet_id: walletId }))
      .statusCode,
  ).toBe(422);
  expect(
    (
      await save(`wallet-references/${randomUUID()}/configuration`, {
        ...address,
        address: '0x2222222222222222222222222222222222222222',
      })
    ).statusCode,
  ).toBe(422);
});

it('rolls structural writes and producer records back together when outbox persistence fails', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(`CREATE FUNCTION public.reject_structure_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='service.updated' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER reject_structure_event BEFORE INSERT ON public.outbox_events FOR EACH ROW EXECUTE FUNCTION public.reject_structure_event()`);
  });
  const response = await asOwner(owner, {
    method: 'POST',
    url: `/api/v1/spaces/${space.id}/services/${randomUUID()}/configuration`,
    headers: { 'idempotency-key': 'atomic-structure' },
    payload: {
      expected_version: 0,
      name: 'Synthetic service',
      provider: 'kucoin',
      kind: 'exchange',
      archived: false,
    },
  });
  expect(response.statusCode).toBe(500);
  await withSuperuser(database.superuserUrl, async (client) => {
    for (const table of [
      'financial_services',
      'mutation_results',
      'audit_events',
      'outbox_events',
      'space_event_sequences',
    ]) {
      expect(
        (
          await client.query(
            `SELECT count(*)::text AS count FROM public.${table} WHERE financial_space_id=$1`,
            [space.id],
          )
        ).rows,
      ).toEqual([
        { count: table === 'mutation_results' ? '58' : table === 'audit_events' ? '58' : '0' },
      ]);
    }
  });
});

it('lists nil IDs and gates new parent attachments independently of child archive state', async () => {
  const owner = await bootstrapOwner(),
    space = await createSpace(owner),
    root = `/api/v1/spaces/${space.id}`;
  const save = (path: string, payload: object) =>
    asOwner(owner, {
      method: 'POST',
      url: `${root}/${path}`,
      headers: { 'idempotency-key': randomUUID() },
      payload,
    });
  const nil = '00000000-0000-0000-0000-000000000000',
    other = randomUUID(),
    wallet = randomUUID();
  const service = {
    name: 'Synthetic service',
    provider: 'kucoin',
    kind: 'exchange',
    expected_version: 0,
    archived: false,
  };
  expect((await save(`services/${nil}/configuration`, service)).statusCode).toBe(200);
  expect((await save(`services/${other}/configuration`, service)).statusCode).toBe(200);
  const listed = (await asOwner(owner, { method: 'GET', url: `${root}/services?limit=1` })).json<{
    items: { id: string }[];
    next_cursor: string;
  }>();
  expect(listed.items[0]?.id).toBe(nil);
  expect(listed.next_cursor).toBe(nil);
  expect(
    (await asOwner(owner, { method: 'GET', url: `${root}/services?cursor=${nil}` })).json<{
      items: { id: string }[];
    }>().items[0]?.id,
  ).toBe(other);
  const body = {
    name: 'Spot',
    kind: 'custodial',
    service_id: nil,
    expected_version: 0,
    archived: false,
  };
  expect((await save(`wallets/${wallet}/configuration`, body)).statusCode).toBe(200);
  expect(
    (
      await save(`services/${other}/configuration`, {
        ...service,
        expected_version: 1,
        archived: true,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await save(`wallets/${wallet}/configuration`, {
        ...body,
        expected_version: 1,
        service_id: other,
        archived: true,
      })
    ).statusCode,
  ).toBe(422);
  expect(
    (
      await save(`services/${nil}/configuration`, {
        ...service,
        expected_version: 1,
        archived: true,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await save(`wallets/${wallet}/configuration`, {
        ...body,
        expected_version: 1,
        name: 'Renamed existing child',
      })
    ).statusCode,
  ).toBe(200);
});

it('preserves posted financial history through membership changes and atomically creates wallet accounts', async () => {
  const owner = await bootstrapOwner(),
    space = await createSpace(owner),
    root = `/api/v1/spaces/${space.id}`;
  const save = (path: string, payload: object, key: string = randomUUID()) =>
    asOwner(owner, {
      method: 'POST',
      url: `${root}/${path}`,
      headers: { 'idempotency-key': key },
      payload,
    });
  const account = (await createAccount(owner, space, 'history-wallet')).json<CreateAccountResult>()
    .account_id;
  const command = {
    amount: { asset_id: space.base_asset.id, quantity: '123.45' },
    effective_date: '2026-01-01',
  };
  const preview = await save(`accounts/${account}/opening/preview`, command);
  expect(preview.statusCode).toBe(200);
  const receipt = preview.json<{ receipt: string }>().receipt;
  expect((await save(`accounts/${account}/opening/commit`, { command, receipt })).statusCode).toBe(
    201,
  );
  const snapshot = () =>
    withSuperuser(
      database.superuserUrl,
      async (client) =>
        (
          await client.query<{ postings: unknown; revisions: unknown }>(
            `SELECT (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.postings p WHERE financial_space_id=$1) AS postings,(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.journal_entry_revisions r WHERE financial_space_id=$1) AS revisions`,
            [space.id],
          )
        ).rows,
    );
  const before = await snapshot();
  const wallet = randomUUID(),
    other = randomUUID(),
    body = {
      name: 'Synthetic wallet',
      service_id: null,
      kind: 'self_custody',
      expected_version: 0,
      archived: false,
    };
  expect((await save(`wallets/${wallet}/configuration`, body)).statusCode).toBe(200);
  expect((await save(`wallets/${other}/configuration`, body)).statusCode).toBe(200);
  for (const [version, wallet_id] of [
    [1, wallet],
    [2, other],
    [3, null],
  ] as const)
    expect(
      (await save(`accounts/${account}/wallet`, { expected_version: version, wallet_id }))
        .statusCode,
    ).toBe(200);
  expect(await snapshot()).toEqual(before);
  const balance = await asOwner(owner, {
    method: 'GET',
    url: `${root}/accounts/${account}/balance`,
  });
  expect(balance.statusCode).toBe(200);
  expect(balance.json()).toMatchObject({ quantity: '123.45' });
  const assetBody = {
    name: 'Synthetic wallet EUR',
    account_type: 'generic',
    accounting_role: 'asset',
    asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
  };
  // A public ordinary-account key cannot alias the wallet-account operation.
  const ordinary = await save('accounts', assetBody, 'wallet-create-atomic');
  expect(ordinary.statusCode).toBe(201);
  const created = await save(`wallets/${wallet}/accounts`, assetBody, 'wallet-create-atomic');
  expect(created.json()).not.toEqual(ordinary.json());
  expect(created.statusCode).toBe(201);
  expect(
    (await save(`wallets/${wallet}/accounts`, assetBody, 'wallet-create-atomic')).json(),
  ).toEqual(created.json());
  expect((await save(`wallets/${wallet}/accounts`, assetBody)).statusCode).toBe(422);
  expect(
    (await save(`accounts/${account}/wallet`, { expected_version: 4, wallet_id: wallet }))
      .statusCode,
  ).toBe(422);
  const owned = (await asOwner(owner, { method: 'GET', url: `${root}/accounts?limit=200` })).json<{
    accounts: unknown[];
  }>();
  expect(owned.accounts).toHaveLength(3);
  expect(await snapshot()).toEqual(before);
});

it('waits for the Ledger lock before reserving a wallet account outbox sequence', async () => {
  const owner = await bootstrapOwner(),
    space = await createSpace(owner),
    wallet = randomUUID();
  const root = `/api/v1/spaces/${space.id}`;
  expect(
    (
      await asOwner(owner, {
        method: 'POST',
        url: `${root}/wallets/${wallet}/configuration`,
        headers: { 'idempotency-key': randomUUID() },
        payload: {
          expected_version: 0,
          name: 'Synthetic lock wallet',
          archived: false,
          service_id: null,
          kind: 'self_custody',
        },
      })
    ).statusCode,
  ).toBe(200);
  const blocker = new pg.Client({ connectionString: database.superuserUrl });
  await blocker.connect();
  let pending: Promise<LightMyRequestResponse> | undefined;
  try {
    await blocker.query('BEGIN');
    await blocker.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,hashtextextended('valtally/opening-ledger/v1',0)))",
      [space.id],
    );
    pending = asOwner(owner, {
      method: 'POST',
      url: `${root}/wallets/${wallet}/accounts`,
      headers: { 'idempotency-key': randomUUID() },
      payload: {
        name: 'Synthetic concurrent account',
        account_type: 'generic',
        accounting_role: 'asset',
        asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
      },
    });
    let waiting = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const locks = await blocker.query<{ waiting: boolean }>(
        "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())) AS waiting",
      );
      if (locks.rows[0]?.waiting) {
        waiting = true;
        break;
      }
      await delay(10);
    }
    expect(waiting).toBe(true);
    // An opening/configuration writer must still be able to reserve the sequence.
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('BEGIN');
      try {
        await client.query(
          'SELECT last_sequence FROM public.space_event_sequences WHERE financial_space_id=$1 FOR UPDATE NOWAIT',
          [space.id],
        );
      } finally {
        await client.query('ROLLBACK');
      }
    });
  } finally {
    await blocker.query('ROLLBACK');
    await blocker.end();
    if (pending) expect((await pending).statusCode).toBe(201);
  }
});

it('searches shared and custom providers, pages without gaps and names instances independently', async () => {
  const owner = await bootstrapOwner(),
    space = await createSpace(owner),
    other = await createArchivedSpaceForOwner();
  const root = `/api/v1/spaces/${space.id}`;
  const read = (suffix: string, prefix = root) =>
    asOwner(owner, { method: 'GET', url: `${prefix}/${suffix}` });
  const providerId = randomUUID(),
    code = `custom.${providerId}`;
  const config = {
    expected_version: 0,
    name: 'Synthetic Community Bank',
    kind: 'bank',
    archived: false,
  };
  const save = (suffix: string, payload: object, key = randomUUID(), prefix = root) =>
    asOwner(owner, {
      method: 'POST',
      url: `${prefix}/${suffix}`,
      headers: { 'idempotency-key': key },
      payload,
    });
  const path = `service-providers/${providerId}/configuration`,
    key = randomUUID();
  const first = await save(path, config, key);
  expect(first.statusCode).toBe(200);
  expect((await save(path, config, key)).json()).toEqual(first.json());
  expect((await save(path, config)).statusCode).toBe(412);
  expect((await save(path, { ...config, name: 'Different' }, key)).statusCode).toBe(409);
  expect(
    (
      await save(`service-providers/${randomUUID()}/configuration`, {
        ...config,
        name: ' synthetic community BANK ',
      })
    ).statusCode,
  ).toBe(422);
  expect((await read('service-providers?search=community')).json()).toMatchObject({
    items: expect.arrayContaining([
      {
        id: providerId,
        code,
        name: config.name,
        kind: 'bank',
        archived: false,
        version: 1,
        custom: true,
        category: '',
        subtype: '',
        region: '',
        domain: '',
        website: '',
        aliases: [],
        priority: '',
        icon_url: null,
      },
    ]) as unknown,
  });
  await withTenantContext(fixture.runtime.db, { financialSpaceId: other.id }, async (trx) => {
    expect(
      await trx.selectFrom('service_providers').select('id').where('id', '=', providerId).execute(),
    ).toEqual([]);
  });
  await withTenantContext(fixture.runtime.db, { financialSpaceId: space.id }, async (trx) => {
    expect(
      await trx.selectFrom('service_providers').select('id').where('id', '=', providerId).execute(),
    ).toEqual([{ id: providerId }]);
  });
  await expect(
    withTenantContext(fixture.runtime.db, { financialSpaceId: other.id }, async (trx) => {
      await trx
        .insertInto('financial_services')
        .values({
          id: randomUUID(),
          financial_space_id: other.id,
          name: 'Synthetic foreign binding',
          provider: code,
          custom_provider_id: providerId,
          kind: 'bank',
          archived: false,
          version: 1,
        })
        .execute();
    }),
  ).rejects.toMatchObject({ code: '23503' });
  const foreignRoot = `/api/v1/spaces/${other.id}`;
  expect((await read(`service-providers/${providerId}`, foreignRoot)).statusCode).toBe(404);
  expect(
    (await read('service-providers?search=Synthetic%20Community', foreignRoot)).json(),
  ).toMatchObject({ items: [] });
  const foreignProviderId = randomUUID();
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      "INSERT INTO public.service_providers(id,financial_space_id,name,kind) VALUES($1,$2,'Synthetic foreign definition','bank')",
      [foreignProviderId, other.id],
    );
  });
  expect(
    (await read('service-providers?search=Synthetic%20foreign%20definition')).json(),
  ).toMatchObject({ items: [] });
  expect((await read(`service-providers/${foreignProviderId}`)).statusCode).toBe(404);
  expect(
    (
      await save(`services/${randomUUID()}/configuration`, {
        ...config,
        provider: 'custom.' + foreignProviderId,
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await save(
        `services/${randomUUID()}/configuration`,
        { ...config, provider: code },
        randomUUID(),
        foreignRoot,
      )
    ).statusCode,
  ).toBe(404);
  expect((await read('service-providers?search=%00')).statusCode).toBe(400);
  const legacyId = randomUUID();
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      'INSERT INTO public.financial_services(id,financial_space_id,name,provider,kind) VALUES($1,$2,$3,$4,$5)',
      [legacyId, space.id, 'Legacy instance', code, 'bank'],
    );
  });
  expect(
    (
      await save(`services/${legacyId}/configuration`, {
        ...config,
        expected_version: 1,
        provider: code,
        name: 'Legacy renamed',
        archived: true,
      })
    ).statusCode,
  ).toBe(200);
  expect((await read(`services/${legacyId}`)).json()).toMatchObject({
    provider_name: code,
    name: 'Legacy renamed',
  });
  const known = await read('service-providers?search=KUCOIN');
  expect(known.statusCode).toBe(200);
  expect(known.json()).toMatchObject({
    items: [
      {
        code: 'kucoin',
        name: 'KuCoin',
        custom: false,
        icon_url: expect.stringMatching(/^\/assets\/service-icons\/[a-f0-9]{64}\.png$/) as unknown,
      },
    ],
  });
  const expectedCodes = [...serviceCatalog.map((provider) => provider.code), code].sort();
  const all: string[] = [];
  let cursor: string | null = null;
  do {
    const response = await read(`service-providers?limit=73${cursor ? `&cursor=${cursor}` : ''}`);
    expect(response.statusCode).toBe(200);
    const page = response.json<{ items: { code: string }[]; next_cursor: string | null }>();
    expect(page.items.length).toBeLessThanOrEqual(73);
    all.push(...page.items.map((p) => p.code));
    cursor = page.next_cursor;
    expect(all.length).toBeLessThanOrEqual(expectedCodes.length);
  } while (cursor);
  expect(all).toHaveLength(expectedCodes.length);
  expect(new Set(all).size).toBe(expectedCodes.length);
  expect(all).toEqual(expectedCodes);
  for (const provider of ['revolut', code, 'legacy-provider']) {
    for (const name of ['Personal', 'Travel']) {
      expect(
        (await save(`services/${randomUUID()}/configuration`, { ...config, provider, name }))
          .statusCode,
      ).toBe(200);
    }
  }
  expect((await read('services')).json<{ items: unknown[] }>().items).toHaveLength(7);
  expect(
    (await save(path, { ...config, expected_version: 1, name: 'Community renamed' })).statusCode,
  ).toBe(200);
  const instances = (await read('services'))
    .json<{ items: { provider: string; name: string; provider_name: string }[] }>()
    .items.filter((s) => s.provider === code && s.name !== 'Legacy renamed');
  expect(instances.map((s) => s.name).sort()).toEqual(['Personal', 'Travel']);
  expect(instances.every((s) => s.provider_name === 'Community renamed')).toBe(true);
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query(
          'SELECT count(*)::text AS n FROM public.postings WHERE financial_space_id=$1',
          [space.id],
        )
      ).rows,
    ).toEqual([{ n: '0' }]);
    expect(
      (
        await client.query(
          "SELECT count(*)::text AS n FROM public.audit_events WHERE target_type='service_provider' AND financial_space_id=$1",
          [space.id],
        )
      ).rows,
    ).toEqual([{ n: '2' }]);
    expect(
      (
        await client.query(
          "SELECT count(*)::text AS n FROM public.outbox_events WHERE resource_type='service_provider' AND financial_space_id=$1",
          [space.id],
        )
      ).rows,
    ).toEqual([{ n: '2' }]);
  });
});

it('rolls back custom provider, result and audit if its outbox event fails', async () => {
  const owner = await bootstrapOwner(),
    space = await createSpace(owner),
    id = randomUUID();
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(`CREATE FUNCTION public.reject_provider_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='service_provider.updated' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_provider_event BEFORE INSERT ON public.outbox_events FOR EACH ROW EXECUTE FUNCTION public.reject_provider_event()`);
  });
  const response = await asOwner(owner, {
    method: 'POST',
    url: `/api/v1/spaces/${space.id}/service-providers/${id}/configuration`,
    headers: { 'idempotency-key': 'provider-rollback' },
    payload: {
      expected_version: 0,
      name: 'Synthetic failed provider',
      kind: 'other',
      archived: false,
    },
  });
  expect(response.statusCode).toBe(500);
  await withSuperuser(database.superuserUrl, async (client) => {
    for (const [table, column] of [
      ['service_providers', 'id'],
      ['mutation_results', 'result_resource_id'],
      ['audit_events', 'target_id'],
      ['outbox_events', 'resource_id'],
    ] as const) {
      expect(
        (
          await client.query(`SELECT count(*)::text AS n FROM public.${table} WHERE ${column}=$1`, [
            id,
          ])
        ).rows,
      ).toEqual([{ n: '0' }]);
    }
  });
});

it('reads a zero-effect currency catalog and atomically resolves its definition with an account', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const url = `/api/v1/spaces/${space.id}/currency-catalog`;
  const before = await producerCounts();
  expect((await request({ url })).statusCode).toBe(401);
  expect(
    (await asOwner(owner, { url: `/api/v1/spaces/${randomUUID()}/currency-catalog` })).statusCode,
  ).toBe(404);
  const response = await asOwner(owner, { url });
  expect(response.statusCode).toBe(200);
  const catalog = response.json<{ currencies: { code: string; decimal_places: number }[] }>()
    .currencies;
  const asset = catalog.find((a) => a.code === 'KWD')!;
  expect(asset.decimal_places).toBe(3);
  expect(await producerCounts()).toEqual(before);
  expect(await assetCodes()).toEqual(['EUR']);
  const body = { asset_policy: { kind: 'single_asset', asset } };
  const created = await createAccount(owner, space, 'catalog-account', body);
  expect(created.statusCode).toBe(201);
  expect((await createAccount(owner, space, 'catalog-account', body)).json()).toEqual(
    created.json(),
  );
  const second = await createAccount(owner, space, 'catalog-second-account', body);
  expect(second.statusCode).toBe(201);
  const read = async (id: string) =>
    (await asOwner(owner, { url: `/api/v1/spaces/${space.id}/accounts/${id}` })).json<{
      asset_policy: { asset: { id: string; decimal_places: number } };
    }>().asset_policy.asset;
  const saved = await read(created.json<{ account_id: string }>().account_id);
  expect(saved.decimal_places).toBe(3);
  expect((await read(second.json<{ account_id: string }>().account_id)).id).toBe(saved.id);
  expect(await assetCodes()).toEqual(['EUR', 'KWD']);
});

it('persists role-compatible groups, preserves old-client edits and aggregates beyond list pages', async () => {
  const valuation = await import('../../src/assets/valuation.js');
  vi.spyOn(valuation, 'publicRates').mockResolvedValue([]);
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const root = `/api/v1/spaces/${space.id}`;
  const created = await createAccount(owner, space, 'group-create', {
    account_group: 'investments',
  });
  expect(created.statusCode).toBe(201);
  const id = created.json<CreateAccountResult>().account_id;
  expect(
    (await createAccount(owner, space, 'group-create', { account_group: 'property' })).statusCode,
  ).toBe(409);
  expect(
    (await createAccount(owner, space, 'group-create', { account_group: 'investments' })).json(),
  ).toEqual(created.json());
  const loan = await createAccount(owner, space, 'group-loan', {
    account_type: 'generic',
    accounting_role: 'liability',
  });
  expect(loan.statusCode).toBe(201);
  const loanId = loan.json<CreateAccountResult>().account_id;
  expect((await asOwner(owner, { url: `${root}/accounts/${loanId}` })).json()).toMatchObject({
    account_group: 'liabilities',
  });
  expect(
    (await createAccount(owner, space, 'invalid-group', { account_group: 'liabilities' }))
      .statusCode,
  ).toBe(422);
  await createAccount(owner, space, 'group-money');
  const edit = (key: string, body: Record<string, unknown>) =>
    asOwner(owner, {
      method: 'POST',
      url: `${root}/accounts/${id}/organization`,
      headers: { 'idempotency-key': key },
      payload: body,
    });
  const legacy = {
    expected_version: 1,
    name: 'Synthetic investment',
    group_name: 'Family',
    favorite: true,
  };
  expect((await edit('legacy-label', legacy)).statusCode).toBe(200);
  expect((await asOwner(owner, { url: `${root}/accounts/${id}` })).json()).toMatchObject({
    account_group: 'investments',
    group_name: 'Family',
    favorite: true,
    version: 2,
  });
  expect(
    (await edit('wrong-role', { ...legacy, expected_version: 2, account_group: 'liabilities' }))
      .statusCode,
  ).toBe(422);
  const move = { ...legacy, expected_version: 2, account_group: 'property' };
  expect((await edit('move-group', move)).statusCode).toBe(200);
  expect((await edit('move-group', move)).statusCode).toBe(200);
  expect((await edit('move-group', { ...move, account_group: 'money' })).statusCode).toBe(409);
  expect((await edit('stale-group', { ...move, account_group: 'money' })).statusCode).toBe(412);
  const filtered = await asOwner(owner, { url: `${root}/accounts?account_group=property&limit=1` });
  expect(
    filtered.json<{ accounts: { id: string }[] }>().accounts.map((row: { id: string }) => row.id),
  ).toEqual([id]);
  expect(
    (await asOwner(owner, { url: `${root}/accounts?search=Family` }))
      .json<{ accounts: { id: string }[] }>()
      .accounts.map((row: { id: string }) => row.id),
  ).toEqual([id]);
  const archive = await asOwner(owner, {
    method: 'POST',
    url: `${root}/accounts/${id}/archive`,
    headers: { 'idempotency-key': 'group-archive' },
    payload: { expected_version: 3, archived: true },
  });
  expect(archive.statusCode).toBe(200);
  const summary = await asOwner(owner, { url: `${root}/account-group-summary` });
  expect(summary.statusCode).toBe(200);
  expect(summary.json()).toMatchObject({
    capital: '0',
    valuation_complete: true,
    groups: expect.arrayContaining<unknown>([
      expect.objectContaining({
        account_group: 'property',
        account_count: '1',
        archived_count: '1',
      }),
      expect.objectContaining({ account_group: 'money', account_count: '1', archived_count: '0' }),
      expect.objectContaining({
        account_group: 'liabilities',
        account_count: '1',
        archived_count: '0',
      }),
    ]) as unknown,
  });
  expect((await request({ url: `${root}/account-group-summary` })).statusCode).toBe(401);
  // Existing null classifications retain deterministic role defaults without a data rewrite.
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      'UPDATE public.accounts SET account_group=NULL WHERE financial_space_id=$1 AND id=$2',
      [space.id, loanId],
    ),
  );
  expect(
    (await asOwner(owner, { url: `${root}/accounts?account_group=liabilities` }))
      .json<{ accounts: { id: string }[] }>()
      .accounts.map((row: { id: string }) => row.id),
  ).toEqual([loanId]);
  await expect(
    withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "UPDATE public.accounts SET account_group='money' WHERE financial_space_id=$1 AND id=$2",
        [space.id, loanId],
      ),
    ),
  ).rejects.toThrow();
});

it('persists, preserves and clears account comments with exact replay protection', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const created = await createAccount(owner, space, 'comment-create');
  const id = created.json<CreateAccountResult>().account_id;
  const url = `/api/v1/spaces/${space.id}/accounts/${id}`;
  const payload = {
    expected_version: 1,
    name: 'Synthetic account',
    group_name: null,
    favorite: false,
    comment: 'For annual household expenses.',
  };
  const save = (key: string, body: Omit<typeof payload, 'comment'> & { comment?: string | null }) =>
    asOwner(owner, {
      method: 'POST',
      url: `${url}/organization`,
      headers: { 'idempotency-key': key },
      payload: body,
    });
  expect((await save('comment-save', payload)).statusCode).toBe(200);
  expect((await save('comment-save', payload)).statusCode).toBe(200);
  expect((await save('comment-save', { ...payload, comment: 'Different note' })).statusCode).toBe(
    409,
  );
  const { comment, ...withoutComment } = payload;
  expect(
    (await save('comment-preserve', { ...withoutComment, expected_version: 2 })).statusCode,
  ).toBe(200);
  expect((await asOwner(owner, { method: 'GET', url })).json()).toMatchObject({
    comment,
    version: 3,
  });
  expect(
    (await asOwner(owner, { method: 'GET', url: `/api/v1/spaces/${space.id}/accounts` })).json(),
  ).toMatchObject({ accounts: [expect.objectContaining({ id, comment })] });
  expect(
    (await save('comment-clear', { ...payload, expected_version: 3, comment: null })).statusCode,
  ).toBe(200);
  expect((await asOwner(owner, { method: 'GET', url })).json()).toMatchObject({
    comment: null,
    version: 4,
  });
});

it('corrects an unused account currency and wallet atomically while preserving replay and identity', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const root = `/api/v1/spaces/${space.id}`;
  const id = (await createAccount(owner, space, 'empty-edit-create')).json<CreateAccountResult>()
    .account_id;
  const dollar = (
    await createAccount(owner, space, 'empty-edit-usd', {
      asset_policy: {
        kind: 'single_asset',
        asset: {
          code: 'USD',
          kind: 'fiat',
          decimal_places: 2,
          display_precision: 2,
          network: null,
          contract_address: null,
        },
      },
    })
  ).json<CreateAccountResult>().account_id;
  const usd = (
    await asOwner(owner, { method: 'GET', url: `${root}/accounts/${dollar}` })
  ).json<AccountView>().asset_policy.asset.id;
  const wallet = randomUUID();
  expect(
    (
      await asOwner(owner, {
        method: 'POST',
        url: `${root}/wallets/${wallet}/configuration`,
        headers: { 'idempotency-key': 'empty-edit-wallet' },
        payload: {
          expected_version: 0,
          name: 'Synthetic wallet',
          kind: 'cash',
          service_id: null,
          archived: false,
        },
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (await asOwner(owner, { method: 'GET', url: `${root}/accounts/${id}/editability` })).json(),
  ).toMatchObject({ can_change_currency: true, can_delete: true, reason: null, version: 1 });
  const save = (key: string) =>
    asOwner(owner, {
      method: 'POST',
      url: `${root}/accounts/${id}/organization`,
      headers: { 'idempotency-key': key },
      payload: {
        expected_version: 1,
        name: 'Corrected account',
        group_name: null,
        favorite: false,
        wallet_id: wallet,
        asset_id: usd,
      },
    });
  expect((await save('empty-edit-save')).statusCode).toBe(200);
  expect((await save('empty-edit-save')).statusCode).toBe(200);
  expect((await save('empty-edit-stale')).statusCode).toBe(412);
  expect(
    (await asOwner(owner, { method: 'GET', url: `${root}/accounts/${id}` })).json(),
  ).toMatchObject({
    id,
    name: 'Corrected account',
    wallet_id: wallet,
    asset_policy: { asset: { id: usd } },
    version: 2,
  });
  const collision = await asOwner(owner, {
    method: 'POST',
    url: `${root}/accounts/${dollar}/organization`,
    headers: { 'idempotency-key': 'empty-edit-collision' },
    payload: {
      expected_version: 1,
      name: 'Must roll back',
      group_name: null,
      favorite: false,
      wallet_id: wallet,
    },
  });
  expect(collision.statusCode).toBe(422);
  expect(
    (
      await asOwner(owner, {
        method: 'POST',
        url: `${root}/accounts/${id}/archive`,
        headers: { 'idempotency-key': 'empty-edit-archive' },
        payload: { expected_version: 2, archived: true },
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await asOwner(owner, {
        method: 'POST',
        url: `${root}/accounts/${dollar}/organization`,
        headers: { 'idempotency-key': 'empty-edit-archived-collision' },
        payload: {
          expected_version: 1,
          name: 'Must roll back',
          group_name: null,
          favorite: false,
          wallet_id: wallet,
        },
      })
    ).statusCode,
  ).toBe(422);
  const foreignSpace = await createArchivedSpaceForOwner();
  expect(
    (
      await asOwner(owner, {
        method: 'POST',
        url: `${root}/accounts/${dollar}/organization`,
        headers: { 'idempotency-key': 'empty-edit-foreign-asset' },
        payload: {
          expected_version: 1,
          name: 'Must roll back',
          group_name: null,
          favorite: false,
          asset_id: foreignSpace.base_asset.id,
        },
      })
    ).statusCode,
  ).toBe(422);
  expect(
    (await asOwner(owner, { method: 'GET', url: `${root}/accounts/${dollar}` })).json(),
  ).toMatchObject({ name: 'Synthetic account', wallet_id: null, version: 1 });
});

it('logically deletes only unused accounts and keeps creation/deletion replay without revival', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const root = `/api/v1/spaces/${space.id}/accounts`;
  const id = (await createAccount(owner, space, 'empty-delete-create')).json<CreateAccountResult>()
    .account_id;
  const remove = (key: string, version = 1) =>
    asOwner(owner, {
      method: 'POST',
      url: `${root}/${id}/delete`,
      headers: { 'idempotency-key': key },
      payload: { expected_version: version },
    });
  expect((await remove('empty-delete-stale', 2)).statusCode).toBe(412);
  expect((await remove('empty-delete-save')).statusCode).toBe(200);
  expect((await remove('empty-delete-save')).statusCode).toBe(200);
  expect((await remove('empty-delete-again', 2)).statusCode).toBe(404);
  expect((await createAccount(owner, space, 'empty-delete-create')).json()).toEqual({
    account_id: id,
  });
  expect((await asOwner(owner, { method: 'GET', url: `${root}/${id}` })).statusCode).toBe(404);
  expect(
    (await asOwner(owner, { method: 'GET', url: `${root}?state=archived` })).json<AccountPage>()
      .accounts,
  ).toEqual([]);
  expect(
    (
      await asOwner(owner, {
        method: 'POST',
        url: `${root}/${id}/archive`,
        headers: { 'idempotency-key': 'empty-delete-restore' },
        payload: { expected_version: 2, archived: false },
      })
    ).statusCode,
  ).toBe(404);
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query(
          'SELECT deleted_at IS NOT NULL AS deleted FROM public.accounts WHERE financial_space_id=$1 AND id=$2',
          [space.id, id],
        )
      ).rows,
    ).toEqual([{ deleted: true }]);
    expect(
      (
        await client.query(
          "SELECT count(*)::text AS n FROM public.audit_events WHERE financial_space_id=$1 AND target_id=$2 AND action='account.deleted'",
          [space.id, id],
        )
      ).rows,
    ).toEqual([{ n: '1' }]);
  });
});

it('rejects currency correction and deletion after historical postings even when the balance is zero', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const root = `/api/v1/spaces/${space.id}`;
  const id = (
    await createAccount(owner, space, 'used-correction-create')
  ).json<CreateAccountResult>().account_id;
  const save = (path: string, payload: object) =>
    asOwner(owner, {
      method: 'POST',
      url: `${root}/${path}`,
      headers: { 'idempotency-key': randomUUID() },
      payload,
    });
  const command = {
    amount: { asset_id: space.base_asset.id, quantity: '1' },
    effective_date: '2026-01-01',
  };
  const preview = await save(`accounts/${id}/opening/preview`, command);
  expect(preview.statusCode).toBe(200);
  expect(
    (
      await save(`accounts/${id}/opening/commit`, {
        command,
        receipt: preview.json<{ receipt: string }>().receipt,
      })
    ).statusCode,
  ).toBe(201);
  const zero = {
    amount: { asset_id: space.base_asset.id, quantity: '0' },
    effective_date: '2026-01-01',
    expected_revision_id: (
      await asOwner(owner, { method: 'GET', url: `${root}/accounts/${id}/balance` })
    ).json<{ opening: { revision_id: string } }>().opening.revision_id,
  };
  const zeroPreview = await save(`accounts/${id}/opening/preview`, zero);
  expect(zeroPreview.statusCode).toBe(200);
  expect(
    (
      await save(`accounts/${id}/opening/commit`, {
        command: zero,
        receipt: zeroPreview.json<{ receipt: string }>().receipt,
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (await asOwner(owner, { method: 'GET', url: `${root}/accounts/${id}/editability` })).json(),
  ).toMatchObject({ can_delete: false, can_change_currency: false, reason: 'history' });
  expect(
    (
      await save(`accounts/${id}/organization`, {
        expected_version: 1,
        name: 'Must not change',
        group_name: null,
        favorite: false,
        asset: {
          code: 'USD',
          kind: 'fiat',
          decimal_places: 2,
          display_precision: 2,
          network: null,
          contract_address: null,
        },
      })
    ).statusCode,
  ).toBe(422);
  expect((await save(`accounts/${id}/delete`, { expected_version: 1 })).statusCode).toBe(422);
});

it('blocks correction/deletion through another member’s private bank link without exposing that link', async () => {
  const owner = await bootstrapOwner(),
    space = await createSpace(owner),
    actor = await ownerId();
  const id = (await createAccount(owner, space, 'private-link-account')).json<CreateAccountResult>()
    .account_id;
  await withSuperuser(database.superuserUrl, async (client) => {
    const other = (
      await client.query<{ id: string }>(
        "INSERT INTO public.users(username,password_hash,is_owner) VALUES('synthetic-link-member','$argon2id$synthetic',false) RETURNING id",
      )
    ).rows[0]!.id;
    const credential = randomUUID(),
      connection = randomUUID();
    await client.query(
      'INSERT INTO public.financial_space_members(financial_space_id,user_id) VALUES($1,$2)',
      [space.id, other],
    );
    await client.query(
      "INSERT INTO public.bank_provider_credentials(id,financial_space_id,owner_user_id,provider,name,secret_envelope) VALUES($1,$2,$3,'simplefin','Synthetic credential',repeat('synthetic-envelope-',3))",
      [credential, space.id, other],
    );
    await client.query(
      "INSERT INTO public.bank_connections(id,financial_space_id,owner_user_id,credential_id,institution_name,institution_country,status,session_envelope,valid_until) VALUES($1,$2,$3,$4,'Synthetic bank','FI','connected',repeat('synthetic-envelope-',3),now()+interval '1 day')",
      [connection, space.id, other, credential],
    );
    await client.query(
      "INSERT INTO public.bank_account_links(id,financial_space_id,owner_user_id,connection_id,source_id,account_id,name,available,currency,identification_hash) VALUES($1,$2,$3,$4,'synthetic-source',$5,'Synthetic source',true,'EUR','synthetic-identity')",
      [randomUUID(), space.id, other, connection, id],
    );
  });
  await withTenantContext(
    fixture.runtime.db,
    { financialSpaceId: space.id, actorId: actor },
    async (trx) => {
      expect(await trx.selectFrom('bank_account_links').select('id').execute()).toEqual([]);
    },
  );
  const root = `/api/v1/spaces/${space.id}/accounts/${id}`;
  expect(
    (await asOwner(owner, { method: 'GET', url: `${root}/editability` })).json(),
  ).toMatchObject({ can_delete: false, can_change_currency: false, reason: 'linked' });
  expect(
    (
      await asOwner(owner, {
        method: 'POST',
        url: `${root}/delete`,
        headers: { 'idempotency-key': 'private-link-delete' },
        payload: { expected_version: 1 },
      })
    ).statusCode,
  ).toBe(422);
  expect(
    (
      await asOwner(owner, {
        method: 'POST',
        url: `${root}/organization`,
        headers: { 'idempotency-key': 'private-link-correct' },
        payload: {
          expected_version: 1,
          name: 'Must roll back',
          group_name: null,
          favorite: false,
          asset: {
            code: 'USD',
            kind: 'fiat',
            decimal_places: 2,
            display_precision: 2,
            network: null,
            contract_address: null,
          },
        },
      })
    ).statusCode,
  ).toBe(422);
  await expect(
    withTenantContext(
      fixture.runtime.db,
      { financialSpaceId: space.id, actorId: actor },
      async (trx) => {
        await trx
          .updateTable('accounts')
          .set({ deleted_at: new Date(), archived_at: new Date(), wallet_id: null })
          .where('id', '=', id)
          .execute();
      },
    ),
  ).rejects.toMatchObject({ code: '23514' });
});

it('serializes unused deletion against an opening commit and rejects late references to the tombstone', async () => {
  const owner = await bootstrapOwner(),
    space = await createSpace(owner);
  const id = (await createAccount(owner, space, 'racing-account')).json<CreateAccountResult>()
    .account_id;
  const root = `/api/v1/spaces/${space.id}/accounts/${id}`;
  const command = {
    amount: { asset_id: space.base_asset.id, quantity: '1' },
    effective_date: '2026-01-01',
  };
  const preview = await asOwner(owner, {
    method: 'POST',
    url: `${root}/opening/preview`,
    payload: command,
  });
  expect(preview.statusCode).toBe(200);
  const [deletion, opening] = await Promise.all([
    asOwner(owner, {
      method: 'POST',
      url: `${root}/delete`,
      headers: { 'idempotency-key': 'racing-delete' },
      payload: { expected_version: 1 },
    }),
    asOwner(owner, {
      method: 'POST',
      url: `${root}/opening/commit`,
      headers: { 'idempotency-key': 'racing-opening' },
      payload: { command, receipt: preview.json<{ receipt: string }>().receipt },
    }),
  ]);
  expect((deletion.statusCode === 200 ? 1 : 0) + (opening.statusCode === 201 ? 1 : 0)).toBe(1);
  if (deletion.statusCode === 200) {
    expect(opening.statusCode).toBe(404);
    expect((await asOwner(owner, { method: 'GET', url: root })).statusCode).toBe(404);
  } else {
    expect(deletion.statusCode).toBe(422);
    expect(
      (await asOwner(owner, { method: 'GET', url: `${root}/editability` })).json(),
    ).toMatchObject({ reason: 'history', can_delete: false });
  }
});

it('orders the complete account filter by favorites, recent confirmed frequency and name before UUID-cursor pagination', async () => {
  const owner = await bootstrapOwner();
  const space = await createSpace(owner);
  const root = `/api/v1/spaces/${space.id}`;
  const ids: string[] = [];
  for (const [index, name] of [
    'Zulu favorite',
    'Yankee frequent',
    'Bravo used',
    'Alpha unused',
    'Charlie unused',
  ].entries()) {
    const response = await createAccount(owner, space, `usage-account-${index}`, {
      name,
    });
    expect(response.statusCode).toBe(201);
    const id = response.json<CreateAccountResult>().account_id;
    if (index === 0) {
      const organized = await asOwner(owner, {
        method: 'POST',
        url: `${root}/accounts/${id}/organization`,
        headers: { 'idempotency-key': 'usage-favorite' },
        payload: { expected_version: 1, name, group_name: null, favorite: true },
      });
      expect(organized.statusCode).toBe(200);
    }
    ids.push(id);
  }
  const category = await asOwner(owner, {
    method: 'POST',
    url: `${root}/categories`,
    headers: { 'idempotency-key': 'usage-category' },
    payload: { name: 'Synthetic usage', direction: 'expense' },
  });
  expect(category.statusCode).toBe(201);
  const entries: { id: string; revision: string }[] = [];
  for (let index = 0; index < 5; index++) {
    const command = {
      account_id: ids[index < 3 ? 1 : 2],
      category_id: category.json<{ id: string }>().id,
      direction: 'expense',
      amount: { asset_id: space.base_asset.id, quantity: '1' },
      effective_date: '2020-01-01',
    };
    const preview = await asOwner(owner, {
      method: 'POST',
      url: `${root}/transactions/preview`,
      payload: command,
    });
    expect(preview.statusCode).toBe(200);
    const committed = await asOwner(owner, {
      method: 'POST',
      url: `${root}/transactions/commit`,
      headers: { 'idempotency-key': `usage-operation-${index}` },
      payload: { command, receipt: preview.json<{ receipt: string }>().receipt },
    });
    expect(committed.statusCode).toBe(201);
    const result = committed.json<{
      journal_entry_id: string;
      journal_entry_revision_id: string;
    }>();
    entries.push({ id: result.journal_entry_id, revision: result.journal_entry_revision_id });
  }
  const other = await createArchivedSpaceForOwner();
  const foreign = await createAccount(owner, other, 'foreign-usage-account', {
    name: 'AAA foreign favorite',
  });
  expect(foreign.statusCode).toBe(201);
  expect(
    (
      await asOwner(owner, {
        method: 'POST',
        url: `/api/v1/spaces/${other.id}/accounts/${foreign.json<CreateAccountResult>().account_id}/organization`,
        headers: { 'idempotency-key': 'foreign-usage-favorite' },
        payload: {
          expected_version: 1,
          name: 'AAA foreign favorite',
          group_name: null,
          favorite: true,
        },
      })
    ).statusCode,
  ).toBe(200);
  const found: string[] = [];
  let cursor: string | null = null;
  do {
    const response = await asOwner(owner, {
      url: `${root}/accounts?state=active&order=usage&limit=2${cursor ? `&cursor=${cursor}` : ''}`,
    });
    expect(response.statusCode).toBe(200);
    const page = response.json<AccountPage>();
    found.push(...page.accounts.map((row) => row.id));
    cursor = page.next_cursor;
  } while (cursor);
  expect(found).toEqual(ids);
  const search = await asOwner(owner, {
    url: `${root}/accounts?order=usage&search=unused&limit=1`,
  });
  expect(search.json<AccountPage>().accounts.map((row) => row.id)).toEqual([ids[3]]);
  const favorite = await asOwner(owner, { url: `${root}/accounts?order=usage&favorite=true` });
  expect(favorite.json<AccountPage>().accounts.map((row) => row.id)).toEqual([ids[0]]);
  // Deleted current revisions stop contributing, despite their retained postings.
  for (const entry of entries.slice(0, 2)) {
    const command = { action: 'delete', entry_id: entry.id, expected_revision_id: entry.revision };
    const preview = await asOwner(owner, {
      method: 'POST',
      url: `${root}/journal/corrections/preview`,
      payload: command,
    });
    expect(preview.statusCode).toBe(200);
    const deleted = await asOwner(owner, {
      method: 'POST',
      url: `${root}/journal/corrections/commit`,
      headers: { 'idempotency-key': `usage-delete-${entry.id}` },
      payload: { command, receipt: preview.json<{ receipt: string }>().receipt },
    });
    expect(deleted.statusCode).toBe(201);
  }
  const after = await asOwner(owner, { url: `${root}/accounts?order=usage` });
  expect(after.json<AccountPage>().accounts.map((row) => row.id)).toEqual([
    ids[0],
    ids[2],
    ids[1],
    ids[3],
    ids[4],
  ]);
});
