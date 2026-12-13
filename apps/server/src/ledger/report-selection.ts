// tenancy-family: ledger
import { sql } from 'kysely';
import { categoryInBranch } from './category-tree.js';

export interface ReportSelection {
  readonly account_ids?: string | undefined;
  readonly exclude_account_ids?: string | undefined;
  readonly category_ids?: string | undefined;
  readonly exclude_category_ids?: string | undefined;
  readonly tag_ids?: string | undefined;
  readonly exclude_tag_ids?: string | undefined;
}

export function selectionIds(value: string | undefined): string[] {
  return [...new Set(value?.toLowerCase().split(',') ?? [])].sort();
}

export function accountSelection(query: ReportSelection, column: string) {
  const included = selectionIds(query.account_ids);
  const excluded = selectionIds(query.exclude_account_ids);
  return sql<boolean>`(${included.length ? sql`${sql.ref(column)} IN (${sql.join(included)})` : sql`true`}
    AND ${excluded.length ? sql`${sql.ref(column)} NOT IN (${sql.join(excluded)})` : sql`true`})`;
}

/** Match one allocation, so a split cannot satisfy inclusion and exclusion on different rows. */
export function categorySelection(query: ReportSelection, spaceId: string, column: string) {
  const included = selectionIds(query.category_ids);
  const excluded = selectionIds(query.exclude_category_ids);
  const branch = (ids: string[]) =>
    sql`(${sql.join(
      ids.map((id) => categoryInBranch(spaceId, column, id)),
      sql` OR `,
    )})`;
  return sql<boolean>`(${included.length ? branch(included) : sql`true`}
    AND ${excluded.length ? sql`NOT ${branch(excluded)}` : sql`true`})`;
}

export function tagSelection(query: ReportSelection, spaceId: string, revision: string) {
  const included = selectionIds(query.tag_ids);
  const excluded = selectionIds(query.exclude_tag_ids);
  const tagged = (ids: string[]) => sql`EXISTS (
    SELECT 1 FROM journal_revision_tags selected_tag
    WHERE selected_tag.financial_space_id = ${spaceId}
      AND selected_tag.revision_id = ${sql.ref(revision)}
      AND selected_tag.tag_id IN (${sql.join(ids)}))`;
  return sql<boolean>`(${included.length ? tagged(included) : sql`true`}
    AND ${excluded.length ? sql`NOT ${tagged(excluded)}` : sql`true`})`;
}
