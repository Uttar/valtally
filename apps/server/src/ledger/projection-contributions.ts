// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { JournalReportQuery } from './reports.js';
import { currentPostedRevisions, spacePostings } from './current-revisions.js';
import { accountSelection, categorySelection, tagSelection } from './report-selection.js';
import { ownerFilter, fieldFilter } from './household-filters.js';
import { categoryInBranch } from './category-tree.js';

/** Shared canonical allocation/fee owner for reports, rebuilds and bounded write deltas. */
export function canonicalReportPostings(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: Omit<JournalReportQuery, 'asset_id'> & { readonly asset_id?: string | undefined },
  options: {
    readonly revisionIds?: readonly string[];
    readonly guard?: import('kysely').Expression<boolean>;
  } = {},
) {
  let accounts = trx
    .selectFrom('accounts as a')
    .where('a.financial_space_id', '=', spaceId)
    .where(accountSelection(query, 'a.id'))
    .where('a.visibility', '=', 'user')
    .where('a.accounting_role', 'in', ['asset', 'liability']);
  if (query.asset_id) accounts = accounts.where('a.asset_id', '=', query.asset_id);
  if (query.account_id) accounts = accounts.where('a.id', '=', query.account_id);
  if (query.person_id) accounts = accounts.where(ownerFilter(trx, spaceId, query.person_id, 'a'));
  // Bound the source first, then retain only fields consumed by this report.
  // Wide materialized posting tuples otherwise spill at modest import histories.
  let postings = spacePostings(trx, spaceId)
    .clearSelect()
    .select(['revision_id', 'posting_index', 'account_id', 'asset_id', 'quantity']);
  if (options.revisionIds) postings = postings.where('revision_id', 'in', options.revisionIds);
  if (options.guard) postings = postings.where(options.guard);
  // Preserve index access for narrow account selections before materialization.
  postings = postings.where(accountSelection(query, 'account_id'));
  if (query.account_id) postings = postings.where('account_id', '=', query.account_id);
  if (query.person_id) postings = postings.where('account_id', 'in', accounts.select('a.id'));
  // Materialize user legs only. Category legs are read separately below;
  // copying both into this reusable tuple store doubles its memory footprint.
  postings = postings.where(
    (eb) => sql<boolean>`${eb('account_id', 'in', accounts.select('a.id'))} IS TRUE`,
  );
  // Materialization bounds each relation to this space before combining independent
  // revision/posting keys. Allocations are a set, not a per-user-posting lookup.
  let rows = trx
    .with(
      (cte) => cte('report_postings').materialized(),
      () => postings,
    )
    .with(
      (cte) => cte('report_revisions').materialized(),
      (db) =>
        currentPostedRevisions(trx, spaceId, options.revisionIds)
          .clearSelect()
          .select([
            'current_revision.id',
            'current_revision.effective_date',
            'current_revision.entry_kind',
            'current_revision.fee_quantity',
            'current_revision.fee_category_id',
            'current_revision.execution_source_asset_id',
          ])
          .where('current_revision.effective_date', '<=', query.to ?? '9999-12-31')
          .where((eb) => eb.exists(db.selectFrom('report_postings').select('revision_id'))),
    )
    .with(
      (cte) => cte('report_category_postings').materialized(),
      (db) =>
        db
          .selectFrom('postings as cp')
          .where('cp.financial_space_id', '=', spaceId)
          .$if(options.revisionIds !== undefined, (q) =>
            q.where('cp.revision_id', 'in', options.revisionIds!),
          )
          .where((eb) => eb.exists(db.selectFrom('report_postings').select('revision_id')))
          .where(
            (eb) =>
              sql<boolean>`${eb('cp.revision_id', 'in', db.selectFrom('report_postings').select('revision_id'))} IS TRUE`,
          )
          .where(
            (eb) =>
              sql<boolean>`${eb('cp.account_id', 'in', trx.selectFrom('category_backing_accounts').select('account_id').where('financial_space_id', '=', spaceId))} IS TRUE`,
          )
          .select(['cp.revision_id', 'cp.posting_index', 'cp.quantity', 'cp.account_id']),
    )
    .with(
      (cte) => cte('report_allocations').materialized(),
      (db) =>
        db
          .selectFrom('report_category_postings as cp')
          // cp already belongs to this exact category-account set. A LEFT join
          // preserves that cardinality estimate instead of multiplying two
          // tenant-selective UUID estimates and repeatedly scanning allocations.
          .leftJoin('category_backing_accounts as cb', (join) =>
            join
              .onRef('cb.account_id', '=', 'cp.account_id')
              .on('cb.financial_space_id', '=', spaceId),
          )
          .select(['cp.revision_id', 'cp.posting_index', 'cp.quantity', 'cb.category_id']),
    )
    .selectFrom('report_revisions as r')
    .innerJoin('report_postings as p', (join) => join.onRef('p.revision_id', '=', 'r.id'))
    .leftJoin('report_allocations as allocation', (join) =>
      join
        .onRef('allocation.revision_id', '=', 'r.id')
        .on(
          sql<boolean>`(r.entry_kind IN ('expense','income') OR (r.entry_kind = 'transfer' AND r.fee_quantity IS NOT NULL AND p.posting_index = CASE WHEN r.execution_source_asset_id IS NULL THEN 2 ELSE 4 END AND allocation.posting_index = CASE WHEN r.execution_source_asset_id IS NULL THEN 3 ELSE 5 END AND allocation.category_id = r.fee_category_id))`,
        ),
    )
    .where(categorySelection(query, spaceId, 'allocation.category_id'))
    .where(tagSelection(query, spaceId, 'r.id'));
  if (query.category_id)
    rows = rows.where((eb) =>
      query.include_subcategories
        ? categoryInBranch(spaceId, 'allocation.category_id', query.category_id!)
        : eb('allocation.category_id', '=', query.category_id!),
    );
  for (const tagId of [query.tag_id, query.report_tag_id])
    if (tagId)
      rows = rows.where((eb) =>
        eb.exists(
          trx
            .selectFrom('journal_revision_tags as rt')
            .select('rt.id')
            .where('rt.financial_space_id', '=', spaceId)
            .where('rt.revision_id', '=', eb.ref('r.id'))
            .where('rt.tag_id', '=', tagId),
        ),
      );
  if (query.report_untagged)
    rows = rows.where((eb) =>
      eb.not(
        eb.exists(
          trx
            .selectFrom('journal_revision_tags as rt')
            .select('rt.id')
            .where('rt.financial_space_id', '=', spaceId)
            .where('rt.revision_id', '=', eb.ref('r.id')),
        ),
      ),
    );
  if (query.field_id || query.option_id)
    rows = rows.where(fieldFilter(trx, spaceId, query.field_id, query.option_id));
  return rows;
}

/** Expense includes the fee leg only, never the transfer principal. */
export function expensePosting(revision = 'r', posting = 'p') {
  return sql<boolean>`(${sql.ref(`${revision}.entry_kind`)} = 'expense' OR (${sql.ref(`${revision}.entry_kind`)} = 'transfer' AND ${sql.ref(`${revision}.fee_quantity`)} IS NOT NULL AND ${sql.ref(`${posting}.posting_index`)} = CASE WHEN ${sql.ref(`${revision}.execution_source_asset_id`)} IS NULL THEN 2 ELSE 4 END))`;
}
export function flowQuantity() {
  return sql<string>`coalesce(-allocation.quantity, p.quantity)`;
}
export function flowKind() {
  return sql<
    'opening' | 'expense' | 'income' | 'transfer' | 'transfer_fee'
  >`CASE WHEN r.entry_kind = 'transfer' AND ${expensePosting()} THEN 'transfer_fee' ELSE r.entry_kind END`;
}

export async function readProjectionContributions(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  revisionIds?: readonly string[],
) {
  if (revisionIds?.length === 0) return { accounts: [], flows: [] };
  const revisions = currentPostedRevisions(trx, spaceId, revisionIds);
  const accounts = await trx
    .with('projection_revisions', () => revisions)
    .selectFrom('projection_revisions as r')
    .innerJoin('postings as p', (j) =>
      j.onRef('p.revision_id', '=', 'r.id').on('p.financial_space_id', '=', spaceId),
    )
    .select(['p.account_id', 'p.asset_id'])
    .select(sql<string>`r.effective_date::text`.as('effective_date'))
    .select((eb) => [
      eb.fn.sum<string>('p.quantity').as('quantity'),
      eb.fn
        .coalesce(
          eb.fn.sum<string>('p.quantity').filterWhere('r.entry_kind', '=', 'income'),
          sql<string>`0`,
        )
        .as('income'),
      eb.fn
        .coalesce(eb.fn.sum<string>('p.quantity').filterWhere(expensePosting()), sql<string>`0`)
        .as('expense'),
      eb.fn.countAll<string>().as('row_count'),
    ])
    .groupBy(['p.account_id', 'p.asset_id', 'r.effective_date'])
    .execute();
  // Referenced account structure is immutable: system category/equity accounts
  // cannot become user asset/liability accounts. Only eligible report accounts
  // need flow buckets; category legs here would multiply item allocations.
  const flows = await canonicalReportPostings(
    trx,
    spaceId,
    { group: 'months' },
    revisionIds ? { revisionIds } : {},
  )
    .select(['p.account_id', 'p.asset_id', 'allocation.category_id'])
    .select(sql<string>`r.effective_date::text`.as('effective_date'))
    .select(flowKind().as('flow_kind'))
    .select((eb) => [
      eb.fn.sum<string>(flowQuantity()).as('quantity'),
      eb.fn.countAll<string>().as('row_count'),
    ])
    .groupBy(['p.account_id', 'p.asset_id', 'r.effective_date', 'allocation.category_id'])
    .groupBy(flowKind())
    .execute();
  return { accounts, flows };
}
