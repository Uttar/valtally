import { Type, type Static } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthenticatedSession } from '../../access/sessions.js';
import { sendProblem } from '../../http/problem.js';
import {
  IdempotencyHeadersSchema,
  problemResponses,
  SpaceIdParamsSchema,
} from '../../http/schemas.js';
import {
  BankConfigurationFailure,
  type BankCredentialsService,
} from '../../ingestion/banking/credentials.js';

const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const name = Type.String({ minLength: 1, maxLength: 80 });
const body = Type.Union([
  Type.Object(
    {
      name,
      provider: Type.Literal('enable_banking'),
      application_id: id,
      private_key: Type.String({ minLength: 1, maxLength: 16000, writeOnly: true }),
    },
    closed,
  ),
  Type.Object(
    {
      name,
      provider: Type.Literal('simplefin'),
      setup_token: Type.String({ minLength: 1, maxLength: 8192, writeOnly: true }),
    },
    closed,
  ),
]);
const metadata = Type.Object(
  {
    id,
    name,
    provider: Type.Union([Type.Literal('enable_banking'), Type.Literal('simplefin')]),
    ownership: Type.Literal('byo'),
    application_id: Type.Union([id, Type.Null()]),
    created_at: Type.String({ format: 'date-time' }),
    revoked_at: Type.Optional(Type.Union([Type.String({ format: 'date-time' }), Type.Null()])),
  },
  closed,
);
export function bankCredentialRoutes(
  server: FastifyInstance,
  service: BankCredentialsService | undefined,
  ownerOf: (request: FastifyRequest, reply: FastifyReply) => AuthenticatedSession | undefined,
  actorOf: (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => { userId: string } | undefined = ownerOf,
) {
  const root = '/spaces/:space_id/bank-provider-credentials';
  const description =
    'Owner browser session only; PATs cannot manage bank secrets. Configuration belongs exclusively to this user in this space, with no implicit sharing. Responses never include secret material. Registration does not contact the provider, claim a SimpleFIN token or authorize a bank.';
  const guard = async (reply: FastifyReply, action: () => Promise<unknown>) => {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof BankConfigurationFailure)) throw error;
      const status =
        error.code === 'not_found'
          ? 404
          : error.code === 'validation_failed'
            ? 422
            : error.code === 'authentication_required'
              ? 401
              : 409;
      if (error.code === 'idempotency_in_progress') reply.header('retry-after', '1');
      return sendProblem(reply, status, error.code);
    }
  };
  server.get<{ Params: { space_id: string }; Querystring: { cursor?: string } }>(
    root,
    {
      schema: {
        operationId: 'listBankProviderCredentials',
        summary: 'List own redacted bank provider configurations.',
        description,
        tags: ['bank connections'],
        security: [{ sessionCookie: [] }],
        params: SpaceIdParamsSchema,
        querystring: Type.Object({ cursor: Type.Optional(id) }, closed),
        response: {
          200: Type.Object(
            {
              items: Type.Array(metadata, { maxItems: 50 }),
              next_cursor: Type.Union([id, Type.Null()]),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) => {
      const owner = actorOf(request, reply);
      if (!owner) return reply;
      if (!service) return sendProblem(reply, 503, 'internal_error');
      return guard(reply, () =>
        service.list(
          { actorId: owner.userId, financialSpaceId: request.params.space_id },
          request.query.cursor,
        ),
      );
    },
  );
  server.delete<{ Params: { space_id: string; credential_id: string } }>(
    `${root}/:credential_id`,
    {
      schema: {
        operationId: 'revokeBankProviderCredential',
        summary: 'Disable a local bank credential and erase its saved secret.',
        description:
          description +
          ' Requires an active authenticated session. Idempotent by resource: repeat deletion returns 204 without another event. Audit and outbox commit with secret erasure. Linked records are retained. Does not contact the provider or revoke consent there; provider requests already in flight may finish.',
        tags: ['bank connections'],
        security: [{ sessionCookie: [] }],
        params: Type.Object({ space_id: id, credential_id: id }, closed),
        response: { 204: Type.Null(), ...problemResponses(400, 401, 403, 404) },
      },
    },
    async (request, reply) => {
      const owner = ownerOf(request, reply);
      if (!owner) return reply;
      if (!service) return sendProblem(reply, 503, 'internal_error');
      return guard(reply, async () => {
        await service.revoke(
          {
            actorId: owner.userId,
            financialSpaceId: request.params.space_id,
            sessionId: owner.sessionId,
          },
          request.params.credential_id,
        );
        return reply.status(204).send();
      });
    },
  );
  server.post<{
    Params: { space_id: string };
    Body: Static<typeof body>;
    Headers: { 'idempotency-key': string };
  }>(
    root,
    {
      schema: {
        operationId: 'createBankProviderCredential',
        summary: 'Store a user-owned encrypted bank provider configuration.',
        description:
          description +
          ' Requires an active authenticated session and Idempotency-Key. Exact replay returns the original configuration; changed input with the same key conflicts. Domain, result, audit and outbox commit together.',
        tags: ['bank connections'],
        security: [{ sessionCookie: [] }],
        params: SpaceIdParamsSchema,
        body,
        headers: IdempotencyHeadersSchema,
        response: { 201: metadata, ...problemResponses(400, 401, 403, 404, 409, 422) },
      },
    },
    async (request, reply) => {
      const owner = ownerOf(request, reply);
      if (!owner) return reply;
      if (!service) return sendProblem(reply, 503, 'internal_error');
      return guard(reply, async () => {
        const result = await service.create(
          {
            actorId: owner.userId,
            financialSpaceId: request.params.space_id,
            sessionId: owner.sessionId,
            idempotencyKey: request.headers['idempotency-key'],
          },
          request.body,
        );
        reply.status(201);
        return result;
      });
    },
  );
}
