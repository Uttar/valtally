import { queryOptions } from '@tanstack/react-query';
import { listAssets, type AccountAsset } from './generated/valtally.js';
import { spaceQueryKey } from './space-cache.js';

export async function readSpaceAssets(spaceId: string, signal: AbortSignal) {
  const assets: AccountAsset[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await listAssets(
      spaceId,
      { limit: '50', ...(cursor ? { cursor } : {}) },
      { signal },
    );
    if (page.status !== 200) throw new Error('assets unavailable');
    assets.push(...page.data.assets);
    cursor = page.data.next_cursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error('asset cursor repeated');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return assets;
}

/** Editors that need the complete space catalog share one in-flight, cancellable read. */
export function spaceAssets(spaceId: string) {
  return queryOptions({
    queryKey: spaceQueryKey(spaceId, 'asset-catalog'),
    retry: false,
    queryFn: ({ signal }) => readSpaceAssets(spaceId, signal),
  });
}
