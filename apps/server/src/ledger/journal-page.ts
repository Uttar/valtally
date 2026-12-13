// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { spacePostings } from './current-revisions.js';

export interface JournalPageReference {
  readonly revision_id: string;
  readonly financial_revision_id: string;
  readonly participant_id: string | null;
}
interface JournalLeg {
  readonly account_id: string;
  readonly account_name: string;
  readonly asset_id: string;
  readonly account_provider: string | null;
  readonly quantity: string;
}

/** Like fields/items, page relations are loaded only for the bounded visible page. */
export async function readJournalPageRelations(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  page: readonly JournalPageReference[],
) {
  const legs = new Map<string, JournalLeg[]>();
  const tags = new Map<string, { name: string }[]>();
  const participants = new Map<string, { id: string; name: string }>();
  if (!page.length) return { legs, tags, participants };
  if (page.length > 1000) throw new Error('journal page exceeds export bound');
  const financialIds = [...new Set(page.map((row) => row.financial_revision_id))];
  const revisions = [...new Set(page.map((row) => row.revision_id))];
  const rows = await trx
    .with(
      (cte) => cte('page_postings').materialized(),
      () => spacePostings(trx, spaceId).where('revision_id', 'in', financialIds),
    )
    .with(
      (cte) => cte('page_accounts').materialized(),
      (db) =>
        trx
          .selectFrom('accounts as account')
          .leftJoin('wallets as wallet', (join) =>
            join
              .onRef('wallet.financial_space_id', '=', 'account.financial_space_id')
              .onRef('wallet.id', '=', 'account.wallet_id'),
          )
          .leftJoin('financial_services as service', (join) =>
            join
              .onRef('service.financial_space_id', '=', 'account.financial_space_id')
              .on((eb) =>
                eb('service.id', '=', eb.fn.coalesce('account.service_id', 'wallet.service_id')),
              ),
          )
          .where('account.financial_space_id', '=', spaceId)
          .where('account.visibility', '=', 'user')
          .where('account.accounting_role', 'in', ['asset', 'liability'])
          .where(
            (eb) =>
              sql<boolean>`${eb('account.id', 'in', db.selectFrom('page_postings').select('account_id'))} IS TRUE`,
          )
          .select(['account.id', 'account.name', 'service.provider']),
    )
    .selectFrom('page_postings as leg')
    .innerJoin('page_accounts as account', 'account.id', 'leg.account_id')
    .select([
      'leg.revision_id',
      'leg.account_id',
      'account.name as account_name',
      'leg.asset_id',
      'account.provider as account_provider',
    ])
    .select(sql<string>`sum(leg.quantity)::text`.as('quantity'))
    .groupBy([
      'leg.revision_id',
      'leg.account_id',
      'account.name',
      'leg.asset_id',
      'account.provider',
    ])
    .orderBy(sql`min(leg.posting_index)`)
    .execute();
  for (const { revision_id, ...leg } of rows) {
    const group = legs.get(revision_id) ?? [];
    group.push(leg);
    legs.set(revision_id, group);
  }
  const labels = await trx
    .selectFrom('journal_revision_tags as rt')
    .innerJoin('tags as tag', (join) =>
      join
        .onRef('tag.financial_space_id', '=', 'rt.financial_space_id')
        .onRef('tag.id', '=', 'rt.tag_id'),
    )
    .where('rt.financial_space_id', '=', spaceId)
    .where('rt.revision_id', 'in', revisions)
    .select(['rt.revision_id', 'tag.name'])
    .orderBy('tag.name')
    .orderBy('tag.id')
    .execute();
  for (const { revision_id, name } of labels) {
    const group = tags.get(revision_id) ?? [];
    group.push({ name });
    tags.set(revision_id, group);
  }
  const people = [
    ...new Set(page.flatMap((row) => (row.participant_id ? [row.participant_id] : []))),
  ];
  if (people.length) {
    const rows = await trx
      .selectFrom('household_people')
      .where('financial_space_id', '=', spaceId)
      .where('id', 'in', people)
      .select(['id', 'name'])
      .execute();
    for (const row of rows) participants.set(row.id, row);
  }
  return { legs, tags, participants };
}
