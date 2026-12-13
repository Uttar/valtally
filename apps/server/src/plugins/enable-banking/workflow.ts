import { Type, type Static } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { BankOwner } from '../../ingestion/banking/credentials.js';
import type { BankWorkflowService } from '../../ingestion/banking/workflow.js';
import { SpaceIdParamsSchema, problemResponses } from '../../http/schemas.js';
const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const timestamp = Type.String({ format: 'date-time' });
const nullableTime = Type.Union([timestamp, Type.Null()]);
const interval = Type.Union([
  Type.Literal(6),
  Type.Literal(12),
  Type.Literal(24),
  Type.Literal(168),
  Type.Null(),
]);
const settings = Type.Object(
  { account_id: id, sync_interval_hours: interval, expected_version: Type.Integer({ minimum: 1 }) },
  closed,
);
export function bankWorkflowRoutes(
  server: FastifyInstance,
  run: (
    request: FastifyRequest<{ Params: { space_id: string } }>,
    reply: FastifyReply,
    action: (owner: BankOwner, service: BankWorkflowService) => Promise<unknown>,
  ) => Promise<unknown>,
) {
  const common = {
    tags: ['bank connections'],
    security: [{ sessionCookie: [] }],
    description:
      'Owner-only account mapping, automatic staging settings and exact booked-balance comparison. Never changes Ledger balances.',
  };
  const errors = problemResponses(400, 401, 403, 404, 409, 422, 503);
  server.get<{
    Params: { space_id: string };
    Querystring: { cursor?: string; account_id?: string };
  }>(
    '/spaces/:space_id/bank-review',
    {
      schema: {
        ...common,
        operationId: 'listBankReview',
        summary: 'Read connected accounts, pending review counts and sync status.',
        params: SpaceIdParamsSchema,
        querystring: Type.Object(
          { cursor: Type.Optional(id), account_id: Type.Optional(id) },
          closed,
        ),
        response: {
          200: Type.Object(
            {
              items: Type.Array(
                Type.Object(
                  {
                    id,
                    connection_id: id,
                    name: Type.String(),
                    currency: Type.String(),
                    institution_name: Type.String(),
                    account_id: Type.Union([id, Type.Null()]),
                    account_name: Type.Union([Type.String(), Type.Null()]),
                    available: Type.Boolean(),
                    expired: Type.Boolean(),
                    sync_interval_hours: interval,
                    version: Type.Integer(),
                    last_synced_at: nullableTime,
                    next_sync_at: nullableTime,
                    sync_failed: Type.Boolean(),
                    pending_count: Type.String(),
                    history_incomplete: Type.Boolean(),
                    comparison: Type.Union([
                      Type.Null(),
                      Type.Object(
                        {
                          matches: Type.Boolean(),
                          difference: Type.String(),
                          bank_quantity: Type.String(),
                          ledger_quantity: Type.String(),
                          observed_at: timestamp,
                          type: Type.String(),
                        },
                        closed,
                      ),
                    ]),
                  },
                  closed,
                ),
                { maxItems: 50 },
              ),
              next_cursor: Type.Union([id, Type.Null()]),
            },
            closed,
          ),
          ...errors,
        },
      },
    },
    (req, reply) => run(req, reply, (o, s) => s.list(o, req.query.cursor, req.query.account_id)),
  );
  server.put<{
    Params: { space_id: string; account_link_id: string };
    Body: Static<typeof settings>;
  }>(
    '/spaces/:space_id/bank-accounts/:account_link_id/settings',
    {
      schema: {
        ...common,
        operationId: 'setBankAccountSettings',
        summary: 'Bind a bank account and configure its refresh interval.',
        params: Type.Object({ space_id: id, account_link_id: id }, closed),
        body: settings,
        response: { 200: Type.Object({ version: Type.Integer() }, closed), ...errors },
      },
    },
    (req, reply) => run(req, reply, (o, s) => s.configure(o, req.params.account_link_id, req.body)),
  );
}
