import { createContext, useEffect } from 'react';
import { useLocation } from 'react-router';
import { ApiProblem } from '../api/http.js';
import { readMembershipPage, rememberSpace, selectedSpace } from './selection.js';
import { useSession } from '../auth/session.js';
import { useGetSpace, useListSpaces, type Space } from '../api/generated/valtally.js';

export const ActiveSpaceContext = createContext<Space | undefined>(undefined);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** The selected membership is revalidated by the server before rendering financial data. */
export type CurrentSpace =
  | { readonly state: 'pending' }
  | { readonly state: 'failed' }
  | { readonly state: 'unavailable'; readonly spaceId: string }
  | { readonly state: 'empty' }
  | {
      readonly state: 'ready';
      readonly space: Space;
      /** The precondition a settings change must state, from the successful detail read. */
      readonly tag: string;
    };

export function useCurrentSpace(enabled: boolean): CurrentSpace {
  const listed = useListSpaces(
    { limit: '100' },
    {
      query: {
        enabled,
        queryFn: readMembershipPage,
        // A confirmed empty list is the only state that offers creation. It is also the
        // one state another tab can invalidate, so returning to it has to ask again.
        refetchOnWindowFocus: (query) =>
          query.state.data?.status === 200 && query.state.data.data.spaces.length === 0,
      },
    },
  );
  const list = listed.data?.status === 200 ? listed.data.data : undefined;
  const actorId = useSession().data?.data.user?.id ?? '';
  const explicit = new URLSearchParams(useLocation().search).get('space');
  const requested = explicit ?? selectedSpace(actorId);
  const detailId =
    requested === null
      ? list?.spaces[0]?.id
      : uuid.test(requested)
        ? requested.toLowerCase()
        : undefined;
  const missingMembership =
    detailId !== undefined &&
    list?.next_cursor === null &&
    !list.spaces.some((space) => space.id === detailId);
  const read = useGetSpace(detailId ?? '', {
    query: { enabled: enabled && Boolean(detailId) && !missingMembership },
  });
  const denied = read.error instanceof ApiProblem && [401, 403, 404].includes(read.error.status);
  const listDenied = listed.error instanceof ApiProblem && [401, 403].includes(listed.error.status);
  const detail =
    read.data?.status === 200 && read.data.data.id === detailId && !denied && !missingMembership
      ? read.data
      : undefined;
  const tag = detail?.headers.get('etag');
  const confirmedId = list && !listDenied && tag ? detail?.data.id : undefined;
  useEffect(() => {
    if (confirmedId && actorId) rememberSpace(actorId, confirmedId);
  }, [actorId, confirmedId]);

  if (!enabled || listed.isPending) return { state: 'pending' };
  if (!list || listDenied) return { state: 'failed' };
  if (detailId === undefined) {
    if (requested !== null) return { state: 'unavailable', spaceId: requested };
    if (listed.fetchStatus !== 'idle') return { state: 'pending' };
    return { state: listed.isError ? 'failed' : 'empty' };
  }
  if (missingMembership || denied) return { state: 'unavailable', spaceId: detailId };
  if (read.isPending) return { state: 'pending' };
  return detail && tag ? { state: 'ready', space: detail.data, tag } : { state: 'failed' };
}
