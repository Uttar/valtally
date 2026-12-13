import { useEffect, useRef, useMemo, useState } from 'react';
import { legacyDisplayPatch } from './legacy-display.js';
import { useSpaceDisplay } from './use-space-display.js';
import type { UpdateSpaceDisplayPreferencesBodyJournal } from '../api/generated/valtally.js';
import {
  defaultJournalPreferences,
  journalPreferenceKey,
  journalPageSizes,
  parseJournalPreferences,
  type JournalPreferences,
} from './journal-preferences.js';

function readPreferences(key: string | undefined): JournalPreferences {
  try {
    return (
      (key && parseJournalPreferences(globalThis.localStorage.getItem(key))) ||
      defaultJournalPreferences()
    );
  } catch {
    return defaultJournalPreferences();
  }
}
export function useJournalPreferences(spaceId: string) {
  const remote = useSpaceDisplay(spaceId);
  const key = journalPreferenceKey(remote.actor, spaceId);
  const legacy = useMemo(() => readPreferences(key), [key]);
  const [demo, setDemo] = useState({ key, preferences: legacy });
  const [draft, setDraft] = useState<{
    key: string;
    columns: JournalPreferences['columns'];
  }>();
  const imported = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!key || !remote.actor || !remote.data || imported.current === key) return;
    imported.current = key;
    try {
      const patch = legacyDisplayPatch(globalThis.localStorage, remote.actor, spaceId, remote.data);
      if (patch) remote.save({ ...patch, expected_version: remote.data.version });
    } catch {
      /* Browser storage may be disabled. */
    }
  }, [key, spaceId, remote.actor, remote.data, remote.save]);
  const saved = remote.data?.journal;
  const base = remote.demo && demo.key === key ? demo.preferences : legacy;
  const preferences: JournalPreferences = {
    ...base,
    ...saved,
    // Keep clicks reflected while the server checks the version. Failure restores the saved selection.
    ...(remote.writable && draft && draft.key === key ? { columns: draft.columns } : {}),
    from: saved?.from === undefined ? base.from : (saved.from ?? undefined),
    to: saved?.to === undefined ? base.to : (saved.to ?? undefined),
  };
  function update(changes: Partial<JournalPreferences>) {
    if (remote.demo) {
      setDemo({ key, preferences: { ...preferences, ...changes } });
      return;
    }
    if (!remote.writable) return;
    const derivedFromColumns = changes.columns !== undefined || changes.columnOrder !== undefined;
    if (derivedFromColumns && !remote.data) return;
    const journal: UpdateSpaceDisplayPreferencesBodyJournal = {};
    if (changes.columns) journal.columns = changes.columns;
    if (changes.columnOrder) journal.columnOrder = changes.columnOrder;
    if (changes.pageSize && journalPageSizes.some((size) => size === changes.pageSize))
      journal.pageSize = changes.pageSize as (typeof journalPageSizes)[number];
    if (changes.period) journal.period = changes.period;
    if ('from' in changes) journal.from = changes.from ?? null;
    if ('to' in changes) journal.to = changes.to ?? null;
    if (!Object.keys(journal).length) return;
    const patch = {
      journal,
      ...(derivedFromColumns && remote.data ? { expected_version: remote.data.version } : {}),
    };
    if (key && changes.columns) {
      // A controlled checkbox needs a synchronous update before mutation observers run.
      const next = { key, columns: changes.columns };
      setDraft(next);
      // A period change can replace the observer before this particular write settles.
      const clear = () => setDraft((current) => (current === next ? undefined : current));
      void remote.saveAsync(patch).then(clear, clear);
    } else remote.save(patch);
  }
  return {
    preferences,
    update,
    key,
    ready: remote.demo || !!remote.data,
    error: remote.error,
    pending: remote.pending || Boolean(remote.writable && draft && draft.key === key),
  };
}
