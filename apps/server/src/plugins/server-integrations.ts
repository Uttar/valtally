import type { FastifyRequest } from 'fastify';
import type { AuthenticatedSession } from '../access/sessions.js';
import type { IntegrationAdministration } from '../access/integration-administration.js';
import { registerIntegrationSettings } from '../http/integration-settings.js';
import type { PluginFactory } from './sdk.js';

/** Access owns credentials; the plugin owns their administrative surface. */
export function serverIntegrationsPlugin(
  management: IntegrationAdministration,
  session: (request: FastifyRequest) => AuthenticatedSession | undefined,
): { setup: PluginFactory; administratorOnly: true } {
  return {
    administratorOnly: true,
    setup: ({ http }) => registerIntegrationSettings(http, management, session),
  };
}
