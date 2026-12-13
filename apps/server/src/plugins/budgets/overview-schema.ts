import { Type } from '@sinclair/typebox';
import { AccountAssetSchema } from '../../http/schemas.js';
const amount = Type.String(),
  nullable = Type.Union([amount, Type.Null()]);
const date = Type.String({ format: 'date' }),
  id = Type.String({ format: 'uuid' });
const member = Type.Object({ id, name: Type.String() });
const period = {
  month: Type.String(),
  plan: nullable,
  actual: nullable,
  daily: Type.Array(Type.Object({ date, amount })),
  payments: Type.Array(Type.Object({ id: Type.String(), date, amount })),
};
const side = {
  complete: Type.Boolean(),
  missing_assets: Type.Array(Type.String()),
  rates: Type.Array(Type.Object({ asset_id: id, source: Type.String(), date })),
  months: Type.Array(
    Type.Object({ ...period, uncovered_actual: nullable, budget_count: Type.Integer() }),
  ),
  groups: Type.Array(
    Type.Object({
      id,
      name: Type.String(),
      members: Type.Array(member),
      periods: Type.Array(Type.Object({ ...period, allocation_ids: Type.Array(id) })),
    }),
  ),
  allocations: Type.Array(
    Type.Object({
      id,
      complete: Type.Boolean(),
      missing_assets: Type.Array(Type.String()),
      category_id: id,
      name: Type.String(),
      month: Type.String(),
      version: Type.Integer(),
      archived: Type.Boolean(),
      asset: Type.Ref(AccountAssetSchema),
      limit: amount,
      members: Type.Array(member),
      valuation_date: Type.Union([date, Type.Null()]),
      plan: amount,
      actual: nullable,
    }),
  ),
};
export const BudgetOverviewSchema = Type.Object({
  asset: Type.Ref(AccountAssetSchema),
  cutoff: Type.String({ format: 'date-time' }),
  today: date,
  timezone: Type.String(),
  ledger_version: Type.String(),
  calendar_available: Type.Boolean(),
  ...side,
  income: Type.Object(side),
});
