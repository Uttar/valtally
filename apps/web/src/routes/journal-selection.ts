import { skipToken, useQuery } from '@tanstack/react-query';
import { spaceQueryKey } from '../api/space-cache.js';
import type { ListJournalParams } from '../api/generated/valtally.js';
import type { Period } from './journal-period.js';

export interface JournalSelection {
  readonly filters: ListJournalParams;
  readonly period: Period;
}

/** Session memory shared by the journal and its export settings; logout clears it. */
export function useJournalSelection(spaceId: string) {
  return useQuery<JournalSelection & { readonly usesDisplayDefault?: boolean }>({
    queryKey: spaceQueryKey(spaceId, 'journal-selection'),
    queryFn: skipToken,
    gcTime: Infinity,
  });
}
