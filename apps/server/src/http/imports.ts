import { ConfigurationFailure } from '../commands/configuration.js';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  IMPORT_SCHEMAS,
  ImportId,
  ImportSessionSchema,
  ImportBulkReviseSchema,
  type ImportDecision,
  ImportAppendSchema,
  ImportCandidatePageSchema,
  ImportCreateSchema,
  ImportDecisionSchema,
  ImportDraftSchema,
  ImportMetadataSchema,
  ImportPageQuerySchema,
  ImportParamsSchema,
  ImportProposalPageSchema,
  ImportReviseSchema,
} from '../ingestion/contracts.js';
import type { ImportStagingService, StageOperation, StageOutcome } from '../ingestion/staging.js';
import { registerImportPromotionRoutes } from './import-promotion.js';
import { sendAuthorizationFailure, type createSpaceAuthorizer } from './principal.js';
import { sendProblem } from './problem.js';
import {
  IdempotencyHeadersSchema,
  PreconditionHeadersSchema,
  SpaceIdParamsSchema,
  problemResponses,
  taggedResponse,
} from './schemas.js';

/** Mutation responses are metadata only; source-derived content is read separately. */
export function registerImportRoutes(
  server: FastifyInstance,
  options: {
    readonly admit: import('../plugins/sdk.js').TransactionAdmission;
    readonly imports: ImportStagingService;
    readonly authorize: ReturnType<typeof createSpaceAuthorizer>;
  },
): void {
  for (const schema of IMPORT_SCHEMAS) server.addSchema(schema);
  registerImportPromotionRoutes(server, options);
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  const mutationHeaders = Type.Object({
    ...IdempotencyHeadersSchema.properties,
    ...PreconditionHeadersSchema.properties,
  });
  const security = [{ sessionCookie: [] }, { personalAccessToken: [] }];
  const errors = problemResponses(400, 401, 403, 404, 409, 412, 422, 428, 500);
  async function run(
    request: FastifyRequest,
    reply: FastifyReply,
    spaceId: string,
    scope: 'imports:read' | 'imports:stage',
    operation: StageOperation,
  ) {
    const authorized = await options.authorize(
      { request, financialSpaceId: spaceId, requiredScopes: [] },
      async (trx, principal) => {
        if (scope === 'imports:stage') {
          const cleanup = await options.imports.runInContext(trx, principal.ownerUserId, spaceId, {
            kind: 'purge',
          });
          if (!cleanup.ok) return cleanup;
        }
        if (!principal.allows(scope))
          return { ok: false as const, status: 403, code: 'insufficient_scope' as const };
        const denied = await options.admit(trx, principal.ownerUserId);
        if (denied) return { ok: false as const, ...denied };
        const result = await options.imports.runInContext(
          trx,
          principal.ownerUserId,
          spaceId,
          operation.kind === 'create'
            ? {
                ...operation,
                createdVia:
                  principal.authentication.mechanism === 'oauth_connection'
                    ? 'mcp'
                    : principal.authentication.mechanism === 'owner_session'
                      ? 'web'
                      : 'api',
              }
            : operation.kind === 'session_create'
              ? { ...operation, checkCategoryTargets: principal.allows('configuration:read') }
              : operation,
        );
        if (!result.ok && result.categoryIssue && !principal.allows('configuration:read')) {
          const { categoryIssue: _private, ...redacted } = result;
          return redacted;
        }
        // Stage-only authority must never expose retained rows or asset scales.
        if (
          !result.ok &&
          result.precision &&
          (!principal.allows('imports:read') || !principal.allows('configuration:read'))
        ) {
          const { precision: _private, ...redacted } = result;
          return redacted;
        }
        return result;
      },
    );
    if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
    const outcome: StageOutcome = authorized.value;
    if (!outcome.ok)
      return sendProblem(
        reply,
        outcome.status,
        outcome.code,
        outcome.pointer === undefined ? undefined : [{ pointer: outcome.pointer, code: 'invalid' }],
        'Session',
        {
          ...(outcome.precision ? { import_precision: outcome.precision } : {}),
          ...(outcome.categoryIssue ? { import_category: outcome.categoryIssue } : {}),
        },
      );
    if (outcome.etag !== undefined) reply.header('etag', outcome.etag);
    return reply.code(operation.kind === 'create' ? 201 : 200).send(outcome.data);
  }
  routes.post(
    '/spaces/:space_id/import-sessions',
    {
      config: { bearerScopes: ['imports:stage'] },
      schema: {
        operationId: 'createImportSession',
        summary: 'Pin an immutable import plan shared by range drafts.',
        description:
          'Requires imports:stage. Seven-day zero-effect session with original full-file manifests, explicit existing-ID mappings and accepted warnings. With configuration:read a new plan checks category IDs and directions before upload. For import_category errors at /bindings/{index}/id, refetch listCategories and copy the approved ID exactly. Finalize rechecks mappings against current resources. Use the same idempotency key on retry.',
        tags: ['imports'],
        security,
        params: SpaceIdParamsSchema,
        headers: IdempotencyHeadersSchema,
        body: ImportSessionSchema,
        response: {
          200: Type.Object({ session_id: ImportId, expires_at: Type.String() }),
          ...errors,
        },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, 'imports:stage', {
        kind: 'session_create',
        plan: request.body,
        key: request.headers['idempotency-key'],
      }),
  );
  routes.get(
    '/spaces/:space_id/import-sessions/:session_id',
    {
      config: { bearerScopes: ['imports:read'] },
      schema: {
        operationId: 'getImportSession',
        summary: 'Read import session identity and expiry.',
        description:
          'Requires imports:read in the selected financial space. Returns the staged session identifier and expiry without disclosing uploaded source content or granting promotion authority.',
        tags: ['imports'],
        security,
        params: Type.Object({ space_id: ImportId, session_id: ImportId }),
        response: {
          200: Type.Object({ session_id: ImportId, expires_at: Type.String() }),
          ...errors,
        },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, 'imports:read', {
        kind: 'session_read',
        id: request.params.session_id,
      }),
  );
  routes.post(
    '/spaces/:space_id/imports/:draft_id/decisions/batch',
    {
      config: { bearerScopes: ['imports:stage'] },
      schema: {
        operationId: 'reviseImportDecisions',
        summary: 'Atomically resolve up to 200 proposals with one plan version.',
        description:
          'Requires imports:stage, an idempotency key and the current draft entity tag. Applies the complete bounded decision batch atomically and returns the updated plan version; this endpoint does not post financial operations.',
        tags: ['imports'],
        security,
        params: ImportParamsSchema,
        headers: mutationHeaders,
        body: ImportBulkReviseSchema,
        response: { 200: taggedResponse(ImportMetadataSchema), ...errors },
      },
    },
    async (request, reply) => {
      if (
        request.body.decisions.some(
          (item) => item.decision !== null && !Value.Check(ImportDecisionSchema, item.decision),
        )
      )
        return sendProblem(reply, 422, 'validation_failed');
      return run(request, reply, request.params.space_id, 'imports:stage', {
        kind: 'bulk_revise',
        id: request.params.draft_id,
        decisions: request.body.decisions as {
          proposal_id: string;
          decision: ImportDecision | null;
        }[],
        key: request.headers['idempotency-key'],
        etag: request.headers['if-match'],
      });
    },
  );
  routes.post(
    '/spaces/:space_id/import-results/verify',
    {
      config: { bearerScopes: ['imports:read', 'transactions:read', 'accounts:read'] },
      schema: {
        operationId: 'verifyImportResults',
        summary: 'Verify exact committed import results without exporting history.',
        description:
          'Requires imports:read, transactions:read and accounts:read. Accepts up to 200 results totaling at most 100000 entries. Compares a version-1 SHA-256 operation multiset digest, source uniqueness, counts and unchanged current revisions at one ledger version. A corrected or deleted import fails verification. Does not infer duplicates from equal dates or amounts.',
        tags: ['imports'],
        security,
        params: SpaceIdParamsSchema,
        body: Type.Object(
          {
            ledger_version: Type.String({ pattern: '^[0-9]+$' }),
            results: Type.Array(
              Type.Object(
                {
                  result_id: ImportId,
                  operations_digest: Type.String({ pattern: '^[0-9a-f]{64}$' }),
                },
                { additionalProperties: false },
              ),
              { minItems: 1, maxItems: 200 },
            ),
          },
          { additionalProperties: false },
        ),
        response: {
          200: Type.Object({
            ledger_version: Type.String(),
            verified: Type.Boolean(),
            results: Type.Array(
              Type.Object({
                result_id: ImportId,
                entry_count: Type.Integer(),
                current_count: Type.Integer(),
                unchanged_count: Type.Integer(),
                unique_sources: Type.Boolean(),
                operations_digest: Type.String(),
                verified: Type.Boolean(),
              }),
              { maxItems: 200 },
            ),
          }),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      if (
        new Set(request.body.results.map((item) => item.result_id)).size !==
        request.body.results.length
      )
        return sendProblem(reply, 422, 'validation_failed');
      try {
        const outcome = await options.authorize(
          {
            request,
            financialSpaceId: request.params.space_id,
            requiredScopes: ['imports:read', 'transactions:read', 'accounts:read'],
          },
          async (trx, principal) => {
            const denied = await options.admit(trx, principal.ownerUserId);
            if (denied) return { denied };
            return {
              data: await options.imports.verifyInContext(
                trx,
                request.params.space_id,
                request.body.results,
                request.body.ledger_version,
              ),
            };
          },
        );
        if (!outcome.ok) return sendAuthorizationFailure(reply, request, outcome.failure);
        if (outcome.value.denied)
          return sendProblem(reply, outcome.value.denied.status, outcome.value.denied.code);
        return outcome.value.data;
      } catch (error) {
        if (error instanceof ConfigurationFailure)
          return sendProblem(
            reply,
            error.code === 'not_found' ? 404 : error.code === 'precondition_failed' ? 412 : 422,
            error.code,
          );
        throw error;
      }
    },
  );
  routes.get(
    '/spaces/:space_id/imports',
    {
      config: { bearerScopes: ['imports:read'] },
      schema: {
        operationId: 'listImportDrafts',
        summary: 'List bounded import draft metadata.',
        description:
          'Requires imports:read. Returns up to twenty active unexpired drafts, newest first, without deleting stored data. Cancelled drafts are omitted; cancellation replay remains available by ID.',
        tags: ['imports'],
        security,
        params: SpaceIdParamsSchema,
        response: {
          200: Type.Object({
            drafts: Type.Array(Type.Ref(ImportMetadataSchema), { maxItems: 20 }),
          }),
          ...errors,
        },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, 'imports:read', { kind: 'list' }),
  );
  routes.post(
    '/spaces/:space_id/imports',
    {
      config: { bearerScopes: ['imports:stage'] },
      schema: {
        operationId: 'createImportDraft',
        summary: 'Create a seven-day zero-effect EasyFinance draft.',
        description:
          'Stage authority returns only IDs, strong ETags and counts. Full draft and source content require imports:read. The next authenticated same-space staging mutation or promotion first purges expired drafts; cleanup failure blocks that mutation. Reads hide expired data without cleanup.',
        tags: ['imports'],
        security,
        params: SpaceIdParamsSchema,
        headers: IdempotencyHeadersSchema,
        body: ImportCreateSchema,
        response: { 201: taggedResponse(ImportMetadataSchema), ...errors },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, 'imports:stage', {
        kind: 'create',
        files: request.body.files,
        sessionId: request.body.session_id,
        key: request.headers['idempotency-key'],
      }),
  );
  routes.get(
    '/spaces/:space_id/imports/:draft_id',
    {
      config: { bearerScopes: ['imports:read'] },
      schema: {
        operationId: 'getImportDraft',
        summary: 'Read a draft manifest and its strong plan version.',
        description:
          'Requires imports:read. Expired drafts and drafts with expired parent sessions are inaccessible. Reads do not purge stored data.',
        tags: ['imports'],
        security,
        params: ImportParamsSchema,
        response: { 200: taggedResponse(ImportDraftSchema), ...errors },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, 'imports:read', {
        kind: 'read',
        id: request.params.draft_id,
      }),
  );
  routes.get(
    '/spaces/:space_id/imports/:draft_id/candidates',
    {
      config: { bearerScopes: ['imports:read'] },
      schema: {
        operationId: 'listImportCandidates',
        summary: 'Read a contiguous bounded candidate page.',
        description:
          'At most 200 records and 65536 response bytes. ETag changes require discarding earlier page assumptions. Source facts remain immutable; only explicit mapping decisions are revised.',
        tags: ['imports'],
        security,
        params: ImportParamsSchema,
        querystring: ImportPageQuerySchema,
        response: { 200: ImportCandidatePageSchema, ...errors },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, 'imports:read', {
        kind: 'candidates',
        id: request.params.draft_id,
        offset: Number(request.query.offset ?? '0'),
      }),
  );
  routes.get(
    '/spaces/:space_id/imports/:draft_id/proposals',
    {
      config: { bearerScopes: ['imports:read'] },
      schema: {
        operationId: 'listImportProposals',
        summary: 'Read proposed mappings and explicit owner decisions.',
        description:
          'Proposals carry no implicit approval. For an unresolved category with session_binding_issue, verify the existing ID and direction before revising this draft. Current structure is read through the existing accounts and configuration scope boundaries.',
        tags: ['imports'],
        security,
        params: ImportParamsSchema,
        querystring: ImportPageQuerySchema,
        response: { 200: ImportProposalPageSchema, ...errors },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, 'imports:read', {
        kind: 'proposals',
        id: request.params.draft_id,
        offset: Number(request.query.offset ?? '0'),
      }),
  );
  routes.post(
    '/spaces/:space_id/imports/:draft_id/candidates',
    {
      config: { bearerScopes: ['imports:stage'] },
      schema: {
        operationId: 'appendImportCandidates',
        summary: 'Append one contiguous idempotent candidate page.',
        description:
          'Revalidates helper content and manifest identities. Candidate JSON is limited to 49152 bytes; retained draft data to 64 MiB. No Asset, Ledger, financial result, audit or outbox effect is produced.',
        tags: ['imports'],
        security,
        params: ImportParamsSchema,
        headers: mutationHeaders,
        body: ImportAppendSchema,
        response: { 200: taggedResponse(ImportMetadataSchema), ...errors },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, 'imports:stage', {
        kind: 'append',
        id: request.params.draft_id,
        offset: request.body.offset,
        candidates: request.body.candidates,
        key: request.headers['idempotency-key'],
        etag: request.headers['if-match'],
      }),
  );
  routes.post(
    '/spaces/:space_id/imports/:draft_id/decisions',
    {
      config: { bearerScopes: ['imports:stage'] },
      schema: {
        operationId: 'reviseImportDecision',
        summary: 'Revise one explicit mapping and invalidate previous plan assumptions.',
        description:
          'Requires imports:stage and a strong If-Match. Returns metadata only; a changed plan invalidates every earlier preview assumption.',
        tags: ['imports'],
        security,
        params: ImportParamsSchema,
        headers: mutationHeaders,
        body: ImportReviseSchema,
        response: { 200: taggedResponse(ImportMetadataSchema), ...errors },
      },
    },
    async (request, reply) => {
      const decision = request.body.decision;
      if (decision !== null && !Value.Check(ImportDecisionSchema, decision))
        return sendProblem(reply, 422, 'validation_failed');
      return run(request, reply, request.params.space_id, 'imports:stage', {
        kind: 'revise',
        id: request.params.draft_id,
        proposalId: request.body.proposal_id,
        decision,
        key: request.headers['idempotency-key'],
        etag: request.headers['if-match'],
      });
    },
  );
  for (const action of ['finalize', 'cancel', 'fail'] as const) {
    const operations = {
      finalize: 'finalizeImportDraft',
      cancel: 'cancelImportDraft',
      fail: 'failImportDraft',
    } as const;
    const summaries = {
      finalize: 'Finalize source continuity and propose unresolved mappings.',
      cancel: 'Physically purge source-derived draft content atomically.',
      fail: 'Mark a zero-effect draft as failed until cancellation or expiry.',
    } as const;
    routes.post(
      `/spaces/:space_id/imports/:draft_id/${action}`,
      {
        config: { bearerScopes: ['imports:stage'] },
        schema: {
          operationId: operations[action],
          summary: summaries[action],
          description:
            'Requires imports:stage and a strong If-Match. Draft-local replay returns only metadata and produces no current financial effects.' +
            (action === 'finalize'
              ? ' A missing or wrong-direction session category leaves the draft resolving. Read listImportProposals and correct the affected proposal in this draft.'
              : ''),
          tags: ['imports'],
          security,
          params: ImportParamsSchema,
          headers: mutationHeaders,
          body: Type.Object({}, { additionalProperties: false }),
          response: { 200: taggedResponse(ImportMetadataSchema), ...errors },
        },
      },
      (request, reply) =>
        run(request, reply, request.params.space_id, 'imports:stage', {
          kind: action,
          id: request.params.draft_id,
          key: request.headers['idempotency-key'],
          etag: request.headers['if-match'],
        }),
    );
  }
}
