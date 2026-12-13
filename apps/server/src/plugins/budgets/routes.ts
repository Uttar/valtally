import { createPluginAccessService, pluginAvailability } from '../../access/plugin-access.js';
import { bundledCatalog } from '../catalog.js';
import { readPluginEnabled } from '../../access/plugin-preferences.js';
import type { ApiOptions } from '../../http/api.js';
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
import { ConfigurationFailure } from '../../commands/configuration.js';
import { setBudget, listBudgets, budgetActivity, resolveBudgets } from './service.js';
import { readBudgetOverview, resolveBudgetOverview } from './overview.js';
import { BudgetOverviewSchema } from './overview-schema.js';
import { readValuation } from '../../reporting/valuation.js';
const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const month = Type.String({ pattern: '^(?!0000)\\d{4}-(0[1-9]|1[0-2])$' });
const amount = Type.String({ maxLength: 110 });
const nullableAmount = Type.Union([amount, Type.Null()]);
const budget = Type.Object(
  {
    id,
    category_id: id,
    name: Type.String(),
    month,
    asset: Type.Ref(AccountAssetSchema),
    timezone: Type.String(),
    version: Type.Integer(),
    archived: Type.Boolean(),
    members: Type.Array(Type.Object({ id, name: Type.String() }, closed)),
    limit: amount,
    actual: nullableAmount,
    known_actual: amount,
    remaining: nullableAmount,
    percent: Type.Union([Type.String(), Type.Null()]),
    status: Type.Union([
      Type.Literal('incomplete'),
      Type.Literal('over'),
      Type.Literal('warning'),
      Type.Literal('on_track'),
    ]),
    unvalued_asset_ids: Type.Array(id),
  },
  closed,
);
const incomeBudget = Type.Object(
  {
    ...budget.properties,
    status: Type.Union([Type.Literal('incomplete'), Type.Literal('pending'), Type.Literal('met')]),
  },
  closed,
);
export function budgetRoutes(
  server: FastifyInstance,
  options: Parameters<typeof createConfigurationRunner>[0] &
    Pick<ApiOptions, 'pluginAccess' | 'billing'>,
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  const run = createConfigurationRunner(options);
  const access =
    options.pluginAccess ?? createPluginAccessService(options.db, options.billing?.priceId);
  const security = [{ sessionCookie: [] }, { personalAccessToken: [] }];
  const params = Type.Object({ space_id: id, budget_id: id }, closed);
  routes.get(
    '/spaces/:space_id/plugins/budgets/overview',
    {
      config: { bearerScopes: ['budgets:read', 'transactions:read'] },
      schema: {
        operationId: 'getBudgetOverview',
        summary: 'Read monthly or annual budgets in the presentation currency.',
        description:
          'Requires budgets:read and transactions:read. Top-level months, groups, allocations, rates and completeness cover expenses. The income section has the same fields for income targets and receipts. Compute net from the months summaries only when both sections are complete and both groups arrays are nonempty. Subtract spending from income separately for plans and actuals. Preserve null when either total is absent. Active saved monthly plans only; archives remain separate. Actual uses frozen monthly category membership, or the selected year category scope in an uncovered month, and current posted allocation unions. Each entry/date/asset is converted directly to the presentation asset at its effective date. Plans use the first saved command date capped at month start. Saved observations precede dated automatic fiat quotes. Missing historical quotes or saved valuation dates fall back to current configured reference quotes for actuals, plans and scheduled payments. Missing both historical and current quotes fails completeness without inventing a zero; returned quote dates and sources identify the valuations actually used. Current cutoff uses the space timezone. No recurrence is inferred.',
        tags: ['budgets'],
        security,
        params: SpaceIdParamsSchema,
        querystring: Type.Object(
          {
            month,
            mode: Type.Optional(Type.Union([Type.Literal('month'), Type.Literal('year')])),
          },
          closed,
        ),
        response: { 200: BudgetOverviewSchema, ...problemResponses(400, 401, 403, 404, 422) },
      },
    },
    async (req, reply) => {
      const result = await run(
        req,
        reply,
        req.params.space_id,
        ['budgets:read', 'transactions:read'],
        async (trx, actorId) => {
          const calendarAvailable =
            pluginAvailability('calendar', await access.readInContext(trx, actorId)).available &&
            (await readPluginEnabled(
              trx,
              actorId,
              'calendar',
              bundledCatalog.calendar.defaultEnabled,
            ));
          const snapshot = await readBudgetOverview(
            trx,
            options.spaces,
            actorId,
            req.params.space_id,
            req.query.month,
            req.query.mode ?? 'month',
            calendarAvailable,
          );
          if (!snapshot) throw new ConfigurationFailure('not_found');
          return { snapshot };
        },
      );
      if (!('snapshot' in result)) return result;
      return resolveBudgetOverview(result.snapshot);
    },
  );
  routes.get(
    '/spaces/:space_id/plugins/budgets',
    {
      config: { bearerScopes: ['budgets:read', 'transactions:read'] },
      schema: {
        operationId: 'listBudgets',
        summary: 'Read monthly expense limits and income targets with actuals.',
        description:
          'Requires budgets:read and transactions:read. budgets contains expenses and income_budgets contains income targets. For income, limit is the target, actual is received, remaining is target minus received (negative for excess), and status is pending below target or met at or above target. Frozen category membership includes current posted category portions, splits and refunds. Same-asset actual is exact. Foreign amounts use transaction-date historical rates when available, otherwise current configured reference rates. Missing both rates makes actual/remaining incomplete; known_actual is then a subtotal. Ledger amounts are unchanged. No rollover. At most 500 allocations per month, including archived allocations.',
        tags: ['budgets'],
        security,
        params: SpaceIdParamsSchema,
        querystring: Type.Object({ month }, closed),
        response: {
          200: Type.Object(
            {
              ledger_version: Type.String(),
              budgets: Type.Array(budget, { maxItems: 500 }),
              income_budgets: Type.Array(incomeBudget, { maxItems: 500 }),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404, 422),
        },
      },
    },
    async (req, reply) => {
      const snapshot = await run(
        req,
        reply,
        req.params.space_id,
        ['budgets:read', 'transactions:read'],
        async (trx, actorId) => {
          const result = await listBudgets(trx, req.params.space_id, req.query.month);
          const valuationInput = result.budgets.some((budget) => budget.unvalued_flows.length)
            ? await readValuation(trx, options.spaces, actorId, req.params.space_id)
            : undefined;
          return { result, valuationInput };
        },
      );
      if (!('result' in snapshot)) return snapshot;
      return resolveBudgets(snapshot.result, snapshot.valuationInput);
    },
  );
  routes.post(
    '/spaces/:space_id/plugins/budgets/:budget_id',
    {
      config: { bearerScopes: ['budgets:write', 'configuration:read'] },
      schema: {
        operationId: 'setBudget',
        summary: 'Create, change or archive a monthly category budget.',
        description:
          'Requires budgets:write and configuration:read. Client-generated stable budget UUID, expected_version zero to create, current version to edit, and Idempotency-Key. The selected category determines direction. Supply a nonnegative limit for expenses or expected amount in limit for income. Creation freezes root plus all current descendants. Category, asset, month and timezone remain immutable. Overlapping active budgets may not share any member. Limit, result, audit and outbox commit atomically. Changes never create financial postings.',
        tags: ['budgets'],
        security,
        params,
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          {
            month,
            category_id: id,
            asset_id: id,
            limit: amount,
            expected_version: Type.Integer({ minimum: 0 }),
            archived: Type.Boolean(),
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
        ['budgets:write', 'configuration:read'],
        (trx, actorId, authentication) =>
          setBudget(
            trx,
            options.spaces,
            {
              actorId,
              financialSpaceId: req.params.space_id,
              id: req.params.budget_id,
              expectedVersion: req.body.expected_version,
              idempotencyKey: req.headers['idempotency-key'],
              month: req.body.month,
              categoryId: req.body.category_id,
              assetId: req.body.asset_id,
              limit: req.body.limit,
              archived: req.body.archived,
            },
            authentication,
          ),
      ),
  );
  routes.get(
    '/spaces/:space_id/plugins/budgets/:budget_id/activity',
    {
      config: { bearerScopes: ['budgets:read', 'transactions:read'] },
      schema: {
        operationId: 'getBudgetActivity',
        summary: 'Read the exact current operations contributing to a budget.',
        description:
          'Uses frozen membership and period, including historical archived categories. Quantity is the matched category allocation (positive for receipts or spending, signed for reversals), not the whole split operation. Continuation requires ledger_version; revisions changing between pages return 412.',
        tags: ['budgets'],
        security,
        params,
        querystring: Type.Object(
          { cursor: Type.Optional(id), ledger_version: Type.Optional(Type.String()) },
          closed,
        ),
        response: {
          200: Type.Object(
            {
              ledger_version: Type.String(),
              next_cursor: Type.Union([id, Type.Null()]),
              operations: Type.Array(
                Type.Object(
                  {
                    id,
                    effective_date: Type.String(),
                    asset: Type.Ref(AccountAssetSchema),
                    quantity: amount,
                  },
                  closed,
                ),
                { maxItems: 50 },
              ),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404, 412, 422),
        },
      },
    },
    async (req, reply) =>
      run(req, reply, req.params.space_id, ['budgets:read', 'transactions:read'], (trx) => {
        if (req.query.cursor && !req.query.ledger_version)
          throw new ConfigurationFailure('validation_failed');
        return budgetActivity(
          trx,
          req.params.space_id,
          req.params.budget_id,
          req.query.cursor,
          req.query.ledger_version,
        );
      }),
  );
}
