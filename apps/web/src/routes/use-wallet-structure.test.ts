import { QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import {
  accountInventoryOptions,
  walletCatalogOptions,
  walletReferencesOptions,
} from './use-wallet-structure.js';

const clients: QueryClient[] = [];
afterEach(() => {
  clients.forEach((client) => client.clear());
  clients.length = 0;
  vi.unstubAllGlobals();
});
const client = () => {
  const result = new QueryClient();
  clients.push(result);
  return result;
};

it('starts both account states together and preserves every archived continuation without auxiliary reads', async () => {
  const pending = new Map<string, (value: Response) => void>();
  const fetcher = vi.fn(
    (url: string) =>
      new Promise<Response>((resolve) => {
        pending.set(url, resolve);
      }),
  );
  vi.stubGlobal('fetch', fetcher);
  const result = client().fetchQuery(accountInventoryOptions('synthetic-space'));
  expect(fetcher).toHaveBeenCalledTimes(2);
  const active = [...pending.keys()].find((url) => url.includes('state=active'))!;
  const archived = [...pending.keys()].find((url) => url.includes('state=archived'))!;
  pending.get(active)!(Response.json({ accounts: [{ id: 'active' }], next_cursor: null }));
  pending.get(archived)!(
    Response.json({ accounts: [{ id: 'archived-1' }], next_cursor: 'page-2' }),
  );
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  const next = [...pending.keys()].find((url) => url.includes('cursor=page-2'))!;
  expect(next).toContain('state=archived');
  pending.get(next)!(Response.json({ accounts: [{ id: 'archived-2' }], next_cursor: null }));
  expect((await result).map((account) => account.id)).toEqual([
    'active',
    'archived-1',
    'archived-2',
  ]);
  expect([...pending.keys()].every((url) => url.includes('/accounts?'))).toBe(true);
});

it('keeps reference failures separate from the parallel service/wallet catalogue', async () => {
  const fetcher = vi.fn((url: string) =>
    Promise.resolve(
      url.includes('wallet-references')
        ? Response.json({ code: 'unavailable' }, { status: 503 })
        : Response.json({
            items: [{ id: url.includes('/services') ? 'service' : 'wallet' }],
            next_cursor: null,
          }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  const queryClient = client();
  const results = await Promise.allSettled([
    queryClient.fetchQuery(walletReferencesOptions('synthetic-space')),
    queryClient.fetchQuery(walletCatalogOptions('synthetic-space')),
  ]);
  expect(results[0]?.status).toBe('rejected');
  expect(results[1]).toMatchObject({
    status: 'fulfilled',
    value: { services: [{ id: 'service' }], wallets: [{ id: 'wallet' }] },
  });
});

it('rejects cursor cycles instead of returning a truncated validation inventory', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json({ accounts: [], next_cursor: 'again' }))),
  );
  await expect(client().fetchQuery(accountInventoryOptions('synthetic-space'))).rejects.toThrow(
    'structure pagination repeated',
  );
});
