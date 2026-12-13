import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { registerAiConnectionRoutes } from '../../src/http/ai-connections.js';
import { SHARED_SCHEMAS } from '../../src/http/schemas.js';
import { expect, it, vi } from 'vitest';
import { loadServerConfig } from '../../src/config.js';
import { isMcpRedirect, pkceMatches, parseMcpCredential } from '../../src/access/mcp-oauth.js';
import { buildServer, type ServerOptions } from '../../src/http/server.js';
import { createLogger } from '../../src/logging.js';
import { createMcpTools } from '../../src/mcp/tools.js';
import type { AiConnections, AiPrincipal } from '../../src/access/ai-connections.js';
import type { IdentityProvider, McpIdentity } from '../../identity-provider.js';

const env = {
  VALTALLY_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:1/synthetic',
  VALTALLY_APP_MASTER_KEY: `hex:${randomBytes(32).toString('hex')}`,
};

it('enables self-hosted MCP only with an explicit canonical public origin', () => {
  expect(loadServerConfig(env)).not.toHaveProperty('mcpPublicOrigin', expect.any(String));
  expect(
    loadServerConfig({ ...env, VALTALLY_PUBLIC_ORIGIN: 'https://finance.example' }),
  ).toHaveProperty('mcpPublicOrigin', 'https://finance.example');
  expect(
    loadServerConfig({ ...env, VALTALLY_PUBLIC_ORIGIN: 'http://127.0.0.1:8080' }),
  ).toHaveProperty('mcpPublicOrigin', 'http://127.0.0.1:8080');
  for (const origin of [
    'http://finance.example',
    'https://finance.example/path',
    'https://user:private@finance.example',
    'https://finance.example?private=1',
  ])
    expect(() => loadServerConfig({ ...env, VALTALLY_PUBLIC_ORIGIN: origin })).toThrow();
});

it('accepts only HTTPS or loopback callbacks and S256 PKCE verifiers', () => {
  for (const value of [
    'https://client.example/callback',
    'http://127.0.0.1:53682/callback',
    'http://[::1]:3000/callback',
  ])
    expect(isMcpRedirect(value)).toBe(true);
  for (const value of [
    'javascript:alert(1)',
    'http://client.example/callback',
    'https://user:password@client.example',
    'https://client.example/#fragment',
    'https://client.example/#',
    'https://client.example/?code=existing',
    'https://client.example/?state=existing',
  ])
    expect(isMcpRedirect(value)).toBe(false);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  expect(pkceMatches(verifier, challenge)).toBe(true);
  expect(pkceMatches('short', challenge)).toBe(false);
  expect(pkceMatches(randomBytes(32).toString('base64url'), challenge)).toBe(false);
  const value = `vlt_mcp_access.${randomUUID()}.${randomUUID()}.${verifier}`;
  expect(parseMcpCredential(value, 'access')).toBeDefined();
  expect(parseMcpCredential(value, 'refresh')).toBeUndefined();
});

function unreachable<T extends object>(): T {
  return new Proxy({} as T, {
    get() {
      throw new Error('Unexpected database access in smoke');
    },
  });
}
function options(): ServerOptions {
  return {
    db: unreachable(),
    imports: unreachable(),
    personalAccessTokens: unreachable(),
    spaces: unreachable(),
    accounts: unreachable(),
    categories: unreachable(),
    openings: unreachable(),
    transactions: unreachable(),
    transfers: unreachable(),
    overview: unreachable(),
    preferences: unreachable(),
    access: { isSetupRequired: () => Promise.resolve(false) } as ServerOptions['access'],
    knownMigrations: [],
    trustedProxies: [],
    logger: createLogger('fatal'),
    shell: {
      index: {
        body: Buffer.from('<html></html>'),
        contentType: 'text/html',
        cacheControl: 'no-store',
      },
      asset: () => undefined,
    },
  };
}

it('lists exact grant durations while preserving the legacy date and explicit browser consent contract', async () => {
  const app = Fastify();
  for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
  const endpoint = 'https://synthetic.invalid/mcp';
  const created = new Date('2026-01-01T00:00:00Z');
  const expiry = new Date('2026-01-31T00:00:00Z');
  const finite = {
    id: randomUUID(),
    client_id: 'valtally-cli',
    can_write: false,
    account_settings_write: false,
    created_at: created,
    expires_at: expiry,
    last_used_at: null,
  };
  const ongoing = { ...finite, id: randomUUID(), client_id: 'valtally-chatgpt', expires_at: null };
  const connect = vi.fn(() => Promise.resolve(ongoing.id));
  const issuer = 'https://synthetic.invalid';
  const clients = [{ id: 'valtally-chatgpt', name: 'ChatGPT' }];
  registerAiConnectionRoutes(app, {
    provider: {
      issuer,
      publicOrigin: issuer,
      mcp: { resource: endpoint, clients, verify: vi.fn() },
    },
    connections: {
      list: () => Promise.resolve([finite, ongoing]),
      connect,
      revoke: vi.fn(),
      authorize: vi.fn(),
    },
    session: () => ({
      userId: randomUUID(),
      sessionId: randomUUID(),
      csrfTokenHash: '',
      identityIssuer: issuer,
    }),
  });
  try {
    const url = `/spaces/${randomUUID()}/ai-connections`;
    const listed = await app.inject(url);
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toMatchObject({
      connections: [
        {
          id: finite.id,
          expires_at: expiry.toISOString(),
          scheduled_expires_at: expiry.toISOString(),
        },
        { id: ongoing.id, expires_at: '9999-12-31T23:59:59.999Z', scheduled_expires_at: null },
      ],
    });
    for (const payload of [
      { can_write: false },
      { can_write: true, duration: 'until_revoked' },
      { can_write: true, account_settings_write: true, duration: 'until_revoked' },
    ]) {
      const saved = await app.inject({ method: 'PUT', url: `${url}/valtally-chatgpt`, payload });
      expect(saved.statusCode).toBe(204);
      expect(connect).toHaveBeenLastCalledWith(
        expect.objectContaining({
          untilRevoked: payload.duration === 'until_revoked',
          accountSettingsWrite: payload.account_settings_write === true,
        }),
      );
    }
  } finally {
    await app.close();
  }
});

it('boots local OAuth discovery and rejects anonymous consent and malformed exchanges before domain access', async () => {
  const app = buildServer({ ...options(), publicOrigin: 'https://finance.example' });
  try {
    const discovery = await app.inject('/.well-known/oauth-authorization-server');
    expect(discovery.statusCode).toBe(200);
    expect(discovery.json()).toMatchObject({
      issuer: 'https://finance.example',
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
    });
    expect((await app.inject('/.well-known/oauth-protected-resource/mcp')).json()).toMatchObject({
      resource: 'https://finance.example/mcp',
      authorization_servers: ['https://finance.example'],
    });
    expect((await app.inject('/mcp/authorize?client_id=example')).statusCode).toBe(200);
    const challenge = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { host: 'evil.example' },
    });
    expect(challenge.statusCode).toBe(401);
    expect(challenge.headers['www-authenticate']).toContain('https://finance.example/.well-known/');
    const session = await app.inject('/api/v1/auth/session');
    expect(session.json()).not.toHaveProperty('identity_provider');
    for (const payload of [
      {
        grant_type: 'authorization_code',
        client_id: 'example',
        resource: 'https://other.example/mcp',
        code: 'invalid',
      },
      {
        grant_type: 'refresh_token',
        client_id: 'example',
        resource: 'https://finance.example/mcp',
        refresh_token: 'invalid',
      },
    ]) {
      const response = await app.inject({ method: 'POST', url: '/mcp/oauth/token', payload });
      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: string }>().error).toMatch(/^invalid_(request|grant)$/);
    }
    const duplicate = await app.inject({
      method: 'POST',
      url: '/mcp/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'grant_type=code&grant_type=refresh',
    });
    expect(duplicate.statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/mcp/oauth/register',
          payload: { redirect_uris: ['http://external.example/callback'] },
        })
      ).statusCode,
    ).toBe(400);
    const denied = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mcp/authorize',
      headers: { origin: 'https://finance.example', host: 'finance.example' },
      payload: {
        request: {
          client_id: 'example',
          redirect_uri: 'https://client.example/callback',
          response_type: 'code',
          code_challenge: 'a'.repeat(43),
          code_challenge_method: 'S256',
          resource: 'https://finance.example/mcp',
        },
        space_id: randomUUID(),
        can_write: false,
        approved: true,
      },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json<{ code: string }>().code).toBe('csrf_token_invalid');
    const csrf = session.json<{ csrf_token: string }>().csrf_token;
    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mcp/authorize',
      headers: {
        origin: 'https://finance.example',
        host: 'finance.example',
        'x-valtally-csrf': csrf,
        cookie: `__Host-valtally_csrf=${csrf}`,
      },
      payload: {
        request: {
          client_id: 'example',
          redirect_uri: 'https://client.example/callback',
          response_type: 'code',
          code_challenge: 'a'.repeat(43),
          code_challenge_method: 'S256',
          resource: 'https://finance.example/mcp',
        },
        space_id: randomUUID(),
        can_write: false,
        approved: true,
      },
    });
    expect(anonymous.statusCode).toBe(401);
    const skill = (await app.inject('/agent/SKILL.md')).body;
    expect(skill).toContain('automatic');
    expect(skill).toContain('personal access token');
  } finally {
    await app.close();
  }
});

it('never enables local OAuth or PAT fallback alongside a hosted identity provider', async () => {
  const verify = vi.fn(() => {
    return Promise.reject(new Error('hosted rejection'));
  });
  const provider = {
    issuer: 'https://identity.example',
    publicOrigin: 'https://hosted.example',
    mcp: { resource: 'https://hosted.example/mcp', clients: [], verify },
  } as unknown as IdentityProvider;
  const app = buildServer({
    ...options(),
    publicOrigin: 'https://local.example',
    identityProvider: provider,
  });
  try {
    expect(
      (await app.inject({ method: 'POST', url: '/mcp/oauth/token', payload: {} })).statusCode,
    ).toBe(404);
    const response = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: 'Bearer synthetic' },
      payload: {},
    });
    expect(response.statusCode).toBe(401);
    expect(verify).toHaveBeenCalledOnce();
    expect((await app.inject('/.well-known/oauth-protected-resource')).json()).toMatchObject({
      authorization_servers: ['https://identity.example'],
    });
  } finally {
    await app.close();
  }
});

it('rejects legacy reads and previews outside a PAT scope before touching their services', async () => {
  const principal: AiPrincipal = {
    actorId: randomUUID(),
    financialSpaceId: randomUUID(),
    connectionId: randomUUID(),
    clientId: 'valtally-cli',
    canWrite: true,
    pat: {
      ownerUserId: randomUUID(),
      personalAccessTokenId: randomUUID(),
      allows: (scope) => scope === 'space:read' || scope === 'budgets:write',
    },
  };
  const connections = {
    authorize: async (_identity, _write, run) => run(unreachable(), principal),
  } as Pick<AiConnections, 'authorize'>;
  const call = createMcpTools({
    connections,
    spaces: unreachable(),
    accounts: unreachable(),
    categories: unreachable(),
    transactions: unreachable(),
  });
  const identity = {} as McpIdentity;
  for (const name of ['valtally_accounts', 'valtally_categories', 'valtally_transactions'])
    await expect(call(identity, name, {})).rejects.toMatchObject({ code: 'insufficient_scope' });
  await expect(
    call(identity, 'valtally_preview_transaction', {
      direction: 'expense',
      account_id: randomUUID(),
      category_id: randomUUID(),
      asset_id: randomUUID(),
      quantity: '1.00',
      effective_date: '2026-10-05',
    }),
  ).rejects.toMatchObject({ code: 'insufficient_scope' });
});

it.each([
  ['valtally_balances', 'accounts:read', { account_ids: [randomUUID()] }],
  [
    'valtally_preview_transaction',
    'transactions:write',
    {
      direction: 'expense',
      account_id: randomUUID(),
      category_id: randomUUID(),
      asset_id: randomUUID(),
      quantity: '1.00',
      effective_date: '2026-10-05',
    },
  ],
  [
    'valtally_commit_transaction',
    'transactions:write',
    { preview_handle: randomUUID(), confirmed: true },
  ],
] as const)('requires transactions:read for %s even with %s', async (name, scope, args) => {
  const allowed = new Set<string>(['space:read', scope]);
  const principal: AiPrincipal = {
    actorId: randomUUID(),
    financialSpaceId: randomUUID(),
    connectionId: randomUUID(),
    clientId: 'valtally-cli',
    canWrite: true,
    pat: {
      ownerUserId: randomUUID(),
      personalAccessTokenId: randomUUID(),
      allows: (scope) => allowed.has(scope),
    },
  };
  const call = createMcpTools({
    connections: {
      authorize: async (_identity, _write, run) => run(unreachable(), principal),
    },
    spaces: unreachable(),
    accounts: unreachable(),
    categories: unreachable(),
    transactions: unreachable(),
  });
  await expect(call({} as McpIdentity, name, args)).rejects.toMatchObject({
    code: 'insufficient_scope',
  });
});
