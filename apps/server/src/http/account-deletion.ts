import { Type } from '@sinclair/typebox';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { AccountDeletionFailure, type createAccountDeletion } from '../access/account-deletion.js';
import type { AuthenticatedSession } from '../access/sessions.js';
import { CLEARED_COOKIE_OPTIONS } from './cookies.js';
import { problemResponses, SpaceIdParamsSchema } from './schemas.js';
import { sendProblem } from './problem.js';
const closed = { additionalProperties: false } as const;
const security = [{ sessionCookie: [] }];
export function registerAccountDeletionRoutes(
  server: FastifyInstance,
  service: ReturnType<typeof createAccountDeletion>,
  session: (request: FastifyRequest) => AuthenticatedSession | undefined,
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  async function run<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    action: (actor: AuthenticatedSession) => Promise<T>,
  ) {
    const actor = session(request);
    if (!actor) return sendProblem(reply, 401, 'authentication_required');
    try {
      return await action(actor);
    } catch (error) {
      if (!(error instanceof AccountDeletionFailure)) throw error;
      return sendProblem(
        reply,
        error.code === 'authentication_required'
          ? 401
          : error.code === 'recent_authentication_required'
            ? 403
            : error.code === 'not_found'
              ? 404
              : error.code === 'validation_failed'
                ? 422
                : error.code === 'account_deletion_unavailable'
                  ? 503
                  : 409,
        error.code,
      );
    }
  }
  routes.get(
    '/auth/account/deletion',
    {
      schema: {
        operationId: 'getAccountDeletionAvailability',
        tags: ['authentication'],
        security,
        summary: 'Read account erasure availability for the current browser session.',
        description:
          'Browser session required. Reports whether account erasure is available on this instance; does not erase data or authorize a deletion.',
        response: {
          200: Type.Object({ enabled: Type.Boolean() }, closed),
          ...problemResponses(401),
        },
      },
    },
    (request, reply) => run(request, reply, (actor) => service.availability(actor)),
  );
  routes.delete(
    '/auth/account',
    {
      schema: {
        operationId: 'deleteCurrentAccount',
        tags: ['authentication'],
        security,
        summary: 'Erase the current account and sole-owned financial spaces.',
        description:
          'Session cookie, same-origin CSRF, recent authentication and explicit confirmation required. Shared-space owners must first transfer ownership to an existing member. Shared history retains anonymous audit actors. Sessions, tokens and integration secrets close atomically with local erasure. Hosted identity deletion is a durable idempotent job; pending is not completed provider erasure. Active or uncertain billing prevents erasure. No backup or external invoice deletion is claimed. No Bearer authority or browser-selected actor/space is accepted.',
        body: Type.Object({ confirmation: Type.Literal('delete-account') }, closed),
        response: {
          200: Type.Object(
            { status: Type.Union([Type.Literal('deleted'), Type.Literal('pending')]) },
            closed,
          ),
          ...problemResponses(400, 401, 403, 409, 503),
        },
      },
    },
    (request, reply) =>
      run(request, reply, async (actor) => {
        const result = await service.erase(actor);
        reply.setCookie('__Host-valtally_session', '', CLEARED_COOKIE_OPTIONS);
        reply.setCookie('__Host-valtally_csrf', '', CLEARED_COOKIE_OPTIONS);
        return result;
      }),
  );
  routes.post(
    '/spaces/:space_id/ownership',
    {
      schema: {
        operationId: 'transferSpaceOwnership',
        tags: ['spaces'],
        security,
        summary: 'Transfer space ownership to an existing member and become an editor.',
        description:
          'Owner browser session and same-origin CSRF required. Does not modify financial data. The new owner must already be a member; arbitrary invitations or self-transfer are refused.',
        params: SpaceIdParamsSchema,
        body: Type.Object({ successor_user_id: Type.String({ format: 'uuid' }) }, closed),
        response: {
          200: Type.Object({ status: Type.Literal('transferred') }, closed),
          ...problemResponses(400, 401, 403, 404, 422),
        },
      },
    },
    (request, reply) =>
      run(request, reply, (actor) =>
        service.transfer(actor, request.params.space_id, request.body.successor_user_id),
      ),
  );
}
