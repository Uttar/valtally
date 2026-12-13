import type { TransfersService } from '../../ledger/transfers.js';
import { Type } from '@sinclair/typebox';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { createConfigurationRunner } from '../../http/personal-setup.js';
import {
  AccountAssetSchema,
  IdempotencyHeadersSchema,
  SpaceIdParamsSchema,
  problemResponses,
} from '../../http/schemas.js';
import { deleteDebt, listDebts, setDebt } from './service.js';
const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const direction = Type.Union([Type.Literal('lent'), Type.Literal('borrowed')]);
const nullableDate = Type.Union([Type.String({ format: 'date' }), Type.Null()]);
const amount = Type.String({ maxLength: 110 });
const debtBody = Type.Object(
  {
    expected_version: Type.Integer({ minimum: 0 }),
    direction,
    counterparty: Type.String({ minLength: 1, maxLength: 80 }),
    due_date: nullableDate,
    note: Type.String({ maxLength: 2000 }),
    account_id: Type.Union([id, Type.Null()]),
    asset_id: id,
  },
  closed,
);
export function debtRoutes(
  server: FastifyInstance,
  options: Parameters<typeof createConfigurationRunner>[0] & { transfers: TransfersService },
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  const run = createConfigurationRunner(options);
  const security = [{ sessionCookie: [] }, { personalAccessToken: [] }];
  routes.get(
    '/spaces/:space_id/plugins/debts',
    {
      config: { bearerScopes: ['accounts:read', 'transactions:read'] },
      schema: {
        operationId: 'listDebts',
        summary:
          'Read dedicated debt accounts with exact current Ledger principal, repayments and outstanding balances.',
        description:
          'Requires accounts:read and transactions:read. Up to 500 debt cards per space, with complete separate totals by asset identity. One dedicated single-asset account per debt; receivables are debit-positive and liabilities credit-positive. Includes existing openings without creating new postings. Only current posted revisions count. Non-principal activity or overpayment returns review state, never silently discarded. Due dates use the financial-space timezone. Filters can be applied to this complete bounded dataset.',
        tags: ['debts'],
        security,
        params: SpaceIdParamsSchema,
        response: {
          200: Type.Object(
            {
              ledger_version: Type.String(),
              today: Type.String({ format: 'date' }),
              debts: Type.Array(
                Type.Object(
                  {
                    id,
                    version: Type.Integer(),
                    account_id: id,
                    account_name: Type.String(),
                    archived: Type.Boolean(),
                    direction,
                    counterparty: Type.String(),
                    due_date: nullableDate,
                    note: Type.String(),
                    asset: Type.Ref(AccountAssetSchema),
                    first_date: nullableDate,
                    principal: amount,
                    repaid: amount,
                    remaining: amount,
                    state: Type.Union([
                      Type.Literal('draft'),
                      Type.Literal('open'),
                      Type.Literal('settled'),
                      Type.Literal('overdue'),
                      Type.Literal('review'),
                    ]),
                  },
                  closed,
                ),
                { maxItems: 500 },
              ),
              totals: Type.Array(
                Type.Object(
                  { asset: Type.Ref(AccountAssetSchema), owed_to_me: amount, i_owe: amount },
                  closed,
                ),
                { maxItems: 500 },
              ),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (req, reply) =>
      run(req, reply, req.params.space_id, ['accounts:read', 'transactions:read'], (trx, actor) =>
        listDebts(trx, options.spaces, options.accounts, req.params.space_id, actor),
      ),
  );
  routes.post(
    '/spaces/:space_id/plugins/debts/:debt_id',
    {
      config: { bearerScopes: ['accounts:write', 'configuration:write'] },
      schema: {
        operationId: 'setDebt',
        summary:
          'Create or edit a debt card; optionally create its dedicated zero-balance account.',
        description:
          'Requires accounts:write and configuration:write. Stable client UUID, expected_version (zero for creation), Idempotency-Key. Null account_id creates a Ledger-owned account in the receivables/liabilities group atomically with debt metadata, immutable result, audit and outbox. An existing account must have the compatible group/role, asset and no other debt card; linking creates no postings or opening and includes all current account history. Account, asset and direction cannot change on edit. New cards start as draft until funded using the ordinary transfer preview/commit APIs. Repayments are opposite-direction transfers; principal is never income/expense. Correct financial activity through journal revisions.',
        tags: ['debts'],
        security,
        params: Type.Object({ space_id: id, debt_id: id }, closed),
        headers: IdempotencyHeadersSchema,
        body: debtBody,
        response: {
          200: Type.Object({ resource_id: id }, closed),
          ...problemResponses(400, 401, 403, 404, 409, 412, 422),
        },
      },
    },
    async (req, reply) =>
      run(
        req,
        reply,
        req.params.space_id,
        ['accounts:write', 'configuration:write'],
        (trx, actorId, authentication) =>
          setDebt(
            trx,
            options.spaces,
            options.accounts,
            {
              ...req.body,
              actorId,
              financialSpaceId: req.params.space_id,
              id: req.params.debt_id,
              expectedVersion: req.body.expected_version,
              idempotencyKey: req.headers['idempotency-key'],
            },
            authentication,
          ),
      ),
  );
  routes.post(
    '/spaces/:space_id/plugins/debts/:debt_id/funded',
    {
      config: { bearerScopes: ['accounts:write', 'configuration:write', 'transactions:write'] },
      schema: {
        operationId: 'createFundedDebt',
        summary: 'Create a debt, dedicated account and initial cash transfer atomically.',
        description:
          'Requires accounts:write, configuration:write and transactions:write. Explicitly confirm the entered amount, date and money account before submission. expected_version must be zero and account_id null. Ledger validates and previews the same-currency transfer in the enclosing transaction before commit. A failure rolls back the card, account, postings, results, audit and outbox together. Preserve the stable debt UUID, Idempotency-Key and full request on retry; replay never funds twice. To link an already recorded debt without new postings, use setDebt instead. The existing setDebt contract is unchanged.',
        tags: ['debts'],
        security,
        params: Type.Object({ space_id: id, debt_id: id }, closed),
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          {
            ...debtBody.properties,
            expected_version: Type.Literal(0),
            account_id: Type.Null(),
            funding: Type.Object(
              {
                money_account_id: id,
                quantity: amount,
                effective_date: Type.String({ format: 'date' }),
              },
              closed,
            ),
          },
          closed,
        ),
        response: {
          200: Type.Object({ resource_id: id }, closed),
          ...problemResponses(400, 401, 403, 404, 409, 412, 422),
        },
      },
    },
    async (req, reply) =>
      run(
        req,
        reply,
        req.params.space_id,
        ['accounts:write', 'configuration:write', 'transactions:write'],
        (trx, actorId, authentication) =>
          setDebt(
            trx,
            options.spaces,
            options.accounts,
            {
              ...req.body,
              actorId,
              financialSpaceId: req.params.space_id,
              id: req.params.debt_id,
              expectedVersion: req.body.expected_version,
              idempotencyKey: req.headers['idempotency-key'],
            },
            authentication,
            options.transfers,
          ),
      ),
  );
  routes.post(
    '/spaces/:space_id/plugins/debts/:debt_id/delete',
    {
      config: {
        bearerScopes: [
          'accounts:write',
          'configuration:write',
          'transactions:read',
          'transactions:write',
        ],
      },
      schema: {
        operationId: 'deleteDebt',
        summary: 'Delete a debt and all current transactions on its dedicated account atomically.',
        description:
          'Requires accounts:write, configuration:write, transactions:read and transactions:write. Confirm removal of all funding, repayments and any linked opening before submission. Use expected_version and expected_ledger_version from listDebts; changes require a fresh read and confirmation. Ledger appends posting-free tombstones and archives the dedicated account; balances and reports immediately exclude those entries. Debt identity, immutable revisions, source links, results and audit remain. Preserves unrelated accounts/entries. Retry the identical request with the same Idempotency-Key, even after deletion; mismatched replay conflicts. No physical financial-history erasure.',
        tags: ['debts'],
        security,
        params: Type.Object({ space_id: id, debt_id: id }, closed),
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          {
            expected_version: Type.Integer({ minimum: 1 }),
            expected_ledger_version: Type.String({
              pattern: '^(?:0|[1-9][0-9]{0,18})$',
              maxLength: 19,
            }),
          },
          closed,
        ),
        response: {
          200: Type.Object({ resource_id: id }, closed),
          ...problemResponses(400, 401, 403, 404, 409, 412, 422),
        },
      },
    },
    async (req, reply) =>
      run(
        req,
        reply,
        req.params.space_id,
        ['accounts:write', 'configuration:write', 'transactions:read', 'transactions:write'],
        (trx, actorId, authentication) =>
          deleteDebt(
            trx,
            options.spaces,
            {
              actorId,
              financialSpaceId: req.params.space_id,
              id: req.params.debt_id,
              expectedVersion: req.body.expected_version,
              expectedLedgerVersion: req.body.expected_ledger_version,
              idempotencyKey: req.headers['idempotency-key'],
            },
            authentication,
          ),
      ),
  );
}
