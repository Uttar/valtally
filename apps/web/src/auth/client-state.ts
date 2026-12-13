import type { QueryClient } from '@tanstack/react-query';
import { forgetSpaceSelection } from '../spaces/selection.js';
import { forgetCsrfToken } from '../api/http.js';
import { DEVICE_LOCALE_KEY } from '../i18n/device.js';
import {
  journalPreferencePattern,
  parseJournalPreferences,
} from '../routes/journal-preferences.js';
import { DEVICE_APPEARANCE_KEYS } from '../appearance/device.js';

const scopedId = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const accountGroupPreference = new RegExp(
  `^valtally\\.account-group\\.${scopedId}\\.(money|receivables|liabilities|investments|property)$`,
);
const budgetGuidePreference = new RegExp(`^valtally\\.budget\\.baseline\\.${scopedId}$`);

/** Keep only the existing display choices, never arbitrary prefixed client data. */
function keepDevicePreference(key: string): boolean {
  if (
    key === DEVICE_LOCALE_KEY ||
    Object.values(DEVICE_APPEARANCE_KEYS).some((storageKey) => storageKey === key)
  )
    return true;
  if (journalPreferencePattern.test(key)) {
    try {
      return parseJournalPreferences(globalThis.localStorage.getItem(key)) !== undefined;
    } catch {
      return false;
    }
  }
  const allowed = accountGroupPreference.test(key)
    ? ['true', 'false']
    : budgetGuidePreference.test(key)
      ? ['even', 'payments']
      : undefined;
  if (allowed) {
    try {
      return allowed.includes(globalThis.localStorage.getItem(key) ?? '');
    } catch {
      // An unreadable display choice must not prevent private-state cleanup.
      return false;
    }
  }
  return false;
}

/** Clear memory first; a blocked browser storage surface must not skip the others. */
export async function clearClientState(queryClient: QueryClient): Promise<void> {
  queryClient.clear();
  forgetCsrfToken();
  forgetSpaceSelection();
  await Promise.allSettled([
    Promise.resolve().then(() => {
      for (const key of Object.keys(globalThis.localStorage)) {
        if (!keepDevicePreference(key)) globalThis.localStorage.removeItem(key);
      }
    }),
    Promise.resolve().then(() => globalThis.sessionStorage.clear()),
    Promise.resolve().then(async () => {
      if ('caches' in globalThis) {
        await Promise.allSettled((await caches.keys()).map((key) => caches.delete(key)));
      }
    }),
    Promise.resolve().then(async () => {
      if ('indexedDB' in globalThis && 'databases' in indexedDB) {
        for (const database of await indexedDB.databases()) {
          if (database.name !== undefined) indexedDB.deleteDatabase(database.name);
        }
      }
    }),
  ]);
}
