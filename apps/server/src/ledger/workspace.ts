import { budgetTotal } from './budget-actuals.js';
import { expensePosting } from './projection-contributions.js';
import { projectionReady, readProjectionReady } from './read-projections.js';
import { projectedSummaryPostings } from './read-projection-queries.js';
import {
  boundedCurrentRevisionIds,
  currentPostedRevisions,
  currentRevisionIds,
  spacePostings,
} from './current-revisions.js';
import {
  accountSelection,
  categorySelection,
  tagSelection,
  type ReportSelection,
} from './report-selection.js';
import { reportFlowPostings } from './reports.js';
import { revisionFee } from './transfer-fee.js';
import { readCategoryBranchIds } from './category-tree.js';
import { readRevisionItemsBatch } from './transaction-items.js';
// tenancy-family: ledger
import { ownerFilter, fieldFilter } from './household-filters.js';
import { sql, type Transaction, type Expression } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { readJournalPageRelations } from './journal-page.js';
import type { DatabaseSchema } from '../database.js';
import type { AssetsService } from '../assets/service.js';
import { readRevisionFieldsBatch } from './transaction-fields.js';
import { boundedJsonPage } from '../pagination.js';
import { acquireLedgerReadLock } from './journal.js';
import { formatAtomicQuantity, parseCanonicalQuantity } from './opening-amount.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import { catalogProvider } from './service-catalog.js';
import type { AccountGroup } from './account-groups.js';

export interface JournalQuery extends ReportSelection {
  readonly report_tag_id?: string | undefined;
  readonly report_untagged?: boolean | undefined;
  readonly report_exact_category_ids?: readonly string[] | undefined;
  readonly report_flows?: boolean | undefined;
  readonly budget_id?: string | undefined;
  readonly budget_category_id?: string | undefined;
  readonly budget_year?: string | undefined;
  readonly resolved_budget_scopes?:
    readonly { from: string; to: string; categories: readonly string[] }[] | undefined;
  readonly state?: 'posted' | 'deleted' | undefined;
  readonly limit: number;
  readonly cursor?: string | undefined;
  readonly account_id?: string | undefined;
  readonly asset_id?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly kind?: 'opening' | 'expense' | 'income' | 'transfer' | undefined;
  readonly category_id?: string | undefined;
  readonly include_subcategories?: boolean | undefined;
  readonly exclude_category_ids?: string | undefined;
  readonly uncategorized?: boolean | undefined;
  readonly include_transfer_fees?: boolean | undefined;
  readonly person_id?: string | undefined;
  readonly field_id?: string | undefined;
  readonly option_id?: string | undefined;
  readonly tag_id?: string | undefined;
  readonly tag?: string | undefined;
  readonly search?: string | undefined;
  readonly merchant?: string | undefined;
  readonly comment?: string | undefined;
  readonly participant_id?: string | undefined;
  readonly amount_min?: string | undefined;
  readonly amount_max?: string | undefined;
  readonly order?: 'asc' | 'desc' | undefined;
  readonly summary_cursor?: string | undefined;
  readonly value_summary?: boolean | undefined;
  readonly ledger_version?: string | undefined;
  readonly selection_version?: string | undefined;
}

function simpleJournalSelection(query: JournalQuery, hasEntrySelection = false) {
  return (
    !hasEntrySelection &&
    query.state !== 'deleted' &&
    !query.kind &&
    !query.category_id &&
    !query.category_ids &&
    !query.tag_ids &&
    !query.exclude_tag_ids &&
    !query.report_flows &&
    !query.report_tag_id &&
    !query.report_untagged &&
    query.report_exact_category_ids === undefined &&
    !query.resolved_budget_scopes &&
    !query.exclude_category_ids &&
    query.uncategorized === undefined &&
    !query.field_id &&
    !query.option_id &&
    !query.tag_id &&
    !query.tag &&
    !query.search &&
    !query.merchant &&
    !query.comment &&
    !query.participant_id &&
    query.amount_min === undefined &&
    query.amount_max === undefined
  );
}

/** Single-category pages have an indexed revision predicate. Matching still uses current revisions. */
function boundedJournalPageSelection(query: JournalQuery, hasEntrySelection = false) {
  return (
    simpleJournalSelection(query, hasEntrySelection) ||
    Boolean(
      query.category_id &&
      simpleJournalSelection({ ...query, category_id: undefined }, hasEntrySelection),
    )
  );
}

/** Current membership is resolved once; metadata no longer needs an entry join. */
function currentOperations(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  state: 'posted' | 'deleted' = 'posted',
  boundedPage = false,
) {
  return trx
    .selectFrom('journal_entry_revisions as r')
    .where('r.financial_space_id', '=', financialSpaceId)
    .where('r.state', '=', state)
    .where((eb) =>
      boundedPage
        ? sql<boolean>`true`
        : sql<boolean>`${eb('r.id', 'in', currentRevisionIds(trx, financialSpaceId))} IS TRUE`,
    )
    .leftJoin('categories as c', (join) =>
      join
        .on('c.financial_space_id', '=', financialSpaceId)
        .onRef('c.id', '=', 'r.transaction_category_id'),
    );
}

function userLegsInSpace(trx: Transaction<DatabaseSchema>, financialSpaceId: string) {
  return trx
    .selectFrom('postings as leg')
    .innerJoin('accounts as account', (join) =>
      join
        .onRef('account.financial_space_id', '=', 'leg.financial_space_id')
        .onRef('account.id', '=', 'leg.account_id')
        .on('account.visibility', '=', 'user')
        .on('account.accounting_role', 'in', ['asset', 'liability']),
    )
    .where('leg.financial_space_id', '=', financialSpaceId);
}
function revisionTagsInSpace(trx: Transaction<DatabaseSchema>, financialSpaceId: string) {
  return trx
    .selectFrom('journal_revision_tags as rt')
    .innerJoin('tags as tag', (join) =>
      join
        .onRef('tag.financial_space_id', '=', 'rt.financial_space_id')
        .onRef('tag.id', '=', 'rt.tag_id'),
    )
    .where('rt.financial_space_id', '=', financialSpaceId);
}
function revisionTags(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  revision: Expression<string>,
) {
  return revisionTagsInSpace(trx, financialSpaceId).where('rt.revision_id', '=', revision);
}

function budgetAllocations(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  revision: Expression<string>,
  query: JournalQuery,
) {
  return trx
    .selectFrom('postings as bp')
    .innerJoin('category_backing_accounts as bc', (j) =>
      j
        .onRef('bc.financial_space_id', '=', 'bp.financial_space_id')
        .onRef('bc.account_id', '=', 'bp.account_id'),
    )
    .innerJoin('categories as budget_category', (j) =>
      j
        .onRef('budget_category.financial_space_id', '=', 'bc.financial_space_id')
        .onRef('budget_category.id', '=', 'bc.category_id'),
    )
    .where('bp.financial_space_id', '=', spaceId)
    .where('bp.revision_id', '=', revision)
    .where(
      query.resolved_budget_scopes
        ? sql<boolean>`EXISTS (SELECT 1 FROM jsonb_array_elements(${JSON.stringify(query.resolved_budget_scopes)}::jsonb) AS scope WHERE r.effective_date >= (scope->>'from')::date AND r.effective_date <= (scope->>'to')::date AND (scope->'categories') ? bc.category_id::text)`
        : sql<boolean>`false`,
    );
}

function selectedJournalLegs(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: JournalQuery,
) {
  let legs = userLegsInSpace(trx, spaceId)
    .select('leg.revision_id')
    .where(accountSelection(query, 'leg.account_id'));
  if (query.account_id) legs = legs.where('leg.account_id', '=', query.account_id);
  if (query.asset_id) legs = legs.where('leg.asset_id', '=', query.asset_id);
  if (query.person_id) legs = legs.where(ownerFilter(trx, spaceId, query.person_id, 'account'));
  return legs;
}
function currentJournalCandidateIds(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: JournalQuery,
  candidates: readonly { id: string; revision_id: string }[],
) {
  if (!candidates.length) return Promise.resolve(new Set<string>());
  const revisions = candidates.map((r) => r.revision_id);
  let current = boundedCurrentRevisionIds(
    trx,
    spaceId,
    candidates.map((r) => r.id),
    revisions,
  );
  if (
    query.account_id ||
    query.account_ids ||
    query.exclude_account_ids ||
    query.asset_id ||
    query.person_id
  ) {
    const legs = selectedJournalLegs(trx, spaceId, query).where('leg.revision_id', 'in', revisions);
    current = current.where(
      (eb) => sql<boolean>`${eb('page_entry.current_revision_id', 'in', legs)} IS TRUE`,
    );
  }
  return current.execute().then((rows) => new Set(rows.map((r) => r.current_revision_id)));
}

/**
 * Each nonempty, unallocated income/expense day contains at least one such
 * current transaction. For a first page without other filters the first limit+1
 * dates cover the page and its continuation. The normal revision and allocation
 * checks below still select the actual rows, including ties on the same day.
 */
async function unassignedPageDays(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: JournalQuery,
  limit: number,
) {
  if (
    !query.uncategorized ||
    query.cursor ||
    query.account_id ||
    query.account_ids ||
    query.exclude_account_ids ||
    query.asset_id ||
    query.person_id ||
    !simpleJournalSelection({ ...query, uncategorized: undefined }) ||
    !(await readProjectionReady(trx, spaceId))
  )
    return undefined;
  const days = await trx
    .selectFrom('ledger_flow_day_totals')
    .where('financial_space_id', '=', spaceId)
    .where(projectionReady(trx, spaceId))
    .where('category_id', 'is', null)
    .where('flow_kind', 'in', ['income', 'expense'])
    .where('row_count', '>', '0')
    .where('effective_date', '>=', query.from ?? '0001-01-01')
    .where('effective_date', '<=', query.to ?? '9999-12-31')
    .select(sql<string>`effective_date::text`.as('day'))
    .distinct()
    .orderBy('day', query.order ?? 'desc')
    .limit(limit + 1)
    .execute();
  return days.map((row) => row.day);
}

/** One current-operation relation, filtered before paging; every financial table stays in Ledger. */
export async function readJournal(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  query: JournalQuery,
  assets: Pick<AssetsService, 'readAsset' | 'readAssets'>,
  options: {
    readonly summary: boolean;
    readonly export?: boolean;
    readonly entryIds?: readonly string[];
    readonly valueSummary?: boolean;
  } = { summary: true },
) {
  await acquireLedgerReadLock(trx, financialSpaceId);
  const { from: fromDate, to: toDate } = query;
  const limit = Math.max(1, Math.min(options.export ? 1000 : 200, query.limit));
  const days =
    options.summary || options.entryIds
      ? undefined
      : await unassignedPageDays(trx, financialSpaceId, query, limit);
  const boundedPage =
    days !== undefined || boundedJournalPageSelection(query, options.entryIds !== undefined);
  let matching = currentOperations(trx, financialSpaceId, query.state, boundedPage).where(
    tagSelection(query, financialSpaceId, 'r.id'),
  );
  if (days)
    matching = days.length
      ? matching.where('r.effective_date', 'in', days)
      : matching.where(sql<boolean>`false`);
  let categorySummaryMatching: typeof matching | undefined;
  if (query.report_flows || query.report_exact_category_ids !== undefined)
    matching = matching.where(
      'r.id',
      'in',
      reportFlowPostings(trx, financialSpaceId, query).select('r.id'),
    );
  if (
    boundedPage &&
    (query.account_id ||
      query.account_ids ||
      query.exclude_account_ids ||
      query.asset_id ||
      query.person_id)
  )
    matching = matching.where((eb) => eb.exists(selectedJournalLegs(trx, financialSpaceId, query)));
  let minimum: bigint | undefined;
  let maximum: bigint | undefined;
  if (query.amount_min !== undefined || query.amount_max !== undefined) {
    const asset = query.asset_id
      ? await assets.readAsset(trx, { financialSpaceId, id: query.asset_id })
      : undefined;
    if (!asset) throw new ConfigurationFailure('validation_failed');
    const bound = (value: string | undefined) => {
      if (value === undefined) return undefined;
      const parsed = parseCanonicalQuantity(value, asset.decimalPlaces);
      if (!parsed.ok || parsed.atoms < 0n) throw new ConfigurationFailure('validation_failed');
      return parsed.atoms;
    };
    minimum = bound(query.amount_min);
    maximum = bound(query.amount_max);
    if (minimum !== undefined && maximum !== undefined && minimum > maximum)
      throw new ConfigurationFailure('validation_failed');
  }
  for (const column of ['merchant', 'comment'] as const) {
    const value = query[column];
    if (value)
      matching = matching.where(`r.${column}`, 'ilike', `%${value.replace(/[\\%_]/g, '\\$&')}%`);
  }
  if (query.participant_id)
    matching = matching.where('r.participant_id', '=', query.participant_id);
  if (options.entryIds) matching = matching.where('r.journal_entry_id', 'in', options.entryIds);
  if (query.field_id || query.option_id)
    matching = matching.where(fieldFilter(trx, financialSpaceId, query.field_id, query.option_id));
  if (
    !boundedPage &&
    (query.account_id ||
      query.account_ids ||
      query.exclude_account_ids ||
      query.asset_id ||
      query.person_id)
  ) {
    let legRevisions = userLegsInSpace(trx, financialSpaceId)
      .select('leg.revision_id')
      .where(accountSelection(query, 'leg.account_id'))
      .$if(query.person_id !== undefined, (row) =>
        row.where(ownerFilter(trx, financialSpaceId, query.person_id!, 'account')),
      )
      .$if(query.account_id !== undefined, (row) =>
        row.where('leg.account_id', '=', query.account_id!),
      )
      .$if(query.asset_id !== undefined, (row) => row.where('leg.asset_id', '=', query.asset_id!));
    // Match the displayed net amount per user account, including a transfer's fee.
    // Compare atomic integers only, never quantities across currencies.
    if (minimum !== undefined || maximum !== undefined) {
      legRevisions = legRevisions.groupBy(['leg.revision_id', 'leg.account_id', 'leg.asset_id']);
      if (minimum !== undefined)
        legRevisions = legRevisions.having(
          sql<string>`abs(sum(leg.quantity))`,
          '>=',
          String(minimum),
        );
      if (maximum !== undefined)
        legRevisions = legRevisions.having(
          sql<string>`abs(sum(leg.quantity))`,
          '<=',
          String(maximum),
        );
    }
    matching = matching
      .where((eb) => eb.exists(legRevisions))
      .where(
        (eb) =>
          sql<boolean>`${eb(
            query.state === 'deleted'
              ? eb.ref('r.previous_revision_id').$castTo<string>()
              : eb.ref('r.id'),
            'in',
            legRevisions,
          )} IS TRUE`,
      );
  }
  if (fromDate) matching = matching.where('r.effective_date', '>=', fromDate);
  if (toDate) matching = matching.where('r.effective_date', '<=', toDate);
  if (query.kind)
    matching = matching.where((eb) =>
      query.kind === 'expense' && query.include_transfer_fees
        ? eb.or([
            eb('r.entry_kind', '=', 'expense'),
            eb.and([eb('r.entry_kind', '=', 'transfer'), eb('r.fee_quantity', 'is not', null)]),
          ])
        : eb('r.entry_kind', '=', query.kind!),
    );
  if (query.resolved_budget_scopes)
    matching = matching.where((eb) =>
      eb.exists(
        budgetAllocations(
          trx,
          financialSpaceId,
          query.state === 'deleted'
            ? eb.ref('r.previous_revision_id').$castTo<string>()
            : eb.ref('r.id'),
          query,
        ).select('bp.id'),
      ),
    );
  const excluded = query.exclude_category_ids?.split(',') ?? [];
  const excludedBranches = excluded.length
    ? await readCategoryBranchIds(trx, financialSpaceId, excluded)
    : [];
  if (query.uncategorized !== undefined || (!query.category_ids && excluded.length)) {
    matching = matching.where((eb) => {
      const allocated = trx
        .selectFrom('postings as uncategorized_p')
        .innerJoin('category_backing_accounts as uncategorized_c', (j) =>
          j
            .onRef('uncategorized_c.financial_space_id', '=', 'uncategorized_p.financial_space_id')
            .onRef('uncategorized_c.account_id', '=', 'uncategorized_p.account_id'),
        )
        .select('uncategorized_p.id')
        .where('uncategorized_p.financial_space_id', '=', financialSpaceId)
        .where(
          'uncategorized_p.revision_id',
          '=',
          query.state === 'deleted'
            ? eb.ref('r.previous_revision_id').$castTo<string>()
            : eb.ref('r.id'),
        );
      if (query.uncategorized === true)
        return eb.and([
          eb('r.entry_kind', 'in', ['expense', 'income']),
          // Retain a revision-key probe. A generic anti-join can repeatedly
          // scan all allocations of the space when there is no match.
          sql<boolean>`${eb.exists(allocated)} IS FALSE`,
        ]);
      return eb.exists(
        excludedBranches.length
          ? allocated.where('uncategorized_c.category_id', 'not in', excludedBranches)
          : allocated,
      );
    });
  }
  if (query.category_id || query.category_ids) {
    const categoryIds = query.category_id
      ? query.include_subcategories
        ? await readCategoryBranchIds(trx, financialSpaceId, [query.category_id])
        : [query.category_id]
      : undefined;
    const canonicalCategoryMatching = matching.where((eb) => {
      const allocated = eb.exists(
        trx
          .selectFrom('postings as cp')
          .innerJoin('category_backing_accounts as cb', (j) =>
            j
              .onRef('cb.financial_space_id', '=', 'cp.financial_space_id')
              .onRef('cb.account_id', '=', 'cp.account_id'),
          )
          .select('cp.id')
          .where('cp.financial_space_id', '=', financialSpaceId)
          .where(
            'cp.revision_id',
            '=',
            query.state === 'deleted'
              ? eb.ref('r.previous_revision_id').$castTo<string>()
              : eb.ref('r.id'),
          )
          .where(categorySelection(query, financialSpaceId, 'cb.category_id'))
          .where((b) =>
            categoryIds === undefined
              ? b.val(true)
              : categoryIds.length
                ? b('cb.category_id', 'in', categoryIds)
                : b.val(false),
          ),
      );
      return allocated;
    });
    if (boundedPage) {
      categorySummaryMatching = canonicalCategoryMatching;
      const categoryAccounts = trx
        .selectFrom('category_backing_accounts')
        .select('account_id')
        .where('financial_space_id', '=', financialSpaceId)
        .where(categorySelection(query, financialSpaceId, 'category_id'))
        .where((eb) =>
          categoryIds === undefined
            ? eb.val(true)
            : categoryIds.length
              ? eb('category_id', 'in', categoryIds)
              : eb.val(false),
        );
      matching = matching.where(
        (eb) =>
          sql<boolean>`${eb.exists(
            trx
              .selectFrom('postings as bounded_category_posting')
              .select('bounded_category_posting.id')
              .where('bounded_category_posting.financial_space_id', '=', financialSpaceId)
              .where('bounded_category_posting.revision_id', '=', eb.ref('r.id'))
              .where(
                (b) =>
                  sql<boolean>`${b('bounded_category_posting.account_id', 'in', categoryAccounts)} IS TRUE`,
              )
              // Preserve the correlated point probe rather than an alternative hashed
              // SubPlan that would read every historical posting in this category.
              .offset(0),
          )} IS TRUE`,
      );
    } else matching = canonicalCategoryMatching;
  }

  if (query.tag_id)
    matching = matching.where((eb) =>
      eb.exists(
        revisionTags(trx, financialSpaceId, eb.ref('r.id'))
          .select('rt.id')
          .where('rt.tag_id', '=', query.tag_id!),
      ),
    );
  if (query.report_tag_id)
    matching = matching.where((eb) =>
      eb.exists(
        revisionTags(trx, financialSpaceId, eb.ref('r.id'))
          .select('rt.id')
          .where('rt.tag_id', '=', query.report_tag_id!),
      ),
    );
  if (query.report_untagged)
    matching = matching.where((eb) =>
      eb.not(eb.exists(revisionTags(trx, financialSpaceId, eb.ref('r.id')).select('rt.id'))),
    );
  if (query.tag)
    matching = matching.where((eb) =>
      eb.exists(
        revisionTags(trx, financialSpaceId, eb.ref('r.id'))
          .select('rt.id')
          .where('tag.name', '=', query.tag!),
      ),
    );
  if (query.search) {
    const pattern = `%${query.search.replace(/[\\%_]/g, '\\$&')}%`;
    const accountNameRevisions = userLegsInSpace(trx, financialSpaceId)
      .select('leg.revision_id')
      .where('account.name', 'ilike', pattern);
    const tagNameRevisions = revisionTagsInSpace(trx, financialSpaceId)
      .select('rt.revision_id')
      .where('tag.name', 'ilike', pattern);
    matching = matching.where((eb) =>
      eb.or([
        eb('r.merchant', 'ilike', pattern),
        eb('r.comment', 'ilike', pattern),
        eb('c.name', 'ilike', pattern),
        eb(
          query.state === 'deleted'
            ? eb.ref('r.previous_revision_id').$castTo<string>()
            : eb.ref('r.id'),
          'in',
          accountNameRevisions,
        ),
        eb('r.id', 'in', tagNameRevisions),
      ]),
    );
  }
  let pageQuery = matching
    .select([
      'r.journal_entry_id as id',
      'r.id as revision_id',
      'r.entry_kind as kind',
      'r.merchant',
      'r.comment',
      'r.fee_quantity',
      'r.fee_asset_id',
      'r.fee_category_id',
      'r.fee_included_in_source',
      'r.state',
      'r.participant_id',
      'c.id as category_id',
      'c.name as category_name',
      'c.icon as category_icon',
      'c.color as category_color',
    ])
    .select((eb) => [
      (query.state === 'deleted'
        ? eb.ref('r.previous_revision_id').$castTo<string>()
        : eb.ref('r.id')
      ).as('financial_revision_id'),
      eb.cast<string>('r.effective_date', 'text').as('effective_date'),
      jsonArrayFrom(
        budgetAllocations(
          trx,
          financialSpaceId,
          query.state === 'deleted'
            ? eb.ref('r.previous_revision_id').$castTo<string>()
            : eb.ref('r.id'),
          query,
        )
          .select('bp.asset_id')
          .select(budgetTotal('bp.quantity', 'budget_category.direction').as('quantity'))
          .groupBy('bp.asset_id'),
      ).as('budget_amounts'),
    ]);
  const [cursorDate, cursorId] = query.cursor?.split(':') ?? [];
  if (cursorDate && cursorId)
    pageQuery = pageQuery.where((eb) =>
      eb.or([
        eb('r.effective_date', query.order === 'asc' ? '>' : '<', cursorDate),
        eb.and([
          eb('r.effective_date', '=', cursorDate),
          eb('r.journal_entry_id', query.order === 'asc' ? '>' : '<', cursorId),
        ]),
      ]),
    );
  const orderedPage = pageQuery
    .orderBy('r.effective_date', query.order ?? 'desc')
    .orderBy('r.journal_entry_id', query.order ?? 'desc');
  let rawRows: Awaited<ReturnType<typeof pageQuery.execute>> = [];
  if (!boundedPage) rawRows = await orderedPage.limit(limit + 1).execute();
  else {
    let after: { date: string; id: string; revision: string } | undefined;
    let complete = false;
    const direction = query.order === 'asc' ? '>' : '<';
    // Current membership is checked for a bounded ordered candidate page. A
    // scalar/EXISTS predicate before LIMIT can make PostgreSQL sort an entire
    // small/medium history. Four finite batches cover normal revision density;
    // the canonical filtered query remains the exact fallback for dense history.
    for (let attempt = 0; attempt < 4; attempt++) {
      let batch = orderedPage.orderBy('r.id', query.order ?? 'desc').limit(limit + 1);
      if (after) {
        const cursor = after;
        batch = batch.where((eb) =>
          eb.or([
            eb('r.effective_date', direction, cursor.date),
            eb.and([
              eb('r.effective_date', '=', cursor.date),
              eb('r.journal_entry_id', direction, cursor.id),
            ]),
            eb.and([
              eb('r.effective_date', '=', cursor.date),
              eb('r.journal_entry_id', '=', cursor.id),
              eb('r.id', direction, cursor.revision),
            ]),
          ]),
        );
      }
      let candidates: { id: string; revision_id: string; effective_date: string }[];
      let selected: typeof rawRows;
      if (query.category_id) {
        // Bound immutable keys before category predicates and metadata joins. A
        // predicate inside LIMIT can otherwise make the planner sort all history.
        let keys = trx
          .selectFrom('journal_entry_revisions as candidate')
          .select(['candidate.journal_entry_id as id', 'candidate.id as revision_id'])
          .select(sql<string>`candidate.effective_date::text`.as('effective_date'))
          .where('candidate.financial_space_id', '=', financialSpaceId)
          .where('candidate.state', '=', 'posted')
          .orderBy('candidate.effective_date', query.order ?? 'desc')
          .orderBy('candidate.journal_entry_id', query.order ?? 'desc')
          .orderBy('candidate.id', query.order ?? 'desc')
          .limit(limit + 1);
        if (fromDate) keys = keys.where('candidate.effective_date', '>=', fromDate);
        if (toDate) keys = keys.where('candidate.effective_date', '<=', toDate);
        if (cursorDate && cursorId)
          keys = keys.where((eb) =>
            eb.or([
              eb('candidate.effective_date', direction, cursorDate),
              eb.and([
                eb('candidate.effective_date', '=', cursorDate),
                eb('candidate.journal_entry_id', direction, cursorId),
              ]),
            ]),
          );
        if (after) {
          const cursor = after;
          keys = keys.where((eb) =>
            eb.or([
              eb('candidate.effective_date', direction, cursor.date),
              eb.and([
                eb('candidate.effective_date', '=', cursor.date),
                eb('candidate.journal_entry_id', direction, cursor.id),
              ]),
              eb.and([
                eb('candidate.effective_date', '=', cursor.date),
                eb('candidate.journal_entry_id', '=', cursor.id),
                eb('candidate.id', direction, cursor.revision),
              ]),
            ]),
          );
        }
        candidates = await keys.execute();
        const current = await currentJournalCandidateIds(trx, financialSpaceId, query, candidates);
        selected = current.size ? await batch.where('r.id', 'in', [...current]).execute() : [];
      } else {
        const rows = await batch.execute();
        candidates = rows;
        const current = await currentJournalCandidateIds(trx, financialSpaceId, query, rows);
        selected = rows.filter((r) => current.has(r.revision_id));
      }
      rawRows.push(...selected);
      if (rawRows.length >= limit + 1 || candidates.length < limit + 1) {
        rawRows = rawRows.slice(0, limit + 1);
        complete = true;
        break;
      }
      const last = candidates.at(-1)!;
      after = { date: last.effective_date, id: last.id, revision: last.revision_id };
    }
    if (!complete) {
      let canonical = orderedPage.where(
        sql<boolean>`r.id = (SELECT page_entry.current_revision_id FROM journal_entries page_entry WHERE page_entry.financial_space_id=${financialSpaceId} AND page_entry.id=r.journal_entry_id)`,
      );
      if (
        query.account_id ||
        query.account_ids ||
        query.exclude_account_ids ||
        query.asset_id ||
        query.person_id
      ) {
        const legs = selectedJournalLegs(trx, financialSpaceId, query);
        canonical = canonical.where(
          sql<boolean>`EXISTS (${legs.where(sql<boolean>`leg.revision_id=r.id`)}) IS TRUE`,
        );
      }
      rawRows = await canonical.limit(limit + 1).execute();
    }
  }
  const related = await readJournalPageRelations(trx, financialSpaceId, rawRows.slice(0, limit));
  const rows = rawRows.map((row) => ({
    ...row,
    legs: related.legs.get(row.financial_revision_id) ?? [],
    tags: related.tags.get(row.revision_id) ?? [],
    participant: row.participant_id ? (related.participants.get(row.participant_id) ?? null) : null,
  }));
  const positions = options.summary
    ? await readSummary(
        trx,
        financialSpaceId,
        query,
        boundedPage && !simpleJournalSelection(query, options.entryIds !== undefined)
          ? (categorySummaryMatching ?? matching).where(
              (eb) =>
                sql<boolean>`${eb('r.id', 'in', currentRevisionIds(trx, financialSpaceId))} IS TRUE`,
            )
          : matching,
        options.valueSummary,
        options.entryIds !== undefined,
      )
    : [];
  // The opt-in valued summary covers every account. Keep native asset paging unchanged.
  const byAsset = new Map<string, (typeof positions)[number]>();
  if (options.valueSummary) {
    for (const position of positions) {
      const previous = byAsset.get(position.asset_id);
      if (!previous) byAsset.set(position.asset_id, { ...position });
      else {
        for (const metric of [
          'opening',
          'change',
          'closing',
          'archived_accounts',
          'archived_closing',
          'matching_change',
          'income',
          'expense',
        ] as const)
          previous[metric] = String(BigInt(previous[metric]) + BigInt(position[metric]));
      }
    }
  }
  const totals = options.valueSummary
    ? [...byAsset.values()]
        .filter((row) => !query.summary_cursor || row.asset_id > query.summary_cursor)
        .sort((a, b) => a.asset_id.localeCompare(b.asset_id))
    : positions;
  const pageRows = rows.slice(0, limit);
  const summaryRows = totals.slice(0, 50);
  const ids = summaryRows.map((row) => row.asset_id);
  for (const row of pageRows) {
    for (const leg of row.legs) ids.push(leg.asset_id);
    for (const amount of row.budget_amounts) ids.push(amount.asset_id);
    if (row.fee_asset_id) ids.push(row.fee_asset_id);
  }
  const assetCache = await assets.readAssets(trx, financialSpaceId, ids);
  function assetBody(id: string) {
    const asset = assetCache.get(id);
    if (!asset) throw new Error('journal asset unavailable');
    return {
      id: asset.id,
      display_name: asset.displayName ?? null,
      short_designation: asset.shortDesignation ?? null,
      presentation_version: asset.presentationVersion ?? 1,
      code: asset.code,
      kind: asset.kind,
      decimal_places: asset.decimalPlaces,
      display_precision: asset.displayPrecision,
      network: asset.network,
      contract_address: asset.contractAddress,
    };
  }
  const scales = new Map<string, number>();
  for (const row of pageRows) {
    const firstLeg = row.legs[0];
    if (firstLeg) scales.set(row.revision_id, assetBody(firstLeg.asset_id).decimal_places);
  }
  const fields = await readRevisionFieldsBatch(
    trx,
    financialSpaceId,
    pageRows.map((row) => row.revision_id),
  );
  const items = await readRevisionItemsBatch(trx, financialSpaceId, scales);
  const operations = [];
  for (const row of pageRows) {
    const legs = [];
    for (const leg of row.legs) {
      const asset = assetBody(leg.asset_id);
      legs.push({
        account_id: leg.account_id,
        account_name: leg.account_name,
        account_icon_url: leg.account_provider
          ? (catalogProvider(leg.account_provider)?.icon_url ?? null)
          : null,
        asset,
        quantity: formatAtomicQuantity(BigInt(leg.quantity), asset.decimal_places),
      });
    }
    const budgetAmounts = [];
    for (const value of row.budget_amounts) {
      const asset = assetBody(value.asset_id);
      budgetAmounts.push({
        asset,
        quantity: formatAtomicQuantity(BigInt(value.quantity), asset.decimal_places),
      });
    }
    operations.push({
      ...(query.resolved_budget_scopes ? { budget_amounts: budgetAmounts } : {}),
      fee: row.fee_asset_id ? revisionFee(row, assetBody(row.fee_asset_id).decimal_places) : null,
      id: row.id,
      revision_id: row.revision_id,
      kind: row.kind,
      state: row.state,
      effective_date: row.effective_date,
      merchant: row.merchant,
      comment: row.comment,
      category: row.category_id
        ? {
            id: row.category_id,
            name: row.category_name!,
            icon: row.category_icon,
            color: row.category_color,
          }
        : null,
      tags: row.tags.map((tag) => tag.name),
      participant: row.participant,
      custom_fields: fields.get(row.revision_id) ?? [],
      items: items.get(row.revision_id) ?? [],
      legs,
    });
  }
  const page = boundedJsonPage(operations, 900000);
  if (operations.length > 0 && page.length === 0)
    throw new Error('journal row exceeds response bound');
  const summary = [];
  for (const row of summaryRows) {
    const asset = assetBody(row.asset_id);
    const quantity = (value: string) => formatAtomicQuantity(BigInt(value), asset.decimal_places);
    summary.push({
      asset,
      opening: quantity(row.opening),
      change: quantity(row.change),
      closing: quantity(row.closing),
      ...(row.archived_accounts !== '0'
        ? {
            archived_accounts: row.archived_accounts,
            archived_closing: quantity(row.archived_closing),
          }
        : {}),
      matching_change: quantity(row.matching_change),
      income: quantity(row.income),
      expense: quantity(String(-BigInt(row.expense))),
    });
  }
  const last = page.at(-1);
  return {
    operations: page,
    next_cursor:
      rows.length > page.length && last !== undefined ? `${last.effective_date}:${last.id}` : null,
    summary,
    ...(options.valueSummary ? { summary_positions: positions } : {}),
    summary_next_cursor: totals.length > 50 ? (totals[49]?.asset_id ?? null) : null,
  };
}

async function readSummary(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  query: JournalQuery,
  matching: ReturnType<typeof currentOperations>,
  byAccount = false,
  hasEntrySelection = false,
) {
  const { from: fromDate, to: toDate } = query;
  // Account/asset/owner selection is already applied to these postings. With only
  // a period remaining, evaluate it on the same current snapshot instead of
  // resolving every current revision again for a matching-ID relation.
  const onlyPeriodAndAccountFilters = simpleJournalSelection(query, hasEntrySelection);
  // readJournal already holds the shared Ledger lock for this transaction. A
  // writer cannot invalidate readiness between this choice and the aggregate;
  // projectedSummaryPostings also retains its same-statement version guard.
  // Keep the historical source out of ready SQL altogether: a never-executed
  // fallback still incurs substantial custom-plan work on PostgreSQL.
  const useProjection =
    query.state !== 'deleted' && (await readProjectionReady(trx, financialSpaceId));
  let accounts = trx
    .selectFrom('accounts as scoped_account')
    .where(accountSelection(query, 'scoped_account.id'))
    .where('scoped_account.deleted_at', 'is', null)
    .where('scoped_account.financial_space_id', '=', financialSpaceId)
    .where('scoped_account.visibility', '=', 'user')
    .where('scoped_account.accounting_role', 'in', ['asset', 'liability']);
  if (query.person_id)
    accounts = accounts.where(
      ownerFilter(trx, financialSpaceId, query.person_id, 'scoped_account'),
    );
  if (query.account_id) accounts = accounts.where('scoped_account.id', '=', query.account_id);
  if (query.asset_id) accounts = accounts.where('scoped_account.asset_id', '=', query.asset_id);
  if (query.summary_cursor && !byAccount)
    accounts = accounts.where('scoped_account.asset_id', '>', query.summary_cursor);
  // Resolve snapshot identity before its many postings, then reuse it for balances
  // and matching flows in one aggregate. Paging does not add a second history scan.
  let postings = spacePostings(trx, financialSpaceId).where(accountSelection(query, 'account_id'));
  const eligibleAccounts = accounts.select('scoped_account.id');
  postings = postings.where(
    (eb) => sql<boolean>`${eb('account_id', 'in', eligibleAccounts)} IS TRUE`,
  );
  if (query.account_id) postings = postings.where('account_id', '=', query.account_id);
  // The canonical and filtered paths must agree on the definition of a flow.
  const leg = [
    'posting.account_id',
    'posting.quantity',
    sql<string>`CASE WHEN revision.entry_kind='income' THEN posting.quantity ELSE 0 END`.as(
      'income',
    ),
    sql<string>`CASE WHEN ${expensePosting('revision', 'posting')} THEN posting.quantity ELSE 0 END`.as(
      'expense',
    ),
    'revision.effective_date',
  ] as const;
  const currentPostings = trx
    .with(
      (cte) => cte('summary_postings').materialized(),
      () => postings,
    )
    .with(
      (cte) => cte('summary_revisions').materialized(),
      (db) =>
        currentPostedRevisions(trx, financialSpaceId).where((eb) =>
          eb.exists(db.selectFrom('summary_postings').select('revision_id')),
        ),
    )
    .selectFrom('summary_revisions as revision')
    .innerJoin('summary_postings as posting', 'posting.revision_id', 'revision.id')
    .select(leg)
    .select(sql<boolean>`true`.as('balance'));

  // Day buckets own balances, even when filters match no operations. For
  // filtered flows take eligible account legs from the exact selected revisions.
  // A matching item selects its whole purchase; only a fee is transfer expense.
  const projected = () => {
    const days = projectedSummaryPostings(
      trx,
      financialSpaceId,
      query,
      eligibleAccounts,
      !onlyPeriodAndAccountFilters,
    );
    if (onlyPeriodAndAccountFilters) return days;
    const revisions = matching.select([
      'r.id',
      'r.effective_date',
      'r.entry_kind',
      'r.fee_quantity',
      'r.execution_source_asset_id',
    ]);
    const legs = trx
      .with('summary_revisions', () => revisions)
      .with('summary_postings', () => postings)
      .selectFrom('summary_revisions as revision')
      .innerJoin('summary_postings as posting', 'posting.revision_id', 'revision.id')
      .select(leg)
      .select([sql<boolean>`false`.as('balance'), sql<boolean>`true`.as('matches')]);
    return days.unionAll((eb) => eb.parens(legs));
  };
  const summarySource = trx
    .with(
      (cte) => cte('matching_revisions').materialized(),
      () =>
        onlyPeriodAndAccountFilters || useProjection
          ? trx.selectNoFrom(sql<string>`NULL::uuid`.as('id')).where(sql<boolean>`false`)
          : matching.select('r.id'),
    )
    .with(
      (cte) => cte('current_postings').materialized(),
      (db) =>
        useProjection
          ? projected()
          : currentPostings.select(
              (onlyPeriodAndAccountFilters
                ? sql<boolean>`revision.effective_date >= ${fromDate ?? '0001-01-01'} AND revision.effective_date <= ${toDate ?? '9999-12-31'}`
                : sql<boolean>`revision.id IN (${db.selectFrom('matching_revisions').select('id')})`
              ).as('matches'),
            ),
    )
    .with('summary_accounts', () => accounts.selectAll('scoped_account'))
    .selectFrom('summary_accounts as scoped_account')
    .leftJoin('current_postings as p', 'p.account_id', 'scoped_account.id');
  const matches = sql<boolean>`p.matches`;
  // Keep accounts without a current posting at the nullable boundary for zero totals.
  let summaryQuery = summarySource
    .select('scoped_account.asset_id')
    .select(
      (byAccount ? sql<string | null>`scoped_account.id` : sql<string | null>`null`).as(
        'account_id',
      ),
    )
    .select(
      (byAccount
        ? sql<AccountGroup | null>`coalesce(scoped_account.account_group, CASE WHEN scoped_account.accounting_role='liability' THEN 'liabilities' ELSE 'money' END)`
        : sql<AccountGroup | null>`null`
      ).as('account_group'),
    )
    .select((eb) => {
      return [
        eb.fn
          .count<string>('scoped_account.id')
          .distinct()
          .filterWhere('scoped_account.archived_at', 'is not', null)
          .as('archived_accounts'),
        eb.fn
          .coalesce(
            eb.fn
              .sum<string>('p.quantity')
              .filterWhere('scoped_account.archived_at', 'is not', null)
              .filterWhere('p.balance', '=', true)
              .filterWhere('p.effective_date', '<=', toDate ?? '9999-12-31'),
            sql<string>`0`,
          )
          .as('archived_closing'),
        eb.fn
          .coalesce(
            eb.fn
              .sum<string>('p.quantity')
              .filterWhere('p.balance', '=', true)
              .filterWhere('p.effective_date', '<', fromDate ?? '0001-01-01'),
            sql<string>`0`,
          )
          .as('opening'),
        eb.fn
          .coalesce(
            eb.fn
              .sum<string>('p.quantity')
              .filterWhere('p.balance', '=', true)
              .filterWhere('p.effective_date', '>=', fromDate ?? '0001-01-01')
              .filterWhere('p.effective_date', '<=', toDate ?? '9999-12-31'),
            sql<string>`0`,
          )
          .as('change'),
        eb.fn
          .coalesce(
            eb.fn
              .sum<string>('p.quantity')
              .filterWhere('p.balance', '=', true)
              .filterWhere('p.effective_date', '<=', toDate ?? '9999-12-31'),
            sql<string>`0`,
          )
          .as('closing'),
        eb.fn
          .coalesce(eb.fn.sum<string>('p.quantity').filterWhere(matches), sql<string>`0`)
          .as('matching_change'),
        eb.fn
          .coalesce(eb.fn.sum<string>('p.income').filterWhere(matches), sql<string>`0`)
          .as('income'),
        eb.fn
          .coalesce(eb.fn.sum<string>('p.expense').filterWhere(matches), sql<string>`0`)
          .as('expense'),
      ];
    });
  summaryQuery = summaryQuery.groupBy('scoped_account.asset_id').orderBy('scoped_account.asset_id');
  if (byAccount)
    summaryQuery = summaryQuery.groupBy([
      'scoped_account.id',
      'scoped_account.account_group',
      'scoped_account.accounting_role',
    ]);
  else summaryQuery = summaryQuery.limit(51);
  return summaryQuery.execute();
}
