import { queryOptions } from '@tanstack/react-query';
import {
  listSchedules,
  type ListSchedulesParams,
  type ListSchedules200SchedulesItem,
  type ListSchedules200TransferSchedulesItem,
} from '../../api/generated/valtally.js';
import { spaceQueryKey } from '../../api/space-cache.js';

export type Schedule = ListSchedules200SchedulesItem | ListSchedules200TransferSchedulesItem;

export function calendarQuery(
  spaceId: string,
  view: NonNullable<ListSchedulesParams['view']>,
  period: string,
) {
  return queryOptions({
    queryKey: spaceQueryKey(spaceId, 'calendar', view, period),
    staleTime: 60_000,
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      const rows: Schedule[] = [];
      let cursor: string | undefined;
      let hasSchedules = false;
      do {
        const r = await listSchedules(
          spaceId,
          { month: period.slice(0, 7), view, ...(cursor ? { cursor } : {}) },
          { signal },
        );
        if (r.status !== 200) throw new Error('calendar unavailable');
        rows.push(...r.data.schedules, ...r.data.transfer_schedules);
        hasSchedules ||= r.data.has_schedules === true || rows.length > 0;
        cursor = r.data.next_cursor ?? undefined;
      } while (cursor);
      return { rows, hasSchedules };
    },
  });
}
