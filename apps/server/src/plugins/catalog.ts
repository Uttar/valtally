import type { PluginManifest } from './sdk.js';

/** Shared by startup, HTTP and background work without importing route implementations. */
function catalog<T extends Record<string, PluginManifest>>(
  entries: T & { [K in keyof T]: { id: K } },
) {
  return entries;
}
export const bundledCatalog = catalog({
  'server-integrations': {
    id: 'server-integrations',
    name: 'Server integrations',
    description: 'Manage installation-wide API keys and integration settings.',
    version: '1.0.0',
    sdkVersion: 1,
    defaultEnabled: true,
  },
  crypto: {
    id: 'crypto',
    name: 'Crypto connections',
    description: 'Read-only wallet portfolios through DeBank.',
    version: '1.0.0',
    sdkVersion: 1,
    defaultEnabled: false,
  },
  calendar: {
    id: 'calendar',
    name: 'Calendar',
    description: 'Scheduled and recurring payments.',
    version: '1.0.0',
    sdkVersion: 1,
    defaultEnabled: true,
  },
  debts: {
    id: 'debts',
    name: 'Debts',
    description: 'Money lent, borrowed and repaid through dedicated Ledger accounts.',
    version: '1.0.0',
    sdkVersion: 1,
    defaultEnabled: true,
  },
  budgets: {
    id: 'budgets',
    name: 'Budgets',
    description: 'Monthly expense limits, income targets and actuals.',
    version: '1.0.0',
    sdkVersion: 1,
    defaultEnabled: true,
  },
  'enable-banking': {
    id: 'enable-banking',
    name: 'Enable Banking',
    description: 'Bank connections and reviewed history import.',
    version: '1.0.0',
    sdkVersion: 1,
    defaultEnabled: true,
  },
  reports: {
    id: 'reports',
    name: 'Reports',
    description: 'Income, expense and category analysis.',
    version: '1.0.0',
    sdkVersion: 1,
    defaultEnabled: true,
  },
  'valtally-imports': {
    id: 'valtally-imports',
    name: 'File imports',
    description: 'Stage, review and confirm history from files.',
    version: '1.0.0',
    sdkVersion: 1,
    defaultEnabled: true,
  },
  'valtally-property': {
    id: 'valtally-property',
    name: 'Property',
    description: 'Manage property, ownership and valuations. Recorded values stay in net worth.',
    version: '1.0.0',
    sdkVersion: 1,
    defaultEnabled: true,
  },
} as const);
export type BundledId = keyof typeof bundledCatalog;
export const reservedPlugins = Object.values(bundledCatalog).map(({ id }) => id);
