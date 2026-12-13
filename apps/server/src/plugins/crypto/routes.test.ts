import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { cryptoConnectionRoutes } from './routes.js';
import { CryptoProviderFailure } from '../../ingestion/crypto/provider.js';
import {
  CryptoConnectionFailure,
  type CryptoConnectionsService,
} from '../../ingestion/crypto/connections.js';
import type { AuthenticatedSession } from '../../access/sessions.js';
import { sendProblem } from '../../http/problem.js';
import { SHARED_SCHEMAS } from '../../http/schemas.js';

it('requires the browser principal and serializes redacted metadata only', async () => {
  const server = Fastify();
  for (const schema of SHARED_SCHEMAS) server.addSchema(schema);
  const id = randomUUID(),
    space = randomUUID(),
    actor = randomUUID();
  const list = vi.fn().mockResolvedValue({
    items: [
      {
        id,
        provider: 'debank',
        kind: 'blockchain',
        chain: 'eip155:1',
        exchange: null,
        name: 'Synthetic',
        address: '0x' + '1'.repeat(40),
        created_at: new Date().toISOString(),
        revoked_at: null,
        secret_envelope: 'must-not-escape',
      },
    ],
    next_cursor: null,
  });
  const priceHistory = vi.fn().mockResolvedValue({ items: [], warnings: [] });
  const service = {
    list,
    priceHistory,
    sync: vi.fn().mockRejectedValue(new CryptoProviderFailure('crypto_provider_rate_limited')),
  } as unknown as CryptoConnectionsService;
  cryptoConnectionRoutes(server, service, (request, reply) => {
    if (request.headers['x-test-session'] === 'synthetic')
      return { userId: actor, sessionId: randomUUID() } as AuthenticatedSession;
    void sendProblem(reply, 401, 'authentication_required');
    return undefined;
  });
  try {
    const root = `/spaces/${space}/crypto-connections`;
    expect((await server.inject({ url: root })).statusCode).toBe(401);
    expect(list).not.toHaveBeenCalled();
    const headers = { 'x-test-session': 'synthetic' };
    const result = await server.inject({ url: root, headers });
    expect(result.statusCode).toBe(200);
    expect(result.body).not.toContain('must-not-escape');
    expect(result.headers['cache-control']).toBe('no-store');
    expect(list).toHaveBeenCalledWith({ actorId: actor, financialSpaceId: space }, undefined);
    const limited = await server.inject({
      method: 'POST',
      url: `${root}/${id}/sync`,
      headers,
      payload: { mode: 'incremental' },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ code: 'crypto_provider_rate_limited' });
    const historyUrl = `${root}/${id}/prices?asset_id=synthetic&from=2026-09-01T00%3A00%3A00Z&to=2026-09-02T00%3A00%3A00Z`;
    expect((await server.inject({ url: historyUrl, headers })).statusCode).toBe(404);
    expect(priceHistory).not.toHaveBeenCalled();
    expect((await server.inject({ method: 'POST', url: historyUrl, headers })).statusCode).toBe(
      200,
    );
    expect(priceHistory).toHaveBeenCalledOnce();
  } finally {
    await server.close();
  }
});

it('returns a specific conflict for an already connected exchange API key', async () => {
  const server = Fastify();
  for (const schema of SHARED_SCHEMAS) server.addSchema(schema);
  cryptoConnectionRoutes(
    server,
    {
      create: vi.fn().mockRejectedValue(new CryptoConnectionFailure('crypto_connection_exists')),
    } as unknown as CryptoConnectionsService,
    () => ({ userId: randomUUID(), sessionId: randomUUID() }) as AuthenticatedSession,
  );
  try {
    const response = await server.inject({
      method: 'POST',
      url: `/spaces/${randomUUID()}/crypto-connections`,
      headers: { 'idempotency-key': randomUUID() },
      payload: {
        provider: 'ccxt',
        kind: 'exchange',
        name: 'Synthetic',
        chain: 'exchange:kucoin',
        exchange: 'kucoin',
        address: null,
        credentials: { api_key: 'synthetic-key', secret: 'synthetic-secret' },
      },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'crypto_connection_exists' });
  } finally {
    await server.close();
  }
});
