import { queryOptions, useQuery } from '@tanstack/react-query';
import {
  listAccounts,
  listServices,
  listWalletReferences,
  listWallets,
  type Account,
  type ListServices200ItemsItem as Service,
  type ListWallets200ItemsItem as Wallet,
  type ListWalletReferences200ItemsItem as Reference,
} from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';

async function allPages<T>(
  read: (cursor?: string) => Promise<{ items: T[]; next_cursor: string | null }>,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await read(cursor);
    items.push(...page.items);
    cursor = page.next_cursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error('structure pagination repeated');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return items;
}

export function accountInventoryOptions(spaceId: string) {
  return queryOptions({
    queryKey: spaceQueryKey(spaceId, 'account-inventory'),
    retry: false,
    queryFn: async ({ signal }) =>
      (
        await Promise.all(
          (['active', 'archived'] as const).map((state) =>
            allPages<Account>(async (cursor) => {
              const r = await listAccounts(
                spaceId,
                { state, limit: '200', ...(cursor ? { cursor } : {}) },
                { signal },
              );
              if (r.status !== 200) throw new Error('accounts unavailable');
              return { items: r.data.accounts, next_cursor: r.data.next_cursor };
            }),
          ),
        )
      ).flat(),
  });
}
export const useAccountInventory = (spaceId: string, enabled = true) =>
  useQuery({ ...accountInventoryOptions(spaceId), enabled });

export function walletCatalogOptions(spaceId: string) {
  return queryOptions({
    queryKey: spaceQueryKey(spaceId, 'wallet-catalog'),
    retry: false,
    queryFn: async ({ signal }) => {
      const [services, wallets] = await Promise.all([
        allPages<Service>(async (cursor) => {
          const r = await listServices(
            spaceId,
            { limit: '200', ...(cursor ? { cursor } : {}) },
            { signal },
          );
          if (r.status !== 200) throw new Error('services unavailable');
          return r.data;
        }),
        allPages<Wallet>(async (cursor) => {
          const r = await listWallets(
            spaceId,
            { limit: '200', ...(cursor ? { cursor } : {}) },
            { signal },
          );
          if (r.status !== 200) throw new Error('wallets unavailable');
          return r.data;
        }),
      ]);
      return { services, wallets };
    },
  });
}
export const useWalletCatalog = (spaceId: string, enabled = true) =>
  useQuery({ ...walletCatalogOptions(spaceId), enabled });

export function walletReferencesOptions(spaceId: string) {
  return queryOptions({
    queryKey: spaceQueryKey(spaceId, 'wallet-references'),
    retry: false,
    queryFn: ({ signal }) =>
      allPages<Reference>(async (cursor) => {
        const r = await listWalletReferences(
          spaceId,
          { limit: '200', ...(cursor ? { cursor } : {}) },
          { signal },
        );
        if (r.status !== 200) throw new Error('references unavailable');
        return r.data;
      }),
  });
}
export const useWalletReferences = (spaceId: string, enabled = true) =>
  useQuery({ ...walletReferencesOptions(spaceId), enabled });
