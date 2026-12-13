import type { QueryClient } from '@tanstack/react-query';

/** All hand-written space queries share this prefix; generated queries retain their URL keys. */
export const spaceQueryKey = (spaceId: string, family: string, ...selection: readonly unknown[]) =>
  ['space', spaceId, family, ...selection] as const;

export function belongsToSpace(spaceId: string) {
  const path = `/api/v1/spaces/${encodeURIComponent(spaceId)}`;
  return ({ queryKey }: { readonly queryKey: readonly unknown[] }): boolean => {
    if (queryKey[0] === 'space') return queryKey[1] === spaceId;
    const url = queryKey[0];
    return typeof url === 'string' && (url === path || url.startsWith(`${path}/`));
  };
}

/** Cancel obsolete responses before refetching every active financial/configuration view. */
export async function refreshSpaceQueries(client: QueryClient, spaceId: string): Promise<void> {
  const predicate = belongsToSpace(spaceId);
  await client.cancelQueries({ predicate });
  await client.invalidateQueries({ predicate }, { throwOnError: true });
}
