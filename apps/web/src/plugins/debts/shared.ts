import { useQuery } from '@tanstack/react-query';
import {
  listAccounts,
  type Account,
  type ListDebts200DebtsItem,
} from '../../api/generated/valtally.js';
import { spaceQueryKey } from '../../api/space-cache.js';
export type Debt = ListDebts200DebtsItem;
export function useDebtAccounts(spaceId: string) {
  return useQuery({
    queryKey: spaceQueryKey(spaceId, 'debt-accounts'),
    queryFn: async ({ signal }) => {
      const rows: Account[] = [];
      let cursor: string | undefined;
      do {
        const r = await listAccounts(
          spaceId,
          { limit: '200', state: 'active', ...(cursor ? { cursor } : {}) },
          { signal },
        );
        if (r.status !== 200) throw new Error('accounts unavailable');
        rows.push(...r.data.accounts);
        cursor = r.data.next_cursor ?? undefined;
      } while (cursor);
      return rows;
    },
  });
}
