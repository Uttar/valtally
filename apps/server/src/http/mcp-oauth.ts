import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type } from '@sinclair/typebox';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { AuthenticatedSession } from '../access/sessions.js';
import { AiConnectionFailure } from '../access/ai-connections.js';
import { McpOAuthFailure, type McpOAuth } from '../access/mcp-oauth.js';
import { problemResponses } from './schemas.js';
import { aiGrantDuration } from './ai-connections.js';
import { sendProblem } from './problem.js';

const text = (maxLength = 2048) => Type.String({ minLength: 1, maxLength });
const authorization = Type.Object(
  {
    client_id: text(100),
    redirect_uri: text(),
    response_type: text(20),
    code_challenge: text(128),
    code_challenge_method: text(20),
    resource: text(),
    scope: Type.Optional(text(200)),
    state: Type.Optional(text()),
  },
  { additionalProperties: false },
);

/** Public OAuth endpoints accept protocol credentials only, never browser cookies. */
export function registerMcpOAuth(server: FastifyInstance, oauth: McpOAuth) {
  server.get('/.well-known/oauth-authorization-server', () => oauth.metadata);
  server.register((app) =>
    Promise.resolve().then(() => {
      app.addContentTypeParser(
        'application/x-www-form-urlencoded',
        { parseAs: 'string' },
        (_request, body, done) => {
          const params = new URLSearchParams(body as string);
          const seen = new Set<string>();
          for (const key of params.keys()) {
            if (seen.has(key)) return done(new Error('invalid_oauth_form'));
            seen.add(key);
          }
          done(null, Object.fromEntries(params));
        },
      );
      app.addHook('onRequest', async (request, reply) => {
        if (request.headers.cookie || request.headers.authorization)
          return reply.code(400).send({ error: 'invalid_request' });
      });
      app.setErrorHandler((error, _request, reply) => {
        const code = error instanceof McpOAuthFailure ? error.code : 'invalid_request';
        return reply.code(code === 'temporarily_unavailable' ? 503 : 400).send({ error: code });
      });
      app.post(
        '/mcp/oauth/register',
        {
          schema: {
            body: Type.Object({
              client_name: Type.Optional(text(100)),
              redirect_uris: Type.Array(text(), { minItems: 1, maxItems: 8 }),
              token_endpoint_auth_method: Type.Optional(text(40)),
              grant_types: Type.Optional(Type.Array(text(40), { maxItems: 2 })),
              response_types: Type.Optional(Type.Array(text(40), { maxItems: 1 })),
            }),
          },
        },
        async (request, reply) =>
          reply
            .code(201)
            .send(await oauth.register(request.body as Parameters<McpOAuth['register']>[0])),
      );
      app.post(
        '/mcp/oauth/token',
        {
          schema: {
            body: Type.Object(
              {
                grant_type: text(40),
                client_id: text(100),
                resource: text(),
                code: Type.Optional(text()),
                code_verifier: Type.Optional(text(128)),
                redirect_uri: Type.Optional(text()),
                refresh_token: Type.Optional(text()),
                scope: Type.Optional(text(200)),
              },
              { additionalProperties: false },
            ),
          },
        },
        async (request) => oauth.exchange(request.body as Parameters<McpOAuth['exchange']>[0]),
      );
    }),
  );
}

/** Registered inside the API plugin: its existing local-session/CSRF hooks apply. */
export function registerMcpConsent(
  server: FastifyInstance,
  oauth: McpOAuth | undefined,
  sessionOf: (request: FastifyRequest) => AuthenticatedSession | undefined,
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  routes.get(
    '/auth/mcp/request',
    {
      schema: {
        operationId: 'getMcpAuthorizationRequest',
        tags: ['authentication'],
        summary: 'Read a validated self-hosted OAuth consent request without granting access.',
        description:
          'Validates the registered client, redirect URI, resource, requested scopes and PKCE challenge. Returns display-only consent metadata; it grants no access and exposes no credentials.',
        querystring: authorization,
        response: {
          200: Type.Object({
            client_name: text(100),
            redirect_origin: text(),
            can_write: Type.Boolean(),
          }),
          ...problemResponses(400, 404),
        },
      },
    },
    async (request, reply) => {
      if (!oauth) return sendProblem(reply, 404, 'not_found');
      try {
        const { client, scopes } = await oauth.request(request.query);
        return {
          client_name: client.name,
          redirect_origin: new URL(request.query.redirect_uri).origin,
          can_write: scopes.includes('valtally.write'),
        };
      } catch (error) {
        if (error instanceof McpOAuthFailure) return sendProblem(reply, 400, 'validation_failed');
        throw error;
      }
    },
  );
  routes.post(
    '/auth/mcp/authorize',
    {
      schema: {
        operationId: 'authorizeMcpClient',
        tags: ['authentication'],
        summary: 'Consent to self-hosted MCP access with a local session and CSRF protection.',
        description:
          'Requires a local browser session and CSRF protection. An approved request binds the selected financial space and requested access to a single-use authorization code; a rejected request returns the validated client redirect without granting access.',
        body: Type.Object(
          {
            request: authorization,
            space_id: Type.Optional(Type.String({ format: 'uuid' })),
            can_write: Type.Boolean(),
            duration: aiGrantDuration,
            approved: Type.Boolean(),
          },
          {
            additionalProperties: false,
            allOf: [
              {
                if: { properties: { approved: { const: true } } },
                then: { required: ['space_id'] },
              },
            ],
          },
        ),
        response: {
          200: Type.Object({ redirect_url: text(4096) }),
          ...problemResponses(400, 401, 404),
        },
      },
    },
    async (request, reply) => {
      const session = sessionOf(request);
      if (!session || session.identityIssuer)
        return sendProblem(reply, 401, 'authentication_required');
      if (!oauth) return sendProblem(reply, 404, 'not_found');
      try {
        const redirect = await oauth.authorize(request.body.request, {
          actorId: session.userId,
          sessionId: session.sessionId,
          financialSpaceId: request.body.space_id,
          canWrite: request.body.can_write,
          approved: request.body.approved,
          untilRevoked: request.body.duration === 'until_revoked',
          correlationId: request.id,
        });
        return { redirect_url: redirect };
      } catch (error) {
        if (error instanceof AiConnectionFailure)
          return sendProblem(
            reply,
            error.code === 'authentication_required' ? 401 : 404,
            error.code,
          );
        if (error instanceof McpOAuthFailure) return sendProblem(reply, 400, 'validation_failed');
        throw error;
      }
    },
  );
}
