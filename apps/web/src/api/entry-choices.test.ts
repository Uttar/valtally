import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { entryChoicesQueryOptions } from './entry-choices.js';
import { refreshSpaceQueries } from './space-cache.js';

const clients: QueryClient[] = [];
afterEach(() => {
  clients.forEach((client) => client.clear());
  clients.length = 0;
  vi.unstubAllGlobals();
});

it('reuses a bounded warm-up on first opening and refreshes it after a space mutation', async () => {
  const fetch = vi.fn(() =>
    Promise.resolve(
      Response.json({
        recent: [],
        frequent: [],
        matches: [
          {
            id: 'synthetic',
            name: 'Synthetic category',
            uses: '0',
            last_used: null,
            section: 'matches',
          },
        ],
        next_cursor: 'next-synthetic-page',
      }),
    ),
  );
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 60_000 } } });
  clients.push(client);
  const options = entryChoicesQueryOptions('a', { kind: 'expense' });
  await client.prefetchInfiniteQuery({ ...options, pages: 1 });
  await client.prefetchInfiniteQuery({ ...options, pages: 1 });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(options.queryKey)?.pages).toHaveLength(1);
  const observer = new InfiniteQueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => undefined);
  try {
    expect(observer.getCurrentResult().data?.pages[0]?.matches[0]?.name).toBe('Synthetic category');
    expect(observer.getCurrentResult().isFetching).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    await refreshSpaceQueries(client, 'a');
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
  }
});

it('keeps directions and spaces separate and clears prefetched choices on logout', async () => {
  const fetch = vi.fn(() =>
    Promise.resolve(Response.json({ recent: [], frequent: [], matches: [], next_cursor: null })),
  );
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient();
  clients.push(client);
  for (const [space, kind] of [
    ['a', 'expense'],
    ['a', 'income'],
    ['b', 'expense'],
  ] as const)
    await client.prefetchInfiniteQuery(entryChoicesQueryOptions(space, { kind }));
  expect(fetch).toHaveBeenCalledTimes(3);
  client.clear();
  expect(client.getQueryCache().getAll()).toEqual([]);
});
