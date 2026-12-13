import { hasBudgetScope, prepareBudgetJournalQuery } from '../plugins/budgets/journal-scope.js';
import type { PluginAccessService } from '../access/plugin-access.js';
import { readOverviewPeriod, resolveOverviewPeriod } from '../reporting/overview-period.js';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Kysely, Transaction } from 'kysely';
import type { PersonalAccessTokensService } from '../access/personal-access-tokens.js';
import type { SpacesService } from '../access/spaces.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import type { DatabaseSchema } from '../database.js';
import { readAccountBalances } from '../ledger/account-balances.js';
import {
  readAccountGroupSummary,
  resolveAccountGroupSummary,
} from '../reporting/account-groups.js';
import type { OverviewService } from '../reporting/overview.js';
import { readValuation, resolveValuation } from '../reporting/valuation.js';
import { createSpaceAuthorizer, sendAuthorizationFailure } from './principal.js';
import { sendProblem } from './problem.js';
import {
  AccountAssetSchema,
  AnalysisSchema,
  ExactQuantitySchema,
  AccountBalanceSchema,
  AccountGroupSchema,
  JournalExportQuerySchema,
  JournalExportSchema,
  SpaceIdParamsSchema,
  ValuationSchema,
  ReferenceQuoteSchema,
  problemResponses,
} from './schemas.js';
import { accountBalanceBody, assetBody } from './views.js';

export function validDates(from: string | undefined, to: string | undefined, cursorDate?: string) {
  return (
    !(from && to && from > to) &&
    [from, to, cursorDate].every(
      (date) =>
        date === undefined ||
        (!date.startsWith('0000') &&
          Number.isFinite(Date.parse(`${date}T00:00:00Z`)) &&
          new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date),
    )
  );
}
export type FinancialReadOptions = {
  readonly pluginAccess?: PluginAccessService | undefined;
  readonly db: Kysely<DatabaseSchema>;
  readonly readReplica?: import('../read-replica.js').ReadReplica | undefined;
  readonly spaces: Pick<SpacesService, 'isMember' | 'readInContext'>;
  readonly overview: OverviewService;
  readonly personalAccessTokens: PersonalAccessTokensService;
  readonly owner: (request: FastifyRequest) => string | undefined;
  readonly bearer: (request: FastifyRequest) => string | undefined;
};

// Only these reviewed data actions may leave the primary authorization transaction.
const REPLICA_READS: Readonly<Record<string, 'financial' | 'market'>> = {
  getOverviewPeriod: 'market',
  getAccountBalances: 'financial',
  getAccountGroupSummary: 'market',
  getValuation: 'market',
  exportJournal: 'financial',
  getPeriodReport: 'financial',
  getReportAnalysis: 'market',
  getReportTagExpenses: 'market',
  getReportOperations: 'market',
};

export function createFinancialReader(options: FinancialReadOptions) {
  const authorize = createSpaceAuthorizer(options);
  async function run<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    spaceId: string,
    action: (trx: Transaction<DatabaseSchema>, actorId: string) => Promise<T | undefined>,
    finalize?: (snapshot: T) => Promise<unknown>,
  ) {
    const respond = async (snapshot: T | undefined) => {
      if (snapshot === undefined) return sendProblem(reply, 404, 'not_found');
      const result = finalize ? await finalize(snapshot) : snapshot;
      return result === undefined ? sendProblem(reply, 404, 'not_found') : reply.send(result);
    };
    try {
      const result = await authorize(
        {
          request,
          financialSpaceId: spaceId,
          replicaRead: hasBudgetScope(
            (request.query ?? {}) as import('../ledger/workspace.js').JournalQuery,
          )
            ? undefined
            : REPLICA_READS[
                (request.routeOptions.schema as { operationId?: string } | undefined)
                  ?.operationId ?? ''
              ],
          requiredScopes: hasBudgetScope(
            (request.query ?? {}) as import('../ledger/workspace.js').JournalQuery,
          )
            ? ['transactions:read', 'budgets:read']
            : ['transactions:read'],
        },
        (trx, principal) => action(trx, principal.ownerUserId),
      );
      if (!result.ok) return sendAuthorizationFailure(reply, request, result.failure);
      return await respond(result.value);
    } catch (error) {
      if (error instanceof ConfigurationFailure)
        return sendProblem(
          reply,
          error.code === 'precondition_failed'
            ? 412
            : error.code === 'validation_failed'
              ? 400
              : 404,
          error.code,
        );
      throw error;
    }
  }
  return run;
}

export function coreFinancialRoutes(server: FastifyInstance, options: FinancialReadOptions) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  const run = createFinancialReader(options);
  const security = [{ sessionCookie: [] }, { personalAccessToken: [] }];
  routes.get(
    '/spaces/:space_id/overview/period',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'getOverviewPeriod',
        tags: ['transactions'],
        security,
        summary:
          'Read exact Overview month totals and root categories in the presentation currency.',
        description:
          'Requires transactions:read. Current month ends today in the space timezone; past months include every day. Uses the same current reference valuation and original category rounding cells as Reports, including transfer fees and excluding transfer principal. Categories are grouped to roots after conversion. Missing quotes are explicit. Previous completeness denotes available recorded coverage, not verified import completeness.',
        params: SpaceIdParamsSchema,
        querystring: Type.Object(
          { month: Type.String({ pattern: '^(?!0000)\\d{4}-(0[1-9]|1[0-2])$' }) },
          { additionalProperties: false },
        ),
        response: {
          200: Type.Object({
            from: Type.String({ format: 'date' }),
            to: Type.String({ format: 'date' }),
            previous_from: Type.String({ format: 'date' }),
            previous_to: Type.String({ format: 'date' }),
            asset: Type.Ref(AccountAssetSchema),
            date: Type.String({ format: 'date' }),
            totals: AnalysisSchema.properties.totals,
            categories: Type.Array(
              Type.Object({
                id: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
                name: Type.String(),
                expense: ExactQuantitySchema,
              }),
            ),
            unvalued_assets: AnalysisSchema.properties.unvalued_assets,
            rates: AnalysisSchema.properties.rates,
            history_start: Type.Union([Type.String({ format: 'date' }), Type.Null()]),
            previous: Type.Object({ expense: ExactQuantitySchema, complete: Type.Boolean() }),
          }),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        (trx, actorId) =>
          readOverviewPeriod(
            trx,
            options.spaces,
            actorId,
            request.params.space_id,
            request.query.month,
          ),
        async (snapshot) => {
          const result = await resolveOverviewPeriod(snapshot);
          return result
            ? {
                ...result,
                asset: assetBody(result.asset),
                unvalued_assets: result.unvalued_assets.map(assetBody),
                rates: result.rates.map((row) => ({ ...row, asset: assetBody(row.asset) })),
              }
            : undefined;
        },
      ),
  );
  routes.get(
    '/spaces/:space_id/account-balances',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'getAccountBalances',
        summary: 'Read up to 200 exact account balances from one Ledger snapshot.',
        description:
          'Requires transactions:read. Comma-separated unique account IDs, including archived accounts. A missing, system or foreign account rejects the whole request. Every balance has the same ledger_version.',
        tags: ['accounts'],
        security,
        params: SpaceIdParamsSchema,
        querystring: Type.Object(
          {
            account_ids: Type.String({
              minLength: 36,
              maxLength: 7399,
              pattern:
                '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}(,[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}){0,199}$',
            }),
          },
          { additionalProperties: false },
        ),
        response: {
          200: Type.Object(
            { balances: Type.Array(Type.Ref(AccountBalanceSchema), { maxItems: 200 }) },
            { additionalProperties: false },
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) => {
      const ids = request.query.account_ids.toLowerCase().split(',');
      if (new Set(ids).size !== ids.length) return sendProblem(reply, 400, 'validation_failed');
      return run(request, reply, request.params.space_id, async (trx, actorId) => {
        if (!(await options.spaces.isMember(trx, actorId, request.params.space_id)))
          return undefined;
        const balances = await readAccountBalances(trx, request.params.space_id, ids);
        return balances ? { balances: balances.map(accountBalanceBody) } : undefined;
      });
    },
  );
  routes.get(
    '/spaces/:space_id/account-group-summary',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'getAccountGroupSummary',
        summary:
          'Read account-group balances, recorded property values and signed capital in the reporting currency.',
        description:
          'Requires transactions:read. Includes every active and archived user account, regardless of list filters or pagination. Group subtotals are signed debit-positive; liabilities normally subtract from capital. Values use current reference quotes and exact half-even rounding per account before summing groups, so reclassification preserves capital. Missing valuation is explicit; positions retain original quantities and quote provenance. The separate property subtotal uses the latest dated manual valuation per object on or before today. Capital includes both account balances and these property values. Account-group subtotals exclude standalone objects. Classification does not provide property or securities market prices. Optional history_months combines recorded cumulative current-posted account balances with the latest effective value of each property on each date, sampled daily for one month and weekly for longer periods, with exact endpoints. Historical saved observations take priority; configured automatic/Frankfurter fiat assets may use dated public quotes subject to historical freshness policy. When historical quotes are unavailable, current configured reference quotes are used, including manual valuations; quote provenance retains the actual source and date. Values are null only when neither quote is available.',
        tags: ['accounts'],
        security,
        params: SpaceIdParamsSchema,
        querystring: Type.Object(
          {
            history_months: Type.Optional(
              Type.Union([Type.Literal('1'), Type.Literal('6'), Type.Literal('12')]),
            ),
          },
          { additionalProperties: false },
        ),
        response: {
          200: Type.Object(
            {
              asset: Type.Ref(AccountAssetSchema),
              date: Type.String({ format: 'date' }),
              capital: Type.String(),
              history: Type.Optional(
                Type.Object({
                  from: Type.String({ format: 'date' }),
                  to: Type.String({ format: 'date' }),
                  points: Type.Array(
                    Type.Object({
                      date: Type.String({ format: 'date' }),
                      value: Type.Union([Type.String(), Type.Null()]),
                      missing_assets: Type.Array(Type.String()),
                      rates: Type.Array(
                        Type.Object({
                          asset_id: Type.String({ format: 'uuid' }),
                          source: Type.String(),
                          date: Type.String({ format: 'date' }),
                        }),
                      ),
                    }),
                  ),
                }),
              ),
              valuation_complete: Type.Boolean(),
              property: Type.Object(
                {
                  count: Type.String(),
                  subtotal: Type.String(),
                  valuation_complete: Type.Boolean(),
                  missing_assets: Type.Array(Type.String()),
                  categories: Type.Array(
                    Type.Object(
                      {
                        category: Type.String(),
                        count: Type.String(),
                        subtotal: Type.String(),
                        valuation_complete: Type.Boolean(),
                      },
                      { additionalProperties: false },
                    ),
                    { maxItems: 200 },
                  ),
                },
                { additionalProperties: false },
              ),
              groups: Type.Array(
                Type.Object(
                  {
                    account_group: AccountGroupSchema,
                    account_count: Type.String(),
                    archived_count: Type.String(),
                    subtotal: Type.String(),
                    valuation_complete: Type.Boolean(),
                    positions: Type.Array(
                      Type.Object(
                        {
                          asset: Type.Ref(AccountAssetSchema),
                          quantity: Type.String(),
                          quote: Type.Union([
                            Type.Null(),
                            Type.Object(
                              {
                                rate: Type.String(),
                                date: Type.String(),
                                source: Type.String(),
                                inverse: Type.Boolean(),
                                basis: ReferenceQuoteSchema.properties.basis,
                              },
                              { additionalProperties: false },
                            ),
                          ]),
                        },
                        { additionalProperties: false },
                      ),
                    ),
                  },
                  { additionalProperties: false },
                ),
                { maxItems: 5 },
              ),
            },
            { additionalProperties: false },
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        async (trx, actorId) => {
          return readAccountGroupSummary(
            trx,
            options.spaces,
            actorId,
            request.params.space_id,
            request.query.history_months ? Number(request.query.history_months) : undefined,
          );
        },
        async (snapshot) => {
          const result = await resolveAccountGroupSummary(snapshot);
          return result
            ? {
                ...result,
                asset: assetBody(result.asset),
                groups: result.groups.map((group) => ({
                  ...group,
                  positions: group.positions.map((position) => ({
                    ...position,
                    asset: assetBody(position.asset),
                  })),
                })),
              }
            : undefined;
        },
      ),
  );
  routes.get(
    '/spaces/:space_id/valuation',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'getValuation',
        summary: 'Read today’s reference rates in the shared base currency.',
        description:
          'Requires transactions:read. Reads shared daily system observations from PostgreSQL without provider requests. System fiat uses Google Finance with Frankfurter fallback; crypto uses CoinGecko. Manual settings remain space-owned. Cross quotes include an exact rational basis for calculation; the decimal rate is for display. Missing quotes are explicit. Original ledger amounts are unchanged.',
        tags: ['transactions'],
        security,
        params: SpaceIdParamsSchema,
        response: { 200: ValuationSchema, ...problemResponses(401, 403, 404) },
      },
    },
    async (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        async (trx, actorId) => {
          return readValuation(trx, options.spaces, actorId, request.params.space_id);
        },
        async (snapshot) => {
          const result = await resolveValuation(snapshot);
          return result
            ? {
                ...result,
                asset: assetBody(result.asset),
                rates: result.rates.map((row) => ({ ...row, asset: assetBody(row.asset) })),
              }
            : undefined;
        },
      ),
  );
  routes.get(
    '/spaces/:space_id/journal/export',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'exportJournal',
        summary: 'Export one bounded page of the selected journal with a financial version check.',
        description:
          'Requires transactions:read. Uses the journal selection and ordering on the complete dataset, including every leg of selected logical operations. Exact decimal strings and full text are returned as JSON, without summary scans. Continue with next_cursor and the returned ledger_version and selection_version; 412 requires restarting the entire export. Financial revisions and selection membership are version-consistent; text-filtered export also detects account/category/tag configuration changes; labels reflect configuration at each page read. A consumer producing a spreadsheet must encode fields safely as text. This export is not a backup.',
        tags: ['transactions'],
        security,
        params: SpaceIdParamsSchema,
        querystring: JournalExportQuerySchema,
        response: { 200: JournalExportSchema, ...problemResponses(400, 401, 403, 404, 412) },
      },
    },
    async (request, reply) => {
      const query = request.query;
      const { from: fromDate, to: toDate } = query;
      if (
        !validDates(fromDate, toDate, query.cursor?.slice(0, 10)) ||
        (query.cursor !== undefined &&
          (query.ledger_version === undefined || query.selection_version === undefined))
      )
        return sendProblem(reply, 400, 'validation_failed');
      return run(request, reply, request.params.space_id, async (trx, actorId) =>
        options.overview.exportInContext(
          trx,
          actorId,
          request.params.space_id,
          await prepareBudgetJournalQuery(
            trx,
            actorId,
            request.params.space_id,
            { ...query, limit: query.limit ? Number.parseInt(query.limit, 10) : 50 },
            options.pluginAccess,
          ),
        ),
      );
    },
  );
}
