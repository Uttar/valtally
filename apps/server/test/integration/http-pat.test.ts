import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import type { Client } from 'pg';

import { idempotencyLockKey, sha256 } from '../../src/commands/results.js';
import { LEDGER_WRITE_LOCK_NAMESPACE } from '../../src/ledger/journal.js';
import { refreshSetupAuthority } from '../../src/access/setup-authority.js';
import { createMigrationDatabase } from '../../src/database.js';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from '../../src/http/cookies.js';
import { LIMITS } from '../../src/limits.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
import { startTestServer, type TestServerFixture } from './helpers/server.js';

const discardDatabaseErrors = { error() {} };
const ORIGIN = 'https://valtally.test';
const HOST = 'valtally.test';
const PASSWORD = 'synthetic-owner-passphrase';

interface Established {
  readonly actorId: string;
  readonly session: string;
  readonly csrf: string;
  readonly csrfCookie: string;
  readonly spaceId: string;
  readonly assetId: string;
}

interface IssuedPat {
  readonly token: string;
  readonly personal_access_token: { readonly id: string; readonly scopes: readonly string[] };
}

interface PatPage {
  readonly personal_access_tokens: readonly { readonly id: string }[];
  readonly next_cursor: string | null;
}

interface OpeningPreviewBody {
  readonly command: {
    readonly amount: { readonly asset_id: string; readonly quantity: string };
    readonly effective_date: string;
  };
  readonly account: { readonly id: string; readonly accounting_role: string };
  readonly ledger_quantity: string;
  readonly consequences: readonly Readonly<Record<string, unknown>>[];
  readonly projected_balance: {
    readonly quantity: string;
    readonly natural_quantity: string;
  };
  readonly commit_required: boolean;
  readonly receipt: string | null;
  readonly receipt_expires_at: string | null;
}

interface OpeningCommitBody {
  readonly journal_entry_id: string;
  readonly journal_entry_revision_id: string;
  readonly ledger_version: string;
}

let database: TestDatabase;
let fixture: TestServerFixture;
let held: Established;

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
  held = await ownerWithSpace();
});

afterEach(async () => {
  await fixture.close();
  await database.drop();
});

function cookiesOf(response: LightMyRequestResponse): Record<string, string> {
  return Object.fromEntries(response.cookies.map((cookie) => [cookie.name, cookie.value]));
}

function request(options: InjectOptions): Promise<LightMyRequestResponse> {
  return fixture.server.inject({ ...options, headers: { host: HOST, ...options.headers } });
}

function asOwner(options: InjectOptions): Promise<LightMyRequestResponse> {
  const stateChanging = options.method !== undefined && !['GET', 'HEAD'].includes(options.method);
  return request({
    ...options,
    cookies: { [SESSION_COOKIE]: held.session, [CSRF_COOKIE]: held.csrfCookie },
    headers: {
      ...(stateChanging ? { origin: ORIGIN, [CSRF_HEADER]: held.csrf } : {}),
      ...options.headers,
    },
  });
}

async function ownerWithSpace(): Promise<Established> {
  const opened = await request({ method: 'GET', url: '/api/v1/auth/session' });
  await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);
  const secret = (await readFile(fixture.setupSecretPath, 'utf8')).trim();
  const created = await request({
    method: 'POST',
    url: '/api/v1/setup/owner',
    headers: { origin: ORIGIN, [CSRF_HEADER]: opened.json<{ csrf_token: string }>().csrf_token },
    cookies: cookiesOf(opened),
    payload: { username: 'owner', password: PASSWORD, setup_secret: secret },
  });
  const jar = cookiesOf(created);
  const actorId = created.json<{ user: { id: string } }>().user.id;
  const session = jar[SESSION_COOKIE] ?? '';
  const csrfCookie = jar[CSRF_COOKIE] ?? '';
  const csrf = created.json<{ csrf_token: string }>().csrf_token;
  const space = await request({
    method: 'POST',
    url: '/api/v1/spaces',
    cookies: { [SESSION_COOKIE]: session, [CSRF_COOKIE]: csrfCookie },
    headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
    payload: {
      name: 'Synthetic space',
      timezone: 'UTC',
      default_locale: 'en',
      base_asset: { code: 'RUB' },
    },
  });
  return {
    actorId,
    session,
    csrf,
    csrfCookie,
    spaceId: space.json<{ id: string }>().id,
    assetId: space.json<{ base_asset: { id: string } }>().base_asset.id,
  };
}

async function issue(scopes?: readonly string[]): Promise<IssuedPat> {
  const response = await asOwner({
    method: 'POST',
    url: `/api/v1/spaces/${held.spaceId}/personal-access-tokens`,
    payload: scopes === undefined ? {} : { scopes },
  });
  expect(response.statusCode).toBe(201);
  return response.json<IssuedPat>();
}

function accountPayload(
  patch: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return {
    name: 'Synthetic account',
    account_type: 'bank',
    accounting_role: 'asset',
    asset_policy: { kind: 'single_asset', asset: { id: held.assetId } },
    ...patch,
  };
}

function asPat(issued: IssuedPat, options: InjectOptions): Promise<LightMyRequestResponse> {
  return request({
    ...options,
    headers: { authorization: `Bearer ${issued.token}`, ...options.headers },
  });
}

async function createOwnerAccount(key = 'owner-account'): Promise<string> {
  const response = await asOwner({
    method: 'POST',
    url: `/api/v1/spaces/${held.spaceId}/accounts`,
    headers: { 'idempotency-key': key },
    payload: accountPayload(),
  });
  expect(response.statusCode).toBe(201);
  return response.json<{ account_id: string }>().account_id;
}

async function accountProducerCounts(): Promise<Record<string, string>> {
  return withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<Record<string, string>>(
      `SELECT (SELECT count(*)::text FROM public.accounts) AS accounts,
              (SELECT count(*)::text FROM public.mutation_results) AS results,
              (SELECT count(*)::text FROM public.audit_events
                WHERE action = 'account.created') AS audits,
              (SELECT count(*)::text FROM public.space_event_sequences) AS counters,
              (SELECT count(*)::text FROM public.outbox_events) AS events`,
    );
    return result.rows[0] ?? {};
  });
}

function openingCommand(quantity: string): Readonly<Record<string, unknown>> {
  return {
    amount: { asset_id: held.assetId, quantity },
    effective_date: '2000-01-01',
  };
}

function openingUrl(accountId: string, action: 'balance' | 'opening/preview' | 'opening/commit') {
  return `/api/v1/spaces/${held.spaceId}/accounts/${accountId}/${action}`;
}

function extractReceipt(response: LightMyRequestResponse): {
  readonly body: Omit<OpeningPreviewBody, 'receipt'>;
  readonly receipt: string;
} {
  const { receipt, ...body } = response.json<OpeningPreviewBody>();
  const receiptPresent = typeof receipt === 'string';
  expect(receiptPresent, 'opening preview omitted its opaque receipt').toBe(true);
  if (!receiptPresent) {
    throw new Error('opening preview omitted its opaque receipt');
  }
  return { body, receipt };
}

async function openingProducerCounts(): Promise<Record<string, string>> {
  return withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<Record<string, string>>(
      `SELECT (SELECT count(*)::text FROM public.journal_entries) AS entries,
              (SELECT count(*)::text FROM public.journal_entry_revisions) AS revisions,
              (SELECT count(*)::text FROM public.postings) AS postings,
              (SELECT count(*)::text FROM public.ledger_versions) AS ledger_versions,
              (SELECT count(*)::text FROM public.mutation_results
                WHERE operation_id = 'createOpening') AS results,
              (SELECT count(*)::text FROM public.audit_events
                WHERE action = 'journal_entry.created') AS audits,
              (SELECT count(*)::text FROM public.outbox_events
                WHERE event_type = 'journal_entry.created') AS events`,
    );
    return result.rows[0] ?? {};
  });
}

describe('owner PAT lifecycle contract', () => {
  it('reauthenticates over the existing session CSRF and origin boundary', async () => {
    const response = await asOwner({
      method: 'POST',
      url: '/api/v1/auth/reauthenticate',
      payload: { password: PASSWORD },
    });
    expect(response.statusCode).toBe(204);
  });

  it('retains origin and CSRF enforcement for reauthentication and issue', async () => {
    for (const [url, payload] of [
      ['/api/v1/auth/reauthenticate', { password: PASSWORD }],
      [`/api/v1/spaces/${held.spaceId}/personal-access-tokens`, {}],
    ] as const) {
      const response = await request({
        method: 'POST',
        url,
        cookies: { [SESSION_COOKIE]: held.session, [CSRF_COOKIE]: held.csrfCookie },
        payload,
      });
      expect(response.statusCode).toBe(403);
    }
  });

  it('answers wrong password generically and never reflects it', async () => {
    const marker = 'synthetic-wrong-password-marker';
    const response = await asOwner({
      method: 'POST',
      url: '/api/v1/auth/reauthenticate',
      payload: { password: marker },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json<{ code: string }>().code).toBe('authentication_failed');
    const responseExposedPassword = response.body.includes(marker);
    const logsExposedPassword = fixture.captured.text().includes(marker);
    expect(
      responseExposedPassword,
      'reauthentication error response exposed submitted password',
    ).toBe(false);
    expect(logsExposedPassword, 'reauthentication error logs exposed submitted password').toBe(
      false,
    );
  });

  it('issues, revokes and lists tokens without recent authentication', async () => {
    const issued = await issue();
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        `UPDATE sessions SET recent_password_authenticated_at = now() - interval '16 minutes'
          WHERE user_id = $1`,
        [held.actorId],
      ),
    );
    const listed = await asOwner({
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}/personal-access-tokens`,
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.body.includes(issued.token)).toBe(false);
    for (const [method, url, payload] of [
      ['POST', `/api/v1/spaces/${held.spaceId}/personal-access-tokens`, {}],
      [
        'DELETE',
        `/api/v1/spaces/${held.spaceId}/personal-access-tokens/${issued.personal_access_token.id}`,
        undefined,
      ],
    ] as const) {
      const response = await asOwner({
        method,
        url,
        ...(payload === undefined ? {} : { payload }),
      });
      expect(response.statusCode).toBe(method === 'POST' ? 201 : 204);
    }
  });

  it('returns the raw token only on issue, lists safe metadata, and revokes once', async () => {
    const issued = await issue(['space:read']);
    const listed = await asOwner({
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}/personal-access-tokens`,
    });
    expect(listed.statusCode).toBe(200);
    expect(
      listed.json<{ personal_access_tokens: unknown[] }>().personal_access_tokens,
    ).toHaveLength(1);
    expect(listed.body.includes(issued.token)).toBe(false);
    expect(listed.json<PatPage>().next_cursor).toBeNull();

    const revoked = await asOwner({
      method: 'DELETE',
      url: `/api/v1/spaces/${held.spaceId}/personal-access-tokens/${issued.personal_access_token.id}`,
    });
    expect(revoked.statusCode).toBe(204);
    const repeated = await asOwner({
      method: 'DELETE',
      url: `/api/v1/spaces/${held.spaceId}/personal-access-tokens/${issued.personal_access_token.id}`,
    });
    expect(repeated.statusCode).toBe(404);
  });

  it('makes foreign-space lifecycle targets indistinguishable from absent targets', async () => {
    const issued = await issue();
    const foreignSpaceId = randomUUID();
    for (const options of [
      { method: 'GET', url: `/api/v1/spaces/${foreignSpaceId}/personal-access-tokens` },
      {
        method: 'POST',
        url: `/api/v1/spaces/${foreignSpaceId}/personal-access-tokens`,
        payload: {},
      },
      {
        method: 'DELETE',
        url: `/api/v1/spaces/${foreignSpaceId}/personal-access-tokens/${issued.personal_access_token.id}`,
      },
    ] as const) {
      const response = await asOwner(options);
      expect(response.statusCode).toBe(404);
      expect(response.json<{ code: string }>().code).toBe('not_found');
    }
  });

  it('pages token metadata with stable replayable non-overlapping UUID cursors', async () => {
    await issue();
    await issue();
    await issue();

    const firstResponse = await asOwner({
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}/personal-access-tokens?limit=1`,
    });
    expect(firstResponse.statusCode).toBe(200);
    const first = firstResponse.json<PatPage>();
    expect(first.personal_access_tokens).toHaveLength(1);
    expect(first.next_cursor).toBe(first.personal_access_tokens[0]?.id);

    const secondUrl = `/api/v1/spaces/${held.spaceId}/personal-access-tokens?limit=1&cursor=${first.next_cursor ?? ''}`;
    const secondResponse = await asOwner({ method: 'GET', url: secondUrl });
    const replayResponse = await asOwner({ method: 'GET', url: secondUrl });
    expect(secondResponse.statusCode).toBe(200);
    expect(replayResponse.statusCode).toBe(200);
    const second = secondResponse.json<PatPage>();
    expect(second).toEqual(replayResponse.json<PatPage>());
    expect(second.personal_access_tokens).toHaveLength(1);
    expect(second.personal_access_tokens[0]?.id).not.toBe(first.personal_access_tokens[0]?.id);

    for (const suffix of ['', `?limit=${LIMITS.list.maximumPageSize}`]) {
      const bounded = await asOwner({
        method: 'GET',
        url: `/api/v1/spaces/${held.spaceId}/personal-access-tokens${suffix}`,
      });
      expect(bounded.statusCode).toBe(200);
      expect(bounded.json<PatPage>().personal_access_tokens.length).toBeLessThanOrEqual(
        LIMITS.list.maximumPageSize,
      );
    }
  });

  it('rejects malformed PAT page queries before reaching the collection', async () => {
    for (const query of ['limit=0', 'limit=201', 'limit=01', 'cursor=not-a-uuid', 'extra=1']) {
      const response = await asOwner({
        method: 'GET',
        url: `/api/v1/spaces/${held.spaceId}/personal-access-tokens?${query}`,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<{ code: string }>().code).toBe('malformed_request');
    }
  });

  it('keeps a paginated foreign-space collection indistinguishable from absent', async () => {
    const response = await asOwner({
      method: 'GET',
      url: `/api/v1/spaces/${randomUUID()}/personal-access-tokens?limit=1&cursor=${randomUUID()}`,
    });
    expect(response.statusCode).toBe(404);
    expect(response.json<{ code: string }>().code).toBe('not_found');
  });

  it('rejects malformed scope sets through the bounded contract', async () => {
    for (const scopes of [[], ['space:read', 'space:read'], ['unknown:read']]) {
      const response = await asOwner({
        method: 'POST',
        url: `/api/v1/spaces/${held.spaceId}/personal-access-tokens`,
        payload: { scopes },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<{ code: string }>().code).toBe('malformed_request');
    }
  });

  it('keeps lifecycle routes session-only and rejects Bearer before CSRF fallback', async () => {
    const issued = await issue();
    for (const [method, url] of [
      ['POST', '/api/v1/auth/reauthenticate'],
      ['GET', `/api/v1/spaces/${held.spaceId}/personal-access-tokens`],
      ['POST', `/api/v1/spaces/${held.spaceId}/personal-access-tokens`],
      [
        'DELETE',
        `/api/v1/spaces/${held.spaceId}/personal-access-tokens/${issued.personal_access_token.id}`,
      ],
    ] as const) {
      const response = await request({
        method,
        url,
        headers: { authorization: `Bearer ${issued.token}` },
        ...(method === 'POST' ? { payload: { password: PASSWORD } } : {}),
      });
      expect(response.statusCode).toBe(401);
    }
  });
});

describe('Bearer endpoint authorization', () => {
  it('reads only the bound space with space:read and advances last-used', async () => {
    const issued = await issue(['space:read']);
    const response = await request({
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}`,
      headers: { authorization: `Bearer ${issued.token}` },
    });
    expect(response.statusCode).toBe(200);
    const row = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ used: boolean }>(
        'SELECT last_used_at IS NOT NULL AS used FROM personal_access_tokens WHERE id = $1',
        [issued.personal_access_token.id],
      ),
    );
    expect(row.rows[0]).toEqual({ used: true });
    expect(fixture.captured.text().includes(issued.token)).toBe(false);
  });

  it('answers a valid token used for another well-formed space as not found', async () => {
    const issued = await issue(['space:read']);
    const response = await request({
      method: 'GET',
      url: `/api/v1/spaces/${randomUUID()}`,
      headers: { authorization: `Bearer ${issued.token}` },
    });
    expect(response.statusCode).toBe(404);
  });

  it('refuses a valid token without space:read before resource disclosure', async () => {
    const issued = await issue(['accounts:read']);
    const response = await request({
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}`,
      headers: { authorization: `Bearer ${issued.token}` },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json<{ code: string }>().code).toBe('insufficient_scope');
  });

  it.each([
    ['missing', undefined, 'Session, Bearer'],
    ['malformed', 'Bearer malformed', 'Bearer'],
    ['invalid', 'Bearer vlt_pat_1.00000000-0000-4000-8000-000000000000.invalid.invalid', 'Bearer'],
    ['unsupported', 'Basic synthetic', 'Bearer'],
  ] as const)(
    'rejects %s credentials with the credential-aware challenge',
    async (_label, authorization, challenge) => {
      const response = await request({
        method: 'GET',
        url: `/api/v1/spaces/${held.spaceId}`,
        headers: authorization === undefined ? {} : { authorization },
      });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe(challenge);
    },
  );

  it('answers an invalid presented session with a Session challenge', async () => {
    const response = await request({
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}`,
      cookies: { [SESSION_COOKIE]: randomUUID() },
    });
    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toBe('Session');
  });

  it.each(['expired', 'revoked'])('treats an %s token as invalid', async (state) => {
    const issued = await issue(['space:read']);
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        state === 'expired'
          ? `UPDATE personal_access_tokens
                SET created_at = now() - interval '1 minute', expires_at = now() - interval '1 second'
              WHERE id = $1`
          : 'UPDATE personal_access_tokens SET revoked_at = now(), updated_at = now() WHERE id = $1',
        [issued.personal_access_token.id],
      ),
    );
    const response = await request({
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}`,
      headers: { authorization: `Bearer ${issued.token}` },
    });
    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toBe('Bearer');
  });

  it('rejects mixed session and Authorization before resolving either actor', async () => {
    const issued = await issue(['space:read']);
    const response = await request({
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}`,
      cookies: { [SESSION_COOKIE]: held.session },
      headers: { authorization: `Bearer ${issued.token}` },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json<{ code: string }>().code).toBe('credential_confusion');
  });

  it('reads an account with exactly accounts:read', async () => {
    const accountId = await createOwnerAccount('pat-detail-read');
    const issued = await issue(['accounts:read']);
    const response = await asPat(issued, {
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}/accounts/${accountId}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json<{ id: string }>().id).toBe(accountId);
  });

  it('preserves the owner-session read behavior', async () => {
    expect(
      (await asOwner({ method: 'GET', url: `/api/v1/spaces/${held.spaceId}` })).statusCode,
    ).toBe(200);
  });
});

describe('account PAT authorization and atomic producer boundary', () => {
  it('requires transaction read scope for usage ordering while retaining accounts-only UUID pages', async () => {
    await createOwnerAccount('usage-scope-account');
    const directory = await issue(['accounts:read']);
    const usage = await issue(['accounts:read', 'transactions:read']);
    const transactionsOnly = await issue(['transactions:read']);
    const path = `/api/v1/spaces/${held.spaceId}/accounts`;
    expect((await asPat(directory, { url: path })).statusCode).toBe(200);
    expect((await asPat(directory, { url: `${path}?order=usage` })).statusCode).toBe(403);
    expect((await asPat(transactionsOnly, { url: `${path}?order=usage` })).statusCode).toBe(403);
    expect((await asPat(usage, { url: `${path}?order=usage` })).statusCode).toBe(200);
  });

  it('lists and reads with accounts:read without producer side effects', async () => {
    const accountId = await createOwnerAccount('pat-read-effects');
    const issued = await issue(['accounts:read']);
    const before = await accountProducerCounts();

    const listed = await asPat(issued, {
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}/accounts`,
    });
    const read = await asPat(issued, {
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}/accounts/${accountId}`,
    });

    expect(listed.statusCode).toBe(200);
    expect(listed.json<{ accounts: readonly { id: string }[] }>().accounts).toEqual([
      expect.objectContaining({ id: accountId }),
    ]);
    expect(read.statusCode).toBe(200);
    expect(await accountProducerCounts()).toEqual(before);
    const touched = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ used: boolean }>(
        'SELECT last_used_at IS NOT NULL AS used FROM personal_access_tokens WHERE id = $1',
        [issued.personal_access_token.id],
      ),
    );
    expect(touched.rows[0]).toEqual({ used: true });
  });

  it.each([
    ['collection', () => `/api/v1/spaces/${held.spaceId}/accounts`],
    ['detail', (accountId: string) => `/api/v1/spaces/${held.spaceId}/accounts/${accountId}`],
  ] as const)('requires accounts:read separately for account %s', async (_kind, urlFor) => {
    const accountId = await createOwnerAccount(`missing-read-${_kind}`);
    const issued = await issue(['accounts:write']);
    const response = await asPat(issued, { method: 'GET', url: urlFor(accountId) });
    expect(response.statusCode).toBe(403);
    expect(response.json<{ code: string }>().code).toBe('insufficient_scope');
  });

  it('checks read scope before disclosing whether an account exists', async () => {
    const issued = await issue(['accounts:write']);
    const responses = await Promise.all(
      [await createOwnerAccount('scope-before-disclosure'), randomUUID()].map((accountId) =>
        asPat(issued, {
          method: 'GET',
          url: `/api/v1/spaces/${held.spaceId}/accounts/${accountId}`,
        }),
      ),
    );
    expect(responses.map(({ statusCode }) => statusCode)).toEqual([403, 403]);
  });

  it('keeps foreign spaces and cross-space accounts indistinguishable from absent', async () => {
    const accountId = await createOwnerAccount('cross-space-account');
    const issued = await issue(['accounts:read']);
    const foreignSpaceId = randomUUID();
    const responses = await Promise.all([
      asPat(issued, { method: 'GET', url: `/api/v1/spaces/${foreignSpaceId}/accounts` }),
      asPat(issued, {
        method: 'GET',
        url: `/api/v1/spaces/${foreignSpaceId}/accounts/${accountId}`,
      }),
      asPat(issued, {
        method: 'GET',
        url: `/api/v1/spaces/${held.spaceId}/accounts/${randomUUID()}`,
      }),
    ]);
    expect(responses.map(({ statusCode }) => statusCode)).toEqual([404, 404, 404]);
  });

  it('keeps foreign account POSTs indistinguishable and free of producer effects', async () => {
    const sufficient = await issue(['accounts:write']);
    const insufficient = await issue(['accounts:read']);
    const before = await accountProducerCounts();
    const beforeAssets = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ count: string }>('SELECT count(*)::text AS count FROM public.assets'),
    );
    const responses = await Promise.all(
      [sufficient, insufficient].map((issued, index) =>
        asPat(issued, {
          method: 'POST',
          url: `/api/v1/spaces/${randomUUID()}/accounts`,
          headers: { 'idempotency-key': `foreign-post-${String(index)}` },
          payload: accountPayload(),
        }),
      ),
    );
    expect(
      responses.map((response) => [response.statusCode, response.json<{ code: string }>().code]),
    ).toEqual([
      [404, 'not_found'],
      [404, 'not_found'],
    ]);
    expect(await accountProducerCounts()).toEqual(before);
    const afterAssets = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ count: string }>('SELECT count(*)::text AS count FROM public.assets'),
    );
    expect(afterAssets.rows).toEqual(beforeAssets.rows);
    const used = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ id: string; used: boolean }>(
        'SELECT id, last_used_at IS NOT NULL AS used FROM public.personal_access_tokens WHERE id IN ($1, $2) ORDER BY id',
        [sufficient.personal_access_token.id, insufficient.personal_access_token.id],
      ),
    );
    expect(used.rows).toHaveLength(2);
    expect(used.rows.every((row) => row.id.length > 0 && row.used === false)).toBe(true);
  });

  it.each(['invalid', 'expired', 'revoked'] as const)(
    'challenges an %s account PAT as Bearer',
    async (state) => {
      const issued = await issue(['accounts:read']);
      if (state !== 'invalid') {
        await withSuperuser(database.superuserUrl, (client) =>
          client.query(
            state === 'expired'
              ? `UPDATE personal_access_tokens
                    SET created_at = now() - interval '1 minute',
                        expires_at = now() - interval '1 second'
                  WHERE id = $1`
              : `UPDATE personal_access_tokens
                    SET revoked_at = now(), updated_at = now()
                  WHERE id = $1`,
            [issued.personal_access_token.id],
          ),
        );
      }
      const response = await request({
        method: 'GET',
        url: `/api/v1/spaces/${held.spaceId}/accounts`,
        headers: {
          authorization: `Bearer ${state === 'invalid' ? 'synthetic-invalid' : issued.token}`,
        },
      });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
    },
  );

  it('creates with an existing asset using only accounts:write and no browser CSRF inputs', async () => {
    const issued = await issue(['accounts:write']);
    const before = await accountProducerCounts();
    const response = await asPat(issued, {
      method: 'POST',
      url: `/api/v1/spaces/${held.spaceId}/accounts`,
      headers: { 'idempotency-key': 'pat-existing-asset' },
      payload: accountPayload({ name: 'PAT existing asset account' }),
    });

    expect(response.statusCode).toBe(201);
    const after = await accountProducerCounts();
    expect(after).toEqual(
      Object.fromEntries(
        Object.entries(before).map(([key, value]) => [key, String(Number(value) + 1)]),
      ),
    );
    const accountId = response.json<{ account_id: string }>().account_id;
    const audit = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{
        actor_id: string;
        authentication_mechanism: string;
        authentication_personal_access_token_id: string | null;
        safe_metadata: { version: number };
      }>(
        `SELECT actor_id, authentication_mechanism,
                authentication_personal_access_token_id, safe_metadata
           FROM audit_events
          WHERE action = 'account.created' AND target_id = $1`,
        [accountId],
      ),
    );
    expect(audit.rows).toEqual([
      {
        actor_id: held.actorId,
        authentication_mechanism: 'personal_access_token',
        authentication_personal_access_token_id: issued.personal_access_token.id,
        safe_metadata: { version: 1 },
      },
    ]);
    expect(fixture.captured.text().includes(issued.token)).toBe(false);
  });

  it.each([
    ['accounts:write', ['configuration:write'], false],
    ['configuration:write', ['accounts:write'], true],
  ] as const)('rejects create when %s is missing', async (_missing, scopes, inlineAsset) => {
    const issued = await issue(scopes);
    const response = await asPat(issued, {
      method: 'POST',
      url: `/api/v1/spaces/${held.spaceId}/accounts`,
      headers: { 'idempotency-key': `missing-${_missing}` },
      payload: accountPayload(
        inlineAsset
          ? {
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
            }
          : {},
      ),
    });
    expect(response.statusCode).toBe(403);
    expect(response.json<{ code: string }>().code).toBe('insufficient_scope');
  });

  it('requires configuration:write only for inline asset creation', async () => {
    const issued = await issue(['accounts:write', 'configuration:write']);
    const response = await asPat(issued, {
      method: 'POST',
      url: `/api/v1/spaces/${held.spaceId}/accounts`,
      headers: { 'idempotency-key': 'pat-inline-asset' },
      payload: accountPayload({
        name: 'PAT inline asset account',
        account_type: 'generic',
        accounting_role: 'liability',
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
      }),
    });
    expect(response.statusCode).toBe(201);
  });

  it('retains Origin and CSRF enforcement for session account creation', async () => {
    const response = await request({
      method: 'POST',
      url: `/api/v1/spaces/${held.spaceId}/accounts`,
      cookies: { [SESSION_COOKIE]: held.session, [CSRF_COOKIE]: held.csrfCookie },
      headers: { 'idempotency-key': 'session-still-csrf-bound' },
      payload: accountPayload(),
    });
    expect(response.statusCode).toBe(403);
  });

  it('rolls back PAT last-used and every account producer effect when audit persistence fails', async () => {
    const issued = await issue(['accounts:write']);
    const before = await accountProducerCounts();
    await withSuperuser(database.superuserUrl, (client) =>
      client.query('REVOKE INSERT ON public.audit_events FROM valtally_runtime'),
    );
    try {
      const response = await asPat(issued, {
        method: 'POST',
        url: `/api/v1/spaces/${held.spaceId}/accounts`,
        headers: { 'idempotency-key': 'pat-rollback' },
        payload: accountPayload({ name: 'Rolled back account' }),
      });
      expect(response.statusCode).toBe(500);
      expect(await accountProducerCounts()).toEqual(before);
      const state = await withSuperuser(database.superuserUrl, (client) =>
        client.query<{ used: boolean }>(
          'SELECT last_used_at IS NOT NULL AS used FROM personal_access_tokens WHERE id = $1',
          [issued.personal_access_token.id],
        ),
      );
      expect(state.rows[0]).toEqual({ used: false });
    } finally {
      await withSuperuser(database.superuserUrl, (client) =>
        client.query('GRANT INSERT ON public.audit_events TO valtally_runtime'),
      );
    }
  });

  it('keeps session audit attribution free of a credential reference', async () => {
    const accountId = await createOwnerAccount('session-audit-authentication');
    const audit = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{
        authentication_mechanism: string;
        authentication_personal_access_token_id: string | null;
      }>(
        `SELECT authentication_mechanism, authentication_personal_access_token_id
           FROM audit_events
          WHERE action = 'account.created' AND target_id = $1`,
        [accountId],
      ),
    );
    expect(audit.rows).toEqual([
      {
        authentication_mechanism: 'owner_session',
        authentication_personal_access_token_id: null,
      },
    ]);
  });
});

describe('categorized transaction public boundary', () => {
  async function createCategory(
    direction: 'expense' | 'income',
  ): Promise<{ readonly id: string; readonly name: string; readonly direction: string }> {
    const response = await asOwner({
      method: 'POST',
      url: `/api/v1/spaces/${held.spaceId}/categories`,
      headers: { 'idempotency-key': `category-${direction}` },
      payload: { name: direction === 'expense' ? 'Groceries' : 'Salary', direction },
    });
    expect(response.statusCode).toBe(201);
    return response.json();
  }

  function transactionCommand(
    accountId: string,
    categoryId: string,
    direction: 'expense' | 'income',
    quantity: string,
  ): Readonly<Record<string, unknown>> {
    return {
      direction,
      account_id: accountId,
      category_id: categoryId,
      amount: { asset_id: held.assetId, quantity },
      effective_date: '2000-01-01',
    };
  }

  it('previews, explicitly commits, lists, and updates the exact balance for expense and income', async () => {
    const accountId = await createOwnerAccount('transaction-account');
    const expense = await createCategory('expense');
    const income = await createCategory('income');

    for (const [direction, category, quantity] of [
      ['expense', expense, '2'],
      ['income', income, '7'],
    ] as const) {
      const command = transactionCommand(accountId, category.id, direction, quantity);
      const preview = await asOwner({
        method: 'POST',
        url: `/api/v1/spaces/${held.spaceId}/transactions/preview`,
        payload: command,
      });
      expect(preview.statusCode).toBe(200);
      const body = preview.json<{
        receipt: string;
        consequences: readonly { leg: string; quantity: string }[];
      }>();
      expect(body.consequences).toEqual(
        direction === 'expense'
          ? [
              expect.objectContaining({ leg: 'account', quantity: '-2' }),
              expect.objectContaining({ leg: 'category', quantity: '2' }),
            ]
          : [
              expect.objectContaining({ leg: 'account', quantity: '7' }),
              expect.objectContaining({ leg: 'category', quantity: '-7' }),
            ],
      );
      const committed = await asOwner({
        method: 'POST',
        url: `/api/v1/spaces/${held.spaceId}/transactions/commit`,
        headers: { 'idempotency-key': `transaction-${direction}` },
        payload: { command, receipt: body.receipt },
      });
      expect(committed.statusCode).toBe(201);
    }

    const journalUrl = `/api/v1/spaces/${held.spaceId}/journal`;
    const journal = await asOwner({
      method: 'GET',
      url: `${journalUrl}?account_id=${accountId}&kind=income&limit=1`,
    });
    expect(journal.statusCode).toBe(200);
    expect(
      journal.json<{
        operations: unknown[];
        summary: { closing: string; income: string; expense: string }[];
      }>(),
    ).toMatchObject({
      operations: [expect.objectContaining({ kind: 'income' })],
      summary: [expect.objectContaining({ closing: '5', income: '7', expense: '0' })],
    });
    const valued = await asOwner({
      method: 'GET',
      url: `${journalUrl}?account_id=${accountId}&kind=income&limit=1&value_summary=true`,
    });
    expect(valued.statusCode).toBe(200);
    expect(valued.json()).toMatchObject({
      summary: journal.json<{ summary: { asset: { id: string } }[] }>().summary,
      valued_summary: {
        asset: { code: 'RUB' },
        closing: '5',
        income: '7',
        expense: '0',
        valuation_complete: true,
      },
    });
    expect(valued.json()).not.toHaveProperty('summary_positions');
    const assetId = journal.json<{ summary: { asset: { id: string } }[] }>().summary[0]!.asset.id;
    const afterNativePage = await asOwner({
      method: 'GET',
      url: `${journalUrl}?account_id=${accountId}&kind=income&value_summary=true&summary_cursor=${assetId}`,
    });
    expect(afterNativePage.statusCode).toBe(200);
    expect(afterNativePage.json()).toMatchObject({
      summary: [],
      valued_summary: valued.json<{ valued_summary: unknown }>().valued_summary,
    });
    const noMatchingFlow = await asOwner({
      method: 'GET',
      url: `${journalUrl}?account_id=${accountId}&from=9999-12-31&value_summary=true`,
    });
    expect(noMatchingFlow.statusCode).toBe(200);
    expect(noMatchingFlow.json()).toMatchObject({
      valued_summary: { closing: '5', income: '0', expense: '0' },
    });
    for (const query of [
      'limit=201',
      'cursor=2020-99-99:00000000-0000-4000-8000-000000000000',
      'cursor=2020-01-01:------------------------------------',
      'from=2021-01-01&to=2020-01-01',
    ]) {
      const refused = await asOwner({ method: 'GET', url: `${journalUrl}?${query}` });
      expect(refused.statusCode).toBe(400);
    }

    for (const limit of [51, 100, 200])
      expect(
        (await asOwner({ method: 'GET', url: `${journalUrl}?limit=${limit}` })).statusCode,
      ).toBe(200);

    const [listed, balance] = await Promise.all([
      asOwner({ method: 'GET', url: `/api/v1/spaces/${held.spaceId}/transactions` }),
      asOwner({ method: 'GET', url: openingUrl(accountId, 'balance') }),
    ]);
    expect(listed.statusCode).toBe(200);
    expect(listed.json<{ transactions: readonly unknown[] }>().transactions).toHaveLength(2);
    expect(balance.statusCode).toBe(200);
    expect(balance.json<{ quantity: string; natural_quantity: string }>()).toMatchObject({
      quantity: '5',
      natural_quantity: '5',
    });
  });

  it('requires each configuration and transaction scope before resource disclosure', async () => {
    const accountId = await createOwnerAccount('transaction-scope-account');
    const category = await createCategory('expense');
    const command = transactionCommand(accountId, category.id, 'expense', '1');
    const preview = await asOwner({
      method: 'POST',
      url: `/api/v1/spaces/${held.spaceId}/transactions/preview`,
      payload: command,
    });
    const receipt = preview.json<{ receipt: string }>().receipt;

    const cases = [
      [await issue(['transactions:read']), 'GET', `/api/v1/spaces/${held.spaceId}/categories`],
      [await issue(['configuration:read']), 'POST', `/api/v1/spaces/${held.spaceId}/categories`],
      [await issue(['configuration:read']), 'GET', `/api/v1/spaces/${held.spaceId}/transactions`],
      [
        await issue(['transactions:write']),
        'POST',
        `/api/v1/spaces/${held.spaceId}/transactions/preview`,
      ],
      [
        await issue(['transactions:read']),
        'POST',
        `/api/v1/spaces/${held.spaceId}/transactions/preview`,
      ],
      [
        await issue(['transactions:read']),
        'POST',
        `/api/v1/spaces/${held.spaceId}/transactions/commit`,
      ],
      [
        await issue(['transactions:write']),
        'POST',
        `/api/v1/spaces/${held.spaceId}/transactions/commit`,
      ],
    ] as const;
    for (const [pat, method, url] of cases) {
      const response = await asPat(pat, {
        method,
        url,
        ...(method === 'POST'
          ? url.endsWith('/categories')
            ? {
                headers: { 'idempotency-key': 'missing-category-scope' },
                payload: { name: 'Blocked', direction: 'expense' },
              }
            : url.endsWith('/commit')
              ? {
                  headers: { 'idempotency-key': 'missing-commit-scope' },
                  payload: { command, receipt },
                }
              : { payload: command }
          : {}),
      });
      expect(response.statusCode).toBe(403);
      expect(response.json<{ code: string }>().code).toBe('insufficient_scope');
    }
  });

  it('keeps a valid fully-scoped PAT bound to its own space', async () => {
    const pat = await issue([
      'configuration:read',
      'configuration:write',
      'transactions:read',
      'transactions:write',
    ]);
    const foreignSpace = randomUUID();
    for (const options of [
      { method: 'GET', url: `/api/v1/spaces/${foreignSpace}/categories` },
      { method: 'GET', url: `/api/v1/spaces/${foreignSpace}/transactions` },
      {
        method: 'POST',
        url: `/api/v1/spaces/${foreignSpace}/categories`,
        headers: { 'idempotency-key': 'foreign-category' },
        payload: { name: 'Foreign', direction: 'expense' },
      },
    ] as const) {
      const response = await asPat(pat, options);
      expect(response.statusCode).toBe(404);
      expect(response.json<{ code: string }>().code).toBe('not_found');
    }
  });
});

describe('transfer HTTP authorization and reporting boundary', () => {
  function transferCommand(sourceAccountId: string, destinationAccountId: string) {
    return {
      source_account_id: sourceAccountId,
      destination_account_id: destinationAccountId,
      source_amount: { asset_id: held.assetId, quantity: '12.34' },
      destination_amount: { asset_id: held.assetId, quantity: '12.34' },
      effective_date: '2000-01-01',
    };
  }

  it('previews, confirms and reads one exact transfer from both accounts and overview', async () => {
    const sourceAccountId = await createOwnerAccount('transfer-source');
    const destinationAccountId = await createOwnerAccount('transfer-destination');
    const command = transferCommand(sourceAccountId, destinationAccountId);
    const previewResponse = await asOwner({
      method: 'POST',
      url: `/api/v1/spaces/${held.spaceId}/transfers/preview`,
      payload: command,
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json<{
      receipt: string;
      consequences: readonly { leg: string; quantity: string }[];
    }>();
    expect(preview.consequences).toEqual([
      expect.objectContaining({ leg: 'source', quantity: '-12.34' }),
      expect.objectContaining({ leg: 'destination', quantity: '12.34' }),
    ]);
    const committed = await asOwner({
      method: 'POST',
      url: `/api/v1/spaces/${held.spaceId}/transfers/commit`,
      headers: { 'idempotency-key': 'transfer-commit' },
      payload: { command, receipt: preview.receipt },
    });
    expect(committed.statusCode).toBe(201);

    for (const accountId of [sourceAccountId, destinationAccountId]) {
      const listed = await asOwner({
        method: 'GET',
        url: `/api/v1/spaces/${held.spaceId}/transfers?account_id=${accountId}`,
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json<{ transfers: readonly unknown[] }>().transfers).toHaveLength(1);
    }
    const overview = await asOwner({
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}/overview?activity_limit=1`,
    });
    expect(overview.statusCode).toBe(200);
    expect(overview.json()).toMatchObject({
      valuation_complete: true,
      known_subtotal: { quantity: '0' },
      unvalued_positions: [],
      recent_activity: [{ kind: 'transfer', ledger_version: '1' }],
      ledger_version: '1',
    });
    expect(fixture.captured.text().includes(preview.receipt)).toBe(false);
  });

  it('requires each read and write scope independently for transfer preview and commit', async () => {
    const sourceAccountId = await createOwnerAccount('transfer-scope-source');
    const destinationAccountId = await createOwnerAccount('transfer-scope-destination');
    const command = transferCommand(sourceAccountId, destinationAccountId);
    const ownerPreview = await asOwner({
      method: 'POST',
      url: `/api/v1/spaces/${held.spaceId}/transfers/preview`,
      payload: command,
    });
    const receipt = ownerPreview.json<{ receipt: string }>().receipt;
    const readOnly = await issue(['transactions:read']);
    const writeOnly = await issue(['transactions:write']);
    for (const [pat, suffix] of [
      [readOnly, 'preview'],
      [writeOnly, 'preview'],
      [readOnly, 'commit'],
      [writeOnly, 'commit'],
    ] as const) {
      const response = await asPat(pat, {
        method: 'POST',
        url: `/api/v1/spaces/${held.spaceId}/transfers/${suffix}`,
        ...(suffix === 'commit'
          ? {
              headers: { 'idempotency-key': `missing-transfer-${pat.personal_access_token.id}` },
              payload: { command, receipt },
            }
          : { payload: command }),
      });
      expect(response.statusCode).toBe(403);
      expect(response.body.includes(receipt), 'scope failure exposed transfer receipt').toBe(false);
      expect(response.json<{ code: string }>().code).toBe('insufficient_scope');
    }
    const noRead = await asPat(writeOnly, {
      method: 'GET',
      url: `/api/v1/spaces/${held.spaceId}/overview`,
    });
    expect(noRead.statusCode).toBe(403);
  });
});

describe('opening balance HTTP authorization and receipt boundary', () => {
  it('completes one session flow and one PAT flow, then replays before receipt validation', async () => {
    const sessionAccountId = await createOwnerAccount('opening-session-account');
    const sessionCommand = openingCommand('12.34');
    const initial = await asOwner({
      method: 'GET',
      url: openingUrl(sessionAccountId, 'balance'),
    });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual(
      expect.objectContaining({
        account_id: sessionAccountId,
        quantity: '0',
        natural_quantity: '0',
        presentation: 'ledger',
        ledger_version: '0',
      }),
    );

    const preview = await asOwner({
      method: 'POST',
      url: openingUrl(sessionAccountId, 'opening/preview'),
      payload: sessionCommand,
    });
    expect(preview.statusCode).toBe(200);
    const sessionPreview = extractReceipt(preview);
    expect(sessionPreview.body).toEqual(
      expect.objectContaining({
        command: sessionCommand,
        account: { id: sessionAccountId, accounting_role: 'asset' },
        ledger_quantity: '12.34',
        consequences: [
          { leg: 'account', account_id: sessionAccountId, quantity: '12.34' },
          { leg: 'opening_equity', quantity: '-12.34' },
        ],
        projected_balance: { quantity: '12.34', natural_quantity: '12.34' },
        commit_required: true,
      }),
    );

    const committed = await asOwner({
      method: 'POST',
      url: openingUrl(sessionAccountId, 'opening/commit'),
      headers: { 'idempotency-key': 'opening-session-commit' },
      payload: { command: sessionCommand, receipt: sessionPreview.receipt },
    });
    expect(committed.statusCode).toBe(201);
    const committedBody = committed.json<OpeningCommitBody>();
    expect(committedBody.journal_entry_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(committedBody.journal_entry_revision_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(committedBody.ledger_version).toBe('1');

    const invalidAfterCommit = `${sessionPreview.receipt.slice(0, -1)}${
      sessionPreview.receipt.endsWith('A') ? 'B' : 'A'
    }`;
    const replay = await asOwner({
      method: 'POST',
      url: openingUrl(sessionAccountId, 'opening/commit'),
      headers: { 'idempotency-key': 'opening-session-commit' },
      payload: { command: sessionCommand, receipt: invalidAfterCommit },
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.json<OpeningCommitBody>()).toEqual(committedBody);

    const patAccountId = await createOwnerAccount('opening-pat-account');
    const pat = await issue(['transactions:read', 'transactions:write']);
    const patCommand = openingCommand('-4.5');
    const patPreviewResponse = await asPat(pat, {
      method: 'POST',
      url: openingUrl(patAccountId, 'opening/preview'),
      payload: patCommand,
    });
    expect(patPreviewResponse.statusCode).toBe(200);
    const patPreview = extractReceipt(patPreviewResponse);
    const patCommitted = await asPat(pat, {
      method: 'POST',
      url: openingUrl(patAccountId, 'opening/commit'),
      headers: { 'idempotency-key': 'opening-pat-commit' },
      payload: { command: patCommand, receipt: patPreview.receipt },
    });
    expect(patCommitted.statusCode).toBe(201);
    const patBalance = await asPat(pat, {
      method: 'GET',
      url: openingUrl(patAccountId, 'balance'),
    });
    expect(patBalance.statusCode).toBe(200);
    expect(patBalance.json()).toEqual(
      expect.objectContaining({
        account_id: patAccountId,
        quantity: '-4.5',
        natural_quantity: '-4.5',
        ledger_version: '2',
      }),
    );
    expect(fixture.captured.text().includes(sessionPreview.receipt)).toBe(false);
    expect(fixture.captured.text().includes(patPreview.receipt)).toBe(false);
  });

  it('requires the named read and write scopes before opening disclosure', async () => {
    const accountId = await createOwnerAccount('opening-scope-account');
    const command = openingCommand('1');
    const ownerPreview = await asOwner({
      method: 'POST',
      url: openingUrl(accountId, 'opening/preview'),
      payload: command,
    });
    const preview = extractReceipt(ownerPreview);
    const writeOnly = await issue(['transactions:write']);
    const readOnly = await issue(['transactions:read']);

    for (const response of [
      await asPat(writeOnly, { method: 'GET', url: openingUrl(accountId, 'balance') }),
      await asPat(writeOnly, {
        method: 'POST',
        url: openingUrl(accountId, 'opening/preview'),
        payload: command,
      }),
      await asPat(readOnly, {
        method: 'POST',
        url: openingUrl(accountId, 'opening/commit'),
        headers: { 'idempotency-key': 'opening-missing-write' },
        payload: { command, receipt: preview.receipt },
      }),
    ]) {
      expect(response.statusCode).toBe(403);
      expect(response.json<{ code: string }>().code).toBe('insufficient_scope');
    }
  });

  it('keeps a PAT-bound foreign space indistinguishable from absent', async () => {
    const pat = await issue(['transactions:read', 'transactions:write']);
    const response = await asPat(pat, {
      method: 'POST',
      url: `/api/v1/spaces/${randomUUID()}/accounts/${randomUUID()}/opening/preview`,
      payload: openingCommand('1'),
    });
    expect(response.statusCode).toBe(404);
    expect(response.json<{ code: string }>().code).toBe('not_found');
  });

  it('rejects an invalid receipt without reflecting or persisting it', async () => {
    const accountId = await createOwnerAccount('opening-invalid-receipt-account');
    const command = openingCommand('8');
    const previewResponse = await asOwner({
      method: 'POST',
      url: openingUrl(accountId, 'opening/preview'),
      payload: command,
    });
    const preview = extractReceipt(previewResponse);
    const invalidReceipt = `${preview.receipt.slice(0, -1)}${
      preview.receipt.endsWith('A') ? 'B' : 'A'
    }`;
    const before = await openingProducerCounts();
    const response = await asOwner({
      method: 'POST',
      url: openingUrl(accountId, 'opening/commit'),
      headers: { 'idempotency-key': 'opening-invalid-receipt' },
      payload: { command, receipt: invalidReceipt },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json<{ code: string }>().code).toBe('preview_receipt_invalid');
    expect(await openingProducerCounts()).toEqual(before);
    const responseExposedReceipt = response.body.includes(invalidReceipt);
    const logsExposedReceipt = fixture.captured.text().includes(invalidReceipt);
    expect(responseExposedReceipt, 'opening error response exposed its opaque receipt').toBe(false);
    expect(logsExposedReceipt, 'opening error logs exposed its opaque receipt').toBe(false);
  });

  it('previews canonical zero without a receipt or any financial effect', async () => {
    const accountId = await createOwnerAccount('opening-zero-account');
    const before = await openingProducerCounts();
    const response = await asOwner({
      method: 'POST',
      url: openingUrl(accountId, 'opening/preview'),
      payload: openingCommand('0'),
    });
    expect(response.statusCode).toBe(200);
    const { receipt, ...safeBody } = response.json<OpeningPreviewBody>();
    expect(safeBody).toEqual(
      expect.objectContaining({
        ledger_quantity: '0',
        consequences: [],
        projected_balance: { quantity: '0', natural_quantity: '0' },
        commit_required: false,
        receipt_expires_at: null,
      }),
    );
    expect(receipt).toBeNull();
    expect(await openingProducerCounts()).toEqual(before);
  });
});

describe('journal tag creation authority and exact identity reuse', () => {
  it.each(['transactions', 'transfers'] as const)(
    'guards %s preview, commit and replay without metadata side effects',
    async (family) => {
      const source = await createOwnerAccount('tag-source');
      const destination = await createOwnerAccount('tag-destination');
      const category = await asOwner({
        method: 'POST',
        url: `/api/v1/spaces/${held.spaceId}/categories`,
        headers: { 'idempotency-key': 'tag-category' },
        payload: { name: 'Synthetic tag category', direction: 'expense' },
      });
      expect(category.statusCode).toBe(201);
      const basic =
        family === 'transactions'
          ? {
              direction: 'expense',
              account_id: source,
              category_id: category.json<{ id: string }>().id,
              amount: { asset_id: held.assetId, quantity: '2' },
              effective_date: '2000-01-01',
            }
          : {
              source_account_id: source,
              destination_account_id: destination,
              source_amount: { asset_id: held.assetId, quantity: '2' },
              destination_amount: { asset_id: held.assetId, quantity: '2' },
              effective_date: '2000-01-01',
            };
      const limited = await issue(['transactions:read', 'transactions:write']);
      const capable = await issue([
        'transactions:read',
        'transactions:write',
        'configuration:write',
      ]);
      const root = `/api/v1/spaces/${held.spaceId}/${family}`;
      const invoke = (
        token: string,
        action: string,
        payload: Readonly<Record<string, unknown>>,
        key = 'tag-command',
      ) =>
        request({
          method: 'POST',
          url: `${root}/${action}`,
          headers: { authorization: `Bearer ${token}`, 'idempotency-key': key },
          payload,
        });
      const counts = () =>
        withSuperuser(
          database.superuserUrl,
          async (client) =>
            (
              await client.query<Record<string, string>>(
                `SELECT (SELECT count(*) FROM tags)::text AS tags, (SELECT count(*) FROM journal_revision_tags)::text AS links, (SELECT count(*) FROM journal_entries)::text AS entries, (SELECT count(*) FROM postings)::text AS postings, (SELECT count(*) FROM mutation_results)::text AS results, (SELECT count(*) FROM audit_events)::text AS audits, (SELECT count(*) FROM outbox_events)::text AS events`,
              )
            ).rows,
        );
      const command = { ...basic, tags: [' Synthetic, new tag '] };
      const before = await counts();
      expect((await invoke(limited.token, 'preview', command)).statusCode).toBe(403);
      const preview = await invoke(capable.token, 'preview', command);
      expect(preview.statusCode).toBe(200);
      const payload = { command, receipt: preview.json<{ receipt: string }>().receipt };
      expect((await invoke(limited.token, 'commit', payload)).statusCode).toBe(403);
      expect(await counts()).toEqual(before);
      const committed = await invoke(capable.token, 'commit', payload);
      expect(committed.statusCode).toBe(201);
      const after = await counts();
      expect((await invoke(limited.token, 'preview', command)).statusCode).toBe(403);
      expect((await invoke(limited.token, 'commit', payload)).statusCode).toBe(403);
      expect((await invoke(capable.token, 'commit', payload)).json()).toEqual(committed.json());
      expect(await counts()).toEqual(after);

      const names = ['Travel, work', ' exact tag ', 'Synthetic long imported tag '.repeat(12)];
      const ids = names.map(() => randomUUID());
      await withSuperuser(database.superuserUrl, async (client) => {
        for (const [index, name] of names.entries())
          await client.query('INSERT INTO tags(id,financial_space_id,name) VALUES ($1,$2,$3)', [
            ids[index],
            held.spaceId,
            name,
          ]);
      });
      const reuse = { ...basic, tag_ids: ids };
      const reusePreview = await invoke(limited.token, 'preview', reuse);
      expect(reusePreview.statusCode).toBe(200);
      expect(reusePreview.json<{ command: unknown }>().command).toEqual(reuse);
      const reusePayload = {
        command: reuse,
        receipt: reusePreview.json<{ receipt: string }>().receipt,
      };
      const saved = await invoke(limited.token, 'commit', reusePayload, 'reuse-tags');
      expect(saved.statusCode).toBe(201);
      expect((await invoke(limited.token, 'commit', reusePayload, 'reuse-tags')).json()).toEqual(
        saved.json(),
      );
      const reusedCounts = await counts();
      for (const id of ids) {
        const page = await request({
          method: 'GET',
          url: `/api/v1/spaces/${held.spaceId}/journal?tag_id=${id}`,
          headers: { authorization: `Bearer ${limited.token}` },
        });
        expect(page.statusCode).toBe(200);
        const operations = page.json<{ operations: { tags: string[] }[] }>().operations;
        expect(operations).toHaveLength(1);
        expect(operations[0]?.tags.toSorted()).toEqual(names.toSorted());
      }
      const invalid = { ...basic, tag_ids: [randomUUID()] };
      expect((await invoke(limited.token, 'preview', invalid)).statusCode).toBe(404);
      expect(
        (
          await invoke(
            limited.token,
            'commit',
            { ...reusePayload, command: invalid },
            'missing-tag',
          )
        ).statusCode,
      ).toBe(404);
      expect(await counts()).toEqual(reusedCounts);
      const entry = saved.json<{ journal_entry_id: string; journal_entry_revision_id: string }>();
      const correctionRoot = `/api/v1/spaces/${held.spaceId}/journal/corrections`;
      const correctionFor = (metadata: Record<string, unknown>) => ({
        entry_id: entry.journal_entry_id,
        expected_revision_id: entry.journal_entry_revision_id,
        action: 'edit',
        ...(family === 'transactions'
          ? { transaction: { ...basic, ...metadata } }
          : { transfer: { ...basic, ...metadata } }),
      });
      const correct = (
        token: string,
        action: string,
        payload: Record<string, unknown>,
        key = 'correct-tags',
      ) =>
        request({
          method: 'POST',
          url: `${correctionRoot}/${action}`,
          headers: { authorization: `Bearer ${token}`, 'idempotency-key': key },
          payload,
        });
      const named = correctionFor({ tags: [' new, correction tag '] });
      const beforeCorrection = await counts();
      expect((await correct(limited.token, 'preview', named)).statusCode).toBe(403);
      const previewCorrection = await correct(capable.token, 'preview', named);
      expect(previewCorrection.statusCode).toBe(200);
      const namedPayload = {
        command: named,
        receipt: previewCorrection.json<{ receipt: string }>().receipt,
      };
      expect((await correct(limited.token, 'commit', namedPayload)).statusCode).toBe(403);
      expect(await counts()).toEqual(beforeCorrection);
      const correctionSaved = await correct(capable.token, 'commit', namedPayload);
      expect(correctionSaved.statusCode).toBe(201);
      const afterCorrection = await counts();
      expect((await correct(limited.token, 'commit', namedPayload)).statusCode).toBe(403);
      expect((await correct(limited.token, 'preview', named)).statusCode).toBe(403);
      expect((await correct(capable.token, 'commit', namedPayload)).json()).toEqual(
        correctionSaved.json(),
      );
      expect(await counts()).toEqual(afterCorrection);
      const reuseCorrection = {
        ...correctionFor({ tag_ids: ids }),
        expected_revision_id: correctionSaved.json<{ journal_entry_revision_id: string }>()
          .journal_entry_revision_id,
      };
      const reuseReady = await correct(limited.token, 'preview', reuseCorrection);
      expect(reuseReady.statusCode).toBe(200);
      expect(
        (
          await correct(
            limited.token,
            'commit',
            { command: reuseCorrection, receipt: reuseReady.json<{ receipt: string }>().receipt },
            'reuse-correction',
          )
        ).statusCode,
      ).toBe(201);
      const history = await request({
        method: 'GET',
        url: `/api/v1/spaces/${held.spaceId}/journal/${entry.journal_entry_id}/history`,
        headers: { authorization: `Bearer ${limited.token}` },
      });
      expect(history.statusCode).toBe(200);
      expect(
        history
          .json<{ revisions: { tags: { id: string; name: string }[] }[] }>()
          .revisions[0]?.tags.map((t) => t.name)
          .toSorted(),
      ).toEqual(names.toSorted());
      const largeIds = Array.from({ length: 13 }, () => randomUUID());
      await withSuperuser(database.superuserUrl, async (client) => {
        for (const id of largeIds)
          await client.query('INSERT INTO tags(id,financial_space_id,name) VALUES ($1,$2,$3)', [
            id,
            held.spaceId,
            'x'.repeat(65536),
          ]);
      });
      const largeCounts = await counts();
      const tooLarge = { ...basic, tag_ids: largeIds };
      expect((await invoke(limited.token, 'preview', tooLarge)).statusCode).toBe(422);
      expect(
        (
          await invoke(
            limited.token,
            'commit',
            { ...reusePayload, command: tooLarge },
            'large-tags',
          )
        ).statusCode,
      ).toBe(422);
      expect(await counts()).toEqual(largeCounts);
    },
  );
});

it('keeps usage behind both read scopes and rechecks label/archive authority on replay', async () => {
  const id = await createOwnerAccount();
  const root = `/api/v1/spaces/${held.spaceId}`;
  const configuration = await issue(['configuration:read']);
  const reader = await issue(['configuration:read', 'transactions:read']);
  const writer = await issue(['configuration:write', 'accounts:write']);
  expect((await asPat(configuration, { url: `${root}/entry-choices?kind=tag` })).statusCode).toBe(
    403,
  );
  expect((await asPat(reader, { url: `${root}/entry-choices?kind=tag` })).json()).toEqual({
    recent: [],
    frequent: [],
    matches: [],
    next_cursor: null,
  });
  const beforeCatalog = await accountProducerCounts();
  expect((await asPat(configuration, { url: `${root}/currency-catalog` })).statusCode).toBe(200);
  expect((await asPat(writer, { url: `${root}/currency-catalog` })).statusCode).toBe(403);
  expect(
    (await asPat(configuration, { url: `/api/v1/spaces/${randomUUID()}/currency-catalog` }))
      .statusCode,
  ).toBe(404);
  expect(await accountProducerCounts()).toEqual(beforeCatalog);
  const listed = await asPat(configuration, { url: `${root}/assets` });
  expect(listed.statusCode).toBe(200);
  expect(listed.body).not.toContain('uses');
  const label = {
    method: 'POST' as const,
    url: `${root}/assets/${held.assetId}/presentation`,
    headers: { 'idempotency-key': 'pat-label' },
    payload: {
      expected_version: 1,
      display_name: 'Synthetic renamed unit',
      short_designation: 'SYN',
    },
  };
  const archive = {
    method: 'POST' as const,
    url: `${root}/accounts/${id}/archive`,
    headers: { 'idempotency-key': 'pat-archive' },
    payload: { expected_version: 1, archived: true },
  };
  const organization = {
    method: 'POST' as const,
    url: `${root}/accounts/${id}/organization`,
    headers: { 'idempotency-key': 'pat-organization' },
    payload: {
      expected_version: 2,
      name: 'Synthetic organized account',
      group_name: 'Trips',
      favorite: true,
    },
  };
  const before = await accountProducerCounts();
  expect((await asPat(configuration, label)).statusCode).toBe(403);
  expect((await asPat(configuration, archive)).statusCode).toBe(403);
  expect(await accountProducerCounts()).toEqual(before);
  expect((await asPat(writer, label)).statusCode).toBe(200);
  expect((await asPat(writer, label)).statusCode).toBe(200);
  expect((await asPat(writer, archive)).statusCode).toBe(200);
  expect((await asPat(configuration, organization)).statusCode).toBe(403);
  expect((await asPat(writer, organization)).statusCode).toBe(200);
  expect((await asPat(writer, organization)).statusCode).toBe(200);
  const after = await accountProducerCounts();
  const revoked = await asOwner({
    method: 'DELETE',
    url: `${root}/personal-access-tokens/${writer.personal_access_token.id}`,
  });
  expect(revoked.statusCode).toBe(204);
  expect((await asPat(writer, label)).statusCode).toBe(401);
  expect((await asPat(writer, archive)).statusCode).toBe(401);
  expect((await asPat(writer, organization)).statusCode).toBe(401);
  const final = await accountProducerCounts();
  expect(final['results']).toBe(after['results']);
  expect(final['events']).toBe(after['events']);
  expect(
    (
      await asPat(reader, {
        url: `/api/v1/spaces/90000000-0000-4000-8000-000000000009/entry-choices?kind=tag`,
      })
    ).statusCode,
  ).toBe(404);
});

it.each(['categories', 'tags'] as const)(
  'enforces configuration scope and revocation for %s configuration replay',
  async (kind) => {
    const id = randomUUID();
    await withSuperuser(database.superuserUrl, async (client) => {
      if (kind === 'categories')
        await client.query(
          'INSERT INTO public.categories(id,financial_space_id,name,direction) VALUES($1,$2,$3,$4)',
          [id, held.spaceId, 'Synthetic PAT reference', 'expense'],
        );
      else
        await client.query('INSERT INTO public.tags(id,financial_space_id,name) VALUES($1,$2,$3)', [
          id,
          held.spaceId,
          'Synthetic PAT reference',
        ]);
    });
    const root = `/api/v1/spaces/${held.spaceId}`;
    const reader = await issue(['configuration:read']);
    const writer = await issue(['configuration:write']);
    const request = {
      method: 'POST' as const,
      url: `${root}/${kind}/${id}/configuration`,
      headers: { 'idempotency-key': 'pat-reference' },
      payload: { expected_version: 1, name: 'Renamed PAT reference', archived: true },
    };
    expect((await asPat(reader, request)).statusCode).toBe(403);
    expect((await asPat(writer, request)).statusCode).toBe(200);
    expect((await asPat(writer, request)).statusCode).toBe(200);
    expect((await asPat(writer, { url: `${root}/${kind}/${id}` })).statusCode).toBe(403);
    expect((await asPat(reader, { url: `${root}/${kind}/${id}` })).json()).toMatchObject({
      id,
      version: 2,
      archived: true,
    });
    expect(
      (
        await asOwner({
          method: 'DELETE',
          url: `${root}/personal-access-tokens/${writer.personal_access_token.id}`,
        })
      ).statusCode,
    ).toBe(204);
    expect((await asPat(writer, request)).statusCode).toBe(401);
  },
);

it('requires financial read authority for reports and export, validates continuation and denies revoked tokens', async () => {
  const reader = await issue(['transactions:read']);
  const config = await issue(['configuration:read']);
  const root = `/api/v1/spaces/${held.spaceId}`;
  const report = `${root}/reports?asset_id=${held.assetId}&group=months`;
  const exported = `${root}/journal/export`;
  for (const url of [report, exported, `${root}/valuation`, `${root}/report-analysis`]) {
    expect((await request({ url })).statusCode).toBe(401);
    expect((await asPat(config, { url })).statusCode).toBe(403);
    expect((await asPat(reader, { url })).statusCode).toBe(200);
    expect((await asOwner({ url })).statusCode).toBe(200);
    expect((await asPat(reader, { url: url.replace(held.spaceId, randomUUID()) })).statusCode).toBe(
      404,
    );
  }
  expect((await asPat(reader, { url: report })).json()).toMatchObject({
    totals: { opening: '0', closing: '0', income: '0', expense: '0' },
    months: [],
    ledger_version: '0',
  });
  for (const query of [
    '&from=2020-02-30',
    '&from=2020-03-01&to=2020-02-01',
    '&cursor=2020-13&ledger_version=0',
    '&cursor=2020-01',
  ]) {
    expect((await asPat(reader, { url: report + query })).statusCode).toBe(400);
  }
  expect(
    (await asPat(reader, { url: `${exported}?cursor=2020-01-01:${randomUUID()}` })).statusCode,
  ).toBe(400);
  expect((await asPat(reader, { url: report + '&ledger_version=1' })).statusCode).toBe(412);
  expect((await asPat(reader, { url: exported + '?ledger_version=1' })).statusCode).toBe(412);
  expect(
    (
      await asOwner({
        method: 'DELETE',
        url: `${root}/personal-access-tokens/${reader.personal_access_token.id}`,
      })
    ).statusCode,
  ).toBe(204);
  for (const url of [report, exported, `${root}/valuation`, `${root}/report-analysis`])
    expect((await asPat(reader, { url })).statusCode).toBe(401);
});

it('enforces independent read/write scopes on manual service and wallet routes', async () => {
  const root = `/api/v1/spaces/${held.spaceId}`,
    id = randomUUID();
  const reader = await issue(['accounts:read']);
  const writer = await issue(['accounts:write']);
  const body = {
    expected_version: 0,
    name: 'Synthetic KuCoin',
    provider: 'kucoin',
    kind: 'exchange',
    archived: false,
  };
  expect((await asPat(reader, { method: 'GET', url: `${root}/services` })).statusCode).toBe(200);
  expect(
    (
      await asPat(reader, {
        method: 'POST',
        url: `${root}/services/${id}/configuration`,
        headers: { 'idempotency-key': 'read-denied' },
        payload: body,
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await asPat(writer, {
        method: 'POST',
        url: `${root}/services/${id}/configuration`,
        headers: { 'idempotency-key': 'write-service' },
        payload: body,
      })
    ).statusCode,
  ).toBe(200);
  expect((await asPat(writer, { method: 'GET', url: `${root}/services/${id}` })).statusCode).toBe(
    403,
  );
  expect(
    (
      await asPat(writer, {
        method: 'POST',
        url: `${root}/wallets/${randomUUID()}/accounts`,
        headers: { 'idempotency-key': 'asset-scope-denied' },
        payload: accountPayload(),
      })
    ).statusCode,
  ).toBe(403);
});

it('enforces household configuration and ownership scopes with exact replay and bounded HTTP shapes', async () => {
  const root = `/api/v1/spaces/${held.spaceId}`;
  const id = randomUUID(),
    field = randomUUID(),
    option = randomUUID();
  const body = { expected_version: 0, name: 'Synthetic household person', archived: false };
  const headers = { 'idempotency-key': randomUUID() };
  const reader = await issue(['configuration:read']);
  const writer = await issue(['configuration:write']);
  expect((await asPat(reader, { method: 'GET', url: `${root}/household` })).statusCode).toBe(200);
  expect((await asPat(writer, { method: 'GET', url: `${root}/household` })).statusCode).toBe(403);
  expect(
    (
      await asPat(reader, {
        method: 'POST',
        url: `${root}/people/${id}/configuration`,
        headers,
        payload: body,
      })
    ).statusCode,
  ).toBe(403);
  const write = {
    method: 'POST' as const,
    url: `${root}/people/${id}/configuration`,
    headers,
    payload: body,
  };
  expect((await asPat(writer, write)).statusCode).toBe(200);
  expect((await asPat(writer, write)).statusCode).toBe(200);
  expect(
    (await asPat(writer, { ...write, headers: { 'idempotency-key': randomUUID() } })).statusCode,
  ).toBe(412);
  expect(
    (
      await asPat(writer, {
        method: 'POST',
        url: `${root}/transaction-fields/${field}/configuration`,
        headers: { 'idempotency-key': randomUUID() },
        payload: {
          ...body,
          name: 'Synthetic field',
          applies_to: ['expense'],
          options: [{ id: option, name: 'Synthetic option', archived: false }],
        },
      })
    ).statusCode,
  ).toBe(200);
  const data = (await asPat(reader, { method: 'GET', url: `${root}/household` })).json<{
    people: unknown[];
    fields: { options: { id: string }[] }[];
  }>();
  expect(data.people).toHaveLength(1);
  expect(data.fields[0]?.options[0]?.id).toBe(option);
  const account = await createOwnerAccount();
  const accountWriter = await issue(['accounts:write']);
  const ownership = {
    method: 'POST' as const,
    url: `${root}/accounts/${account}/owners`,
    headers: { 'idempotency-key': randomUUID() },
    payload: { expected_version: 1, person_ids: [id] },
  };
  expect((await asPat(writer, ownership)).statusCode).toBe(403);
  expect((await asPat(accountWriter, ownership)).statusCode).toBe(200);
  const accountReader = await issue(['accounts:read']);
  const owners = await asPat(accountReader, {
    method: 'GET',
    url: `${root}/accounts/${account}/owners`,
  });
  expect(owners.statusCode).toBe(200);
  expect(owners.json()).toMatchObject({ person_ids: [id], inherited_from_wallet: null });
  expect(
    (
      await asPat(writer, {
        ...write,
        url: `/api/v1/spaces/${randomUUID()}/people/${id}/configuration`,
      })
    ).statusCode,
  ).toBe(404);
});

it('returns a terminal validation error for foreign household UUID collisions and rolls all effects back', async () => {
  const foreignSpace = randomUUID(),
    foreignAsset = randomUUID(),
    person = randomUUID(),
    field = randomUUID(),
    option = randomUUID();
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('BEGIN');
    await client.query(
      "INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'GBP','fiat',2,2)",
      [foreignAsset, foreignSpace],
    );
    await client.query(
      "INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale,archived_at) VALUES($1,'Synthetic other household',$2,'UTC','en',now())",
      [foreignSpace, foreignAsset],
    );
    await client.query(
      "INSERT INTO household_people(id,financial_space_id,name,version) VALUES($1,$2,'Synthetic other person',1)",
      [person, foreignSpace],
    );
    await client.query(
      "INSERT INTO transaction_fields(id,financial_space_id,name,version,applies_to) VALUES($1,$2,'Synthetic other field',1,ARRAY['expense'])",
      [field, foreignSpace],
    );
    await client.query(
      "INSERT INTO transaction_field_options(id,financial_space_id,field_id,name) VALUES($1,$2,$3,'Synthetic other choice')",
      [option, foreignSpace, field],
    );
    await client.query('COMMIT');
  });
  const root = `/api/v1/spaces/${held.spaceId}`,
    base = { expected_version: 0, name: 'Synthetic collision', archived: false };
  const before = await accountProducerCounts();
  for (const [path, payload] of [
    [`people/${person}`, base],
    [
      `transaction-fields/${field}`,
      {
        ...base,
        applies_to: ['expense'],
        options: [{ id: randomUUID(), name: 'Synthetic choice', archived: false }],
      },
    ],
    [
      `transaction-fields/${randomUUID()}`,
      {
        ...base,
        applies_to: ['expense'],
        options: [{ id: option, name: 'Synthetic choice', archived: false }],
      },
    ],
  ] as const) {
    const response = await asOwner({
      method: 'POST',
      url: `${root}/${path}/configuration`,
      headers: { 'idempotency-key': randomUUID() },
      payload,
    });
    expect(response.statusCode).toBe(422);
    expect(response.json<{ code: string }>().code).toBe('validation_failed');
  }
  expect(await accountProducerCounts()).toEqual(before);
  expect((await asOwner({ url: `${root}/household` })).json()).toEqual({ people: [], fields: [] });
});

describe('bank credential HTTP authority', () => {
  it('requires owner session, same origin, CSRF and recent authentication; returns redacted replay', async () => {
    const url = `/api/v1/spaces/${held.spaceId}/bank-provider-credentials`;
    const token = Buffer.from('https://synthetic.invalid/claim').toString('base64');
    const payload = { name: 'Synthetic bank provider', provider: 'simplefin', setup_token: token };
    expect((await request({ url })).statusCode).toBe(401);
    const pat = await issue(['accounts:read', 'configuration:write']);
    expect((await asPat(pat, { url })).statusCode).toBe(401);
    expect(
      (
        await asPat(pat, {
          method: 'POST',
          url,
          payload,
          headers: { 'idempotency-key': 'bank-credential' },
        })
      ).statusCode,
    ).toBe(401);
    const write = {
      method: 'POST' as const,
      url,
      payload,
      headers: { 'idempotency-key': 'bank-credential' },
    };
    expect(
      (
        await asOwner({
          ...write,
          headers: { ...write.headers, origin: 'https://foreign.invalid' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await asOwner({ ...write, headers: { ...write.headers, [CSRF_HEADER]: 'wrong' } }))
        .statusCode,
    ).toBe(403);
    const created = await asOwner(write);
    expect(created.statusCode).toBe(201);
    expect(Object.keys(created.json()).sort()).toEqual([
      'application_id',
      'created_at',
      'id',
      'name',
      'ownership',
      'provider',
      'revoked_at',
    ]);
    const replay = await asOwner(write);
    expect(replay.json()).toEqual(created.json());
    const listed = await asOwner({ url });
    expect(listed.statusCode).toBe(200);
    expect(
      created.body.includes(token) ||
        listed.body.includes(token) ||
        fixture.captured.text().includes(token),
    ).toBe(false);
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "UPDATE sessions SET recent_password_authenticated_at=now()-interval '1 day' WHERE user_id=$1",
        [held.actorId],
      ),
    );
    const expired = await asOwner({
      ...write,
      headers: { 'idempotency-key': 'bank-credential-next' },
    });
    expect(expired.statusCode).toBe(201);
  });
});

it('keeps fee transfers on additive endpoints and rejects fees on both legacy routes even after commit', async () => {
  const source = await createOwnerAccount('synthetic-fee-source');
  const asset = randomUUID(),
    destination = randomUUID(),
    category = randomUUID();
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      "INSERT INTO public.assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'CHF','fiat',2,2)",
      [asset, held.spaceId],
    );
    await client.query(
      "INSERT INTO public.accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id) VALUES($1,$2,'Synthetic fee destination','bank','asset','single_asset',$3)",
      [destination, held.spaceId, asset],
    );
    await client.query(
      "INSERT INTO public.categories(id,financial_space_id,name,direction) VALUES($1,$2,'Synthetic fee expense','expense')",
      [category, held.spaceId],
    );
  });
  const command = {
    source_account_id: source,
    destination_account_id: destination,
    source_amount: { asset_id: held.assetId, quantity: '100' },
    destination_amount: { asset_id: asset, quantity: '92' },
    effective_date: '2020-01-01',
    fee: { asset_id: held.assetId, category_id: category, quantity: '2', included_in_source: true },
  };
  const preview = await asOwner({
    method: 'POST',
    url: `/api/v1/spaces/${held.spaceId}/fee-transfers/preview`,
    payload: command,
  });
  expect(preview.statusCode).toBe(200);
  expect(preview.json()).toMatchObject({
    source_exchange_quantity: '98',
    source_debit_quantity: '100',
    fee_category_name: 'Synthetic fee expense',
  });
  expect(preview.json<{ consequences: unknown[] }>().consequences).toHaveLength(6);
  const body = { command, receipt: preview.json<{ receipt: string }>().receipt };
  const headers = { 'idempotency-key': 'synthetic-fee-commit' };
  for (const path of ['preview', 'commit'])
    expect(
      (
        await asOwner({
          method: 'POST',
          url: `/api/v1/spaces/${held.spaceId}/transfers/${path}`,
          payload: path === 'preview' ? command : body,
          ...(path === 'commit' ? { headers } : {}),
        })
      ).statusCode,
    ).toBe(422);
  const saved = await asOwner({
    method: 'POST',
    url: `/api/v1/spaces/${held.spaceId}/fee-transfers/commit`,
    payload: body,
    headers,
  });
  expect(saved.statusCode).toBe(201);
  expect(
    (
      await asOwner({
        method: 'POST',
        url: `/api/v1/spaces/${held.spaceId}/fee-transfers/commit`,
        payload: body,
        headers,
      })
    ).json(),
  ).toEqual(saved.json());
  expect(
    (
      await asOwner({
        method: 'POST',
        url: `/api/v1/spaces/${held.spaceId}/transfers/commit`,
        payload: body,
        headers,
      })
    ).statusCode,
  ).toBe(422);
});

it('bulk balances require financial read authority and reject partial selections', async () => {
  const accountId = await createOwnerAccount('bulk-read-boundary');
  const accountsOnly = await issue(['accounts:read']);
  const reader = await issue(['transactions:read']);
  const url = `/api/v1/spaces/${held.spaceId}/account-balances?account_ids=${accountId}`;
  expect((await asPat(accountsOnly, { method: 'GET', url })).statusCode).toBe(403);
  for (const response of [
    await asOwner({ method: 'GET', url }),
    await asPat(reader, { method: 'GET', url }),
  ]) {
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      balances: [{ account_id: accountId, quantity: '0', ledger_version: '0' }],
    });
  }
  expect((await asPat(reader, { method: 'GET', url: `${url},${accountId}` })).statusCode).toBe(400);
  expect((await asPat(reader, { method: 'GET', url: `${url},${randomUUID()}` })).statusCode).toBe(
    404,
  );
  expect(
    (await asPat(reader, { method: 'GET', url: url.replace(held.spaceId, randomUUID()) }))
      .statusCode,
  ).toBe(404);
  const systemId = randomUUID();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "INSERT INTO accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id,visibility,system_purpose) SELECT $1,financial_space_id,'Synthetic system balance','system','equity','single_asset',asset_id,'system','opening_equity' FROM accounts WHERE id=$2",
      [systemId, accountId],
    ),
  );
  expect((await asPat(reader, { method: 'GET', url: `${url},${systemId}` })).statusCode).toBe(404);
});

it('requires every debt deletion scope before disclosure and again for replay', async () => {
  const scopes = [
    'accounts:read',
    'accounts:write',
    'configuration:write',
    'transactions:read',
    'transactions:write',
  ];
  const writer = await issue(scopes);
  const root = `/api/v1/spaces/${held.spaceId}/plugins/debts`;
  const id = randomUUID();
  const create = await asPat(writer, {
    method: 'POST',
    url: `${root}/${id}`,
    headers: { 'idempotency-key': randomUUID() },
    payload: {
      expected_version: 0,
      direction: 'lent',
      counterparty: 'Synthetic debt',
      due_date: null,
      note: '',
      account_id: null,
      asset_id: held.assetId,
    },
  });
  expect(create.statusCode).toBe(200);
  const data = (await asPat(writer, { url: root })).json<{ ledger_version: string }>();
  const request = {
    method: 'POST' as const,
    url: `${root}/${id}/delete`,
    headers: { 'idempotency-key': randomUUID() },
    payload: { expected_version: 1, expected_ledger_version: data.ledger_version },
  };
  const restricted = await Promise.all(
    scopes
      .filter((scope) => scope !== 'accounts:read')
      .map((missing) => issue(scopes.filter((scope) => scope !== missing))),
  );
  for (const token of restricted) {
    expect((await asPat(token, request)).statusCode).toBe(403);
    expect(
      (await asPat(token, { ...request, url: `${root}/${randomUUID()}/delete` })).statusCode,
    ).toBe(403);
  }
  expect(
    (
      await asPat(writer, {
        ...request,
        url: `/api/v1/spaces/${randomUUID()}/plugins/debts/${id}/delete`,
      })
    ).statusCode,
  ).toBe(404);
  expect((await asPat(writer, request)).statusCode).toBe(200);
  expect((await asPat(writer, request)).json()).toEqual({ resource_id: id });
  for (const token of restricted) expect((await asPat(token, request)).statusCode).toBe(403);
});

async function waitForBlockedRequest(blocker: Client) {
  await expect
    .poll(
      async () => {
        const { rows } = await blocker.query<{ waiting: boolean }>(
          'SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting',
        );
        return rows[0]?.waiting;
      },
      { timeout: 5000 },
    )
    .toBe(true);
}

it.each(['objects', 'valuations'])(
  'denies waiting property %s reads when the session loses membership',
  async (kind) => {
    const objects = `/api/v1/spaces/${held.spaceId}/property-objects`;
    const id = randomUUID();
    expect(
      (
        await asOwner({
          method: 'POST',
          url: `${objects}/${id}`,
          headers: { 'idempotency-key': randomUUID() },
          payload: {
            asset_id: held.assetId,
            name: 'Bike',
            icon: 'box',
            category: 'transport',
            effective_date: '2020-01-01',
            quantity: '100',
          },
        })
      ).statusCode,
    ).toBe(200);
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('BEGIN');
      await client.query('SELECT id FROM financial_spaces WHERE id=$1 FOR NO KEY UPDATE', [
        held.spaceId,
      ]);
      const read = asOwner({ url: kind === 'objects' ? objects : `${objects}/${id}/valuations` });
      try {
        await waitForBlockedRequest(client);
        await client.query(
          'UPDATE financial_space_members SET departed_at=clock_timestamp() WHERE financial_space_id=$1 AND user_id=$2',
          [held.spaceId, held.actorId],
        );
        await client.query('COMMIT');
        expect((await read).statusCode).toBe(404);
      } finally {
        await client.query('ROLLBACK');
        await read;
      }
    });
  },
);

it('stores a first property estimate at the precision of a concurrent committed asset edit', async () => {
  const id = randomUUID();
  const root = `/api/v1/spaces/${held.spaceId}/property-objects`;
  await withSuperuser(database.superuserUrl, async (editor) => {
    await editor.query('BEGIN');
    await editor.query('UPDATE assets SET decimal_places=4 WHERE financial_space_id=$1 AND id=$2', [
      held.spaceId,
      held.assetId,
    ]);
    const saving = asOwner({
      method: 'POST',
      url: `${root}/${id}`,
      headers: { 'idempotency-key': 'property-precision' },
      payload: {
        name: 'Bicycle',
        category: 'transport',
        icon: 'box',
        asset_id: held.assetId,
        effective_date: '2020-01-03',
        quantity: '100',
      },
    });
    try {
      await waitForBlockedRequest(editor);
    } finally {
      await editor.query('COMMIT');
      expect((await saving).json()).toEqual({ object_id: id });
    }
  });
  const list = await asOwner({ url: root });
  expect(list.json()).toMatchObject({ objects: [{ id, latest: { quantity: '100' } }] });
});

it('tracks precise, replay-safe property estimates independently of cash and postings', async () => {
  const accountsOnly = await issue(['accounts:read']);
  const writer = await issue(['transactions:read', 'transactions:write']);
  const base = `/api/v1/spaces/${held.spaceId}`;
  const objects = `${base}/property-objects`;
  const id = randomUUID();
  const read = (url: string) => asPat(writer, { method: 'GET', url });
  const write = (url: string, key: string, payload: Record<string, unknown>) =>
    asPat(writer, { method: 'POST', url, headers: { 'idempotency-key': key }, payload });
  await createOwnerAccount();
  const snapshot = async () => {
    const response = await read(`${base}/account-group-summary`);
    expect(response.statusCode).toBe(200);
    return response.json<{
      capital: string;
      groups: unknown[];
      property: { subtotal: string; count: string };
    }>();
  };
  const before = await snapshot();
  expect(before.capital).toBe('0');
  expect((await asPat(accountsOnly, { method: 'GET', url: objects })).statusCode).toBe(403);
  const url = `${objects}/${id}`;
  const history = `${url}/valuations`;
  const home = {
    name: 'Apartment',
    category: 'real_estate',
    icon: 'house',
    asset_id: held.assetId,
    effective_date: '2020-01-03',
    quantity: '9007199254740993.01',
  };
  expect((await write(url, 'home-currency', { ...home, asset_id: randomUUID() })).statusCode).toBe(
    412,
  );
  expect(
    (await write(url, 'home-precision', { ...home, quantity: '0.0000000000000000000000000000001' }))
      .statusCode,
  ).toBe(422);
  // UUID spellings must not choose distinct advisory-lock keys for the same PostgreSQL row.
  const mixedSpace = held.spaceId.toUpperCase();
  if (mixedSpace !== held.spaceId)
    expect((await write(url.replace(held.spaceId, mixedSpace), 'home-case', home)).statusCode).toBe(
      400,
    );
  // Model a writer holding both locks. A retry must hit the bounded command
  // lock first, even when the financial-space write lock is also busy.
  await withSuperuser(database.superuserUrl, async (blocker) => {
    const key = 'property-busy';
    const lockKey = idempotencyLockKey({
      financialSpaceId: held.spaceId,
      actorId: held.actorId,
      operationId: 'createPropertyObject',
      idempotencyKeyHash: sha256(key),
    });
    await blocker.query('BEGIN');
    try {
      await blocker.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockKey]);
      await blocker.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, hashtextextended($2,0)))',
        [held.spaceId, LEDGER_WRITE_LOCK_NAMESPACE],
      );
      // Bound the negative case as well: release the held locks if a regression
      // makes the request wait on the ledger instead of returning 409.
      const result = await Promise.race([
        write(url, key, home),
        new Promise<null>((resolve) => {
          const timer = setTimeout(() => resolve(null), 4500);
          timer.unref();
        }),
      ]);
      expect(result?.statusCode).toBe(409);
      expect(result?.json()).toMatchObject({ code: 'idempotency_in_progress' });
    } finally {
      await blocker.query('ROLLBACK');
    }
  });
  // An import holding the space row must still be able to enter the Ledger
  // while a property writer is waiting for that row.
  await withSuperuser(database.superuserUrl, async (importer) => {
    await importer.query('BEGIN');
    await importer.query('SELECT id FROM financial_spaces WHERE id=$1 FOR UPDATE', [held.spaceId]);
    const saving = write(url, 'home-create', home);
    try {
      await waitForBlockedRequest(importer);
      const { rows } = await importer.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1, hashtextextended($2,0))) AS acquired',
        [held.spaceId, LEDGER_WRITE_LOCK_NAMESPACE],
      );
      expect(rows[0]?.acquired).toBe(true);
    } finally {
      await importer.query('ROLLBACK');
      expect((await saving).json()).toEqual({ object_id: id });
    }
  });
  const estimate = { expected_version: 1, effective_date: '2020-01-01', quantity: '125' };
  expect((await write(history, 'home-old', estimate)).statusCode).toBe(200);
  expect((await write(history, 'home-old', estimate)).statusCode).toBe(200);
  expect((await write(history, 'home-old', { ...estimate, quantity: '999' })).statusCode).toBe(409);
  expect((await write(history, 'home-stale', estimate)).statusCode).toBe(412);
  expect(
    (
      await write(history, 'home-future', {
        ...estimate,
        expected_version: 2,
        effective_date: '9999-01-01',
      })
    ).statusCode,
  ).toBe(422);
  expect((await read(objects)).json()).toMatchObject({
    objects: [
      { id, version: 2, latest: { quantity: home.quantity, effective_date: home.effective_date } },
    ],
  });
  const after = await snapshot();
  expect(after).toMatchObject({
    capital: home.quantity,
    groups: before.groups,
    property: { count: '1', subtotal: home.quantity },
  });
  expect((await read(`${history}?limit=1`)).json()).toEqual({
    valuations: [{ effective_date: home.effective_date, quantity: home.quantity }],
    next_cursor: home.effective_date,
  });
  expect((await read(`${history}?limit=1&cursor=${home.effective_date}`)).json()).toEqual({
    valuations: [{ effective_date: estimate.effective_date, quantity: estimate.quantity }],
    next_cursor: null,
  });
  expect(
    (
      await write(history, 'home-zero', {
        expected_version: 2,
        effective_date: home.effective_date,
        quantity: '0',
      })
    ).statusCode,
  ).toBe(200);
  expect(await snapshot()).toMatchObject({
    capital: '0',
    groups: before.groups,
    property: { count: '1', subtotal: '0' },
  });
  const concurrent = await Promise.all(
    ['first', 'second'].map((key) =>
      write(history, 'home-race-' + key, {
        expected_version: 3,
        effective_date: home.effective_date,
        quantity: '0',
      }),
    ),
  );
  expect(concurrent.map((r) => r.statusCode).sort()).toEqual([200, 412]);
  await withSuperuser(database.superuserUrl, async (client) => {
    const counts = await client.query<{
      posted: string;
      results: string;
      audits: string;
      events: string;
    }>(
      `SELECT (SELECT count(*) FROM postings WHERE financial_space_id=$1) AS posted,
       (SELECT count(*) FROM mutation_results WHERE financial_space_id=$1 AND result_resource_type='property_object') AS results,
       (SELECT count(*) FROM audit_events WHERE financial_space_id=$1 AND target_type='property_object' AND authentication_mechanism='personal_access_token') AS audits,
       (SELECT count(*) FROM outbox_events WHERE financial_space_id=$1 AND resource_type='property_object') AS events`,
      [held.spaceId],
    );
    expect(counts.rows[0]).toEqual({ posted: '0', results: '4', audits: '4', events: '4' });
    await expect(
      client.query(
        'UPDATE public.assets SET decimal_places=decimal_places+1 WHERE financial_space_id=$1 AND id=$2',
        [held.spaceId, held.assetId],
      ),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'referenced asset accounting identity is immutable',
    });
    await client.query('UPDATE public.financial_spaces SET archived_at=now() WHERE id=$1', [
      held.spaceId,
    ]);
  });
  expect((await read(objects)).statusCode).toBe(404);
  expect((await read(history)).statusCode).toBe(404);
  expect((await write(url, 'home-create', home)).statusCode).toBe(404);
  expect((await write(history, 'home-old', estimate)).statusCode).toBe(404);
  expect(
    (await write(history, 'home-archived', { ...estimate, expected_version: 3 })).statusCode,
  ).toBe(404);
});

it('saves joint property owners separately from valuation history and protects existing assignments', async () => {
  const base = `/api/v1/spaces/${held.spaceId}`;
  const id = randomUUID();
  const property = `${base}/property-objects/${id}`;
  const owners = `${property}/owners`;
  const post = (url: string, payload: Record<string, unknown>, key: string = randomUUID()) =>
    asOwner({ method: 'POST', url, headers: { 'idempotency-key': key }, payload });
  const person = (id: string, version: number, archived: boolean) =>
    post(`${base}/people/${id}/configuration`, {
      name: id,
      expected_version: version,
      archived,
    });
  const first = randomUUID(),
    second = randomUUID();
  expect((await person(first, 0, false)).statusCode).toBe(200);
  expect((await person(second, 0, false)).statusCode).toBe(200);
  expect(
    (
      await post(property, {
        name: 'Bicycle',
        category: 'transport',
        icon: 'box',
        asset_id: held.assetId,
        effective_date: '2020-01-03',
        quantity: '125',
      })
    ).statusCode,
  ).toBe(200);
  const get = async (url: string) => (await asOwner({ url })).json<unknown>();
  expect(await get(owners)).toEqual({ version: 1, person_ids: [] });
  const history = await get(property + '/valuations');
  const sum = await get(base + '/account-group-summary');
  const set = (expected_version: number, person_ids: string[], key?: string) =>
    post(owners, { expected_version, person_ids }, key);
  expect((await set(1, [randomUUID()])).statusCode).toBe(404);
  expect((await set(1, [first, second], 'joint')).statusCode).toBe(200);
  expect((await set(1, [second, first], 'joint')).statusCode).toBe(200);
  expect((await set(1, [], 'joint')).statusCode).toBe(409);
  expect((await set(1, [])).statusCode).toBe(412);
  expect(await get(owners)).toEqual({ version: 2, person_ids: [first, second].sort() });
  expect((await person(first, 1, true)).statusCode).toBe(200);
  expect((await set(2, [first])).statusCode).toBe(200);
  expect((await set(3, [])).statusCode).toBe(200);
  expect((await set(4, [first])).statusCode).toBe(422);
  expect(await get(owners)).toEqual({ version: 4, person_ids: [] });
  expect(await get(property + '/valuations')).toEqual(history);
  expect(await get(base + '/account-group-summary')).toEqual(sum);
});
