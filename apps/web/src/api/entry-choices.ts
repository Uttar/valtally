import { infiniteQueryOptions } from '@tanstack/react-query';
import { listEntryChoices } from './generated/valtally.js';
import { spaceQueryKey } from './space-cache.js';

/** The picker and background warm-up must read the same bounded cache entry. */
export function entryChoicesQueryOptions(
  spaceId: string,
  {
    kind,
    search = '',
    rootsOnly = false,
    maxDepth,
  }: {
    kind: 'tag' | 'expense' | 'income';
    search?: string;
    rootsOnly?: boolean;
    maxDepth?: number | undefined;
  },
) {
  return infiniteQueryOptions({
    queryKey: spaceQueryKey(
      spaceId,
      'entry-choices',
      kind,
      search,
      rootsOnly,
      maxDepth,
      'infinite',
    ),
    initialPageParam: undefined as string | undefined,
    retry: false,
    staleTime: kind === 'tag' ? 0 : 30_000,
    queryFn: async ({ signal, pageParam }) => {
      const result = await listEntryChoices(
        spaceId,
        {
          kind,
          search,
          roots_only: rootsOnly,
          ...(maxDepth ? { max_depth: String(maxDepth) } : {}),
          limit: '30',
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal },
      );
      if (result.status !== 200) throw new Error('choices unavailable');
      return result.data;
    },
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
}
