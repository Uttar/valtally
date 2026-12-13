import { projectionReady } from './read-projections.js';
import {
  canonicalReportPostings,
  expensePosting,
  flowQuantity,
} from './projection-contributions.js';
// tenancy-family: ledger
import { categoryInBranch, categoryPath } from './category-tree.js';
import { ownerFilter } from './household-filters.js';
import { createHash } from 'node:crypto';
import { boundedJsonPage } from '../pagination.js';
import type { JournalQuery } from './workspace.js';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import { acquireLedgerReadLock } from './journal.js';
import {
  accountSelection,
  categorySelection,
  selectionIds,
  type ReportSelection,
} from './report-selection.js';

export interface JournalReportQuery extends ReportSelection {
  readonly report_exact_category_ids?: readonly string[] | undefined;
  readonly report_tag_id?: string | undefined;
  readonly report_untagged?: boolean | undefined;
  readonly asset_id: string;
  readonly account_id?: string | undefined;
  readonly category_id?: string | undefined;
  readonly include_subcategories?: boolean | undefined;
  readonly person_id?: string | undefined;
  readonly field_id?: string | undefined;
  readonly option_id?: string | undefined;
  readonly tag_id?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly group: 'categories' | 'months';
  readonly cursor?: string | undefined;
  readonly ledger_version?: string | undefined;
}

const reportProjectionModes = new WeakMap<Transaction<DatabaseSchema>, Map<string, boolean>>();

/** A continuation may not silently combine different financial revisions. */
export async function readReportVersion(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  expected?: string,
) {
  await acquireLedgerReadLock(trx, spaceId);
  const row = await trx
    .selectFrom('ledger_versions')
    .select('version')
    .select(projectionReady(trx, spaceId).as('projection_ready'))
    .where('financial_space_id', '=', spaceId)
    .executeTakeFirst();
  const modes = reportProjectionModes.get(trx) ?? new Map<string, boolean>();
  modes.set(spaceId, row?.projection_ready ?? false);
  reportProjectionModes.set(trx, modes);
  const version = String(row?.version ?? '0');
  if (expected !== undefined && expected !== version)
    throw new ConfigurationFailure('precondition_failed');
  return version;
}

// Names can change selection membership without changing financial revisions.
// All rename writers take the Ledger lock held by readReportVersion. Monotonic
// configuration reads need only aggregate versions, not names or financial payloads.
async function exportAccountVersion(trx: Transaction<DatabaseSchema>, spaceId: string) {
  return trx
    .selectFrom('accounts')
    .where('deleted_at', 'is', null)
    .select((eb) => [
      eb.fn.countAll<string>().as('count'),
      eb.fn.coalesce(eb.fn.sum<string>('version'), eb.val('0')).as('version'),
    ])
    .where('financial_space_id', '=', spaceId)
    .executeTakeFirstOrThrow();
}
async function exportCategoryVersion(trx: Transaction<DatabaseSchema>, spaceId: string) {
  return trx
    .selectFrom('categories')
    .select((eb) => [
      eb.fn.countAll<string>().as('count'),
      eb.fn.coalesce(eb.fn.sum<string>('version'), eb.val('0')).as('version'),
    ])
    .where('financial_space_id', '=', spaceId)
    .executeTakeFirstOrThrow();
}
async function exportTagVersion(trx: Transaction<DatabaseSchema>, spaceId: string) {
  return trx
    .selectFrom('tags')
    .select((eb) => [
      eb.fn.countAll<string>().as('count'),
      eb.fn.coalesce(eb.fn.sum<string>('version'), eb.val('0')).as('version'),
    ])
    .where('financial_space_id', '=', spaceId)
    .executeTakeFirstOrThrow();
}
export async function readExportSelectionVersion(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: JournalQuery,
  ledgerVersion: string,
  expected?: string,
  includeSummary = false,
  includeTagNames = false,
) {
  const { from: fromDate } = query;
  const configuration =
    includeSummary ||
    includeTagNames ||
    query.search ||
    query.tag ||
    query.include_subcategories ||
    query.category_ids ||
    query.exclude_category_ids
      ? [
          ...(includeSummary || query.search || query.include_subcategories
            ? [await exportAccountVersion(trx, spaceId)]
            : []),
          ...(query.search ||
          query.include_subcategories ||
          query.category_ids ||
          query.exclude_category_ids
            ? [await exportCategoryVersion(trx, spaceId)]
            : []),
          ...(includeTagNames || query.search || query.tag || query.include_subcategories
            ? [await exportTagVersion(trx, spaceId)]
            : []),
        ]
      : [];
  const version = createHash('sha256')
    .update(
      JSON.stringify([
        1,
        spaceId,
        ledgerVersion,
        query.account_id ?? null,
        selectionIds(query.account_ids),
        selectionIds(query.exclude_account_ids),
        selectionIds(query.category_ids),
        selectionIds(query.tag_ids),
        selectionIds(query.exclude_tag_ids),
        query.report_flows ?? false,
        query.asset_id ?? null,
        fromDate ?? null,
        query.to ?? null,
        query.kind ?? null,
        query.category_id ?? null,
        query.budget_id ?? null,
        query.budget_category_id ?? null,
        query.budget_year ?? null,
        query.resolved_budget_scopes ?? null,
        selectionIds(query.exclude_category_ids),
        query.uncategorized ?? null,
        query.include_transfer_fees ?? false,
        query.include_subcategories ?? false,
        query.tag_id ?? null,
        query.report_tag_id ?? null,
        query.report_untagged ?? false,
        query.report_exact_category_ids ?? null,
        query.person_id ?? null,
        query.field_id ?? null,
        query.option_id ?? null,
        query.tag ?? null,
        query.search ?? null,
        query.merchant ?? null,
        query.comment ?? null,
        query.participant_id ?? null,
        query.amount_min ?? null,
        query.amount_max ?? null,
        query.state ?? 'posted',
        query.order ?? 'desc',
        configuration,
      ]),
    )
    .digest('hex');
  if (expected !== undefined && expected !== version)
    throw new ConfigurationFailure('precondition_failed');
  return version;
}

/** Only predicates represented by exact buckets may bypass immutable history. */
function projectionReportSelection(query: object) {
  const supported = new Set([
    'from',
    'to',
    'asset_id',
    'account_id',
    'account_ids',
    'exclude_account_ids',
    'person_id',
    'category_id',
    'category_ids',
    'exclude_category_ids',
    'include_subcategories',
    'group',
    'cursor',
    'ledger_version',
  ]);
  return Object.entries(query).every(([key, value]) => value === undefined || supported.has(key));
}
function projectedReportCells(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: Omit<JournalReportQuery, 'asset_id'> & { readonly asset_id?: string | undefined },
) {
  let rows = trx
    .selectFrom('ledger_flow_day_totals as day')
    .innerJoin('accounts as a', (j) =>
      j.onRef('a.id', '=', 'day.account_id').on('a.financial_space_id', '=', spaceId),
    )
    .where('day.financial_space_id', '=', spaceId)
    .where('a.visibility', '=', 'user')
    .where('a.accounting_role', 'in', ['asset', 'liability'])
    .where(accountSelection(query, 'a.id'))
    .where(categorySelection(query, spaceId, 'day.category_id'))
    .where('day.effective_date', '<=', query.to ?? '9999-12-31')
    .where(projectionReady(trx, spaceId));
  if (query.asset_id) rows = rows.where('a.asset_id', '=', query.asset_id);
  if (query.account_id) rows = rows.where('a.id', '=', query.account_id);
  if (query.person_id) rows = rows.where(ownerFilter(trx, spaceId, query.person_id, 'a'));
  if (query.category_id)
    rows = rows.where((eb) =>
      query.include_subcategories
        ? categoryInBranch(spaceId, 'day.category_id', query.category_id!)
        : eb('day.category_id', '=', query.category_id!),
    );
  return rows
    .select([
      'day.effective_date',
      'day.asset_id',
      'day.category_id',
      'day.quantity',
      'day.row_count',
    ])
    .select(
      sql<
        'opening' | 'income' | 'expense' | 'transfer'
      >`CASE WHEN day.flow_kind='transfer_fee' THEN 'transfer' ELSE day.flow_kind END`.as(
        'entry_kind',
      ),
    )
    .select(sql<boolean>`day.flow_kind IN ('expense','transfer_fee')`.as('is_expense'));
}
/** Route under the existing Ledger read lock; projected money repeats its statement guard. */
function aggregateReportCells(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: Omit<JournalReportQuery, 'asset_id'> & { readonly asset_id?: string | undefined },
) {
  const useProjection =
    projectionReportSelection(query) && reportProjectionModes.get(trx)?.get(spaceId) === true;
  const canonical = canonicalReportPostings(trx, spaceId, query)
    .select(['r.effective_date', 'p.asset_id', 'allocation.category_id'])
    .select(flowQuantity().as('quantity'))
    .select(sql<string>`1::bigint`.as('row_count'))
    .select('r.entry_kind')
    .select(expensePosting().as('is_expense'));
  // readReportVersion holds the shared Ledger lock across this unit. Rebuilds
  // and financial writers require its exclusive counterpart, so readiness cannot
  // change between that routing read and this statement's own version guard.
  return trx
    .with('aggregate_report_cells', () =>
      useProjection ? projectedReportCells(trx, spaceId, query) : canonical,
    )
    .selectFrom('aggregate_report_cells as flow');
}

/** Exact same allocation and fee-account scope as report aggregation, for source drilldown. */
export function reportFlowPostings(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: Omit<JournalReportQuery, 'asset_id' | 'group'> & {
    readonly asset_id?: string | undefined;
  },
) {
  let rows = canonicalReportPostings(trx, spaceId, { ...query, group: 'months' })
    .where('r.effective_date', '>=', query.from ?? '0001-01-01')
    .where(
      sql<boolean>`(r.entry_kind IN ('expense','income') OR (r.entry_kind = 'transfer' AND r.fee_quantity IS NOT NULL AND p.posting_index = CASE WHEN r.execution_source_asset_id IS NULL THEN 2 ELSE 4 END))`,
    );
  if (query.report_exact_category_ids !== undefined)
    rows = query.report_exact_category_ids.length
      ? rows.where('allocation.category_id', 'in', [...query.report_exact_category_ids])
      : rows.where(sql<boolean>`false`);
  return rows;
}

async function reportAccountExists(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  accountId: string,
) {
  return (
    (await trx
      .selectFrom('accounts')
      .where('deleted_at', 'is', null)
      .select('id')
      .where('financial_space_id', '=', spaceId)
      .where('id', '=', accountId)
      .where('visibility', '=', 'user')
      .executeTakeFirst()) !== undefined
  );
}

function reportTotalsQuery(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: JournalReportQuery,
) {
  const { from: fromDate } = query;
  const start = fromDate ?? '0001-01-01';
  return aggregateReportCells(trx, spaceId, query).select((eb) => [
    eb.fn
      .coalesce(
        eb.fn
          .sum<string>(sql<string>`flow.quantity`)
          .filterWhere('flow.effective_date', '<', start),
        eb.val('0'),
      )
      .as('opening'),
    eb.fn
      .coalesce(
        eb.fn
          .sum<string>(sql<string>`flow.quantity`)
          .filterWhere('flow.effective_date', '>=', start),
        eb.val('0'),
      )
      .as('change'),
    eb.fn.coalesce(eb.fn.sum<string>(sql<string>`flow.quantity`), eb.val('0')).as('closing'),
    eb.fn
      .coalesce(
        eb.fn
          .sum<string>(sql<string>`flow.quantity`)
          .filterWhere('flow.effective_date', '>=', start)
          .filterWhere('flow.entry_kind', '=', 'income'),
        eb.val('0'),
      )
      .as('income'),
    eb.fn
      .coalesce(
        eb.fn
          .sum<string>(sql<string>`flow.quantity`)
          .filterWhere('flow.effective_date', '>=', start)
          .filterWhere(sql<boolean>`flow.is_expense`),
        eb.val('0'),
      )
      .as('expense'),
  ]);
}

async function reportTotals(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: JournalReportQuery,
) {
  const row = await reportTotalsQuery(trx, spaceId, query).executeTakeFirstOrThrow();
  return { ...row, expense: String(-BigInt(row.expense)) };
}

/** Totals and category page share one bounded Ledger scan, including opening history. */
async function categoryReport(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: JournalReportQuery,
) {
  const rows = await reportTotalsQuery(trx, spaceId, query)
    .select('flow.category_id as id')
    .select((eb) => eb.fn<number>('grouping', ['flow.category_id']).as('total_group'))
    .select(
      sql<
        string | null
      >`CASE WHEN GROUPING(flow.category_id) = 1 THEN NULL ELSE ${categoryPath(spaceId, 'flow.category_id')} END`.as(
        'name',
      ),
    )
    .groupBy(sql`GROUPING SETS ((flow.category_id), ())`)
    .having((eb) =>
      eb.or([
        eb(eb.fn<number>('grouping', ['flow.category_id']), '=', 1),
        eb.and([
          eb(
            eb.fn
              .sum<string>('flow.row_count')
              .filterWhere('flow.effective_date', '>=', query.from ?? '0001-01-01')
              .filterWhere(sql<boolean>`flow.is_expense`),
            '>',
            '0',
          ),
          ...(query.cursor ? [eb('flow.category_id', '>', query.cursor)] : []),
        ]),
      ]),
    )
    .orderBy('total_group', 'desc')
    .orderBy('flow.category_id')
    .limit(52)
    .execute();
  const total = rows.find((row) => row.total_group === 1);
  if (!total) throw new Error('report totals unavailable');
  return {
    totals: {
      opening: total.opening,
      change: total.change,
      closing: total.closing,
      income: total.income,
      expense: String(-BigInt(total.expense)),
    },
    categories: rows
      .filter((row) => row.total_group === 0)
      .map((row) => ({ id: row.id, name: row.name, expense: String(-BigInt(row.expense)) })),
  };
}

async function monthRows(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: JournalReportQuery,
  opening: string,
) {
  const { from: fromDate } = query;
  let start = fromDate ?? '0001-01-01';
  if (query.cursor) {
    if (query.cursor === '9999-12') return [];
    const next = new Date(`${query.cursor}-01T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const cursorStart = next.toISOString().slice(0, 10);
    if (cursorStart > start) start = cursorStart;
    if (start !== '0001-01-01') {
      const previous = new Date(`${start}T00:00:00Z`);
      previous.setUTCDate(previous.getUTCDate() - 1);
      opening = (
        await reportTotals(trx, spaceId, {
          ...query,
          to: previous.toISOString().slice(0, 10),
          from: undefined,
        })
      ).closing;
    }
  }
  // Read the preceding balance once, then accumulate at most 51 monthly sums under
  // the same Ledger lock. Continuation never starts a cumulative balance at zero.
  const rows = await aggregateReportCells(trx, spaceId, query)
    .where('flow.effective_date', '>=', start)
    .select((eb) => [
      eb.fn<string>('to_char', [eb.ref('flow.effective_date'), eb.val('YYYY-MM')]).as('month'),
      eb.fn.sum<string>(sql<string>`flow.quantity`).as('change'),
      eb.fn
        .coalesce(
          eb.fn
            .sum<string>(sql<string>`flow.quantity`)
            .filterWhere('flow.entry_kind', '=', 'income'),
          eb.val('0'),
        )
        .as('income'),
      eb.fn
        .coalesce(
          eb.fn.sum<string>(sql<string>`flow.quantity`).filterWhere(sql<boolean>`flow.is_expense`),
          eb.val('0'),
        )
        .as('expense'),
    ])
    .groupBy('month')
    .orderBy('month')
    .limit(51)
    .execute();
  let closing = BigInt(opening);
  return rows.map((row) => {
    closing += BigInt(row.change);
    return { ...row, expense: String(-BigInt(row.expense)), closing: String(closing) };
  });
}

export async function readJournalReport(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: JournalReportQuery,
) {
  const ledgerVersion = await readReportVersion(trx, spaceId, query.ledger_version);
  if (query.account_id && !(await reportAccountExists(trx, spaceId, query.account_id)))
    return undefined;
  const category =
    query.group === 'categories' ? await categoryReport(trx, spaceId, query) : undefined;
  const totals = category?.totals ?? (await reportTotals(trx, spaceId, query));
  const categories = category?.categories ?? [];
  const months =
    query.group === 'months' ? await monthRows(trx, spaceId, query, totals.opening) : [];
  return {
    ledgerVersion,
    totals,
    categories: categories
      .slice(0, 50)
      .map((row) => ({ id: row.id!, name: row.name, expense: row.expense })),
    months: months.slice(0, 50),
    nextCursor:
      categories.length > 50 ? categories[49]!.id : months.length > 50 ? months[49]!.month : null,
  };
}

/** Aggregate current flows in Ledger before Reporting applies reference valuation. */
export async function readAnalysisFlows(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: Omit<JournalReportQuery, 'asset_id' | 'group'> & {
    readonly asset_id?: string | undefined;
  },
) {
  const ledgerVersion = await readReportVersion(trx, spaceId);
  const flows = aggregateReportCells(trx, spaceId, { ...query, group: 'months' })
    .where('flow.effective_date', '>=', query.from ?? '0001-01-01')
    .where(sql<boolean>`(flow.entry_kind IN ('expense','income') OR flow.is_expense)`)
    .select(['flow.asset_id', 'flow.category_id as id'])
    .select(
      sql<
        'expense' | 'income'
      >`CASE WHEN flow.entry_kind = 'transfer' THEN 'expense' ELSE flow.entry_kind END`.as(
        'entry_kind',
      ),
    )
    .select((eb) => [
      eb.fn<string>('to_char', [eb.ref('flow.effective_date'), eb.val('YYYY-MM')]).as('month'),
      eb.fn<string>('to_char', [eb.ref('flow.effective_date'), eb.val('YYYY-MM-DD')]).as('date'),
      eb.fn.sum<string>(sql<string>`flow.quantity`).as('atoms'),
    ])
    .groupBy(['flow.asset_id', 'flow.category_id', 'month', 'date'])
    .groupBy(sql`CASE WHEN flow.entry_kind = 'transfer' THEN 'expense' ELSE flow.entry_kind END`);
  // A category's ancestor path is independent of its dates/assets. Resolve it
  // once per category after aggregation rather than once for every daily cell.
  const rows = await trx
    .with(
      (cte) => cte('analysis_flows').materialized(),
      () => flows,
    )
    .with(
      (cte) => cte('analysis_category_ids').materialized(),
      (db) => db.selectFrom('analysis_flows').select('id').distinct(),
    )
    .with(
      (cte) => cte('analysis_category_names').materialized(),
      (db) =>
        db
          .selectFrom('analysis_category_ids')
          .select('id')
          .select(categoryPath(spaceId, 'analysis_category_ids.id').as('name')),
    )
    .selectFrom('analysis_flows as flow')
    .leftJoin('analysis_category_names as names', 'names.id', 'flow.id')
    .selectAll('flow')
    .select(sql<string>`names.name`.as('name'))
    .orderBy('flow.date')
    .orderBy('flow.id')
    .orderBy('flow.asset_id')
    .orderBy('flow.entry_kind')
    .execute();
  return { ledgerVersion, rows };
}

/** Group selected expense allocations by each current revision tag, before valuation. */
export async function readAnalysisTagExpenses(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: Omit<JournalReportQuery, 'asset_id' | 'group'> & {
    readonly asset_id?: string | undefined;
  },
  cursor?: string,
) {
  const flows = canonicalReportPostings(trx, spaceId, { ...query, group: 'months' })
    .where('r.effective_date', '>=', query.from ?? '0001-01-01')
    .where(expensePosting())
    .select(['r.id as revision_id', 'r.effective_date', 'p.asset_id', 'allocation.category_id'])
    .select(flowQuantity().as('quantity'));
  const base = () =>
    trx
      .with(
        (cte) => cte('analysis_tag_flows').materialized(),
        () => flows,
      )
      .selectFrom('analysis_tag_flows as flow')
      .leftJoin('journal_revision_tags as report_tag', (join) =>
        join
          .onRef('report_tag.revision_id', '=', 'flow.revision_id')
          .on('report_tag.financial_space_id', '=', spaceId),
      )
      .leftJoin('tags as label', (join) =>
        join
          .onRef('label.id', '=', 'report_tag.tag_id')
          .on('label.financial_space_id', '=', spaceId),
      );
  let choices = base().select(['label.id', 'label.name']).distinct();
  if (cursor) {
    const after = await trx
      .selectFrom('tags')
      .select(['id', 'name'])
      .where('financial_space_id', '=', spaceId)
      .where('id', '=', cursor)
      .executeTakeFirst();
    if (!after) throw new ConfigurationFailure('precondition_failed');
    const { name, id } = after;
    choices = choices.where((eb) =>
      eb.or([
        eb('label.name', '>', name),
        eb.and([eb('label.name', '=', name), eb('label.id', '>', id)]),
        eb('label.id', 'is', null),
      ]),
    );
  }
  const page = await choices.orderBy('label.name').orderBy('label.id').limit(51).execute();
  const selected = boundedJsonPage(page.slice(0, 50), 850000);
  if (page.length && !selected.length) throw new Error('report tag row exceeds response bound');
  const last = selected.at(-1);
  const nextCursor = page.length > selected.length ? (last?.id ?? null) : null;
  if (!selected.length) return { rows: [], nextCursor };
  const ids = selected.flatMap((row) => (row.id ? [row.id] : []));
  const includeUntagged = selected.some((row) => row.id === null);
  const rows = await base()
    .where((eb) =>
      eb.or([
        ...(ids.length ? [eb('label.id', 'in', ids)] : []),
        ...(includeUntagged ? [eb('label.id', 'is', null)] : []),
      ]),
    )
    .select(['flow.asset_id', 'flow.category_id', 'label.id', 'label.name'])
    .select((eb) => [
      eb.fn<string>('to_char', [eb.ref('flow.effective_date'), eb.val('YYYY-MM')]).as('month'),
      eb.fn.sum<string>('flow.quantity').as('atoms'),
    ])
    .groupBy(['flow.asset_id', 'flow.category_id', 'label.id', 'label.name', 'month'])
    .orderBy('label.name')
    .orderBy('label.id')
    .orderBy('month')
    .execute();
  return { rows, nextCursor };
}

export interface ReportAmountRate {
  readonly assetId: string;
  readonly numerator: string;
  readonly denominator: string;
}

/** Order a bounded page by the exact selected report contribution, with missing rates last. */
export async function readReportAmountKeys(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: JournalQuery,
  rates: readonly ReportAmountRate[],
  after?: { readonly atoms: string | null; readonly date: string; readonly id: string },
) {
  let flows = reportFlowPostings(trx, spaceId, query);
  if (query.kind === 'income') flows = flows.where('r.entry_kind', '=', 'income');
  if (query.kind === 'expense') flows = flows.where(expensePosting());
  if (query.report_tag_id)
    flows = flows.where((eb) =>
      eb.exists(
        trx
          .selectFrom('journal_revision_tags as sorted_tag')
          .select('sorted_tag.id')
          .where('sorted_tag.financial_space_id', '=', spaceId)
          .where('sorted_tag.revision_id', '=', eb.ref('r.id'))
          .where('sorted_tag.tag_id', '=', query.report_tag_id!),
      ),
    );
  if (query.report_untagged)
    flows = flows.where((eb) =>
      eb.not(
        eb.exists(
          trx
            .selectFrom('journal_revision_tags as sorted_tag')
            .select('sorted_tag.id')
            .where('sorted_tag.financial_space_id', '=', spaceId)
            .where('sorted_tag.revision_id', '=', eb.ref('r.id')),
        ),
      ),
    );
  const input = flows
    .select(['r.id as revision_id', 'r.effective_date', 'p.asset_id'])
    .select(flowQuantity().as('quantity'));
  const rateValues = JSON.stringify(
    Object.fromEntries(
      rates.map((rate) => [
        rate.assetId,
        {
          numerator: rate.numerator,
          denominator: rate.denominator,
        },
      ]),
    ),
  );
  const ratePart = (part: 'numerator' | 'denominator') =>
    sql`(report_rates.rate_map -> flow.asset_id::text ->> ${part})::numeric`;
  const numerator = sql`abs(sum(flow.quantity)) * (${ratePart('numerator')})`;
  const denominator = ratePart('denominator');
  const quotient = sql`div(${numerator}, ${denominator})`;
  const remainder = sql`mod(${numerator}, ${denominator})`;
  const amount = sql`(${quotient} + CASE WHEN ${remainder} * 2 > ${denominator} OR (${remainder} * 2 = ${denominator} AND mod(${quotient}, 2) <> 0) THEN 1 ELSE 0 END)`;
  let rows = trx
    .with(
      (cte) => cte('report_amount_rates').materialized(),
      (db) => db.selectNoFrom(sql`${rateValues}::jsonb`.as('rate_map')),
    )
    .with(
      (cte) => cte('report_amount_flows').materialized(),
      () => input,
    )
    .selectFrom('report_amount_flows as flow')
    .crossJoin('report_amount_rates as report_rates')
    .innerJoin('journal_entries as amount_entry', (join) =>
      join
        .onRef('amount_entry.current_revision_id', '=', 'flow.revision_id')
        .on('amount_entry.financial_space_id', '=', spaceId),
    )
    .select(['amount_entry.id', 'flow.asset_id'])
    .select(sql<string>`flow.effective_date::text`.as('date'))
    .select(sql<string | null>`${amount}::text`.as('atoms'))
    .groupBy(['amount_entry.id', 'flow.effective_date', 'flow.asset_id', 'report_rates.rate_map']);
  if (after) {
    const tied = sql<boolean>`(flow.effective_date < ${after.date}::date OR (flow.effective_date = ${after.date}::date AND amount_entry.id < ${after.id}::uuid))`;
    rows = rows.having(
      after.atoms === null
        ? sql<boolean>`${amount} IS NULL AND ${tied}`
        : sql<boolean>`(${amount} IS NULL OR ${amount} ${query.order === 'asc' ? sql`>` : sql`<`} ${after.atoms}::numeric OR (${amount} = ${after.atoms}::numeric AND ${tied}))`,
    );
  }
  return rows
    .orderBy(sql`${amount} IS NULL`, 'asc')
    .orderBy(amount, query.order ?? 'desc')
    .orderBy('flow.effective_date', 'desc')
    .orderBy('amount_entry.id', 'desc')
    .limit(query.limit + 1)
    .execute();
}
