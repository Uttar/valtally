// tenancy-family: ledger
import { sql, type RawBuilder, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { ConfigurationFailure } from '../commands/configuration.js';

/** Bounded ancestor walk, including the selected category, under the caller's tenant context. */
function ancestors(spaceId: string, id: RawBuilder<string>) {
  return sql`WITH RECURSIVE category_ancestors AS (
    SELECT seed.id, seed.parent_id, seed.name, 1 AS depth FROM categories seed
    WHERE seed.financial_space_id = ${spaceId} AND seed.id = ${id}
    UNION ALL
    SELECT p.id, p.parent_id, p.name, a.depth + 1
    FROM categories p JOIN category_ancestors a ON p.id = a.parent_id
    WHERE p.financial_space_id = ${spaceId} AND a.depth < 4
  )`;
}
export function categoryPath(spaceId: string, column: string) {
  return sql<string>`(${ancestors(spaceId, sql.ref(column))}
    SELECT string_agg(name, ' › ' ORDER BY depth DESC) FROM category_ancestors)`;
}
/** Name/identity pairs keep duplicate sibling names and their subtrees contiguous. */
export function categorySortPath(spaceId: string, column: string) {
  return sql<string[]>`(${ancestors(spaceId, sql.ref(column))}
    SELECT array_agg(part.value ORDER BY a.depth DESC, part.position)
    FROM category_ancestors a
    CROSS JOIN LATERAL (VALUES (1, lower(a.name)), (2, a.id::text)) part(position, value))`;
}
export function categoryDepth(spaceId: string, column: string) {
  return sql<number>`(${ancestors(spaceId, sql.ref(column))}
    SELECT count(*)::integer FROM category_ancestors)`;
}
export function categoryInBranch(spaceId: string, column: string, ancestorId: string) {
  return sql<boolean>`EXISTS (${ancestors(spaceId, sql.ref(column))}
    SELECT 1 FROM category_ancestors WHERE id = ${ancestorId})`;
}

/** Resolve journal filter branches once, rather than walking ancestors for each posting. */
export async function readCategoryBranchIds(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  roots: readonly string[],
): Promise<string[]> {
  const result = await sql<{ id: string }>`WITH RECURSIVE selected_categories AS (
    SELECT id, 1 AS depth FROM categories
    WHERE financial_space_id = ${spaceId} AND id IN (${sql.join(roots)})
    UNION ALL
    SELECT c.id, s.depth + 1 FROM categories c
    JOIN selected_categories s ON c.parent_id = s.id
    WHERE c.financial_space_id = ${spaceId} AND s.depth < 4
  ) SELECT DISTINCT id FROM selected_categories`.execute(trx);
  return result.rows.map((row) => row.id);
}

/** Caller holds the Ledger lock, serializing category creation, moves and archiving. */
export async function validateCategoryParent(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  id: string | undefined,
  direction: 'expense' | 'income',
  parentId: string | null,
) {
  let parentDepth = 0;
  let current = parentId;
  const visited = new Set(id ? [id] : []);
  while (current !== null) {
    if (visited.has(current) || ++parentDepth >= 4)
      throw new ConfigurationFailure('validation_failed');
    visited.add(current);
    const parent = await trx
      .selectFrom('categories')
      .select(['id', 'parent_id', 'direction', 'archived_at'])
      .where('financial_space_id', '=', spaceId)
      .where('id', '=', current)
      .executeTakeFirst();
    if (!parent || parent.direction !== direction || parent.archived_at !== null)
      throw new ConfigurationFailure('validation_failed');
    current = parent.parent_id;
  }
  if (id) {
    const subtree = await sql<{ height: number }>`WITH RECURSIVE descendants AS (
      SELECT id, 1 AS depth FROM categories WHERE financial_space_id = ${spaceId} AND id = ${id}
      UNION ALL
      SELECT c.id, d.depth + 1 FROM categories c JOIN descendants d ON c.parent_id = d.id
      WHERE c.financial_space_id = ${spaceId} AND d.depth < 5
    ) SELECT coalesce(max(depth), 1)::integer AS height FROM descendants`.execute(trx);
    if (parentDepth + subtree.rows[0]!.height > 4)
      throw new ConfigurationFailure('validation_failed');
  }
}
