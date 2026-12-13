import { projectedAccountAtoms } from './read-projection-queries.js';
// tenancy-family: ledger
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { ASSET_COLUMNS, assetIdentity } from '../assets/service.js';
import type { AccountBalance } from './openings.js';
import { formatAtomicQuantity } from './opening-amount.js';
import { currentRevisionIds } from './current-revisions.js';

/** All requested balances and their Ledger version come from one statement snapshot. */
export async function readAccountBalances(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  accountIds: readonly string[],
): Promise<AccountBalance[] | undefined> {
  if (
    !accountIds.length ||
    accountIds.length > 200 ||
    new Set(accountIds).size !== accountIds.length
  )
    return undefined;
  const rows = await trx
    .selectFrom('accounts as balance_account')
    .innerJoin('assets as balance_asset', (join) =>
      join
        .onRef('balance_asset.financial_space_id', '=', 'balance_account.financial_space_id')
        .onRef('balance_asset.id', '=', 'balance_account.asset_id'),
    )
    .select(ASSET_COLUMNS.map((column) => `balance_asset.${column}` as const))
    .where('balance_account.deleted_at', 'is', null)
    .select(['balance_account.id as account_id', 'balance_account.accounting_role'])
    .select((expression) => [
      projectedAccountAtoms(
        trx,
        financialSpaceId,
        expression.ref('balance_account.id'),
        expression
          .selectFrom('postings as posting')
          // Posting inserts require an immutable posted revision. Only its current
          // entry pointer needs checking here; deleted revisions have no postings.
          .where(
            (eb) =>
              sql<boolean>`${eb('posting.revision_id', 'in', currentRevisionIds(trx, financialSpaceId))} IS TRUE`,
          )
          .select((inner) =>
            inner.fn.coalesce(inner.fn.sum<string>('posting.quantity'), sql<string>`0`).as('atoms'),
          )
          .where('posting.financial_space_id', '=', financialSpaceId)
          .whereRef('posting.account_id', '=', 'balance_account.id')
          .where('posting.account_id', 'in', accountIds),
      ).as('atoms'),
      expression
        .selectFrom('ledger_versions')
        .select('version')
        .where('financial_space_id', '=', financialSpaceId)
        .as('ledger_version'),
    ])
    .where('balance_account.financial_space_id', '=', financialSpaceId)
    .where('balance_account.id', 'in', accountIds)
    .where('balance_account.visibility', '=', 'user')
    .where('balance_account.accounting_role', 'in', ['asset', 'liability'])
    .execute();

  if (rows.length !== accountIds.length) return undefined;
  return rows.map((row) => {
    const asset = assetIdentity(row);
    const atoms = BigInt(row.atoms ?? '0');
    if (row.accounting_role !== 'asset' && row.accounting_role !== 'liability')
      throw new Error('balance account role unavailable');
    return {
      accountId: row.account_id,
      asset,
      accountingRole: row.accounting_role,
      quantity: formatAtomicQuantity(atoms, asset.decimalPlaces),
      naturalQuantity: formatAtomicQuantity(
        row.accounting_role === 'liability' ? -atoms : atoms,
        asset.decimalPlaces,
      ),
      presentation: row.accounting_role === 'liability' ? 'amount_owed' : 'ledger',
      postingSignConvention: 'debit_positive',
      ledgerVersion: String(row.ledger_version ?? '0'),
    };
  });
}
