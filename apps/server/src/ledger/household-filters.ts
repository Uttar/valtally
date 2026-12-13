// tenancy-family: ledger
import { expressionBuilder, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
/** EXISTS preserves one posting per account even for joint ownership. Alias is an internal constant. */
export function ownerFilter(
  trx: Transaction<DatabaseSchema>,
  space: string,
  person: string,
  accountAlias: 'account' | 'a' | 'scoped_account' | 'flow_account',
) {
  const eb = expressionBuilder<
    DatabaseSchema &
      Record<'account' | 'a' | 'scoped_account' | 'flow_account', DatabaseSchema['accounts']>,
    'account' | 'a' | 'scoped_account' | 'flow_account'
  >();
  return eb.or([
    eb.and([
      eb(eb.ref(`${accountAlias}.wallet_id`), 'is', null),
      eb.exists(
        trx
          .selectFrom('account_owners')
          .select('person_id')
          .where('financial_space_id', '=', space)
          .where('account_id', '=', eb.ref(`${accountAlias}.id`))
          .where('person_id', '=', person),
      ),
    ]),
    eb.and([
      eb(eb.ref(`${accountAlias}.wallet_id`), 'is not', null),
      eb.exists(
        trx
          .selectFrom('wallet_owners')
          .select('person_id')
          .where('financial_space_id', '=', space)
          .where('wallet_id', '=', eb.ref(`${accountAlias}.wallet_id`))
          .where('person_id', '=', person),
      ),
    ]),
  ]);
}
export function fieldFilter(
  trx: Transaction<DatabaseSchema>,
  space: string,
  field: string | undefined,
  option: string | undefined,
) {
  const eb = expressionBuilder<
    DatabaseSchema & { r: DatabaseSchema['journal_entry_revisions'] },
    'r'
  >();
  return eb.exists(
    trx
      .selectFrom('journal_revision_fields')
      .select('field_id')
      .where('financial_space_id', '=', space)
      .where('revision_id', '=', eb.ref('r.id'))
      .$if(field !== undefined, (q) => q.where('field_id', '=', field!))
      .$if(option !== undefined, (q) => q.where('option_id', '=', option!)),
  );
}
