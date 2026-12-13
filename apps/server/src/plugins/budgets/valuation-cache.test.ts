import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { expect, it, vi } from 'vitest';
import type { DatabaseSchema } from '../../database.js';
import { listBudgets } from './service.js';
import type { historicalValuation } from '../../assets/historical-rates.js';

const owners = vi.hoisted(() => ({
  assets: vi.fn(),
  historical: vi.fn<(...args: Parameters<typeof historicalValuation>) => Promise<unknown>>(),
  actuals: vi.fn(),
}));
vi.mock('../../assets/service.js', () => ({
  createAssetsService: () => ({ readAsset: owners.assets }),
}));
vi.mock('../../assets/historical-rates.js', () => ({ historicalValuation: owners.historical }));
vi.mock('../../ledger/budget-actuals.js', () => ({ readBudgetActuals: owners.actuals }));
vi.mock('../../ledger/reports.js', () => ({ readReportVersion: () => Promise.resolve('1') }));

it('reuses snapshot quotes without combining rounded flows, dates, timezones or later requests', async () => {
  const allocations = ['UTC', 'Europe/Paris'].map((timezone, i) => ({
    id: `budget-${i}`,
    category_id: `category-${i}`,
    asset_id: 'target',
    name: 'Synthetic',
    start_date: '2024-02-01',
    end_date: '2024-03-01',
    timezone,
    limit_atoms: '100',
    version: 1,
    archived: false,
  }));
  const flows = [
    ...['1', '1', '-3'].map((atoms) => ({
      asset_id: 'source',
      effective_date: '2024-02-10',
      atoms,
    })),
    ...['1', '1'].map((atoms) => ({ asset_id: 'source', effective_date: '2024-02-11', atoms })),
  ];
  owners.actuals.mockResolvedValue(flows);
  owners.assets.mockImplementation((_trx, { id }: { id: string }) =>
    Promise.resolve({
      id,
      kind: 'fiat',
      code: id === 'target' ? 'EUR' : 'USD',
      decimalPlaces: 2,
      displayPrecision: 2,
      displayName: id,
      shortDesignation: id,
      presentationVersion: 1,
      network: null,
      contractAddress: null,
    }),
  );
  owners.historical.mockImplementation((_trx, _space, input) =>
    Promise.resolve({
      positions: [
        {
          value: input.effective_date === '2024-02-11' ? null : '0.5',
          observation: { rate: '2' },
          market_quote: null,
          orientation: 'inverse',
        },
      ],
    }),
  );
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  let memberReads = 0;
  connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
    if (query.sql.includes('from "budget_members"')) memberReads++;
    return Promise.resolve({
      rows: (query.sql.includes('from "budget_allocations"')
        ? allocations
        : query.sql.includes('from "budget_members"')
          ? allocations.map((a) => ({ budget_id: a.id, id: a.category_id, name: a.name }))
          : []) as R[],
    });
  };
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (d) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  try {
    const read = () =>
      db.transaction().execute((trx) => listBudgets(trx, 'synthetic-space', '2024-02'));
    const result = await read();
    expect(memberReads).toBe(1);
    expect(result.budgets.map((budget) => budget.members)).toEqual(
      allocations.map((a) => [{ id: a.category_id, name: a.name }]),
    );
    expect(owners.assets).toHaveBeenCalledTimes(2);
    expect(owners.historical).toHaveBeenCalledTimes(4);
    for (const budget of result.budgets) {
      expect(budget.known_actual).toBe('-0.02'); // Half-even: 0 + 0 - 2; aggregate rounding would be 0.
      expect(budget.actual).toBeNull();
      expect(budget.unvalued_flows).toEqual(flows.slice(3));
    }
    expect(owners.historical.mock.calls.map((call) => call[2].timezone)).toEqual([
      'UTC',
      'UTC',
      'Europe/Paris',
      'Europe/Paris',
    ]);
    owners.historical.mockResolvedValue({
      positions: [
        { value: '1', observation: { rate: '1' }, market_quote: null, orientation: 'direct' },
      ],
    });
    const fresh = await read();
    expect(owners.historical).toHaveBeenCalledTimes(8);
    expect(fresh.budgets.map((budget) => budget.actual)).toEqual(['0.01', '0.01']);
  } finally {
    await db.destroy();
  }
});
