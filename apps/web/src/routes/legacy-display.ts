import type {
  GetSpaceDisplayPreferences200,
  UpdateSpaceDisplayPreferencesBody,
} from '../api/generated/valtally.js';
import {
  journalPageSizes,
  journalPreferenceKey,
  parseJournalPreferences,
} from './journal-preferences.js';

type Patch = Omit<UpdateSpaceDisplayPreferencesBody, 'expected_version'>;

/** Import only choices this browser actually remembers. A server value always wins,
 * including an explicitly cleared date. Space-only legacy group keys have no identifiable owner. */
export function legacyDisplayPatch(
  storage: Pick<Storage, 'getItem'>,
  actor: string,
  space: string,
  current: GetSpaceDisplayPreferences200,
): Patch | undefined {
  const patch: Patch = {};
  const key = journalPreferenceKey(actor, space);
  if (!key) return;
  const journal = parseJournalPreferences(storage.getItem(key));
  if (journal) {
    const pageSize = journalPageSizes.find((size) => size === journal.pageSize);
    const candidate = { ...journal, pageSize };
    const missing = Object.fromEntries(
      Object.entries(candidate).filter(
        ([name, value]) => value !== undefined && !Object.hasOwn(current.journal ?? {}, name),
      ),
    );
    if (Object.keys(missing).length) patch.journal = missing;
  }
  return Object.keys(patch).length ? patch : undefined;
}
