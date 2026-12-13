import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type } from '@sinclair/typebox';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { AiConnectionProvider } from '../access/ai-connections.js';
import type { AuthenticatedSession } from '../access/sessions.js';
import { AiConnectionFailure, type AiConnections } from '../access/ai-connections.js';
import { SpaceIdParamsSchema, problemResponses } from './schemas.js';
import { sendProblem } from './problem.js';

export const aiGrantDuration = Type.Optional(
  Type.Literal('until_revoked', {
    description:
      'Use after explicit consent to access until revoked. Omit for legacy 30-day consent.',
  }),
);

export function registerAiConnectionRoutes(
  server: FastifyInstance,
  options: {
    provider: AiConnectionProvider | undefined;
    connections: AiConnections | undefined;
    session: (request: FastifyRequest) => AuthenticatedSession | undefined;
  },
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  routes.get(
    '/spaces/:space_id/ai-connections',
    {
      schema: {
        operationId: 'getAiConnections',
        tags: ['authentication'],
        summary: 'Read agent connection instructions and this account’s space grants.',
        description:
          'Browser session only. Lists this actor’s grants in a space they can access and the configured MCP endpoint/client identities. Returns enabled=false when MCP is unavailable; never returns tokens or receipts.',
        params: SpaceIdParamsSchema,
        response: {
          200: Type.Object({
            enabled: Type.Boolean(),
            endpoint: Type.Union([Type.String(), Type.Null()]),
            clients: Type.Array(Type.Object({ id: Type.String(), name: Type.String() })),
            connections: Type.Array(
              Type.Object({
                id: Type.String(),
                client_id: Type.String(),
                can_write: Type.Boolean(),
                account_settings_write: Type.Optional(Type.Boolean()),
                created_at: Type.String(),
                scheduled_expires_at: Type.Union(
                  [Type.String({ format: 'date-time' }), Type.Null()],
                  {
                    description: 'The agreed expiry, or null for access until revoked.',
                  },
                ),
                expires_at: Type.String({
                  deprecated: true,
                  description:
                    'Legacy timestamp. Access until revoked is represented by 9999-12-31T23:59:59.999Z.',
                }),
                last_used_at: Type.Union([Type.String(), Type.Null()]),
              }),
            ),
          }),
          ...problemResponses(401, 404),
        },
      },
    },
    async (request, reply) => {
      const session = options.session(request);
      if (!session) return sendProblem(reply, 401, 'authentication_required');
      const oauth = options.provider?.mcp;
      if (!oauth || !options.connections)
        return { enabled: false, endpoint: null, clients: [], connections: [] };
      if (
        options.provider?.local
          ? session.identityIssuer !== undefined
          : session.identityIssuer !== options.provider?.issuer
      )
        return sendProblem(reply, 404, 'not_found');
      try {
        const grants = await options.connections.list(session.userId, request.params.space_id);
        return {
          enabled: true,
          endpoint: oauth.resource,
          clients: [...oauth.clients],
          connections: grants.map((grant) => ({
            ...grant,
            created_at: grant.created_at.toISOString(),
            scheduled_expires_at: grant.expires_at?.toISOString() ?? null,
            expires_at: grant.expires_at?.toISOString() ?? '9999-12-31T23:59:59.999Z',
            last_used_at: grant.last_used_at?.toISOString() ?? null,
          })),
        };
      } catch (error) {
        if (error instanceof AiConnectionFailure) return sendProblem(reply, 404, 'not_found');
        throw error;
      }
    },
  );
  for (const method of ['PUT', 'DELETE'] as const) {
    routes.route({
      method,
      url: '/spaces/:space_id/ai-connections/:client_id',
      schema: {
        operationId: method === 'PUT' ? 'connectAiClient' : 'revokeAiClient',
        tags: ['authentication'],
        summary:
          method === 'PUT'
            ? 'Grant an OAuth client access to this space in an authenticated session.'
            : 'Revoke an OAuth client’s access to this space.',
        description:
          'Browser session and CSRF required. OAuth/PAT callers cannot delegate. Repeating the same active grant is idempotent. Changing permissions or duration requires reconnecting with a newly issued token. New consent sends duration=until_revoked. Omitting duration retains the legacy 30-day policy.',
        params: Type.Object({
          space_id: Type.String({ format: 'uuid' }),
          client_id: Type.String({ enum: ['valtally-chatgpt', 'valtally-claude', 'valtally-cli'] }),
        }),
        ...(method === 'PUT'
          ? {
              body: Type.Object(
                {
                  can_write: Type.Boolean(),
                  account_settings_write: Type.Optional(
                    Type.Boolean({
                      description:
                        'Explicit browser consent for account-wide interface and ordinary module writes.',
                    }),
                  ),
                  duration: aiGrantDuration,
                },
                { additionalProperties: false },
              ),
            }
          : {}),
        response: { 204: Type.Null(), ...problemResponses(400, 401, 403, 404) },
      },
      handler: async (request, reply) => {
        const session = options.session(request);
        if (!session) return sendProblem(reply, 401, 'authentication_required');
        if (
          !options.connections ||
          !options.provider?.mcp ||
          (options.provider.local
            ? session.identityIssuer !== undefined
            : session.identityIssuer !== options.provider.issuer)
        )
          return sendProblem(reply, 404, 'not_found');
        const command = {
          actorId: session.userId,
          sessionId: session.sessionId,
          financialSpaceId: request.params.space_id,
          clientId: request.params.client_id,
          correlationId: request.id,
        };
        try {
          if (method === 'PUT') {
            const body = request.body as {
              can_write: boolean;
              account_settings_write?: boolean;
              duration?: 'until_revoked';
            };
            await options.connections.connect({
              ...command,
              canWrite: body.can_write,
              accountSettingsWrite: body.account_settings_write === true,
              untilRevoked: body.duration === 'until_revoked',
            });
          } else await options.connections.revoke(command);
          return reply.code(204).send(null);
        } catch (error) {
          if (error instanceof AiConnectionFailure)
            return sendProblem(
              reply,
              error.code === 'authentication_required' ? 401 : 404,
              error.code,
            );
          throw error;
        }
      },
    });
  }
}
