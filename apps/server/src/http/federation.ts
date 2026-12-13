import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import type { Kysely } from 'kysely';
import type { IdentityProvider } from '../../identity-provider.js';
import type { DatabaseSchema } from '../database.js';
import type { AuthenticatedSession, IssuedCredentials } from '../access/sessions.js';
import { createFederatedAccess } from '../access/federation.js';
import { CLEARED_COOKIE_OPTIONS, CREDENTIAL_COOKIE_OPTIONS } from './cookies.js';
import { LocaleSchema, problemResponses } from './schemas.js';
import { sendProblem } from './problem.js';

const FLOW_COOKIE = '__Host-valtally_identity_flow';
export function registerFederationRoutes(
  server: FastifyInstance,
  options: {
    readonly provider: IdentityProvider | undefined;
    readonly db: Kysely<DatabaseSchema>;
    readonly session: (request: FastifyRequest) => AuthenticatedSession | undefined;
    readonly establish: (reply: FastifyReply, credentials: IssuedCredentials) => void;
  },
) {
  const { provider } = options;
  const access = provider ? createFederatedAccess(options.db, provider.issuer) : undefined;
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  routes.post(
    '/auth/identity/start',
    {
      schema: {
        operationId: 'startIdentitySignIn',
        tags: ['authentication'],
        summary:
          'Start sign-in, registration or recent authentication with the configured identity provider.',
        description:
          'Same-origin browser CSRF protection is required. Returns 404 when no operator-installed identity provider is configured. Account identity is bound to issuer and subject, never to email.',
        body: Type.Object(
          {
            intent: Type.Union(
              (['login', 'register', 'recover', 'google', 'reauthenticate'] as const).map((value) =>
                Type.Literal(value),
              ),
            ),
            locale: LocaleSchema,
            return_to: Type.Union(
              (
                [
                  '/',
                  '/settings',
                  '/settings/bank-connections',
                  '/operator',
                  '/plugins/server-integrations',
                  '/invitations',
                  '/account/billing',
                ] as const
              ).map((value) => Type.Literal(value)),
            ),
          },
          { additionalProperties: false },
        ),
        response: {
          200: Type.Object({ authorization_url: Type.String({ format: 'uri' }) }),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) => {
      if (!provider) return sendProblem(reply, 404, 'not_found');
      if (request.headers.origin !== provider.publicOrigin)
        return sendProblem(reply, 403, 'origin_not_allowed');
      const current = options.session(request);
      if (request.body.intent === 'reauthenticate' && current?.identityIssuer !== provider.issuer)
        return sendProblem(reply, 401, 'authentication_required');
      try {
        const flow = await provider.begin({
          intent: request.body.intent,
          locale: request.body.locale,
          returnTo: request.body.return_to,
          sessionId: current?.sessionId ?? null,
        });
        reply.setCookie(FLOW_COOKIE, flow.sealedState, {
          ...CREDENTIAL_COOKIE_OPTIONS,
          maxAge: 600,
        });
        return { authorization_url: flow.url };
      } catch {
        return sendProblem(reply, 401, 'authentication_failed');
      }
    },
  );

  routes.get(
    '/auth/identity/callback',
    {
      schema: {
        operationId: 'completeIdentitySignIn',
        tags: ['authentication'],
        summary: 'Complete a browser-bound identity authorization flow.',
        description:
          'Provider credentials and raw diagnostics are never returned. Successful sign-in redirects to the fixed local destination selected at initiation.',
        querystring: Type.Object(
          {
            code: Type.Optional(Type.String({ maxLength: 4096 })),
            state: Type.Optional(Type.String({ maxLength: 512 })),
            session_state: Type.Optional(Type.String({ maxLength: 512 })),
            iss: Type.Optional(Type.String({ maxLength: 2048 })),
            error: Type.Optional(Type.String({ maxLength: 256 })),
            error_description: Type.Optional(Type.String({ maxLength: 2048 })),
          },
          { additionalProperties: false },
        ),
        response: { 303: Type.Null(), ...problemResponses(400, 404) },
      },
    },
    async (request, reply) => {
      if (!provider || !access) return sendProblem(reply, 404, 'not_found');
      const state = request.cookies[FLOW_COOKIE];
      reply.setCookie(FLOW_COOKIE, '', CLEARED_COOKIE_OPTIONS);
      reply.header('referrer-policy', 'no-referrer');
      try {
        if (!state || state.length > 4096) throw new Error('identity_state_missing');
        const callback = new URL('/api/v1/auth/identity/callback', provider.publicOrigin);
        callback.search = new URL(request.url, provider.publicOrigin).search;
        const result = await provider.complete(callback, state);
        const current = options.session(request);
        if (result.flow.sessionId !== (current?.sessionId ?? null))
          throw new Error('identity_session_changed');
        if (result.flow.intent === 'reauthenticate' && !current)
          throw new Error('identity_session_missing');
        let credentials: IssuedCredentials;
        if (result.flow.intent === 'reauthenticate') {
          credentials = await access.reauthenticate(
            result.identity,
            current!.sessionId,
            current!.userId,
          );
        } else {
          const signedIn = await access.signIn(result.identity, current?.sessionId);
          credentials = signedIn.credentials;
          if (signedIn.created && provider.onUserRegistered) {
            const notify = provider.onUserRegistered.bind(provider);
            const registration = {
              userId: signedIn.user.id,
              ...(result.identity.verifiedEmail === undefined
                ? {}
                : { userEmail: result.identity.verifiedEmail }),
            };
            // Start only after cookies/redirect are sent. Catch synchronous throws
            // as well as rejected delivery promises without changing the response.
            reply.raw.once('finish', () => {
              void Promise.resolve()
                .then(() => notify(registration))
                .catch(() => {
                  request.log.warn(
                    { event: 'registration_notification_failed' },
                    'Registration notification failed',
                  );
                });
            });
          }
        }
        options.establish(reply, credentials);
        return reply.code(303).redirect(result.flow.returnTo);
      } catch {
        return reply.code(303).redirect('/login?authentication=failed');
      }
    },
  );

  // A dedicated protocol endpoint, authenticated by a signed logout token rather
  // than browser cookies. Its parser and CSRF exception are confined to this scope.
  void server.register((scope, _options, done) => {
    scope.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: 16384 },
      (_request, body, done) => {
        const params = new URLSearchParams(String(body));
        const values = params.getAll('logout_token');
        done(
          null,
          values.length === 1 && [...params.keys()].every((key) => key === 'logout_token')
            ? { logout_token: values[0] }
            : {},
        );
      },
    );
    scope.withTypeProvider<TypeBoxTypeProvider>().post(
      '/auth/identity/backchannel-logout',
      {
        config: { identityBackchannel: true },
        bodyLimit: 16384,
        schema: {
          operationId: 'identityBackchannelLogout',
          tags: ['authentication'],
          summary: 'Revoke local sessions using a signed OIDC backchannel logout token.',
          description:
            'Identity-provider protocol only. Browser cookies and Bearer credentials are refused. Signature, issuer, audience, time and logout-event claims are verified before any session is changed.',
          consumes: ['application/x-www-form-urlencoded'],
          body: Type.Object(
            { logout_token: Type.String({ minLength: 1, maxLength: 15000 }) },
            { additionalProperties: false },
          ),
          response: { 204: Type.Null(), ...problemResponses(400, 401, 404) },
        },
      },
      async (request, reply) => {
        if (!provider || !access) return sendProblem(reply, 404, 'not_found');
        if (request.headers.cookie || request.headers.authorization)
          return sendProblem(reply, 401, 'authentication_failed');
        try {
          await access.logout(await provider.verifyLogout(request.body.logout_token));
        } catch {
          return sendProblem(reply, 401, 'authentication_failed');
        }
        return reply.code(204).send(null);
      },
    );

    done();
  });
}
