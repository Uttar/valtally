import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ImportId, ImportParamsSchema } from '../ingestion/contracts.js';
import { IMPORT_PROMOTION_BUDGET } from '../ingestion/promotion-budget.js';
import { IMPORT_RECEIPT_PATTERN, PromotionFailure } from '../ingestion/promotion.js';
import type { ImportStagingService } from '../ingestion/staging.js';
import { sendAuthorizationFailure, type createSpaceAuthorizer } from './principal.js';
import { sendProblem } from './problem.js';
import {
  IdempotencyHeadersSchema,
  PreconditionHeadersSchema,
  problemResponses,
} from './schemas.js';

export const IMPORT_PROMOTION_SCOPES = [
  'imports:read',
  'imports:commit',
  'transactions:read',
  'transactions:write',
  'accounts:read',
  'accounts:write',
  'configuration:read',
  'configuration:write',
] as const;
const closed = { additionalProperties: false } as const;
const receipt = Type.String({ pattern: IMPORT_RECEIPT_PATTERN, maxLength: 1100 });
const deadlines = new WeakMap<FastifyRequest, number>();
const timers = new WeakMap<FastifyRequest, () => void>();
const result = Type.Object(
  { result_id: ImportId, entry_count: Type.Integer(), replayed: Type.Boolean() },
  closed,
);
const consequence = Type.Object(
  {
    index: Type.Integer(),
    merchant: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
    comment: Type.Union([Type.Null(), Type.String({ maxLength: 49152 })]),
    kind: Type.Union([
      Type.Literal('opening'),
      Type.Literal('expense'),
      Type.Literal('income'),
      Type.Literal('transfer'),
    ]),
    effective_date: Type.String(),
    postings: Type.Array(
      Type.Object(
        {
          account: Type.String(),
          system: Type.Boolean(),
          asset_id: Type.String(),
          quantity_atoms: Type.String(),
          quantity: Type.String(),
          asset_code: Type.String(),
          account_name: Type.Union([Type.Null(), Type.String()]),
        },
        closed,
      ),
      { maxItems: 4 },
    ),
    execution: Type.Object(
      {
        execution_source_asset_id: Type.Optional(Type.String()),
        execution_source_quantity: Type.Optional(Type.String()),
        execution_destination_asset_id: Type.Optional(Type.String()),
        execution_destination_quantity: Type.Optional(Type.String()),
        execution_rate_numerator: Type.Optional(Type.String()),
        execution_rate_denominator: Type.Optional(Type.String()),
      },
      closed,
    ),
  },
  closed,
);
const preview = Type.Object(
  {
    plan_version: Type.String(),
    plan_digest: Type.String(),
    resource_digest: Type.String(),
    candidate_count: Type.Integer(),
    entry_count: Type.Integer(),
    warning_count: Type.Integer(),
    replay: Type.Boolean(),
    offset: Type.Integer(),
    next_offset: Type.Union([Type.Null(), Type.Integer()]),
    consequences: Type.Array(consequence, { maxItems: 100 }),
    receipt,
    receipt_expires_at: Type.String(),
  },
  closed,
);

/** Install before auth/body parsing so those costs consume the same public envelope. */
export function installPromotionDeadline(server: FastifyInstance): void {
  server.addHook('onRequest', (request, _reply, done) => {
    if (
      !request.routeOptions.url?.endsWith('/promotion/preview') &&
      !request.routeOptions.url?.endsWith('/promotion/commit')
    )
      return done();
    const supplied = request.headers['x-valtally-promotion-deadline'];
    const cap = Date.now() + IMPORT_PROMOTION_BUDGET.totalMs;
    const deadline =
      typeof supplied === 'string' && /^[0-9]{13}$/.test(supplied)
        ? Math.min(cap, Number(supplied))
        : cap;
    deadlines.set(request, deadline);
    const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
    const abort = () => {
      request.socket.destroy();
    };
    signal.addEventListener('abort', abort, { once: true });
    const cleanup = () => {
      signal.removeEventListener('abort', abort);
      request.socket.removeListener('close', cleanup);
    };
    request.socket.once('close', cleanup);
    timers.set(request, cleanup);
    done();
  });
  server.addHook('onResponse', (request, _reply, done) => {
    timers.get(request)?.();
    done();
  });
  server.addHook('onError', (request, _reply, _error, done) => {
    timers.get(request)?.();
    done();
  });
}

export function registerImportPromotionRoutes(
  server: FastifyInstance,
  options: {
    readonly admit: import('../plugins/sdk.js').TransactionAdmission;
    readonly imports: ImportStagingService;
    readonly authorize: ReturnType<typeof createSpaceAuthorizer>;
  },
): void {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  for (const kind of ['preview', 'commit'] as const) {
    routes.post(
      `/spaces/:space_id/imports/:draft_id/promotion/${kind}`,
      {
        config: { bearerScopes: [...IMPORT_PROMOTION_SCOPES] },
        schema: {
          operationId: kind === 'preview' ? 'previewImportPromotion' : 'commitImportPromotion',
          summary:
            kind === 'preview'
              ? 'Validate the complete ready plan without financial effects.'
              : 'Atomically promote a confirmed unchanged import plan.',
          description:
            'Requires imports:read+commit, transactions:read+write, accounts:read+write and configuration:read+write, including replay. Preview consequences are paged by offset; each page revalidates the whole plan. Commit requires unchanged strong If-Match, idempotency key and signed receipt. Exact authorized replay survives successful staging purge and receipt expiry. Promotion alone consumes one capped 30000 ms envelope, including at most 25000 ms in the transaction and 5000 ms response headroom. A lost or timed-out response is indeterminate; retry the unchanged command to discover its durable result.',
          tags: ['imports'],
          security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
          params: ImportParamsSchema,
          headers: Type.Object({
            ...IdempotencyHeadersSchema.properties,
            ...PreconditionHeadersSchema.properties,
            'x-valtally-promotion-deadline': Type.Optional(Type.String({ pattern: '^[0-9]{13}$' })),
          }),
          body: Type.Object(
            {
              offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
              receipt: Type.Optional(receipt),
            },
            closed,
          ),
          response: {
            200: Type.Union([preview, result]),
            ...problemResponses(400, 401, 403, 404, 409, 412, 422, 428, 500),
          },
        },
      },
      async (request, reply) => {
        const planVersion = request.headers['if-match'];
        if (planVersion === undefined) return sendProblem(reply, 428, 'precondition_required');
        const suppliedReceipt = request.body.receipt;
        if (
          (kind === 'commit' &&
            (suppliedReceipt === undefined || request.body.offset !== undefined)) ||
          (kind === 'preview' && suppliedReceipt !== undefined)
        )
          return sendProblem(reply, 400, 'malformed_request');
        const operation = {
          draftId: request.params.draft_id,
          planVersion,
          key: request.headers['idempotency-key'],
          ...(kind === 'preview'
            ? { kind, offset: request.body.offset ?? 0 }
            : { kind, receipt: suppliedReceipt! }),
        };
        const deadline = deadlines.get(request);
        if (
          deadline === undefined ||
          deadline - Date.now() <= IMPORT_PROMOTION_BUDGET.responseHeadroomMs
        )
          return sendProblem(reply, 500, 'internal_error');
        const spaceId = request.params.space_id;
        try {
          const authorized = await options.authorize(
            {
              request,
              financialSpaceId: spaceId,
              requiredScopes: [],
              promotionDeadline: deadline,
            },
            async (trx, principal) => {
              const cleanup = await options.imports.runInContext(
                trx,
                principal.ownerUserId,
                spaceId,
                { kind: 'purge' },
              );
              if (!cleanup.ok) throw new PromotionFailure(cleanup.status, cleanup.code);
              if (!IMPORT_PROMOTION_SCOPES.every((scope) => principal.allows(scope)))
                return { denied: true as const };
              const blocked = await options.admit(trx, principal.ownerUserId);
              if (blocked) return { blocked };
              return {
                data: await options.imports.promoteInContext(
                  trx,
                  principal.ownerUserId,
                  spaceId,
                  operation,
                  principal.authentication,
                ),
              };
            },
          );
          if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
          if ('denied' in authorized.value) return sendProblem(reply, 403, 'insufficient_scope');
          if ('blocked' in authorized.value)
            return sendProblem(
              reply,
              authorized.value.blocked.status,
              authorized.value.blocked.code,
            );
          if ('failure' in authorized.value.data)
            return sendProblem(
              reply,
              authorized.value.data.failure.status,
              authorized.value.data.failure.code,
            );
          return reply.send(authorized.value.data);
        } catch (error) {
          if (error instanceof PromotionFailure)
            return sendProblem(reply, error.status, error.code);
          throw error;
        }
      },
    );
  }
}
