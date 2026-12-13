import { bankWorkflowRoutes } from './workflow.js';
import type { BankWorkflowService } from '../../ingestion/banking/workflow.js';
import { Type, type Static } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthenticatedSession } from '../../access/sessions.js';
import { IdempotencyLockTimeout } from '../../commands/results.js';
import { sqlstateOf } from '../../database.js';
import { sendProblem } from '../../http/problem.js';
import {
  IdempotencyHeadersSchema,
  problemResponses,
  SpaceIdParamsSchema,
} from '../../http/schemas.js';
import type { BankConnectionsService } from '../../ingestion/banking/connections.js';
import { BankConfigurationFailure } from '../../ingestion/banking/credentials.js';
import { BankProviderFailure } from '../../ingestion/banking/enable-banking.js';
import type { BankHistoryService } from '../../ingestion/banking/history.js';
import { BankSecretUnavailable } from '../../ingestion/banking/secrets.js';
import { ImportLedgerError } from '../../ledger/import-batch.js';
import { bankHistoryRoutes } from './history.js';
const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const timestamp = Type.String({ format: 'date-time' });
const nullableTime = Type.Union([timestamp, Type.Null()]);
const country = Type.String({ pattern: '^[A-Z]{2}$' });
const connectionId = Type.Object({ connection_id: id }, closed);
const params = Type.Object({ space_id: id, connection_id: id }, closed);
const name = Type.String({ minLength: 1, maxLength: 200 });
const startBody = Type.Object({ credential_id: id, country, bank: name }, closed);
const completeBody = Type.Object(
  {
    state: Type.String({ minLength: 1, maxLength: 200, writeOnly: true }),
    code: Type.String({ minLength: 1, maxLength: 8192, writeOnly: true }),
  },
  closed,
);
const balance = Type.Object(
  {
    quantity: Type.String({ maxLength: 110 }),
    currency: Type.String(),
    type: Type.String(),
    observed_at: timestamp,
    source_time: nullableTime,
    reference_date: Type.Union([Type.String({ format: 'date' }), Type.Null()]),
  },
  closed,
);
export function bankConnectionRoutes(
  server: FastifyInstance,
  service: BankConnectionsService | undefined,
  ownerOf: (request: FastifyRequest, reply: FastifyReply) => { userId: string } | undefined,
  history?: BankHistoryService,
  workflow?: BankWorkflowService,
  sessionOf: (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => AuthenticatedSession | undefined = () => undefined,
) {
  const common = {
    tags: ['bank connections'],
    security: [{ sessionCookie: [] }],
    description:
      'Owner browser session only. Configuration, authorization and bank data belong to this owner in this space. No Ledger mutation or payment initiation.',
  };
  async function run(
    request: FastifyRequest<{ Params: { space_id: string } }>,
    reply: FastifyReply,
    action: (
      owner: { actorId: string; financialSpaceId: string },
      service: BankConnectionsService,
    ) => Promise<unknown>,
  ) {
    const owner = ownerOf(request, reply);
    if (!owner) return reply;
    if (!service) return sendProblem(reply, 503, 'internal_error');
    try {
      return await action(
        {
          actorId: owner.userId,
          financialSpaceId: request.params.space_id,
        },
        service,
      );
    } catch (error) {
      if (error instanceof ImportLedgerError)
        return sendProblem(reply, error.code === 'validation_failed' ? 422 : 409, error.code);
      if (error instanceof BankConfigurationFailure) {
        const status =
          error.code === 'not_found'
            ? 404
            : error.code === 'authentication_required'
              ? 401
              : error.code === 'validation_failed'
                ? 422
                : 409;
        if (status === 409) reply.header('retry-after', '1');
        return sendProblem(reply, status, error.code);
      }
      if (error instanceof BankProviderFailure) {
        // No request body, provider prose, URL, identity or exception object enters logs.
        request.log.warn(
          {
            event: 'bank_provider_failure',
            provider: 'enable_banking',
            code: error.code,
            operation: error.diagnostic?.operation ?? 'local_validation',
            provider_http_status: error.diagnostic?.httpStatus ?? null,
            reason: error.diagnostic?.reason ?? 'local_validation',
            provider_error: error.diagnostic?.providerError ?? null,
            callback_sha256: error.diagnostic?.redirectCheck?.sha256 ?? null,
            callback_registered: error.diagnostic?.redirectCheck?.registered ?? null,
            application_matches: error.diagnostic?.redirectCheck?.applicationMatches ?? null,
          },
          'bank provider request failed',
        );
        const status =
          error.code === 'bank_provider_unavailable'
            ? 503
            : error.code === 'bank_authorization_invalid'
              ? 409
              : 422;
        if (status === 503) reply.header('retry-after', '30');
        return sendProblem(reply, status, error.code);
      }
      if (error instanceof BankSecretUnavailable)
        return sendProblem(reply, 422, 'bank_provider_rejected');
      if (error instanceof IdempotencyLockTimeout || sqlstateOf(error) === '55P03') {
        reply.header('retry-after', '1');
        return sendProblem(reply, 409, 'idempotency_in_progress');
      }
      throw error;
    }
  }
  bankWorkflowRoutes(server, (request, reply, action) =>
    run(request, reply, async (owner) => {
      if (!workflow) return sendProblem(reply, 503, 'internal_error');
      return action(owner, workflow);
    }),
  );
  bankHistoryRoutes(server, (request, reply, action) =>
    run(request, reply, async (owner) => {
      if (!history) return sendProblem(reply, 503, 'internal_error');
      return action(owner, history);
    }),
  );
  server.get<{
    Params: { space_id: string };
    Querystring: { credential_id: string; country: string };
  }>(
    '/spaces/:space_id/bank-institutions',
    {
      schema: {
        ...common,
        operationId: 'listBankInstitutions',
        summary: 'Read available personal banks directly from Enable Banking.',
        params: SpaceIdParamsSchema,
        querystring: Type.Object({ credential_id: id, country }, closed),
        response: {
          200: Type.Object(
            {
              banks: Type.Array(
                Type.Object(
                  { name, country, maximumConsentSeconds: Type.Integer({ minimum: 60 }) },
                  closed,
                ),
                { maxItems: 3000 },
              ),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404, 422, 503),
        },
      },
    },
    (request, reply) =>
      run(request, reply, async (owner, bank) => ({
        banks: await bank.banks(owner, request.query.credential_id, request.query.country),
      })),
  );
  server.post<{
    Params: { space_id: string };
    Body: Static<typeof startBody>;
    Headers: { 'idempotency-key': string };
  }>(
    '/spaces/:space_id/bank-authorizations',
    {
      schema: {
        ...common,
        operationId: 'startBankAuthorization',
        summary: 'Start browser-bound Enable Banking authorization.',
        params: SpaceIdParamsSchema,
        headers: IdempotencyHeadersSchema,
        body: startBody,
        response: {
          200: Type.Object(
            { url: Type.String({ format: 'uri' }), redirect_url: Type.String({ format: 'uri' }) },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404, 409, 422, 503),
        },
      },
    },
    (request, reply) =>
      run(request, reply, async (owner, bank) => {
        const session = sessionOf(request, reply);
        if (!session) return reply;
        return bank.start(
          { ...owner, sessionId: session.sessionId },
          {
            credentialId: request.body.credential_id,
            country: request.body.country,
            bank: request.body.bank,
            origin: request.headers.origin ?? '',
            key: request.headers['idempotency-key'],
          },
        );
      }),
  );
  server.post<{ Params: { space_id: string }; Body: Static<typeof completeBody> }>(
    '/spaces/:space_id/bank-authorizations/complete',
    {
      schema: {
        ...common,
        operationId: 'completeBankAuthorization',
        summary: 'Complete an unchanged owner/session-bound authorization callback once.',
        params: SpaceIdParamsSchema,
        body: completeBody,
        response: { 200: connectionId, ...problemResponses(400, 401, 403, 404, 409, 422, 503) },
      },
    },
    (request, reply) =>
      run(request, reply, async (owner, bank) => {
        const session = sessionOf(request, reply);
        if (!session) return reply;
        return bank.complete(
          { ...owner, sessionId: session.sessionId },
          { ...request.body, origin: request.headers.origin ?? '' },
        );
      }),
  );
  server.get<{ Params: { space_id: string }; Querystring: { cursor?: string } }>(
    '/spaces/:space_id/bank-connections',
    {
      schema: {
        ...common,
        operationId: 'listBankConnections',
        summary: 'List own persisted bank connections.',
        params: SpaceIdParamsSchema,
        querystring: Type.Object({ cursor: Type.Optional(id) }, closed),
        response: {
          200: Type.Object(
            {
              items: Type.Array(
                Type.Object(
                  {
                    id,
                    credential_id: id,
                    institution_name: name,
                    institution_country: country,
                    status: Type.String(),
                    valid_until: timestamp,
                    balances_observed_at: nullableTime,
                    created_at: timestamp,
                  },
                  closed,
                ),
                { maxItems: 50 },
              ),
              next_cursor: Type.Union([id, Type.Null()]),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    (request, reply) =>
      run(request, reply, (owner, bank) => bank.list(owner, request.query.cursor)),
  );
  server.get<{ Params: { space_id: string; connection_id: string } }>(
    '/spaces/:space_id/bank-connections/:connection_id/accounts',
    {
      schema: {
        ...common,
        operationId: 'listBankAccounts',
        summary:
          'Read discovered bank accounts and exact observed balances, separate from Ledger balances.',
        params,
        response: {
          200: Type.Object(
            {
              accounts: Type.Array(
                Type.Object(
                  {
                    id,
                    name: Type.String({ maxLength: 200 }),
                    available: Type.Boolean(),
                    currency: Type.String(),
                    account_id: Type.Union([id, Type.Null()]),
                    balances: Type.Array(balance, { maxItems: 50 }),
                  },
                  closed,
                ),
                { maxItems: 200 },
              ),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    (request, reply) =>
      run(request, reply, (owner, bank) => bank.accounts(owner, request.params.connection_id)),
  );
  server.post<{
    Params: { space_id: string; connection_id: string };
    Body: { account_id: string };
    Headers: { 'idempotency-key': string };
  }>(
    '/spaces/:space_id/bank-connections/:connection_id/balances',
    {
      schema: {
        ...common,
        operationId: 'refreshBankBalances',
        summary: 'Fetch one discovered account’s balances without creating Ledger postings.',
        params,
        body: Type.Object({ account_id: id }, closed),
        headers: IdempotencyHeadersSchema,
        response: { 200: connectionId, ...problemResponses(400, 401, 403, 404, 409, 422, 503) },
      },
    },
    (request, reply) =>
      run(request, reply, (owner, bank) =>
        bank.refresh(
          owner,
          request.params.connection_id,
          request.body.account_id,
          request.headers['idempotency-key'],
        ),
      ),
  );
}
