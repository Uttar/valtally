// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { boundedJsonPage } from '../pagination.js';
import { categoryPath, categoryDepth, categorySortPath } from './category-tree.js';
import { acquireLedgerReadLock } from './journal.js';

/** Transaction-derived usage is never exposed by configuration-only list endpoints. */
export async function readEntryChoices(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  query: {
    kind: 'tag' | 'expense' | 'income';
    roots_only?: boolean | undefined;
    max_depth?: string | undefined;
    search?: string | undefined;
    cursor?: string | undefined;
    limit: number;
  },
) {
  await acquireLedgerReadLock(trx, financialSpaceId);
  const tags = query.kind === 'tag';
  const path = tags ? sql<string>`c.name` : categoryPath(financialSpaceId, 'c.id');
  const sortPath = tags
    ? sql<string[]>`ARRAY[c.id::text]`
    : categorySortPath(financialSpaceId, 'c.id');
  const usageId = tags ? sql`rt.tag_id` : sql`r.transaction_category_id`;
  // Aggregate current history once, before resolving category paths. Joining history
  // into the directory made the ancestor walk repeat for every operation.
  const rows = await sql<{
    id: string;
    name: string;
    uses: string;
    last_used: string | null;
    section: 'recent' | 'frequent' | 'matches';
    category_name: string | null;
    depth: number | null;
    position: string;
    after_cursor: boolean;
  }>`
    WITH usage AS MATERIALIZED (
      SELECT ${usageId} AS id, count(*) AS uses,
        max(r.committed_at) AS last_used, max(r.ledger_version) AS last_version
      FROM journal_entries e
      JOIN journal_entry_revisions r
        ON r.financial_space_id = e.financial_space_id AND r.id = e.current_revision_id
        AND r.journal_entry_id = e.id AND r.state = 'posted'
      ${tags ? sql`JOIN journal_revision_tags rt ON rt.financial_space_id = r.financial_space_id AND rt.revision_id = r.id` : sql``}
      WHERE e.financial_space_id = ${financialSpaceId}
      GROUP BY ${usageId}
    ), directory AS MATERIALIZED (
      SELECT c.id, ${path} AS name, ${sortPath} AS sort_path,
        ${tags ? sql`NULL::text` : sql`c.name`} AS category_name,
        ${tags ? sql`NULL::integer` : categoryDepth(financialSpaceId, 'c.id')} AS depth FROM ${tags ? sql`tags` : sql`categories`} c
      WHERE c.financial_space_id = ${financialSpaceId} AND c.archived_at IS NULL
      ${tags ? sql`` : sql`AND c.direction = ${query.kind}`}
      ${!tags && query.roots_only ? sql`AND c.parent_id IS NULL` : sql``}
      ${!tags && query.max_depth !== undefined ? sql`AND ${categoryDepth(financialSpaceId, 'c.id')} <= ${Number(query.max_depth)}` : sql``}
    ), choices AS MATERIALIZED (
      SELECT d.*, coalesce(u.uses, 0::bigint) AS uses, u.last_used, u.last_version,
        ${query.cursor !== undefined ? sql`d.sort_path > (SELECT sort_path FROM directory WHERE id = ${query.cursor}::uuid)` : sql`true`} AS after_cursor
      FROM directory d LEFT JOIN usage u ON u.id = d.id
      ${query.search ? sql`WHERE d.name ILIKE ${`%${query.search.replace(/[\\%_]/g, '\\$&')}%`}` : sql``}
    ), recent AS (
      SELECT * FROM choices WHERE uses > 0
      ORDER BY last_used DESC, last_version DESC, id LIMIT 5
    ), frequent AS (
      SELECT * FROM choices WHERE uses > 0 AND id NOT IN (SELECT id FROM recent)
      ORDER BY uses DESC, last_used DESC, last_version DESC, id LIMIT 5
    ), matches AS (
      SELECT * FROM choices
      WHERE id NOT IN (SELECT id FROM recent) AND id NOT IN (SELECT id FROM frequent)
      AND after_cursor
      ORDER BY sort_path LIMIT ${query.limit + 1}
    )
    SELECT id, name, category_name, depth, uses::text, last_used::text, section, position::text, after_cursor FROM (
      SELECT id, name, category_name, depth, sort_path, after_cursor, uses, last_used, 'recent' AS section, 1 AS section_order,
        row_number() OVER (ORDER BY last_used DESC, last_version DESC, id) AS position
      FROM recent
      UNION ALL
      SELECT id, name, category_name, depth, sort_path, after_cursor, uses, last_used, 'frequent' AS section, 2 AS section_order,
        row_number() OVER (ORDER BY uses DESC, last_used DESC, last_version DESC, id) AS position
      FROM frequent
      UNION ALL
      SELECT id, name, category_name, depth, sort_path, after_cursor, uses, last_used, 'matches' AS section, 3 AS section_order,
        row_number() OVER (ORDER BY sort_path) AS position FROM matches
    ) ranked ORDER BY sort_path
  `.execute(trx);
  const publicChoice = ({
    id,
    name,
    uses,
    last_used,
    section,
    category_name,
    depth,
  }: (typeof rows.rows)[number]) => ({
    id,
    name,
    uses,
    last_used,
    section,
    ...(!tags && category_name !== null && depth !== null ? { category_name, depth } : {}),
  });
  const recent = boundedJsonPage(
    rows.rows
      .filter((r) => r.section === 'recent')
      .sort((a, b) => Number(a.position) - Number(b.position))
      .map(publicChoice),
    220000,
  );
  const frequent = boundedJsonPage(
    rows.rows
      .filter((r) => r.section === 'frequent')
      .sort((a, b) => Number(a.position) - Number(b.position))
      .map(publicChoice),
    220000,
  );
  // Keep overflow suggestions reachable in the ordered directory pages.
  const shown = new Set([...recent, ...frequent].map((r) => r.id));
  const remaining = rows.rows.filter((r) => !shown.has(r.id) && r.after_cursor);
  const matches = boundedJsonPage(
    remaining
      .slice(0, query.limit)
      .map((row) => ({ ...publicChoice(row), section: 'matches' as const })),
    450000,
  );
  return {
    recent,
    frequent,
    matches,
    next_cursor: remaining.length > matches.length ? (matches.at(-1)?.id ?? null) : null,
  };
}
