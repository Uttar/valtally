import {
  defaultJournalPreferences,
  journalColumnOrder,
  journalPreferenceKey,
} from '../routes/journal-preferences.js';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { DEVICE_LOCALE_KEY } from '../i18n/device.js';
import { accountGroups } from '../routes/account-groups.js';
import { clearClientState } from './client-state.js';

afterEach(() => vi.unstubAllGlobals());

function localStorageWith(stored: Record<string, string>) {
  return Object.defineProperties(stored, {
    getItem: { value: (key: string) => stored[key] ?? null },
    removeItem: {
      value: (key: string) => {
        delete stored[key];
      },
    },
  });
}

it('preserves scoped display choices across sign-out without retaining private or malformed values', async () => {
  const actor = '00000000-0000-4000-8000-000000000001';
  const otherActor = '00000000-0000-4000-8000-000000000002';
  const space = '00000000-0000-4000-8000-000000000003';
  const otherSpace = '00000000-0000-4000-8000-000000000004';
  const retained = {
    [journalPreferenceKey(actor, space)!]: JSON.stringify(defaultJournalPreferences()),
    [journalPreferenceKey(otherActor, otherSpace)!]: JSON.stringify({
      ...defaultJournalPreferences(),
      pageSize: 200,
      columns: ['amount'],
      columnOrder: [...journalColumnOrder].reverse(),
    }),
    [`valtally.budget.baseline.${actor}`]: 'payments',
    [`valtally.budget.baseline.${otherActor}`]: 'even',
    ...Object.fromEntries(
      accountGroups.flatMap((group) => [
        [`valtally.account-group.${space}.${group}`, 'false'],
        [`valtally.account-group.${otherSpace}.${group}`, 'true'],
      ]),
    ),
  };
  const stored = {
    ...retained,
    'valtally.budget.baseline.': 'payments',
    'valtally.budget.baseline.synthetic-session': 'payments',
    [`valtally.budget.baseline.${actor}.draft`]: 'payments',
    'valtally.budget.baseline.00000000-0000-4000-8000-000000000005': 'synthetic-private',
    [`valtally.account-group.${space}.unknown`]: 'true',
    [`valtally.account-group.${space}.money.draft`]: 'true',
    'valtally.account-group.00000000-0000-4000-8000-000000000005.money': 'synthetic-private',
    [journalPreferenceKey(actor, otherSpace)!]: JSON.stringify({
      ...defaultJournalPreferences(),
      search: 'synthetic-private',
    }),
    'valtally.journal-display.invalid.invalid': JSON.stringify(defaultJournalPreferences()),
    'synthetic-private-draft': 'synthetic-private',
    [journalPreferenceKey(otherActor, space)!]: JSON.stringify({
      ...defaultJournalPreferences(),
      columnOrder: ['synthetic-private'],
    }),
  };
  vi.stubGlobal('localStorage', localStorageWith(stored));
  vi.stubGlobal('sessionStorage', { clear: vi.fn() });
  const client = new QueryClient();
  client.setQueryData(['synthetic-private-session'], { id: actor });
  await clearClientState(client);
  expect(stored).toEqual(retained);
  expect(client.getQueryCache().getAll()).toHaveLength(0);
  await clearClientState(client);
  expect(stored).toEqual(retained);
});

it('keeps only device locale and appearance when signing out', async () => {
  const stored: Record<string, string> = {
    [DEVICE_LOCALE_KEY]: 'ru',
    'valtally.appearance.mode': 'light',
    'valtally.appearance.theme': 'indigo',
    'valtally.appearance.layout': 'summary-first',
    'valtally.appearance.draft': 'synthetic-private-draft',
    'synthetic-session': 'synthetic-private-session',
  };
  const storage = localStorageWith(stored);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', { clear: vi.fn() });
  await clearClientState(new QueryClient());
  expect(stored).toEqual({
    [DEVICE_LOCALE_KEY]: 'ru',
    'valtally.appearance.mode': 'light',
    'valtally.appearance.theme': 'indigo',
    'valtally.appearance.layout': 'summary-first',
  });
});

it('clears private storage even when a display preference cannot be read', async () => {
  const stored: Record<string, string> = {
    'valtally.budget.baseline.00000000-0000-4000-8000-000000000001': 'payments',
    'synthetic-private-session': 'synthetic-private',
  };
  vi.stubGlobal(
    'localStorage',
    Object.defineProperties(stored, {
      getItem: {
        value: () => {
          throw new Error('synthetic blocked read');
        },
      },
      removeItem: { value: (key: string) => delete stored[key] },
    }),
  );
  vi.stubGlobal('sessionStorage', { clear: vi.fn() });
  await clearClientState(new QueryClient());
  expect(stored).toEqual({});
});

it('clears memory and independent storage surfaces when one browser API rejects', async () => {
  const client = new QueryClient();
  client.setQueryData(['synthetic-session'], { id: 'synthetic' });
  const clear = vi.fn();
  const remove = vi.fn((key: string) => {
    if (key === 'blocked') throw new Error('blocked');
  });
  vi.stubGlobal('localStorage', {
    [DEVICE_LOCALE_KEY]: 'ru',
    blocked: 'synthetic',
    removeItem: remove,
  });
  vi.stubGlobal('sessionStorage', { clear });
  const deleteCache = vi.fn(async (name: string) => {
    if (name === 'blocked') throw new Error('blocked');
    return Promise.resolve(true);
  });
  vi.stubGlobal('caches', {
    keys: async () => Promise.resolve(['blocked', 'other']),
    delete: deleteCache,
  });
  const deleteDatabase = vi.fn();
  vi.stubGlobal('indexedDB', {
    databases: async () => Promise.resolve([{ name: 'synthetic' }]),
    deleteDatabase,
  });
  await expect(clearClientState(client)).resolves.toBeUndefined();
  expect(client.getQueryCache().getAll()).toHaveLength(0);
  expect(remove).not.toHaveBeenCalledWith(DEVICE_LOCALE_KEY);
  expect(clear).toHaveBeenCalledOnce();
  expect(deleteCache).toHaveBeenCalledWith('other');
  expect(deleteDatabase).toHaveBeenCalledWith('synthetic');
});
