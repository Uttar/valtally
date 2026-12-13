import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type, type Static } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import { createConfigurationRunner } from '../../http/personal-setup.js';
import {
  IdempotencyHeadersSchema,
  TransactionCommandSchema,
  TransferCommandSchema,
  problemResponses,
} from '../../http/schemas.js';
import { transactionCommandBody, transferCommandBody } from '../../http/views.js';
import {
  listSchedules,
  resolveSchedule,
  setSchedule,
  type Owners,
  type ScheduleCommand,
} from './service.js';
const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const date = Type.String({ format: 'date', pattern: '^(?!0000)\\d{4}-\\d{2}-\\d{2}$' });
const frequency = Type.Union([
  Type.Literal('once'),
  Type.Literal('daily'),
  Type.Literal('weekly'),
  Type.Literal('monthly'),
  Type.Literal('yearly'),
]);
const mode = Type.Union([Type.Literal('automatic'), Type.Literal('confirmation')]);
const params = Type.Object({ space_id: id, schedule_id: id }, closed);
const security = [{ sessionCookie: [] }, { personalAccessToken: [] }];
const result = Type.Object({ resource_id: id }, closed);
const scheduleTransaction = Type.Union([
  Type.Ref(TransactionCommandSchema),
  Type.Ref(TransferCommandSchema),
]);
const scheduleProperties = {
  id,
  version: Type.Integer(),
  mode,
  frequency,
  archived: Type.Boolean(),
  end_date: Type.Union([date, Type.Null()]),
  next_date: Type.Union([date, Type.Null()]),
  category_name: Type.String(),
  account_name: Type.String(),
  destination_account_name: Type.Optional(Type.String()),
  destination_asset_code: Type.Optional(Type.String()),
  destination_decimal_places: Type.Optional(Type.Integer()),
  asset_code: Type.String(),
  decimal_places: Type.Integer(),
  occurrences: Type.Array(
    Type.Object(
      {
        effective_date: date,
        status: Type.Union([
          Type.Literal('planned'),
          Type.Literal('posted'),
          Type.Literal('skipped'),
          Type.Literal('blocked'),
        ]),
        journal_entry_id: Type.Union([id, Type.Null()]),
      },
      closed,
    ),
    { maxItems: 31 },
  ),
};
function command(value: unknown): ScheduleCommand {
  // Fastify validates the referenced command schema before invoking this adapter.
  const body = value as
    Static<typeof TransactionCommandSchema> | Static<typeof TransferCommandSchema>;
  const metadata = {
    effectiveDate: body.effective_date,
    ...(body.merchant === undefined ? {} : { merchant: body.merchant }),
    ...(body.comment === undefined ? {} : { comment: body.comment }),
    ...(body.tags === undefined ? {} : { tags: body.tags }),
    ...(body.tag_ids === undefined ? {} : { tagIds: body.tag_ids }),
    ...(body.participant_id === undefined ? {} : { participantId: body.participant_id }),
    ...(body.custom_fields === undefined ? {} : { customFields: body.custom_fields }),
  };
  if ('source_account_id' in body)
    return {
      ...metadata,
      ...(body.fee === undefined ? {} : { fee: body.fee }),
      sourceAccountId: body.source_account_id,
      destinationAccountId: body.destination_account_id,
      sourceAmount: { assetId: body.source_amount.asset_id, quantity: body.source_amount.quantity },
      destinationAmount: {
        assetId: body.destination_amount.asset_id,
        quantity: body.destination_amount.quantity,
      },
    };
  return {
    ...metadata,
    ...(body.items === undefined ? {} : { items: body.items }),
    direction: body.direction,
    accountId: body.account_id,
    categoryId: body.category_id,
    amount: { assetId: body.amount.asset_id, quantity: body.amount.quantity },
  };
}
export function calendarRoutes(
  server: FastifyInstance,
  options: Parameters<typeof createConfigurationRunner>[0] & Owners,
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  const run = createConfigurationRunner(options);
  routes.get(
    '/spaces/:space_id/plugins/calendar',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'listSchedules',
        tags: ['calendar'],
        security,
        summary: 'Read scheduled payments and monthly occurrences.',
        description:
          'Requires transactions:read. Plans do not affect balances. Month is a calendar label. Without view, pages contain up to 25 schedules and their monthly occurrences. view=month returns only schedules with occurrences in the requested month, including archived history. The first month page includes has_schedules for the space. view=overdue returns unresolved schedules due before today in the space timezone and view=management returns all nonarchived schedules, including completed ones. Both omit occurrence details. Filtered views return up to 100 schedules per page. Follow next_cursor for complete results. active_only additionally restricts reads to unresolved nonarchived schedules. Posted links refer to stable journal identity; later journal corrections do not reopen an occurrence.',
        params: Type.Object({ space_id: id }, closed),
        querystring: Type.Object(
          {
            month: Type.String({ pattern: '^(?!0000)\\d{4}-(0[1-9]|1[0-2])$' }),
            cursor: Type.Optional(id),
            active_only: Type.Optional(Type.Boolean()),
            view: Type.Optional(
              Type.Union([
                Type.Literal('month'),
                Type.Literal('overdue'),
                Type.Literal('management'),
              ]),
            ),
          },
          closed,
        ),
        response: {
          200: Type.Object(
            {
              next_cursor: Type.Union([id, Type.Null()]),
              has_schedules: Type.Optional(Type.Boolean()),
              schedules: Type.Array(
                Type.Object(
                  {
                    ...scheduleProperties,
                    transaction: Type.Ref(TransactionCommandSchema),
                  },
                  closed,
                ),
                { maxItems: 100 },
              ),
              transfer_schedules: Type.Array(
                Type.Object(
                  { ...scheduleProperties, transaction: Type.Ref(TransferCommandSchema) },
                  closed,
                ),
                { maxItems: 100 },
              ),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404, 422),
        },
      },
    },
    async (req, reply) =>
      run(req, reply, req.params.space_id, ['transactions:read'], async (trx) => {
        const page = await listSchedules(
          trx,
          req.params.space_id,
          req.query.month,
          req.query.cursor,
          req.query.active_only,
          req.query.view,
        );
        const schedules = [];
        const transfers = [];
        let nextCursor = page.next_cursor;
        let bytes = 0;
        let previousId: string | undefined;
        for (const schedule of page.schedules) {
          const row =
            'sourceAccountId' in schedule.transaction
              ? { ...schedule, transaction: transferCommandBody(schedule.transaction) }
              : { ...schedule, transaction: transactionCommandBody(schedule.transaction) };
          if (req.query.view) {
            bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
            if (previousId && bytes > 800_000) {
              nextCursor = previousId;
              break;
            }
          }
          if ('source_account_id' in row.transaction) transfers.push(row);
          else schedules.push(row);
          previousId = schedule.id;
        }
        return {
          next_cursor: nextCursor,
          ...(page.has_schedules === undefined ? {} : { has_schedules: page.has_schedules }),
          schedules,
          transfer_schedules: transfers,
        };
      }),
  );
  routes.post(
    '/spaces/:space_id/plugins/calendar/:schedule_id',
    {
      config: { bearerScopes: ['transactions:read', 'transactions:write'] },
      schema: {
        operationId: 'setSchedule',
        tags: ['calendar'],
        security,
        summary: 'Create, atomically replace, change posting mode or stop a payment schedule.',
        description:
          'Requires transactions:read and transactions:write and explicit user authorization for the selected mode. Idempotency-Key and expected_version (zero to create) protect writes. Creation requires transaction and frequency, starting today or later in the space timezone. The transaction may be an income/expense command or a transfer command, including its fixed source and destination amounts and optional fee. Templates remain immutable. To edit future payments atomically, create a new schedule with replaces_schedule_id and expected_replaced_version together, expected_version zero and a new schedule ID. The active source is version-checked and archived in the same transaction; processed history is preserved. The new first date must be at least the source next_date and strictly after every processed source occurrence; it may retain an overdue next_date. An unchanged next date and frequency preserve the original recurrence anchor; changing either restarts the series at the edited next date. No posting occurs during creation. Automatic mode delegates future accounting entries to the server while running, with catch-up after restart; no bank payment is sent. Archived schedules cannot resume. At most 500 active schedules, template limited to 8192 UTF-8 bytes. Month/year recurrence clamps to month end while retaining the original anchor.',
        params,
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          {
            replaces_schedule_id: Type.Optional(id),
            expected_replaced_version: Type.Optional(Type.Integer({ minimum: 1 })),
            transaction: Type.Optional(scheduleTransaction),
            frequency: Type.Optional(frequency),
            end_date: Type.Optional(Type.Union([date, Type.Null()])),
            mode,
            archived: Type.Boolean(),
            expected_version: Type.Integer({ minimum: 0 }),
          },
          closed,
        ),
        response: { 200: result, ...problemResponses(400, 401, 403, 404, 409, 412, 422) },
      },
    },
    async (req, reply) =>
      run(
        req,
        reply,
        req.params.space_id,
        ['transactions:read', 'transactions:write'],
        (trx, actorId, authentication) =>
          setSchedule(
            trx,
            options,
            {
              actorId,
              financialSpaceId: req.params.space_id,
              id: req.params.schedule_id,
              expectedVersion: req.body.expected_version,
              idempotencyKey: req.headers['idempotency-key'],
              mode: req.body.mode,
              archived: req.body.archived,
              replacesScheduleId: req.body.replaces_schedule_id,
              expectedReplacedVersion: req.body.expected_replaced_version,
              transaction: req.body.transaction ? command(req.body.transaction) : undefined,
              frequency: req.body.frequency,
              endDate: req.body.end_date,
            },
            authentication,
          ),
      ),
  );
  routes.post(
    '/spaces/:space_id/plugins/calendar/:schedule_id/occurrences/:date',
    {
      config: { bearerScopes: ['transactions:read', 'transactions:write'] },
      schema: {
        operationId: 'resolveSchedule',
        tags: ['calendar'],
        security,
        summary: 'Confirm or skip one due scheduled payment.',
        description:
          'Requires transactions:read and transactions:write. The user confirms the displayed immutable schedule template and date. Server revalidates Ledger references and posts atomically with the occurrence, result, audit and outbox. No future posting. A unique schedule/date link prevents duplicate entries across retries, concurrent sessions and the automatic worker. Opposite decisions conflict; skips never affect balances. expected_version binds schedule mode/cancellation changes.',
        params: Type.Object({ space_id: id, schedule_id: id, date }, closed),
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          {
            action: Type.Union([Type.Literal('post'), Type.Literal('skip')]),
            expected_version: Type.Integer({ minimum: 1 }),
          },
          closed,
        ),
        response: { 200: result, ...problemResponses(400, 401, 403, 404, 409, 412, 422) },
      },
    },
    async (req, reply) =>
      run(
        req,
        reply,
        req.params.space_id,
        ['transactions:read', 'transactions:write'],
        (trx, actorId, authentication) =>
          resolveSchedule(
            trx,
            options,
            {
              actorId,
              financialSpaceId: req.params.space_id,
              id: req.params.schedule_id,
              date: req.params.date,
              action: req.body.action,
              expectedVersion: req.body.expected_version,
              idempotencyKey: req.headers['idempotency-key'],
            },
            authentication,
          ),
      ),
  );
}
