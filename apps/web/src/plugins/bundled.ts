import type { IntlShape, MessageDescriptor } from 'react-intl';
import type { ListAccountPlugins200PluginsItem as Plugin } from '../api/generated/valtally.js';
import { composition } from '../edition/index.js';
import { integrationMessages } from './server-integrations/messages.js';
import { cryptoMessages } from './crypto/messages.js';
import { calendarMessages } from './calendar/messages.js';
import { debtMessages } from './debts/messages.js';
import { budgetMessages } from './budgets/messages.js';
import { reportMessages } from './reports/messages.js';
import { pluginMessages } from './messages.js';
import { lazy } from 'react';

/** The frontend registration table mirrors installed bundled plugin identities. */
export const bundledApps = {
  property: {
    id: 'valtally-property',
    title: pluginMessages.property,
    description: pluginMessages.propertyHint,
    demo: true,
    Workspace: lazy(() =>
      import('../routes/property-workspace.js').then((m) => ({ default: m.PropertyWorkspace })),
    ),
  },
  imports: {
    id: 'valtally-imports',
    title: pluginMessages.imports,
    description: pluginMessages.importsHint,
    demo: false,
    Workspace: lazy(() =>
      import('../routes/import-drafts.js').then((m) => ({ default: m.ImportDrafts })),
    ),
  },
  integrations: {
    id: 'server-integrations',
    title: integrationMessages.title,
    description: integrationMessages.pluginHint,
    demo: false,
    Workspace: lazy(() =>
      import('./server-integrations/view.js').then((m) => ({ default: m.ServerIntegrationsRoute })),
    ),
  },
  crypto: {
    id: 'crypto',
    title: cryptoMessages.title,
    description: cryptoMessages.hint,
    demo: false,
    Settings: lazy(() =>
      import('./crypto/view.js').then((m) => ({ default: m.CryptoConnectionsRoute })),
    ),
  },
  calendar: {
    id: 'calendar',
    title: calendarMessages.title,
    description: calendarMessages.subtitle,
    demo: true,
    Workspace: lazy(() => import('./calendar/view.js').then((m) => ({ default: m.Calendar }))),
  },
  debts: {
    id: 'debts',
    title: debtMessages.title,
    description: debtMessages.hint,
    demo: true,
    Workspace: lazy(() => import('./debts/view.js').then((m) => ({ default: m.Debts }))),
  },
  budgets: {
    id: 'budgets',
    title: budgetMessages.title,
    description: budgetMessages.hint,
    demo: true,
    Workspace: lazy(() => import('./budgets/view.js').then((m) => ({ default: m.Budgets }))),
  },
  banking: {
    id: 'enable-banking',
    title: undefined,
    description: pluginMessages.bankingHint,
    demo: false,
    Settings: lazy(() =>
      import('./enable-banking/view.js').then((m) => ({ default: m.BankConnectionsRoute })),
    ),
  },
  reports: {
    id: 'reports',
    title: reportMessages.title,
    description: pluginMessages.reportsHint,
    demo: true,
    Workspace: lazy(() => import('./reports/view.js').then((m) => ({ default: m.PeriodReports }))),
  },
} as const;

export const workspaceViews = ['debts', 'calendar', 'budgets', 'reports'] as const;
export type WorkspaceView = (typeof workspaceViews)[number];
export const demoPlugins = new Set<string>(
  Object.values(bundledApps)
    .filter((app) => app.demo)
    .map((app) => app.id),
);

type Presentation = { title: MessageDescriptor | undefined; description: MessageDescriptor };
const presentation = new Map<string, Presentation>(
  Object.values(bundledApps).map((app) => [app.id, app]),
);
export function pluginLabel(plugin: Plugin, intl: IntlShape) {
  const override = composition.pluginPresentation;
  const messages =
    override && Object.hasOwn(override, plugin.id)
      ? override[plugin.id]
      : plugin.source === 'bundled'
        ? presentation.get(plugin.id)
        : undefined;
  const locale = intl.locale.split('-')[0];
  const localized = locale === 'ru' || locale === 'fr' ? plugin.translations?.[locale] : undefined;
  return {
    name: messages?.title ? intl.formatMessage(messages.title) : (localized?.name ?? plugin.name),
    description: messages
      ? intl.formatMessage(messages.description)
      : (localized?.description ?? plugin.description),
  };
}
