// tenancy-family: budgeting
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { ConfigurationFailure } from '../../commands/configuration.js';
import { acquireLedgerReadLock } from '../../ledger/journal.js';
import type { JournalQuery } from '../../ledger/workspace.js';
import {
  createPluginAccessService,
  pluginAvailability,
  type PluginAccessService,
} from '../../access/plugin-access.js';
import { bundledCatalog } from '../catalog.js';
import { readPluginEnabled } from '../../access/plugin-preferences.js';
export function hasBudgetScope(
  query: Pick<JournalQuery, 'budget_id' | 'budget_category_id' | 'budget_year'>,
) {
  return Boolean(query.budget_id || query.budget_category_id || query.budget_year);
}
export async function prepareBudgetJournalQuery(
  trx: Transaction<DatabaseSchema>,
  actorId: string,
  spaceId: string,
  query: JournalQuery,
  access?: PluginAccessService,
): Promise<JournalQuery> {
  if (!hasBudgetScope(query)) return query;
  if (
    query.budget_id
      ? query.budget_category_id || query.budget_year
      : !query.budget_category_id || !query.budget_year
  )
    throw new ConfigurationFailure('validation_failed');
  if (
    !pluginAvailability(
      'budgets',
      await (access ?? createPluginAccessService(trx)).readInContext(trx, actorId),
    ).available ||
    !(await readPluginEnabled(trx, actorId, 'budgets', bundledCatalog.budgets.defaultEnabled))
  )
    throw new ConfigurationFailure('not_found');
  await acquireLedgerReadLock(trx, spaceId);
  const rows = await trx
    .selectFrom('budget_allocations as b')
    .innerJoin('budget_members as m', (j) =>
      j
        .onRef('m.financial_space_id', '=', 'b.financial_space_id')
        .onRef('m.budget_id', '=', 'b.id'),
    )
    .select(['b.id', 'm.category_id'])
    .select(sql<string>`b.start_date::text`.as('from'))
    .select(sql<string>`(b.end_date-1)::text`.as('to'))
    .where('b.financial_space_id', '=', spaceId)
    .$if(!!query.budget_id, (q) => q.where('b.id', '=', query.budget_id!))
    .$if(!query.budget_id, (q) =>
      q
        .where('b.category_id', '=', query.budget_category_id!)
        .where('b.archived', '=', false)
        .where('b.start_date', '>=', `${query.budget_year}-01-01`)
        .where('b.start_date', '<=', `${query.budget_year}-12-31`),
    )
    .orderBy('b.start_date')
    .orderBy('m.category_id')
    .execute();
  if (!rows.length) throw new ConfigurationFailure('not_found');
  const months = query.budget_id
    ? [rows[0]!.from.slice(0, 7)]
    : Array.from(
        { length: 12 },
        (_, i) => `${query.budget_year}-${String(i + 1).padStart(2, '0')}`,
      );
  const scopes = months.map((month) => {
    const matching = rows.filter((row) => row.from.startsWith(month));
    const end = new Date(`${month}-01T00:00:00Z`);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    return {
      from: `${month}-01`,
      to: end.toISOString().slice(0, 10),
      categories: [
        ...new Set((matching.length ? matching : rows).map((row) => row.category_id)),
      ].sort(),
    };
  });
  return { ...query, resolved_budget_scopes: scopes };
}
