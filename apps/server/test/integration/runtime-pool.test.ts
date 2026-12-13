import { CompiledQuery } from 'kysely';
import { expect, it } from 'vitest';
import { createRuntimeDatabase } from '../../src/database.js';
import { createMigrationBarrier, createTestDatabase } from './helpers/postgres.js';

it('reuses a bounded number of parameterized SQL plans across runtime checkouts', async () => {
  const database = await createTestDatabase();
  const runtime = createRuntimeDatabase(database.runtimeUrl, { error() {} }, undefined, 1);
  try {
    const query = 'select $1::integer as value';
    for (let value = 0; value < 12; value++) {
      const result = await runtime.db.executeQuery<{ value: number }>(
        CompiledQuery.raw(query, [value]),
      );
      expect(result.rows).toEqual([{ value }]);
    }
    const plans = await runtime.db.executeQuery<{ generic_plans: string; custom_plans: string }>(
      CompiledQuery.raw(
        'select generic_plans::text, custom_plans::text from pg_prepared_statements where statement = $1',
        [query],
      ),
    );
    expect(plans.rows).toHaveLength(1);
    expect(Number(plans.rows[0]?.generic_plans)).toBeGreaterThan(0);
    for (let index = 0; index < 150; index++) {
      const result = await runtime.db.executeQuery<{ value: number }>(
        CompiledQuery.raw(`select $1::integer as value /* bounded-shape-${index} */`, [index]),
      );
      expect(result.rows).toEqual([{ value: index }]);
    }
    const count = await runtime.db.executeQuery<{ count: number }>(
      CompiledQuery.raw('select count(*)::integer as count from pg_prepared_statements'),
    );
    expect(count.rows[0]?.count).toBeLessThanOrEqual(128);
    await expect(
      runtime.db.executeQuery(CompiledQuery.raw('select 1 / $1::integer', [0])),
    ).rejects.toMatchObject({ code: '22012' });
    expect(
      (await runtime.db.executeQuery<{ value: number }>(CompiledQuery.raw(query, [42]))).rows,
    ).toEqual([{ value: 42 }]);
  } finally {
    await runtime.close();
    await database.drop();
  }
});

it('honors the configured runtime connection ceiling under concurrent work', async () => {
  const database = await createTestDatabase();
  const barrier = await createMigrationBarrier(database.superuserUrl);
  let read: (() => { total: number; idle: number; waiting: number }) | undefined;
  const runtime = createRuntimeDatabase(
    database.runtimeUrl,
    { error() {} },
    {
      register(_name, state) {
        read = state;
      },
      acquired() {},
    },
    2,
  );
  const pending = Array.from({ length: 3 }, () =>
    runtime.db.executeQuery(CompiledQuery.raw(barrier.blockingSql)),
  );
  try {
    const deadline = performance.now() + 5_000;
    while (performance.now() < deadline && !(read && (read().waiting > 0 || read().total > 2)))
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(read?.().total).toBe(2);
    expect(read?.().waiting).toBe(1);
  } finally {
    await barrier.release();
    await Promise.allSettled(pending);
    await runtime.close();
    await database.drop();
  }
});
