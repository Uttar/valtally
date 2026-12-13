import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { createSelfHostedMcp, type SelfHostedMcp } from '../../src/access/self-hosted-mcp.js';
import {
  createPersonalAccessTokensService,
  type PersonalAccessTokensService,
} from '../../src/access/personal-access-tokens.js';
import { createAccessService } from '../../src/access/service.js';
import { authenticateSession } from '../../src/access/sessions.js';
import { createSpacesService } from '../../src/access/spaces.js';
import { createAssetsService } from '../../src/assets/service.js';
import { createAuditWriter } from '../../src/audit/service.js';
import { createMcpTools } from '../../src/mcp/tools.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { withTenantContext } from '../../src/tenancy.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

const origin = 'https://finance.synthetic.invalid';
const silent = { error() {} };
let database: TestDatabase;
let runtime: Database;
let workspace: string;
let mcp: SelfHostedMcp;
let pats: PersonalAccessTokensService;
let owner: { actorId: string; sessionId: string; financialSpaceId: string; correlationId: string };
beforeEach(async () => {
  database = await createTestDatabase();
  const migration = createMigrationDatabase(database.migrationUrl, silent);
  try {
    await migrateToLatest(
      migration.db,
      await loadMigrationCatalog(productionMigrationsDirectory()),
    );
  } finally {
    await migration.close();
  }
  runtime = createRuntimeDatabase(database.runtimeUrl, silent);
  workspace = await mkdtemp(join(tmpdir(), 'valtally-local-mcp-'));
  const access = createAccessService({ db: runtime.db, setupSecretPath: join(workspace, 'setup') });
  const boot = await access.bootstrapOwner({
    username: 'synthetic-owner',
    password: 'synthetic-owner-passphrase',
    loopback: true,
  });
  if (!boot.ok) throw new Error('synthetic bootstrap failed');
  const session = await authenticateSession(runtime.db, boot.credentials.sessionToken);
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const created = await spaces.create({
    userId: boot.user.id,
    name: 'Synthetic local MCP space',
    timezone: 'UTC',
    defaultLocale: 'en',
    baseAssetCode: 'EUR',
  });
  if (!created.ok || !session) throw new Error('synthetic space failed');
  owner = {
    actorId: boot.user.id,
    sessionId: session.sessionId,
    financialSpaceId: created.space.id,
    correlationId: randomUUID(),
  };
  pats = createPersonalAccessTokensService({
    db: runtime.db,
    masterKey: randomBytes(32),
    audit: createAuditWriter(),
  });
  mcp = createSelfHostedMcp(runtime.db, spaces, pats, origin);
});
afterEach(async () => {
  await runtime.close();
  await rm(workspace, { recursive: true, force: true });
  await database.drop();
});

async function consent(approved = true, write = false, untilRevoked = true) {
  const client = await mcp.oauth.register({
    client_name: 'Synthetic agent',
    redirect_uris: ['https://client.synthetic.invalid/callback'],
  });
  const verifier = randomBytes(32).toString('base64url');
  const request = {
    client_id: client.client_id,
    redirect_uri: client.redirect_uris[0]!,
    response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `${origin}/mcp`,
    scope: `valtally.read offline_access${write ? ' valtally.write' : ''}`,
    state: 'synthetic-state',
  };
  const redirect = new URL(
    await mcp.oauth.authorize(request, { ...owner, approved, canWrite: write, untilRevoked }),
  );
  return {
    request,
    verifier,
    redirect,
    exchange: {
      grant_type: 'authorization_code',
      client_id: client.client_id,
      resource: request.resource,
      code: redirect.searchParams.get('code')!,
      code_verifier: verifier,
      redirect_uri: request.redirect_uri,
    },
  };
}

it('persists single-use codes, exact PKCE/client/redirect/resource binding and rotating refresh credentials', async () => {
  const flow = await consent(true, true);
  for (const override of [
    { client_id: 'other' },
    { redirect_uri: 'https://other.synthetic.invalid/callback' },
    { resource: 'https://other.synthetic.invalid/mcp' },
    { code_verifier: randomBytes(32).toString('base64url') },
  ])
    await expect(mcp.oauth.exchange({ ...flow.exchange, ...override })).rejects.toHaveProperty(
      'code',
    );
  const issued = await mcp.oauth.exchange(flow.exchange);
  await expect(mcp.oauth.exchange(flow.exchange)).rejects.toMatchObject({ code: 'invalid_grant' });
  const identity = await mcp.provider.mcp!.verify(issued.access_token);
  const space = await mcp.connections.authorize(identity, true, (_trx, principal) =>
    Promise.resolve(principal.financialSpaceId),
  );
  expect(space).toBe(owner.financialSpaceId);
  // Reconstruct the service: validity is persistent, not process-local OAuth state.
  const restart = createSelfHostedMcp(
    runtime.db,
    createSpacesService({ db: runtime.db, assets: createAssetsService() }),
    pats,
    origin,
  );
  expect((await restart.provider.mcp!.verify(issued.access_token)).subject).toBe(owner.actorId);
  const refresh = {
    grant_type: 'refresh_token',
    client_id: flow.request.client_id,
    resource: flow.request.resource,
    refresh_token: issued.refresh_token!,
  };
  const rotated = await mcp.oauth.exchange(refresh);
  await expect(mcp.oauth.exchange(refresh)).rejects.toMatchObject({ code: 'invalid_grant' });
  await expect(mcp.provider.mcp!.verify(issued.access_token)).rejects.toMatchObject({
    code: 'authentication_required',
  });
  expect((await mcp.provider.mcp!.verify(rotated.access_token)).scopes).toContain('valtally.write');
  const rows = await withTenantContext(runtime.db, owner, (trx) =>
    trx.selectFrom('mcp_oauth_tokens').select(['access_hash', 'refresh_hash']).execute(),
  );
  expect(
    rows.every(
      (r) => /^[0-9a-f]{64}$/.test(r.access_hash) && /^[0-9a-f]{64}$/.test(r.refresh_hash),
    ),
  ).toBe(true);
  await mcp.connections.revoke({ ...owner, clientId: 'valtally-cli' });
  await expect(mcp.provider.mcp!.verify(rotated.access_token)).rejects.toMatchObject({
    code: 'authentication_required',
  });
  await expect(
    mcp.oauth.exchange({ ...refresh, refresh_token: rotated.refresh_token! }),
  ).rejects.toMatchObject({ code: 'invalid_grant' });
});

it('limits each refresh family independently of an ongoing grant and honors earlier finite consent', async () => {
  const finiteFlow = await consent(true, false, false);
  const [finite] = await mcp.connections.list(owner.actorId, owner.financialSpaceId);
  const tokenRow = () =>
    withTenantContext(runtime.db, owner, (trx) =>
      trx
        .selectFrom('mcp_oauth_tokens')
        .select(['issued_at', 'access_expires_at', 'refresh_expires_at'])
        .orderBy('issued_at', 'desc')
        .executeTakeFirstOrThrow(),
    );
  await mcp.oauth.exchange(finiteFlow.exchange);
  expect((await tokenRow()).refresh_expires_at).toEqual(finite!.expires_at);

  const flow = await consent();
  const issued = await mcp.oauth.exchange(flow.exchange);
  const first = await tokenRow();
  expect(first.access_expires_at.getTime() - first.issued_at.getTime()).toBe(3600_000);
  expect(first.refresh_expires_at.getTime() - first.issued_at.getTime()).toBe(30 * 24 * 3600_000);
  const refresh = {
    grant_type: 'refresh_token',
    client_id: flow.request.client_id,
    resource: flow.request.resource,
    refresh_token: issued.refresh_token!,
  };
  const rotated = await mcp.oauth.exchange(refresh);
  expect((await tokenRow()).refresh_expires_at).toEqual(first.refresh_expires_at);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE mcp_oauth_tokens SET refresh_expires_at = now() - interval '1 second' WHERE client_id = $1",
      [flow.request.client_id],
    ),
  );
  await expect(
    mcp.oauth.exchange({ ...refresh, refresh_token: rotated.refresh_token! }),
  ).rejects.toMatchObject({ code: 'invalid_grant' });
  expect(await mcp.connections.list(owner.actorId, owner.financialSpaceId)).toMatchObject([
    { expires_at: null },
  ]);
});

it('consumes a code once across concurrent exchanges without an UPDATE grant', async () => {
  const privileges = await withSuperuser(database.superuserUrl, (client) =>
    client.query<{ can_update: boolean }>(
      "SELECT has_table_privilege('valtally_runtime','public.mcp_oauth_codes','UPDATE') AS can_update",
    ),
  );
  expect(privileges.rows).toEqual([{ can_update: false }]);
  const flow = await consent();
  const results = await Promise.allSettled([
    mcp.oauth.exchange(flow.exchange),
    mcp.oauth.exchange(flow.exchange),
    mcp.oauth.exchange(flow.exchange),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  for (const result of results) {
    if (result.status === 'rejected')
      expect(result.reason).toMatchObject({ code: 'invalid_grant' });
  }
  const tokens = await withTenantContext(runtime.db, owner, (trx) =>
    trx.selectFrom('mcp_oauth_tokens').select('id').execute(),
  );
  expect(tokens).toHaveLength(1);
});

it('declining creates no grant and old codes cannot authorize a replacement grant', async () => {
  const denied = await consent(false);
  expect(denied.redirect.searchParams.get('error')).toBe('access_denied');
  expect(denied.redirect.searchParams.has('code')).toBe(false);
  expect(await mcp.connections.list(owner.actorId, owner.financialSpaceId)).toEqual([]);
  const flow = await consent();
  await mcp.connections.revoke({ ...owner, clientId: 'valtally-cli' });
  await mcp.connections.connect({ ...owner, clientId: 'valtally-cli', canWrite: true });
  await expect(mcp.oauth.exchange(flow.exchange)).rejects.toMatchObject({ code: 'invalid_grant' });
});

it('reclaims expired anonymous registrations while retaining approved clients and credentials', async () => {
  const flow = await consent();
  const issued = await mcp.oauth.exchange(flow.exchange);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      "UPDATE public.mcp_oauth_clients SET created_at = now() - interval '2 hours'",
    );
    await client.query(
      `INSERT INTO public.mcp_oauth_clients (id, name, redirect_uris, grant_client_id, created_at)
       SELECT 'stale-' || n, 'Synthetic unused agent', ARRAY['https://client.synthetic.invalid/callback'],
              'valtally-cli', now() - interval '2 hours' FROM generate_series(1, 1000) n`,
    );
  });
  const fresh = await mcp.oauth.register({
    redirect_uris: ['https://client.synthetic.invalid/callback'],
  });
  expect((await mcp.oauth.request(flow.request)).client.id).toBe(flow.request.client_id);
  expect((await mcp.provider.mcp!.verify(issued.access_token)).subject).toBe(owner.actorId);
  const pending = await runtime.db
    .selectFrom('mcp_oauth_clients')
    .select('id')
    .where('approved_at', 'is', null)
    .execute();
  expect(pending).toEqual([{ id: fresh.client_id }]);
});

it('keeps preview handles private to each OAuth token family and retains ownership across refresh', async () => {
  const a = await consent(true, true);
  const issuedA = await mcp.oauth.exchange(a.exchange);
  const b = await consent(true, true);
  const issuedB = await mcp.oauth.exchange(b.exchange);
  const first = await mcp.provider.mcp!.verify(issuedA.access_token);
  const second = await mcp.provider.mcp!.verify(issuedB.access_token);
  const principal = await mcp.connections.authorize(first, true, (_trx, p) => Promise.resolve(p));
  const other = await mcp.connections.authorize(second, true, (_trx, p) => Promise.resolve(p));
  expect(principal.connectionId).toBe(other.connectionId);
  expect(principal.credentialId).not.toBe(other.credentialId);
  const handle = randomUUID();
  await withTenantContext(runtime.db, owner, (trx) =>
    trx
      .insertInto('mcp_transaction_previews')
      .values({
        id: handle,
        financial_space_id: owner.financialSpaceId,
        connection_id: principal.connectionId,
        credential_id: principal.credentialId!,
        command_id: randomUUID(),
        command: JSON.stringify({ synthetic: true }),
        receipt: 'synthetic-private-preview',
        expires_at: new Date(Date.now() + 300_000),
      })
      .execute(),
  );
  const commit = vi.fn(() =>
    Promise.resolve({ ok: false, failure: { kind: 'preview_receipt_expired' } }),
  );
  type Services = Parameters<typeof createMcpTools>[0];
  const call = createMcpTools({
    connections: mcp.connections,
    spaces: {} as Services['spaces'],
    accounts: {} as Services['accounts'],
    categories: {} as Services['categories'],
    transactions: { commitInContext: commit } as unknown as Services['transactions'],
  });
  const args = { preview_handle: handle, confirmed: true };
  expect((await call(second, 'valtally_commit_transaction', args)).content).toEqual([
    expect.objectContaining({ text: expect.stringContaining('preview_handle_invalid') as string }),
  ]);
  expect(commit).not.toHaveBeenCalled();
  await call(first, 'valtally_commit_transaction', args);
  expect(commit).toHaveBeenCalledOnce();
  const rotated = await mcp.oauth.exchange({
    grant_type: 'refresh_token',
    client_id: a.request.client_id,
    resource: a.request.resource,
    refresh_token: issuedA.refresh_token!,
  });
  const refreshed = await mcp.provider.mcp!.verify(rotated.access_token);
  await call(refreshed, 'valtally_commit_transaction', args);
  expect(commit).toHaveBeenCalledTimes(2);
});

it('isolates PAT preview identities, preserves scopes and uses PAT revocation instead of surrogate grant expiry', async () => {
  const issue = async () => {
    const outcome = await pats.issue({ ...owner, scopes: ['space:read', 'accounts:read'] });
    if (!outcome.ok) throw new Error('synthetic PAT failed');
    return outcome.token;
  };
  const a = await issue();
  const b = await issue();
  const identity = await mcp.provider.mcp!.verify(a.credential);
  const other = await mcp.provider.mcp!.verify(b.credential);
  const principal = await mcp.connections.authorize(identity, false, (_trx, p) =>
    Promise.resolve(p),
  );
  const second = await mcp.connections.authorize(other, false, (_trx, p) => Promise.resolve(p));
  expect(principal.connectionId === second.connectionId).toBe(false);
  expect(principal.pat?.allows('accounts:read')).toBe(true);
  expect(principal.pat?.allows('transactions:read')).toBe(false);
  await expect(
    mcp.connections.authorize(identity, true, () => Promise.resolve(true)),
  ).rejects.toMatchObject({
    code: 'insufficient_scope',
  });
  expect(await mcp.connections.list(owner.actorId, owner.financialSpaceId)).toEqual([]);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      "UPDATE public.ai_connections SET created_at = now() - interval '60 days', expires_at = now() - interval '30 days' WHERE id = $1",
      [principal.connectionId],
    );
  });
  expect(await mcp.connections.authorize(identity, false, () => Promise.resolve(true))).toBe(true);
  await pats.revoke({ ...owner, tokenId: a.metadata.id });
  await expect(
    mcp.connections.authorize(identity, false, () => Promise.resolve(true)),
  ).rejects.toMatchObject({
    code: 'authentication_required',
  });
  expect(await mcp.connections.authorize(other, false, () => Promise.resolve(true))).toBe(true);
  await withTenantContext(runtime.db, owner, async (trx) => {
    expect(
      (await sql<{ count: string }>`select count(*) from mcp_oauth_tokens`.execute(trx)).rows[0]!
        .count,
    ).toBe('0');
  });
});
