import { registerImportRoutes } from '../http/imports.js';
import { createSpaceAuthorizer } from '../http/principal.js';
import { createConfigurationRunner } from '../http/personal-setup.js';
import { propertyRoutes } from '../http/property.js';
import { bundledCatalog, type BundledId } from './catalog.js';
import { serverIntegrationsPlugin } from './server-integrations.js';
import { createIntegrationAdministration } from '../access/integration-administration.js';
import { cryptoConnectionRoutes } from './crypto/routes.js';
import { calendarRoutes } from './calendar/routes.js';
import { debtRoutes } from './debts/routes.js';
import { budgetRoutes } from './budgets/routes.js';
import type { ApiOptions } from '../http/api.js';
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { InstalledPlugin, PluginRegistration } from './sdk.js';
import { bankCredentialRoutes } from './enable-banking/credentials.js';
import { bankConnectionRoutes } from './enable-banking/connections.js';
import { reportRoutes } from './reports/routes.js';

export function bundledPlugins(
  options: ApiOptions,
  auth: {
    ownerOf(
      this: void,
      request: FastifyRequest,
      reply: FastifyReply,
    ): { userId: string } | undefined;
    sessionOf(
      this: void,
      request: FastifyRequest,
      reply: FastifyReply,
    ): import('../access/sessions.js').AuthenticatedSession | undefined;
    session(
      this: void,
      request: FastifyRequest,
    ): import('../access/sessions.js').AuthenticatedSession | undefined;
    owner(this: void, request: FastifyRequest): string | undefined;
    bearer(this: void, request: FastifyRequest): string | undefined;
  },
): InstalledPlugin[] {
  const owners = { ...options, owner: auth.owner, bearer: auth.bearer };
  const registrations = {
    'server-integrations': serverIntegrationsPlugin(
      createIntegrationAdministration(
        options.db,
        options.identityProvider,
        options.integrationSettings,
      ),
      auth.session,
    ),
    crypto: {
      setup: ({ http }) =>
        cryptoConnectionRoutes(
          http,
          options.cryptoConnections,
          auth.sessionOf,
          options.cryptoImport,
          options.cryptoSender,
          options.cryptoReview,
        ),
    },
    calendar: { setup: ({ http }) => calendarRoutes(http, owners) },
    debts: { setup: ({ http }) => debtRoutes(http, owners) },
    budgets: { setup: ({ http }) => budgetRoutes(http, owners) },
    'enable-banking': {
      setup: ({ http }) => {
        bankCredentialRoutes(http, options.bankCredentials, auth.sessionOf, auth.ownerOf);
        bankConnectionRoutes(
          http,
          options.bankConnections,
          auth.ownerOf,
          options.bankHistory,
          options.bankWorkflow,
          auth.sessionOf,
        );
      },
    },
    reports: {
      setup: ({ http }) => {
        reportRoutes(http, owners);
      },
    },
    'valtally-property': {
      setup: ({ http }) => propertyRoutes(http, options.spaces, createConfigurationRunner(owners)),
    },
    'valtally-imports': {
      inTransaction: (http, admit) =>
        registerImportRoutes(http, {
          admit,
          imports: options.imports,
          authorize: createSpaceAuthorizer(owners),
        }),
    },
  } satisfies Record<BundledId, PluginRegistration>;
  return (Object.keys(registrations) as BundledId[]).map((id) => ({
    ...registrations[id],
    source: 'bundled',
    manifest: bundledCatalog[id],
  }));
}
