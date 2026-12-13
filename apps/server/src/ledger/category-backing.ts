// tenancy-family: ledger
import { randomUUID } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { CategoryView } from './categories.js';

export async function resolveCategoryBacking(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  category: CategoryView,
  assetId: string,
): Promise<string> {
  const existing = await trx
    .selectFrom('category_backing_accounts')
    .select('account_id')
    .where('financial_space_id', '=', financialSpaceId)
    .where('category_id', '=', category.id)
    .where('asset_id', '=', assetId)
    .executeTakeFirst();
  if (existing !== undefined) return existing.account_id;

  const accountId = randomUUID();
  await trx
    .insertInto('accounts')
    .values({
      id: accountId,
      financial_space_id: financialSpaceId,
      name: 'Category backing',
      account_type: 'system',
      accounting_role: category.direction,
      asset_policy: 'single_asset',
      asset_id: assetId,
      visibility: 'system',
      system_purpose: 'category',
    })
    .execute();
  await trx
    .insertInto('category_backing_accounts')
    .values({
      financial_space_id: financialSpaceId,
      category_id: category.id,
      category_direction: category.direction,
      asset_id: assetId,
      account_id: accountId,
    })
    .execute();
  return accountId;
}
