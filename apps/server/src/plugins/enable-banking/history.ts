import { Type, type Static } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { BankOwner } from '../../ingestion/banking/credentials.js';
import type { BankHistoryService } from '../../ingestion/banking/history.js';
import {
  IdempotencyHeadersSchema,
  SpaceIdParamsSchema,
  problemResponses,
} from '../../http/schemas.js';
const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const date = Type.String({ format: 'date' });
const nullableDate = Type.Union([date, Type.Null()]);
const state = Type.Union(['loading', 'ready', 'error', 'limited'].map((x) => Type.Literal(x)));
const summary = Type.Object(
  {
    id,
    state,
    page: Type.Integer(),
    row_count: Type.Integer(),
    pending_count: Type.Optional(Type.String()),
    date_from: nullableDate,
    earliest_date: nullableDate,
    latest_date: nullableDate,
  },
  closed,
);
const result = Type.Object({ id }, closed);
const create = Type.Object({ account_link_id: id, date_from: nullableDate }, closed);
const decision = Type.Union([
  Type.Object({ row_id: id, kind: Type.Literal('skip') }, closed),
  Type.Object(
    {
      row_id: id,
      kind: Type.Union([Type.Literal('expense'), Type.Literal('income')]),
      category_id: id,
      tag_ids: Type.Optional(Type.Array(id, { maxItems: 16, uniqueItems: true })),
      tags: Type.Optional(
        Type.Array(Type.String({ minLength: 1, maxLength: 80 }), {
          maxItems: 16,
          uniqueItems: true,
        }),
      ),
      comment: Type.Optional(Type.String({ maxLength: 12000 })),
    },
    closed,
  ),
  Type.Object(
    {
      row_id: id,
      kind: Type.Literal('transfer'),
      destination_id: id,
      destination_quantity: Type.String({ minLength: 1, maxLength: 110 }),
      tag_ids: Type.Optional(Type.Array(id, { maxItems: 16, uniqueItems: true })),
      tags: Type.Optional(
        Type.Array(Type.String({ minLength: 1, maxLength: 80 }), {
          maxItems: 16,
          uniqueItems: true,
        }),
      ),
      comment: Type.Optional(Type.String({ maxLength: 12000 })),
    },
    closed,
  ),
  Type.Object(
    { row_id: id, kind: Type.Literal('link'), journal_entry_id: id, revision_id: id },
    closed,
  ),
]);
const apply = Type.Object(
  {
    account_id: id,
    ledger_version: Type.String({ pattern: '^(0|[1-9][0-9]{0,18})$' }),
    reviewed: Type.Literal(true),
    opening: Type.Literal('unchanged'),
    decisions: Type.Array(decision, { minItems: 1, maxItems: 50 }),
  },
  closed,
);
const read = Type.Object(
  {
    ...summary.properties,
    account_id: Type.Union([id, Type.Null()]),
    ledger_version: Type.String(),
    has_opening: Type.Boolean(),
    rows: Type.Array(
      Type.Object(
        {
          id,
          amount: Type.String(),
          currency: Type.String(),
          direction: Type.Union([Type.Literal('expense'), Type.Literal('income')]),
          status: Type.Union(
            ['BOOK', 'PDNG', 'HOLD', 'CNCL', 'RJCT', 'SCHD', 'OTHR'].map((x) => Type.Literal(x)),
          ),
          date: nullableDate,
          merchant: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
          description: Type.String(),
          suggestion: Type.Union([
            Type.Null(),
            Type.Object(
              {
                category_id: id,
                source: Type.Union([Type.Literal('history'), Type.Literal('dictionary')]),
              },
              closed,
            ),
          ]),
          fallback_identity: Type.Boolean(),
          overlap: Type.Boolean(),
          matches: Type.Array(
            Type.Object(
              {
                journal_entry_id: id,
                revision_id: id,
                kind: Type.Union(['expense', 'income', 'transfer'].map((x) => Type.Literal(x))),
                comment: Type.Union([Type.String({ maxLength: 160 }), Type.Null()]),
              },
              closed,
            ),
            { maxItems: 10 },
          ),
          next_matches_offset: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
          linked: Type.Boolean(),
          journal_entry_id: Type.Union([id, Type.Null()]),
          revision_id: Type.Union([id, Type.Null()]),
          decision: Type.Union(
            ['unreviewed', 'imported', 'skipped', 'changed'].map((x) => Type.Literal(x)),
          ),
        },
        closed,
      ),
      { maxItems: 50 },
    ),
  },
  closed,
);
export function bankHistoryRoutes(
  server: FastifyInstance,
  run: (
    request: FastifyRequest<{ Params: { space_id: string } }>,
    reply: FastifyReply,
    action: (owner: BankOwner, service: BankHistoryService) => Promise<unknown>,
  ) => Promise<unknown>,
) {
  const common = {
    tags: ['bank history'],
    security: [{ sessionCookie: [] }],
    description:
      'Owner-only initial bank history staging and explicitly confirmed Ledger import. Destination accounts must use the bank’s fiat currency. Provider pages never write the Ledger. No payment initiation.',
  };
  const params = Type.Object({ space_id: id, history_id: id }, closed);
  const errors = problemResponses(400, 401, 403, 404, 409, 422, 503);
  server.get<{
    Params: { space_id: string };
    Querystring: { account_link_id: string; offset?: string };
  }>(
    '/spaces/:space_id/bank-history',
    {
      schema: {
        ...common,
        operationId: 'listBankHistory',
        summary: 'List this owner’s staged bank history imports.',
        params: SpaceIdParamsSchema,
        querystring: Type.Object(
          {
            account_link_id: id,
            offset: Type.Optional(Type.String({ pattern: '^(0|[1-9][0-9]{0,6})$' })),
          },
          closed,
        ),
        response: {
          200: Type.Object({ items: Type.Array(summary, { maxItems: 20 }) }, closed),
          ...errors,
        },
      },
    },
    (req, reply) =>
      run(req, reply, async (o, s) => ({
        items: await s.list(o, req.query.account_link_id, Number(req.query.offset ?? 0)),
      })),
  );
  server.post<{
    Params: { space_id: string };
    Headers: { 'idempotency-key': string };
    Body: Static<typeof create>;
  }>(
    '/spaces/:space_id/bank-history',
    {
      schema: {
        ...common,
        operationId: 'createBankHistory',
        summary: 'Stage an initial history import for an authorized bank account.',
        params: SpaceIdParamsSchema,
        headers: IdempotencyHeadersSchema,
        body: create,
        response: { 200: result, ...errors },
      },
    },
    (req, reply) =>
      run(req, reply, (o, s) =>
        s.create(o, req.headers['idempotency-key'], req.body.account_link_id, req.body.date_from),
      ),
  );
  server.post<{
    Params: { space_id: string; history_id: string };
    Headers: { 'idempotency-key': string };
    Body: { page: number };
  }>(
    '/spaces/:space_id/bank-history/:history_id/fetch',
    {
      schema: {
        ...common,
        operationId: 'fetchBankHistoryPage',
        summary: 'Fetch one bounded provider page into staging without Ledger writes.',
        params,
        headers: IdempotencyHeadersSchema,
        body: Type.Object({ page: Type.Integer({ minimum: 0, maximum: 499 }) }, closed),
        response: { 200: result, ...errors },
      },
    },
    (req, reply) =>
      run(req, reply, (o, s) =>
        s.fetchPage(o, req.headers['idempotency-key'], req.params.history_id, req.body.page),
      ),
  );
  server.get<{
    Params: { space_id: string; history_id: string };
    Querystring: {
      offset?: string;
      account_id?: string;
      pending_only?: string;
      match_row_id?: string;
      matches_offset?: string;
    };
  }>(
    '/spaces/:space_id/bank-history/:history_id',
    {
      schema: {
        ...common,
        operationId: 'readBankHistory',
        summary: 'Read staged history rows and their current import decisions.',
        description:
          common.description +
          ' Includes up to ten current expense/income/transfer candidates per booked row, matching account, asset, date and exact signed net quantity. Matching values do not prove a duplicate; never choose a link automatically. Comments are excerpts of at most 160 characters. Continue one row with match_row_id and its next_matches_offset as matches_offset, preserving the history row offset/account/pending filter. If ledger_version changes, discard candidates and review again. A linked source preserves the legacy decision=imported state with linked=true and its exact historical revision association; changed source payloads still report decision=changed. This is owner/MCP access, not an imports-only PAT read.',
        params,
        querystring: Type.Object(
          {
            offset: Type.Optional(
              Type.String({ pattern: '^(0|[1-9][0-9]{0,3}|[1-4][0-9]{4}|50000)$' }),
            ),
            account_id: Type.Optional(id),
            pending_only: Type.Optional(Type.Literal('true')),
            match_row_id: Type.Optional(id),
            matches_offset: Type.Optional(
              Type.String({ pattern: '^(0|[1-9][0-9]{0,5}|1000000)$' }),
            ),
          },
          closed,
        ),
        response: { 200: read, ...errors },
      },
    },
    (req, reply) =>
      run(req, reply, (o, s) =>
        s.read(
          o,
          req.params.history_id,
          Number(req.query.offset ?? 0),
          req.query.account_id,
          req.query.pending_only === 'true',
          {
            ...(req.query.match_row_id ? { rowId: req.query.match_row_id } : {}),
            ...(req.query.matches_offset !== undefined
              ? { offset: Number(req.query.matches_offset) }
              : {}),
          },
        ),
      ),
  );
  server.post<{
    Params: { space_id: string; history_id: string };
    Headers: { 'idempotency-key': string };
    Body: Static<typeof apply>;
  }>(
    '/spaces/:space_id/bank-history/:history_id/apply',
    {
      schema: {
        ...common,
        operationId: 'applyBankHistory',
        summary: 'Apply explicitly reviewed bank history decisions atomically.',
        description:
          common.description +
          ' New expense/income/transfer decisions may include up to 16 combined active existing tag_ids from this space and exact new tag names in tags. New names are created atomically with the confirmed entries; blank, duplicate or archived-only names are rejected. Links and exclusions accept no tag changes. Select create (expense/income/transfer), link to a specific current matching journal_entry_id and revision_id, or skip (permanent exclusion). Omit unresolved rows to leave them pending. Link only adds provenance; it changes no postings, amounts, categories or revisions. Review all selected decisions and preserve ledger_version. A changed/deleted/foreign or nonmatching link target rejects the whole batch. Keep the same idempotency key and unchanged body after an uncertain response; a new command for an already handled source conflicts. Read the history to verify each created, linked or excluded decision and its durable source-to-revision link.',
        params,
        headers: IdempotencyHeadersSchema,
        body: apply,
        response: { 200: result, ...errors },
      },
    },
    (req, reply) =>
      run(req, reply, (o, s) =>
        s.apply(o, req.headers['idempotency-key'], req.params.history_id, req.body),
      ),
  );
}
