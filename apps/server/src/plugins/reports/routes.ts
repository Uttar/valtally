import { readAnalysis, resolveAnalysis } from './analysis.js';
import { readSortedReportOperations } from '../../reporting/report-operations.js';
import { readReportTagExpenses, resolveReportTagExpenses } from '../../reporting/tag-expenses.js';
import { createAssetsService } from '../../assets/service.js';

import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';

import { sendProblem } from '../../http/problem.js';
import {
  AnalysisQuerySchema,
  AnalysisSchema,
  ReportOperationsQuerySchema,
  ReportOperationsSchema,
  ReportTagQuerySchema,
  ReportTagSchema,
  PeriodReportQuerySchema,
  PeriodReportSchema,
  SpaceIdParamsSchema,
  problemResponses,
} from '../../http/schemas.js';
import { assetBody } from '../../http/views.js';

import {
  createFinancialReader,
  validDates,
  type FinancialReadOptions,
} from '../../http/financial-reads.js';
export function reportRoutes(server: FastifyInstance, options: FinancialReadOptions) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  const run = createFinancialReader(options);
  const security = [{ sessionCookie: [] }, { personalAccessToken: [] }];
  routes.get(
    '/spaces/:space_id/report-analysis',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'getReportAnalysis',
        summary: 'Analyze complete selected income and expenses in the shared base currency.',
        description:
          'Requires transactions:read. Without asset_id, all units convert at today’s cached reference rates regardless of the selected period. With asset_id, amounts remain in that original unit. Current posted flows exclude transfer principal and openings; linked transfer fees count as expenses. Server-side aggregation covers the complete selection; converted category/month cells use exact half-even rounding, and their sums form all totals. Calendar days cumulatively allocate each monthly cell’s rounded value, preserving monthly and overall totals across grouping intervals. Missing valuation returns an explicit subtotal and unvalued_assets. category_months contains exact category/month cells. compare_from and compare_to must be supplied together and read a second period under the same ledger lock and rate snapshot. Both periods expose totals, categories, days, months, category_months, grouping_snapshot, valuation_snapshot and unvalued_assets. Include/exclude CSV lists accept at most 50 UUIDs per dimension; categories include descendants.',
        tags: ['transactions'],
        security,
        params: SpaceIdParamsSchema,
        querystring: AnalysisQuerySchema,
        response: { 200: AnalysisSchema, ...problemResponses(400, 401, 403, 404, 412) },
      },
    },
    async (request, reply) => {
      const { from: start, to: end } = request.query;
      if (!validDates(start, end)) return sendProblem(reply, 400, 'validation_failed');
      const { compare_from: compareFrom, compare_to: compareTo } = request.query;
      if (
        (compareFrom === undefined) !== (compareTo === undefined) ||
        !validDates(compareFrom, compareTo)
      )
        return sendProblem(reply, 400, 'validation_failed');
      return run(
        request,
        reply,
        request.params.space_id,
        async (trx, actorId) => {
          return readAnalysis(trx, options.spaces, actorId, request.params.space_id, request.query);
        },
        async (snapshot) => {
          const result = await resolveAnalysis(snapshot);
          return result
            ? {
                ...result,
                ...(result.comparison
                  ? {
                      comparison: {
                        ...result.comparison,
                        unvalued_assets: result.comparison.unvalued_assets.map(assetBody),
                      },
                    }
                  : {}),
                asset: assetBody(result.asset),
                unvalued_assets: result.unvalued_assets.map(assetBody),
                rates: result.rates.map((row) => ({ ...row, asset: assetBody(row.asset) })),
              }
            : undefined;
        },
      );
    },
  );
  routes.get(
    '/spaces/:space_id/report-tag-expenses',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'getReportTagExpenses',
        summary: 'Read a bounded page of expense totals by tag.',
        description:
          'Returns alphabetical, byte-bounded tag groups including an untagged group. Expenses with several tags appear in each group; rounded values overlap. Null amounts or incomplete groups indicate missing rates. Optionally bind to an analysis valuation_snapshot using report_valuation_snapshot. Continue using tag_next_cursor and tag_snapshot; changed ledger, filters, names or rates return 412.',
        tags: ['transactions'],
        security,
        params: SpaceIdParamsSchema,
        querystring: ReportTagQuerySchema,
        response: { 200: ReportTagSchema, ...problemResponses(400, 401, 403, 404, 412) },
      },
    },
    async (request, reply) => {
      if (
        !validDates(request.query.from, request.query.to) ||
        (request.query.tag_cursor && !request.query.tag_snapshot)
      )
        return sendProblem(reply, 400, 'validation_failed');
      return run(
        request,
        reply,
        request.params.space_id,
        (trx, actorId) =>
          readReportTagExpenses(
            trx,
            options.spaces,
            actorId,
            request.params.space_id,
            request.query,
          ),
        async (snapshot) => {
          const result = await resolveReportTagExpenses(snapshot);
          return result ? { ...result, asset: assetBody(result.asset) } : undefined;
        },
      );
    },
  );
  routes.get(
    '/spaces/:space_id/report-operations',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'getReportOperations',
        summary: 'Read selected report transactions ordered by date or valued report amount.',
        description:
          'Orders the complete report-flow selection by date or the absolute selected allocation or transfer fee, converted with exact half-even rounding. Optionally bind to an analysis valuation_snapshot using report_valuation_snapshot. Unknown valuations sort last. report_other selects only the chart’s valued positive categories after its first eight. Amounts are separate from complete source transaction legs. Continue with the returned cursor, ledger_version and selection_version; changes to the ledger, filters or rates return 412.',
        tags: ['transactions'],
        security,
        params: SpaceIdParamsSchema,
        querystring: ReportOperationsQuerySchema,
        response: { 200: ReportOperationsSchema, ...problemResponses(400, 401, 403, 404, 412) },
      },
    },
    async (request, reply) => {
      const {
        from,
        to,
        cursor,
        ledger_version,
        selection_version,
        order_by,
        report_other,
        report_other_snapshot,
        report_valuation_snapshot,
        ...selection
      } = request.query;
      const cursorDate = order_by === 'date' ? cursor?.slice(0, 10) : cursor?.split('~')[1];
      if (
        !validDates(from, to, cursorDate) ||
        (cursor && (!ledger_version || !selection_version)) ||
        (cursor && (order_by === 'date' ? !cursor.includes(':') : !cursor.includes('~'))) ||
        (report_other && (!request.query.kind || !report_other_snapshot))
      )
        return sendProblem(reply, 400, 'validation_failed');
      return run(request, reply, request.params.space_id, (trx, actorId) =>
        readSortedReportOperations(
          trx,
          { spaces: options.spaces, assets: createAssetsService() },
          actorId,
          request.params.space_id,
          {
            ...selection,
            ...(from ? { from } : {}),
            ...(to ? { to } : {}),
            ...(cursor ? { cursor } : {}),
            ...(ledger_version ? { ledger_version } : {}),
            ...(selection_version ? { selection_version } : {}),
            limit: request.query.limit ? Number.parseInt(request.query.limit, 10) : 8,
            report_flows: true,
            include_transfer_fees: true,
          },
          {
            other: report_other === true,
            ...(report_other_snapshot ? { otherSnapshot: report_other_snapshot } : {}),
            ...(report_valuation_snapshot ? { valuationSnapshot: report_valuation_snapshot } : {}),
            orderBy: order_by ?? 'amount',
          },
        ),
      );
    },
  );
  routes.get(
    '/spaces/:space_id/reports',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'getPeriodReport',
        summary: 'Read exact per-unit category expenses or monthly flows and balances.',
        description:
          'Requires transactions:read. Account, category ID, tag ID and inclusive calendar dates select current posted revisions, including archived accounts and references. Units never convert. Income/expense exclude transfer principal but include linked transfer fees as expenses; monthly closing balances include preceding history under the same category/tag filters. Filtered cumulative amounts are not whole-account balances. Months without selected-period activity have no row. Category rows and month rows each page by stable key, maximum 50; continuation requires the preceding ledger_version and fails with 412 if financial revisions changed. Labels reflect current configuration when each page is read.',
        tags: ['transactions'],
        security,
        params: SpaceIdParamsSchema,
        querystring: PeriodReportQuerySchema,
        response: { 200: PeriodReportSchema, ...problemResponses(400, 401, 403, 404, 412) },
      },
    },
    async (request, reply) => {
      const query = request.query;
      const { from: fromDate, to: toDate } = query;
      const validCursor =
        query.cursor === undefined ||
        (query.group === 'categories'
          ? /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query.cursor)
          : /^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/.test(query.cursor));
      if (
        !validDates(fromDate, toDate) ||
        !validCursor ||
        (query.cursor !== undefined && query.ledger_version === undefined)
      )
        return sendProblem(reply, 400, 'validation_failed');
      return run(request, reply, request.params.space_id, async (trx, actorId) => {
        const result = await options.overview.reportInContext(
          trx,
          actorId,
          request.params.space_id,
          query,
        );
        return result ? { ...result, asset: assetBody(result.asset) } : undefined;
      });
    },
  );
}
