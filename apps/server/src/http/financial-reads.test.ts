import type { FastifyReply, FastifyRequest } from 'fastify';
import { expect, it, vi } from 'vitest';
import { createFinancialReader, type FinancialReadOptions } from './financial-reads.js';
import { withTenantContext } from '../tenancy.js';

vi.mock('../tenancy.js', () => ({ withTenantContext: vi.fn() }));

it.each(['session', 'token'] as const)(
  'resolves public data after the %s transaction completes',
  async (mode) => {
    let transactionOpen = false;
    const transact = async (action: (trx: unknown) => Promise<unknown>) => {
      transactionOpen = true;
      try {
        return await action({});
      } finally {
        transactionOpen = false;
      }
    };
    vi.mocked(withTenantContext).mockImplementation((_db, _context, action) =>
      transact(action as (trx: unknown) => Promise<unknown>),
    );
    const run = createFinancialReader({
      owner: () => 'owner',
      spaces: { isMember: () => Promise.resolve(true) },
      bearer: () => (mode === 'token' ? 'synthetic' : undefined),
      personalAccessTokens: {
        authorize: async (
          _request: unknown,
          action: (trx: unknown, principal: unknown) => Promise<unknown>,
        ) => ({
          ok: true,
          value: await transact((trx) => action(trx, { ownerUserId: 'owner' })),
        }),
      },
    } as unknown as FinancialReadOptions);
    const send = vi.fn();
    const snapshot = { version: '7' };
    await run(
      {
        method: 'GET',
        routeOptions: { schema: { operationId: 'getValuation' } },
      } as FastifyRequest,
      { send } as unknown as FastifyReply,
      'space',
      () => {
        expect(transactionOpen).toBe(true);
        return Promise.resolve(snapshot);
      },
      (value) => {
        expect(transactionOpen).toBe(false);
        expect(value).toBe(snapshot);
        return Promise.resolve({ version: value.version, resolved: true });
      },
    );
    expect(send).toHaveBeenCalledWith({ version: '7', resolved: true });
  },
);
