import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSession } from '../auth/session.js';
import {
  getGetSessionQueryKey,
  type getSession,
  getSpaceDisplayPreferences,
  getGetSpaceDisplayPreferencesQueryKey,
  updateSpaceDisplayPreferences,
  useGetSpaceDisplayPreferences,
  type UpdateSpaceDisplayPreferencesBody,
} from '../api/generated/valtally.js';

export function useSpaceDisplay(spaceId: string) {
  const session = useSession().data?.data;
  const actor = session?.user?.id;
  const writable = Boolean(actor && !session?.read_only);
  const client = useQueryClient();
  const key = [...getGetSpaceDisplayPreferencesQueryKey(spaceId), actor];
  const query = useGetSpaceDisplayPreferences(spaceId, {
    query: { enabled: writable, queryKey: key, refetchOnWindowFocus: true },
  });
  const mutation = useMutation({
    mutationKey: key,
    // Group toggles and journal changes share a version. Advance our own writes in order.
    scope: { id: JSON.stringify(['space-display', actor, spaceId]) },
    mutationFn: async (
      patch: Omit<UpdateSpaceDisplayPreferencesBody, 'expected_version'> & {
        expected_version?: number;
      },
    ) => {
      const currentActor = () =>
        client.getQueryData<Awaited<ReturnType<typeof getSession>>>(getGetSessionQueryKey())?.data
          .user?.id;
      if (!writable || currentActor() !== actor) throw new Error('Session unavailable');
      const current =
        client.getQueryData<Awaited<ReturnType<typeof getSpaceDisplayPreferences>>>(key) ??
        (await getSpaceDisplayPreferences(spaceId));
      if (current.status !== 200) throw new Error('Display preferences unavailable');
      if (currentActor() !== actor) throw new Error('Session unavailable');
      const saved = await updateSpaceDisplayPreferences(spaceId, {
        ...patch,
        expected_version: patch.expected_version ?? current.data.version,
      });
      if (saved.status !== 200) throw new Error('Display preferences unavailable');
      if (currentActor() === actor) client.setQueryData(key, saved);
    },
    onError: () => client.invalidateQueries({ queryKey: key }),
  });
  return {
    data: writable && query.data?.status === 200 ? query.data.data : undefined,
    writable,
    actor,
    demo: session?.read_only === true,
    save: mutation.mutate,
    saveAsync: mutation.mutateAsync,
    pending: mutation.isPending,
    error: mutation.error ?? query.error,
  };
}
