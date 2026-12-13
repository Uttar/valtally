import { Type } from '@sinclair/typebox';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import type { IdentityProvider } from '../../identity-provider.js';
import type { DatabaseSchema } from '../database.js';
import type { AuthenticatedSession } from '../access/sessions.js';
import { createInvitations, InvitationFailure } from '../access/invitations.js';
import { sendProblem } from './problem.js';
import { problemResponses, SpaceIdParamsSchema } from './schemas.js';
const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const date = Type.String({ format: 'date-time' });
const delivery = Type.Union([
  Type.Literal('pending'),
  Type.Literal('sent'),
  Type.Literal('failed'),
]);
const role = Type.Union([Type.Literal('owner'), Type.Literal('editor')]);
const params = Type.Object({ space_id: id, invitation_id: id }, closed);
const empty = Type.Object({}, closed);
const security = [{ sessionCookie: [] }];
export function registerInvitationRoutes(
  server: FastifyInstance,
  db: Kysely<DatabaseSchema>,
  provider: IdentityProvider | undefined,
  session: (request: FastifyRequest) => AuthenticatedSession | undefined,
) {
  const service = createInvitations(db, provider);
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  async function run<T>(
    request: FastifyRequest,
    reply: import('fastify').FastifyReply,
    action: (actor: AuthenticatedSession) => Promise<T>,
  ) {
    const actor = session(request);
    if (!actor) return sendProblem(reply, 401, 'authentication_required');
    try {
      return await action(actor);
    } catch (error) {
      if (!(error instanceof InvitationFailure)) throw error;
      if (error.code === 'idempotency_in_progress') reply.header('retry-after', '1');
      const status =
        error.code === 'not_found'
          ? 404
          : error.code === 'authentication_required'
            ? 401
            : error.code === 'validation_failed'
              ? 422
              : error.code === 'invitation_unavailable'
                ? 503
                : 409;
      return sendProblem(reply, status, error.code);
    }
  }
  routes.get(
    '/spaces/:space_id/sharing',
    {
      schema: {
        operationId: 'getSpaceSharing',
        tags: ['spaces'],
        summary: 'Read membership and owner-visible invitations.',
        security,
        description:
          'Browser session only. Members can read roles; only owners see recipient email and delivery status. Up to 100 members and 100 active or accepted invitations. Email delivery is optional operator configuration.',
        params: SpaceIdParamsSchema,
        response: {
          200: Type.Object(
            {
              role,
              email_enabled: Type.Boolean(),
              members: Type.Array(Type.Object({ user_id: id, role, access_id: id }, closed)),
              invitations: Type.Array(
                Type.Object(
                  {
                    id,
                    recipient_email: Type.String(),
                    delivery,
                    expires_at: date,
                    accepted_by: Type.Union([id, Type.Null()]),
                  },
                  closed,
                ),
              ),
            },
            closed,
          ),
          ...problemResponses(401, 404),
        },
      },
    },
    (request, reply) =>
      run(request, reply, (actor) => service.list(actor.userId, request.params.space_id)),
  );
  routes.post(
    '/spaces/:space_id/members/:member_user_id/revoke',
    {
      schema: {
        operationId: 'revokeSpaceMember',
        tags: ['spaces'],
        summary: 'Revoke an editor grant while preserving financial history; owner only.',
        security,
        params: Type.Object({ space_id: id, member_user_id: id }, closed),
        body: Type.Object(
          { expected_access_id: id, confirmation: Type.Literal('revoke-access') },
          closed,
        ),
        description:
          'Same-origin CSRF-protected browser session. Confirm the access_id from the member roster. Departure, scoped personal tokens and AI connection revocation, and minimized Access audit/outbox commit atomically. Repeating the same departed grant succeeds; a subsequent accepted invitation changes access_id and makes an old confirmation conflict with precondition_failed. Membership and financial history remain. Rejoining requires a new invitation created after departure and explicit acceptance. Owner and self revocation are forbidden. Concurrent late credential use retries the complete transaction up to three times; continued contention returns 409 idempotency_in_progress with Retry-After: 1, without partial departure or audit.',
        response: { 200: empty, ...problemResponses(400, 401, 403, 404, 409, 422) },
      },
    },
    (request, reply) =>
      run(request, reply, (actor) =>
        service.revokeMember(
          actor.userId,
          actor.sessionId,
          request.params.space_id,
          request.params.member_user_id,
          request.body.expected_access_id,
        ),
      ),
  );
  routes.post(
    '/spaces/:space_id/invitations/:invitation_id',
    {
      schema: {
        operationId: 'inviteSpaceMember',
        tags: ['spaces'],
        summary: 'Invite an editor by verified email; owner only.',
        security,
        params,
        description:
          'Same-origin CSRF-protected browser session. Client UUID gives exact replay without duplicate email; changing email under that UUID conflicts. Email is normalized to lower case. Seven-day expiry, at most 20 invitations per space per rolling week and 5 delivery attempts per invitation. SMTP runs after durable invitation/audit/outbox commit; sent means accepted by SMTP, not confirmed inbox delivery. A failed or interrupted send is retryable using resend. No email content or token appears in telemetry.',
        body: Type.Object({ email: Type.String({ minLength: 3, maxLength: 254 }) }, closed),
        response: {
          200: Type.Object({ delivery }, closed),
          ...problemResponses(400, 401, 403, 404, 409, 422, 503),
        },
      },
    },
    (request, reply) =>
      run(request, reply, (actor) =>
        service.invite(
          actor.userId,
          request.params.space_id,
          request.params.invitation_id,
          request.body.email,
        ),
      ),
  );
  for (const action of ['resend', 'revoke'] as const) {
    routes.post(
      `/spaces/:space_id/invitations/:invitation_id/${action}`,
      {
        schema: {
          operationId: action === 'resend' ? 'resendSpaceInvitation' : 'revokeSpaceInvitation',
          tags: ['spaces'],
          security,
          params,
          body: empty,
          summary:
            action === 'resend'
              ? 'Retry email delivery for a pending invitation; owner only.'
              : 'Cancel an unaccepted invitation; owner only.',
          description:
            'Session, origin and CSRF required. Resend waits at least one minute between attempts and never extends expiry. Revoke is idempotent and serialized with acceptance. It does not remove an existing member.',
          response: {
            200: action === 'resend' ? Type.Object({ delivery }, closed) : empty,
            ...problemResponses(400, 401, 403, 404, 409, 503),
          },
        },
      },
      (request, reply) =>
        run(request, reply, (actor) =>
          action === 'resend'
            ? service.resend(actor.userId, request.params.space_id, request.params.invitation_id)
            : service.revoke(actor.userId, request.params.space_id, request.params.invitation_id),
        ),
    );
  }
  routes.get(
    '/invitations',
    {
      schema: {
        operationId: 'listMySpaceInvitations',
        tags: ['spaces'],
        security,
        summary: 'Read pending invitations addressed to the verified signed-in email.',
        description:
          'Requires a live provider session with a verified email claim. Lists at most 100 newest pending invitations. No financial content is disclosed before acceptance.',
        response: {
          200: Type.Object(
            {
              invitations: Type.Array(
                Type.Object(
                  { id, financial_space_id: id, space_name: Type.String(), expires_at: date },
                  closed,
                ),
              ),
            },
            closed,
          ),
          ...problemResponses(401, 403),
        },
      },
    },
    (request, reply) =>
      run(request, reply, (actor) => service.inbox(actor.userId, actor.sessionId)),
  );
  routes.post(
    '/spaces/:space_id/invitations/:invitation_id/accept',
    {
      schema: {
        operationId: 'acceptSpaceInvitation',
        tags: ['spaces'],
        security,
        params,
        body: empty,
        summary: 'Explicitly accept an invitation as its verified recipient.',
        description:
          'Requires a live provider session with a verified email claim, origin and CSRF. Adds editor membership with immutable audit/outbox in one tenant transaction. Wrong email, revoked, expired or foreign invitation returns 404. Exact acceptance replay returns the same space only while the recipient is an active member; it cannot add a second member or grant ownership. Existing memberships and finances are preserved. At most 100 spaces per actor and 100 members per space.',
        response: {
          200: Type.Object({ financial_space_id: id }, closed),
          ...problemResponses(400, 401, 403, 404, 409),
        },
      },
    },
    (request, reply) =>
      run(request, reply, (actor) =>
        service.accept(
          actor.userId,
          actor.sessionId,
          request.params.space_id,
          request.params.invitation_id,
        ),
      ),
  );
}
