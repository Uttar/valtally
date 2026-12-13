// tenancy-family: budgeting
import type { Transaction } from 'kysely';
import { sql } from 'kysely';
import type { SpacesService } from '../../access/spaces.js';
import { createAssetsService } from '../../assets/service.js';
import { historicalValuation } from '../../assets/historical-rates.js';
import { convertAtoms } from '../../assets/valuation.js';
import { createAuditWriter, type AccountCreatedAuditReference } from '../../audit/service.js';
import {
  beginConfigurationCommand,
  ConfigurationFailure,
  type ConfigurationCommand,
} from '../../commands/configuration.js';
import type { DatabaseSchema } from '../../database.js';
import { createOutboxWriter } from '../../events/outbox.js';
import { assetBody } from '../../http/views.js';
import { readBudgetActivity, readBudgetActuals } from '../../ledger/budget-actuals.js';
import { categoryInBranch } from '../../ledger/category-tree.js';
import { acquireLedgerWriteLock } from '../../ledger/journal.js';
import { formatAtomicQuantity, parseCanonicalQuantity } from '../../ledger/opening-amount.js';
import { readReportVersion } from '../../ledger/reports.js';
import { readValuation, resolveValuation } from '../../reporting/valuation.js';

export function monthRange(month: string) {
  if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month) || month === '9999-12')
    throw new ConfigurationFailure('validation_failed');
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return { start: `${month}-01`, end: date.toISOString().slice(0, 10) };
}
export function budgetProgress(
  limit: bigint,
  actual: bigint,
  complete: boolean,
  direction: 'expense' | 'income' = 'expense',
) {
  return {
    remaining: complete ? limit - actual : null,
    status: !complete
      ? ('incomplete' as const)
      : direction === 'income'
        ? actual >= limit
          ? ('met' as const)
          : ('pending' as const)
        : actual > limit
          ? ('over' as const)
          : actual * 100n >= limit * 80n
            ? ('warning' as const)
            : ('on_track' as const),
    // Integer display progress only; money never passes through Number.
    percent: !complete || limit <= 0n ? null : String((actual * 100n) / limit),
  };
}
type Owners = Pick<SpacesService, 'isMember' | 'readInContext'>;
export async function setBudget(
  trx: Transaction<DatabaseSchema>,
  spaces: Owners,
  command: ConfigurationCommand & {
    month: string;
    categoryId: string;
    assetId: string;
    limit: string;
    archived: boolean;
  },
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const range = monthRange(command.month);
  const work = await beginConfigurationCommand(trx, spaces, command, 'setBudget', [
    command.month,
    command.categoryId,
    command.assetId,
    command.limit,
    command.archived,
  ]);
  if (work.replayed) return { resource_id: command.id };
  await acquireLedgerWriteLock(trx, command.financialSpaceId);
  const prior = await trx
    .selectFrom('budget_allocations')
    .selectAll()
    .select(sql<string>`start_date::text`.as('start_date'))
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .executeTakeFirst();
  if ((prior?.version ?? 0) !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  if (
    prior &&
    (prior.category_id !== command.categoryId ||
      prior.asset_id !== command.assetId ||
      String(prior.start_date) !== range.start)
  )
    throw new ConfigurationFailure('validation_failed');
  const asset = await createAssetsService().readAsset(trx, {
    financialSpaceId: command.financialSpaceId,
    id: command.assetId,
  });
  const amount = asset && parseCanonicalQuantity(command.limit, asset.decimalPlaces);
  if (!amount || !amount.ok || amount.atoms < 0n)
    throw new ConfigurationFailure('validation_failed');
  const space = await spaces.readInContext(trx, command.financialSpaceId);
  if (!space) throw new ConfigurationFailure('not_found');
  let members: string[];
  if (prior)
    members = (
      await trx
        .selectFrom('budget_members')
        .select('category_id')
        .where('financial_space_id', '=', command.financialSpaceId)
        .where('budget_id', '=', command.id)
        .execute()
    ).map((r) => r.category_id);
  else {
    const root = await trx
      .selectFrom('categories')
      .select(['id', 'direction', 'archived_at'])
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('id', '=', command.categoryId)
      .executeTakeFirst();
    if (!root || root.archived_at !== null || command.archived)
      throw new ConfigurationFailure('validation_failed');
    members = (
      await trx
        .selectFrom('categories')
        .select('id')
        .where('financial_space_id', '=', command.financialSpaceId)
        .where('direction', '=', root.direction)
        .where(categoryInBranch(command.financialSpaceId, 'categories.id', root.id))
        .execute()
    ).map((r) => r.id);
    const count = await trx
      .selectFrom('budget_allocations')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('start_date', '=', range.start)
      .executeTakeFirstOrThrow();
    if (BigInt(count.count) >= 500n) throw new ConfigurationFailure('validation_failed');
  }
  if (!command.archived) {
    const overlap = await trx
      .selectFrom('budget_members as m')
      .innerJoin('budget_allocations as b', (j) =>
        j
          .onRef('b.financial_space_id', '=', 'm.financial_space_id')
          .onRef('b.id', '=', 'm.budget_id'),
      )
      .select('b.id')
      .where('b.financial_space_id', '=', command.financialSpaceId)
      .where('b.id', '!=', command.id)
      .where('b.archived', '=', false)
      .where('b.start_date', '<', range.end)
      .where('b.end_date', '>', range.start)
      .where('m.category_id', 'in', members)
      .executeTakeFirst();
    if (overlap) throw new ConfigurationFailure('validation_failed');
  }
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  if (prior)
    await trx
      .updateTable('budget_allocations')
      .set({
        limit_atoms: String(amount.atoms),
        archived: command.archived,
        version: prior.version + 1,
      })
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('id', '=', command.id)
      .execute();
  else {
    await trx
      .insertInto('budget_allocations')
      .values({
        id: command.id,
        financial_space_id: command.financialSpaceId,
        category_id: command.categoryId,
        asset_id: command.assetId,
        start_date: range.start,
        end_date: range.end,
        timezone: space.timezone,
        limit_atoms: String(amount.atoms),
      })
      .execute();
    await trx
      .insertInto('budget_members')
      .values(
        members.map((category_id) => ({
          financial_space_id: command.financialSpaceId,
          budget_id: command.id,
          category_id,
        })),
      )
      .execute();
  }
  const reference = {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: command.id,
    resourceId: command.id,
    occurredAt: new Date(),
    correlationId: reservation.correlationId,
    authentication,
  };
  await createAuditWriter().append(trx, { ...reference, kind: 'budget.updated' });
  await createOutboxWriter().append(trx, {
    ...reference,
    kind: 'budget.updated',
    archived: command.archived,
  });
  return { resource_id: command.id };
}
export async function readBudgetMembers(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  ids: readonly string[],
) {
  const members = new Map<string, { id: string; name: string }[]>();
  for (let offset = 0; offset < ids.length; offset += 200) {
    const rows = await trx
      .selectFrom('budget_members as m')
      .innerJoin('categories as c', (j) =>
        j
          .onRef('c.financial_space_id', '=', 'm.financial_space_id')
          .onRef('c.id', '=', 'm.category_id'),
      )
      .select(['m.budget_id', 'c.id', 'c.name'])
      .where('m.financial_space_id', '=', spaceId)
      .where('m.budget_id', 'in', ids.slice(offset, offset + 200))
      .orderBy('c.id')
      .execute();
    for (const { budget_id, id, name } of rows) {
      const group = members.get(budget_id) ?? [];
      group.push({ id, name });
      members.set(budget_id, group);
    }
  }
  return members;
}
export async function listBudgets(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  month: string,
) {
  const { start } = monthRange(month);
  const ledger_version = await readReportVersion(trx, spaceId);
  const allocations = await trx
    .selectFrom('budget_allocations as b')
    .innerJoin('categories as c', (j) =>
      j
        .onRef('c.financial_space_id', '=', 'b.financial_space_id')
        .onRef('c.id', '=', 'b.category_id'),
    )
    .selectAll('b')
    .select(['c.name', 'c.direction'])
    .select(sql<string>`b.start_date::text`.as('start_date'))
    .select(sql<string>`b.end_date::text`.as('end_date'))
    .where('b.financial_space_id', '=', spaceId)
    .where('b.start_date', '=', start)
    .orderBy('c.name')
    .orderBy('b.id')
    .execute();
  const budgets = [];
  const membersByBudget = await readBudgetMembers(
    trx,
    spaceId,
    allocations.map((b) => b.id),
  );
  // Cache only identities and quotes inside this Ledger snapshot, never rounded flow values.
  const assets = createAssetsService();
  const identities = new Map<string, Awaited<ReturnType<typeof assets.readAsset>>>();
  const readAsset = async (id: string) => {
    if (!identities.has(id))
      identities.set(id, await assets.readAsset(trx, { financialSpaceId: spaceId, id }));
    return identities.get(id);
  };
  const quotes = new Map<
    string,
    Awaited<ReturnType<typeof historicalValuation>>['positions'][number]
  >();
  for (const b of allocations) {
    const asset = await readAsset(b.asset_id);
    if (!asset) throw new Error('budget asset missing');
    const members = membersByBudget.get(b.id) ?? [];
    const flows = await readBudgetActuals(
      trx,
      spaceId,
      members.map((m) => m.id),
      b.start_date,
      b.end_date,
    );
    let actual = 0n;
    const unvalued: typeof flows = [];
    for (const flow of flows) {
      if (flow.asset_id === asset.id) {
        actual += BigInt(flow.atoms);
        continue;
      }
      if (BigInt(flow.atoms) === 0n) continue;
      const source = await readAsset(flow.asset_id);
      if (!source) throw new Error('budget flow asset missing');
      const key = JSON.stringify([source.id, asset.id, flow.effective_date, b.timezone]);
      if (!quotes.has(key)) {
        const historical = await historicalValuation(trx, spaceId, {
          target_asset_id: asset.id,
          effective_date: flow.effective_date,
          timezone: b.timezone,
          at: null,
          positions: [{ asset_id: source.id, quantity: '1' }],
        });
        quotes.set(key, historical.positions[0]!);
      }
      const position = quotes.get(key)!;
      if (position.value === null) unvalued.push(flow);
      else
        actual += convertAtoms(
          BigInt(flow.atoms),
          source.decimalPlaces,
          asset.decimalPlaces,
          position.observation?.rate ?? position.market_quote!.rate,
          position.orientation === 'inverse',
          position.market_quote?.basis,
        );
    }
    const complete = unvalued.length === 0;
    const progress = budgetProgress(BigInt(b.limit_atoms), actual, complete, b.direction);
    const format = (a: bigint) => formatAtomicQuantity(a, asset.decimalPlaces);
    budgets.push({
      id: b.id,
      direction: b.direction,
      category_id: b.category_id,
      name: b.name,
      month,
      asset: assetBody(asset),
      timezone: b.timezone,
      version: b.version,
      archived: b.archived,
      members,
      limit: format(BigInt(b.limit_atoms)),
      actual: complete ? format(actual) : null,
      known_actual: format(actual),
      remaining: progress.remaining === null ? null : format(progress.remaining),
      percent: progress.percent,
      status: progress.status,
      unvalued_asset_ids: [...new Set(unvalued.map((f) => f.asset_id))],
      unvalued_flows: unvalued,
      actual_atoms: actual,
      limit_atoms: BigInt(b.limit_atoms),
    });
  }
  return { ledger_version, budgets };
}

/** Resolve missing historical quotes after authorized reads, using only public currency pairs. */
export async function resolveBudgets(
  result: Awaited<ReturnType<typeof listBudgets>>,
  valuationInput: Awaited<ReturnType<typeof readValuation>>,
) {
  const valuations = new Map<string, Awaited<ReturnType<typeof resolveValuation>>>();
  const budgets = [];
  const income = [];
  for (const {
    unvalued_flows,
    actual_atoms,
    limit_atoms,
    direction,
    ...budget
  } of result.budgets) {
    let actual = actual_atoms;
    const unvalued = new Set<string>();
    if (unvalued_flows.length && valuationInput && !valuations.has(budget.asset.id)) {
      const target = valuationInput.assets.find((asset) => asset.id === budget.asset.id)!;
      valuations.set(budget.asset.id, await resolveValuation({ ...valuationInput, target }));
    }
    const valuation = valuations.get(budget.asset.id);
    for (const flow of unvalued_flows) {
      const rate = valuation?.rates.find((rate) => rate.asset.id === flow.asset_id);
      if (!rate?.quote) unvalued.add(flow.asset_id);
      else
        actual += convertAtoms(
          BigInt(flow.atoms),
          rate.asset.decimalPlaces,
          budget.asset.decimal_places,
          rate.quote.rate,
          rate.quote.inverse,
          rate.quote.basis,
        );
    }
    const complete = unvalued.size === 0;
    const progress = budgetProgress(limit_atoms, actual, complete, direction);
    const format = (atoms: bigint) => formatAtomicQuantity(atoms, budget.asset.decimal_places);
    const row = {
      ...budget,
      actual: complete ? format(actual) : null,
      known_actual: format(actual),
      remaining: progress.remaining === null ? null : format(progress.remaining),
      percent: progress.percent,
      unvalued_asset_ids: [...unvalued],
    };
    const status = progress.status;
    if (
      status === 'met' ||
      status === 'pending' ||
      (status === 'incomplete' && direction === 'income')
    )
      income.push({ ...row, status });
    else budgets.push({ ...row, status });
  }
  return {
    ledger_version: result.ledger_version,
    budgets,
    income_budgets: income,
  };
}
export async function budgetActivity(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  id: string,
  cursor?: string,
  expected?: string,
) {
  const ledger_version = await readReportVersion(trx, spaceId, expected);
  const b = await trx
    .selectFrom('budget_allocations')
    .select([
      'id',
      sql<string>`start_date::text`.as('start_date'),
      sql<string>`end_date::text`.as('end_date'),
    ])
    .where('financial_space_id', '=', spaceId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!b) throw new ConfigurationFailure('not_found');
  // The URL can use mixed-case UUIDs. Key the lookup by the stored identifier.
  const members = (await readBudgetMembers(trx, spaceId, [b.id])).get(b.id);
  if (!members?.length) throw new Error('budget membership missing');
  const rows = await readBudgetActivity(
    trx,
    spaceId,
    members.map((m) => m.id),
    b.start_date,
    b.end_date,
    cursor,
  );
  const operations = [];
  const page = rows.slice(0, 50);
  const assets = await createAssetsService().readAssets(
    trx,
    spaceId,
    page.map((row) => row.asset_id),
  );
  for (const r of page) {
    const asset = assets.get(r.asset_id);
    if (!asset) throw new Error('budget activity asset missing');
    operations.push({
      id: r.id,
      effective_date: r.effective_date,
      asset: assetBody(asset),
      quantity: formatAtomicQuantity(BigInt(r.atoms), asset.decimalPlaces),
    });
  }
  return { ledger_version, operations, next_cursor: rows.length > 50 ? rows[49]!.id : null };
}
