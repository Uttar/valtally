import { randomUUID } from 'node:crypto';
import { Kysely, sql } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type DatabaseSchema,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { readAccountGroupPositions } from '../../src/ledger/account-groups.js';
import { readOverviewContext } from '../../src/ledger/overview.js';
import { withTenantContext } from '../../src/tenancy.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

let database: TestDatabase;
let db: Kysely<DatabaseSchema>;
const actorId = randomUUID(),
  financialSpaceId = randomUUID(),
  asset = randomUUID();
const account = randomUUID(),
  expense = randomUUID(),
  income = randomUUID();
const expenseBacking = randomUUID(),
  incomeBacking = randomUUID();
const context = { actorId, financialSpaceId };
beforeAll(async () => {
  database = await createTestDatabase();
  const migration = createMigrationDatabase(database.migrationUrl, { error() {} });
  try {
    await migrateToLatest(
      migration.db,
      await loadMigrationCatalog(productionMigrationsDirectory()),
    );
  } finally {
    await migration.close();
  }
  db = createRuntimeDatabase(database.runtimeUrl, { error() {} }).db;
  await withSuperuser(database.superuserUrl, async (c) => {
    await c.query('BEGIN');
    await c.query(
      "INSERT INTO users(id,username,password_hash,is_owner) VALUES($1,'synthetic-projection','$argon2id$synthetic',false)",
      [actorId],
    );
    await c.query(
      "INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'EUR','fiat',2,2)",
      [asset, financialSpaceId],
    );
    await c.query(
      "INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale) VALUES($1,'Synthetic projection',$2,'UTC','en')",
      [financialSpaceId, asset],
    );
    await c.query(
      "INSERT INTO financial_space_members(financial_space_id,user_id,role) VALUES($1,$2,'owner')",
      [financialSpaceId, actorId],
    );
    await c.query(
      "INSERT INTO accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id,visibility,system_purpose) VALUES($1,$2,'Synthetic bank','bank','asset','single_asset',$3,'user',NULL),($4,$2,'Synthetic expense','system','expense','single_asset',$3,'system','category'),($5,$2,'Synthetic income','system','income','single_asset',$3,'system','category')",
      [account, financialSpaceId, asset, expenseBacking, incomeBacking],
    );
    await c.query(
      "INSERT INTO categories(id,financial_space_id,name,direction) VALUES($1,$2,'Synthetic expense','expense'),($3,$2,'Synthetic income','income')",
      [expense, financialSpaceId, income],
    );
    await c.query(
      "INSERT INTO category_backing_accounts(financial_space_id,category_id,category_direction,asset_id,account_id) VALUES($1,$2,'expense',$3,$4),($1,$5,'income',$3,$6)",
      [financialSpaceId, expense, asset, expenseBacking, income, incomeBacking],
    );
    for (const [index, quantity] of [-100, -150, 400].entries()) {
      const entry = randomUUID(),
        revision = randomUUID(),
        kind = quantity < 0 ? 'expense' : 'income';
      await c.query(
        "INSERT INTO journal_entries(id,financial_space_id,origin,entry_kind,current_revision_id) VALUES($1,$2,'api',$3,$4)",
        [entry, financialSpaceId, kind, revision],
      );
      await c.query(
        "INSERT INTO mutation_results(id,financial_space_id,actor_id,operation_id,idempotency_key_hash,request_digest,result_resource_type,result_resource_id) VALUES($1,$2,$3,'createTransaction',repeat(md5($1::uuid::text),2),repeat('0',64),'journal_entry',$1)",
        [entry, financialSpaceId, actorId],
      );
      await c.query(
        "INSERT INTO journal_entry_revisions(id,financial_space_id,journal_entry_id,revision_number,operation,state,effective_date,timezone,actor_id,correlation_id,committed_at,ledger_version,entry_kind,transaction_category_id) VALUES($1,$2,$3,1,'create','posted','2026-10-01','UTC',$4,$3,now(),$5,$6,$7)",
        [
          revision,
          financialSpaceId,
          entry,
          actorId,
          index + 1,
          kind,
          quantity < 0 ? expense : income,
        ],
      );
      await c.query(
        'INSERT INTO postings(financial_space_id,journal_entry_id,revision_id,posting_index,account_id,asset_id,quantity) VALUES($1,$2,$3,0,$4,$5,$6),($1,$2,$3,1,$7,$5,$8)',
        [
          financialSpaceId,
          entry,
          revision,
          account,
          asset,
          quantity,
          quantity < 0 ? expenseBacking : incomeBacking,
          -quantity,
        ],
      );
    }
    await c.query('INSERT INTO ledger_versions(financial_space_id,version) VALUES($1,3)', [
      financialSpaceId,
    ]);
    await c.query('COMMIT');
  });
}, 60_000);
afterAll(async () => {
  await db?.destroy();
  await database?.drop();
});
it('introduces empty additive projection tables with forced row security', async () => {
  await withSuperuser(database.superuserUrl, async (c) => {
    const { rows } = await c.query(
      "SELECT c.relname,c.relforcerowsecurity FROM pg_class c WHERE c.oid IN (to_regclass('ledger_read_state'),to_regclass('ledger_account_day_totals'),to_regclass('ledger_flow_day_totals')) ORDER BY c.relname",
    );
    expect(rows).toEqual(
      ['ledger_account_day_totals', 'ledger_flow_day_totals', 'ledger_read_state'].map(
        (relname) => ({ relname, relforcerowsecurity: true }),
      ),
    );
    for (const { relname } of rows)
      expect((await c.query(`SELECT count(*)::text n FROM ${relname}`)).rows).toEqual([{ n: '0' }]);
  });
});
it('prepares exact day totals and operation count without altering immutable history', async () => {
  const { prepareLedgerReadProjection } = await import('../../src/ledger/read-projections.js');
  expect(await prepareLedgerReadProjection(db, context)).toMatchObject({ status: 'prepared' });
  await withTenantContext(db, context, async (trx) => {
    const state =
      await sql`SELECT financial_version::text,operation_count::text FROM ledger_read_state WHERE financial_space_id=${financialSpaceId}`.execute(
        trx,
      );
    expect(state.rows).toEqual([{ financial_version: '3', operation_count: '3' }]);
    const totals =
      await sql`SELECT quantity::text,income::text,expense::text,row_count::text FROM ledger_account_day_totals WHERE financial_space_id=${financialSpaceId} AND account_id=${account}`.execute(
        trx,
      );
    expect(totals.rows).toEqual([
      { quantity: '150', income: '400', expense: '-250', row_count: '3' },
    ]);
    const flows =
      await sql`SELECT flow_kind,quantity::text,row_count::text FROM ledger_flow_day_totals WHERE financial_space_id=${financialSpaceId} AND account_id=${account} ORDER BY flow_kind`.execute(
        trx,
      );
    expect(flows.rows).toEqual([
      { flow_kind: 'expense', quantity: '-250', row_count: '2' },
      { flow_kind: 'income', quantity: '400', row_count: '1' },
    ]);
    expect(
      (
        await sql`SELECT count(*)::text n FROM journal_entry_revisions WHERE financial_space_id=${financialSpaceId}`.execute(
          trx,
        )
      ).rows,
    ).toEqual([{ n: '3' }]);
  });
  expect(await prepareLedgerReadProjection(db, context)).toMatchObject({ status: 'already_ready' });
});
it('requires a current owner, refuses cancelled work and isolates projection rows', async () => {
  const { prepareLedgerReadProjection } = await import('../../src/ledger/read-projections.js');
  expect(
    await prepareLedgerReadProjection(db, { actorId: randomUUID(), financialSpaceId }),
  ).toMatchObject({ status: 'denied' });
  const cancel = new AbortController();
  cancel.abort();
  expect(
    await prepareLedgerReadProjection(db, { ...context, signal: cancel.signal }),
  ).toMatchObject({ status: 'deferred' });
  await withTenantContext(db, { actorId, financialSpaceId: randomUUID() }, async (trx) => {
    for (const t of ['ledger_read_state', 'ledger_account_day_totals', 'ledger_flow_day_totals'])
      expect((await sql`SELECT count(*)::text n FROM ${sql.table(t)}`.execute(trx)).rows).toEqual([
        { n: '0' },
      ]);
  });
  expect((await sql`SELECT * FROM ledger_read_state`.execute(db)).rows).toEqual([]);
  await withSuperuser(database.dispatcherUrl, async (c) => {
    await expect(c.query('SELECT * FROM ledger_read_state')).rejects.toMatchObject({
      code: '42501',
    });
  });
});
it('defers a busy Ledger lock within one second and leaves prior state unchanged', async () => {
  const { prepareLedgerReadProjection } = await import('../../src/ledger/read-projections.js');
  const { acquireLedgerWriteLock } = await import('../../src/ledger/journal.js');
  let acquired!: () => void, release!: () => void;
  const locked = new Promise<void>((r) => {
      acquired = r;
    }),
    held = new Promise<void>((r) => {
      release = r;
    });
  const blocker = withTenantContext(db, context, async (trx) => {
    await acquireLedgerWriteLock(trx, financialSpaceId);
    acquired();
    await held;
  });
  await locked;
  try {
    const start = performance.now();
    expect(await prepareLedgerReadProjection(db, context)).toMatchObject({ status: 'deferred' });
    expect(performance.now() - start).toBeLessThan(1800);
  } finally {
    release();
    await blocker;
  }
});
it('rolls back and releases the lock when the whole preparation work deadline expires', async () => {
  const { prepareLedgerReadProjection } = await import('../../src/ledger/read-projections.js');
  await withTenantContext(db, context, (trx) =>
    sql`UPDATE ledger_read_state SET financial_version=0 WHERE financial_space_id=${financialSpaceId}`.execute(
      trx,
    ),
  );
  await withSuperuser(database.superuserUrl, (c) =>
    c.query(`CREATE FUNCTION synthetic_projection_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(6);RETURN NEW; END $$;
    CREATE TRIGGER synthetic_projection_delay BEFORE INSERT ON ledger_account_day_totals FOR EACH STATEMENT EXECUTE FUNCTION synthetic_projection_delay()`),
  );
  try {
    const result = await prepareLedgerReadProjection(db, context);
    expect(result).toMatchObject({ status: 'deferred' });
    expect(result.lockHeldMs).toBeLessThan(6500);
    await withTenantContext(db, context, async (trx) => {
      expect(
        (
          await sql`SELECT financial_version::text FROM ledger_read_state WHERE financial_space_id=${financialSpaceId}`.execute(
            trx,
          )
        ).rows,
      ).toEqual([{ financial_version: '0' }]);
      expect(
        (
          await sql`SELECT quantity::text FROM ledger_account_day_totals WHERE financial_space_id=${financialSpaceId} AND account_id=${account}`.execute(
            trx,
          )
        ).rows,
      ).toEqual([{ quantity: '150' }]);
    });
  } finally {
    await withSuperuser(database.superuserUrl, (c) =>
      c.query(
        'DROP TRIGGER synthetic_projection_delay ON ledger_account_day_totals; DROP FUNCTION synthetic_projection_delay()',
      ),
    );
  }
  expect(await prepareLedgerReadProjection(db, context)).toMatchObject({ status: 'prepared' });
});
it('rolls back cancellation during reconstruction before publishing readiness', async () => {
  const { prepareLedgerReadProjection } = await import('../../src/ledger/read-projections.js');
  await withTenantContext(db, context, (trx) =>
    sql`UPDATE ledger_read_state SET financial_version=0 WHERE financial_space_id=${financialSpaceId}`.execute(
      trx,
    ),
  );
  await withSuperuser(database.superuserUrl, (c) =>
    c.query(`CREATE FUNCTION synthetic_projection_cancel_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.2);RETURN NEW; END $$;
    CREATE TRIGGER synthetic_projection_cancel_delay BEFORE INSERT ON ledger_account_day_totals FOR EACH STATEMENT EXECUTE FUNCTION synthetic_projection_cancel_delay()`),
  );
  const cancel = new AbortController();
  const timer = setTimeout(() => cancel.abort(), 30);
  try {
    expect(
      await prepareLedgerReadProjection(db, { ...context, signal: cancel.signal }),
    ).toMatchObject({ status: 'deferred' });
    await withTenantContext(db, context, async (trx) => {
      expect(
        (
          await sql`SELECT financial_version::text FROM ledger_read_state WHERE financial_space_id=${financialSpaceId}`.execute(
            trx,
          )
        ).rows,
      ).toEqual([{ financial_version: '0' }]);
      expect(
        (
          await sql`SELECT quantity::text FROM ledger_account_day_totals WHERE financial_space_id=${financialSpaceId} AND account_id=${account}`.execute(
            trx,
          )
        ).rows,
      ).toEqual([{ quantity: '150' }]);
    });
  } finally {
    clearTimeout(timer);
    await withSuperuser(database.superuserUrl, (c) =>
      c.query(
        'DROP TRIGGER synthetic_projection_cancel_delay ON ledger_account_day_totals; DROP FUNCTION synthetic_projection_cancel_delay()',
      ),
    );
  }
});
function transactionServices() {
  return import('../../src/assets/service.js').then(async ({ createAssetsService }) => {
    const { createSpacesService } = await import('../../src/access/spaces.js');
    const { createMutationResults } = await import('../../src/commands/results.js');
    const { createAuditWriter } = await import('../../src/audit/service.js');
    const { createOutboxWriter } = await import('../../src/events/outbox.js');
    const { createCategoriesService } = await import('../../src/ledger/categories.js');
    const { createTransactionsService } = await import('../../src/ledger/transactions.js');
    const assets = createAssetsService(),
      spaces = createSpacesService({ db, assets }),
      mutations = createMutationResults(),
      audit = createAuditWriter(),
      outbox = createOutboxWriter();
    const categories = createCategoriesService({ db, spaces, mutations, audit });
    return createTransactionsService({
      db,
      spaces,
      assets,
      mutations,
      audit,
      outbox,
      categories,
      masterKey: Buffer.alloc(32, 13),
    });
  });
}
it('updates prepared totals and readiness atomically through a real command and its replay', async () => {
  const { prepareLedgerReadProjection } = await import('../../src/ledger/read-projections.js');
  await prepareLedgerReadProjection(db, context);
  const service = await transactionServices();
  const command = {
    direction: 'expense' as const,
    accountId: account,
    categoryId: expense,
    amount: { assetId: asset, quantity: '1.25' },
    effectiveDate: '2026-10-01',
  };
  const preview = await service.preview({ ...context, command });
  if (!preview.ok) throw new Error('synthetic preview');
  const request = {
    ...context,
    command,
    receipt: preview.result.receipt,
    idempotencyKey: randomUUID(),
  };
  const result = await service.commit(request);
  expect(result.ok).toBe(true);
  expect(await service.commit(request)).toEqual(result);
  await withTenantContext(db, context, async (trx) => {
    expect(
      (
        await sql`SELECT financial_version::text,operation_count::text FROM ledger_read_state WHERE financial_space_id=${financialSpaceId}`.execute(
          trx,
        )
      ).rows,
    ).toEqual([{ financial_version: '4', operation_count: '4' }]);
    expect(
      (
        await sql`SELECT quantity::text,expense::text,row_count::text FROM ledger_account_day_totals WHERE financial_space_id=${financialSpaceId} AND account_id=${account}`.execute(
          trx,
        )
      ).rows,
    ).toEqual([{ quantity: '25', expense: '-375', row_count: '4' }]);
  });
});
it('telescopes edit, delete and restore contributions and rolls back a failed outer command', async () => {
  const service = await transactionServices();
  const initial = {
    direction: 'expense' as const,
    accountId: account,
    categoryId: expense,
    amount: { assetId: asset, quantity: '0.5' },
    effectiveDate: '2026-10-01',
  };
  const p = await service.preview({ ...context, command: initial });
  if (!p.ok) throw new Error('synthetic preview');
  const c = await service.commit({
    ...context,
    command: initial,
    receipt: p.result.receipt,
    idempotencyKey: randomUUID(),
  });
  if (!c.ok) throw new Error('synthetic commit');
  const original = c.result.journalEntryRevisionId;
  let current = original;
  const correct = async (action: 'edit' | 'delete' | 'restore') => {
    const command = {
      entryId: c.result.journalEntryId,
      expectedRevisionId: current,
      action,
      ...(action === 'edit'
        ? { transaction: { ...initial, amount: { assetId: asset, quantity: '0.75' } } }
        : action === 'restore'
          ? { restoreRevisionId: original }
          : {}),
    };
    const p = await service.corrections.preview({ ...context, command });
    if (!p.ok) throw new Error('synthetic correction preview');
    const r = await service.corrections.commit({
      ...context,
      command,
      receipt: p.result.receipt,
      idempotencyKey: randomUUID(),
    });
    if (!r.ok) throw new Error('synthetic correction commit');
    current = r.result.journalEntryRevisionId;
  };
  const assert = async (quantity: string, count: string) =>
    withTenantContext(db, context, async (trx) => {
      expect(
        (
          await sql`SELECT quantity::text FROM ledger_account_day_totals WHERE financial_space_id=${financialSpaceId} AND account_id=${account}`.execute(
            trx,
          )
        ).rows,
      ).toEqual([{ quantity }]);
      expect(
        (
          await sql`SELECT operation_count::text FROM ledger_read_state WHERE financial_space_id=${financialSpaceId}`.execute(
            trx,
          )
        ).rows,
      ).toEqual([{ operation_count: count }]);
    });
  await assert('-25', '5');
  await correct('edit');
  await assert('-50', '5');
  await correct('delete');
  await assert('25', '4');
  await correct('restore');
  await assert('-25', '5');
  const { acquireLedgerWriteLock, allocateLedgerVersion } =
    await import('../../src/ledger/journal.js');
  const { writeJournalDrafts } = await import('../../src/ledger/writer.js');
  await expect(
    withTenantContext(db, context, async (trx) => {
      await acquireLedgerWriteLock(trx, financialSpaceId);
      const version = await allocateLedgerVersion(trx, financialSpaceId, new Date());
      const entry = await trx
        .selectFrom('journal_entry_revisions')
        .selectAll()
        .where('financial_space_id', '=', financialSpaceId)
        .where('id', '=', current)
        .executeTakeFirstOrThrow();
      const { user_account_visibility, category_direction, fee_category_direction, ...stored } =
        entry;
      expect({ user_account_visibility, category_direction, fee_category_direction }).toEqual({
        user_account_visibility: 'user',
        category_direction: 'expense',
        fee_category_direction: null,
      });
      await writeJournalDrafts(trx, financialSpaceId, [
        {
          revision: {
            ...stored,
            effective_date: '2026-10-01',
            id: randomUUID(),
            revision_number: entry.revision_number + 1,
            operation: 'delete',
            state: 'deleted',
            previous_revision_id: entry.id,
            ledger_version: version,
          },
          postings: [],
        },
      ]);
      throw new Error('synthetic_outer_failure');
    }),
  ).rejects.toThrow('synthetic_outer_failure');
  await assert('-25', '5');
});
it('leaves existing unprepared and temporarily disabled spaces on the canonical path', async () => {
  const { prepareLedgerReadProjection, configureLedgerReadProjections } =
    await import('../../src/ledger/read-projections.js');
  await withTenantContext(db, context, (trx) =>
    trx
      .deleteFrom('ledger_read_state')
      .where('financial_space_id', '=', financialSpaceId)
      .execute(),
  );
  const service = await transactionServices();
  const command = {
    direction: 'income' as const,
    accountId: account,
    categoryId: income,
    amount: { assetId: asset, quantity: '0.1' },
    effectiveDate: '2026-10-01',
  };
  const write = async () => {
    const p = await service.preview({ ...context, command });
    if (!p.ok) throw new Error('synthetic preview');
    return service.commit({
      ...context,
      command,
      receipt: p.result.receipt,
      idempotencyKey: randomUUID(),
    });
  };
  expect((await write()).ok).toBe(true);
  await withTenantContext(db, context, async (trx) => {
    expect(
      await trx
        .selectFrom('ledger_read_state')
        .select('id')
        .where('financial_space_id', '=', financialSpaceId)
        .execute(),
    ).toEqual([]);
  });
  expect(await prepareLedgerReadProjection(db, context)).toMatchObject({ status: 'prepared' });
  let version = '';
  await withTenantContext(db, context, async (trx) => {
    version = (
      await trx
        .selectFrom('ledger_read_state')
        .select('financial_version')
        .where('financial_space_id', '=', financialSpaceId)
        .executeTakeFirstOrThrow()
    ).financial_version;
  });
  configureLedgerReadProjections(db, false);
  try {
    expect((await write()).ok).toBe(true);
    expect(await prepareLedgerReadProjection(db, context)).toEqual({ status: 'disabled' });
  } finally {
    configureLedgerReadProjections(db, true);
  }
  await withTenantContext(db, context, async (trx) => {
    expect(
      (
        await trx
          .selectFrom('ledger_read_state')
          .select('financial_version')
          .where('financial_space_id', '=', financialSpaceId)
          .executeTakeFirstOrThrow()
      ).financial_version,
    ).toBe(version);
  });
  expect(await prepareLedgerReadProjection(db, context)).toMatchObject({ status: 'prepared' });
});
it('initializes a genuinely empty space and retains the pre-reservation version across writer chunks', async () => {
  const fresh = {
    actorId,
    financialSpaceId: randomUUID(),
    asset: randomUUID(),
    account: randomUUID(),
    category: randomUUID(),
    backing: randomUUID(),
    unmapped: randomUUID(),
  };
  await withSuperuser(database.superuserUrl, async (c) => {
    await c.query('BEGIN');
    await c.query(
      "INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'GBP','fiat',2,2)",
      [fresh.asset, fresh.financialSpaceId],
    );
    await c.query(
      "INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale) VALUES($1,'Synthetic empty projection',$2,'UTC','en')",
      [fresh.financialSpaceId, fresh.asset],
    );
    await c.query(
      "INSERT INTO financial_space_members(financial_space_id,user_id,role) VALUES($1,$2,'owner')",
      [fresh.financialSpaceId, actorId],
    );
    await c.query(
      "INSERT INTO accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id,visibility,system_purpose) VALUES($1,$2,'Synthetic bank','bank','asset','single_asset',$3,'user',NULL),($4,$2,'Synthetic backing','system','expense','single_asset',$3,'system','category')",
      [fresh.account, fresh.financialSpaceId, fresh.asset, fresh.backing],
    );
    await c.query(
      "INSERT INTO categories(id,financial_space_id,name,direction) VALUES($1,$2,'Synthetic category','expense')",
      [fresh.category, fresh.financialSpaceId],
    );
    await c.query(
      "INSERT INTO category_backing_accounts(financial_space_id,category_id,category_direction,asset_id,account_id) VALUES($1,$2,'expense',$3,$4)",
      [fresh.financialSpaceId, fresh.category, fresh.asset, fresh.backing],
    );
    // Exercise a retained system leg with no category mapping. The journal
    // tests actual allocations, not the revision's transaction_category_id.
    await c.query(
      "INSERT INTO accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id,visibility,system_purpose) VALUES($1,$2,'Synthetic unmapped','system','expense','single_asset',$3,'system','category')",
      [fresh.unmapped, fresh.financialSpaceId, fresh.asset],
    );
    await c.query('COMMIT');
  });
  const service = await transactionServices(),
    command = {
      direction: 'expense' as const,
      accountId: fresh.account,
      categoryId: fresh.category,
      amount: { assetId: fresh.asset, quantity: '1.25' },
      effectiveDate: '2026-10-01',
    };
  const p = await service.preview({ ...fresh, command });
  if (!p.ok) throw new Error('synthetic preview');
  expect(
    (
      await service.commit({
        ...fresh,
        command,
        receipt: p.result.receipt,
        idempotencyKey: randomUUID(),
      })
    ).ok,
  ).toBe(true);
  const { acquireLedgerWriteLock, allocateLedgerVersions } =
    await import('../../src/ledger/journal.js');
  const { writeJournalDrafts } = await import('../../src/ledger/writer.js');
  const { projectionReady } = await import('../../src/ledger/read-projections.js');
  await withTenantContext(db, fresh, async (trx) => {
    expect(
      (
        await trx
          .selectFrom('ledger_read_state')
          .select(['financial_version', 'operation_count'])
          .where('financial_space_id', '=', fresh.financialSpaceId)
          .execute()
      ).map((x) => ({ ...x })),
    ).toEqual([{ financial_version: '1', operation_count: '1' }]);
    await acquireLedgerWriteLock(trx, fresh.financialSpaceId);
    expect(await allocateLedgerVersions(trx, fresh.financialSpaceId, new Date(), 2)).toBe('3');
    for (const [index, quantity] of [-10, -20].entries()) {
      const id = randomUUID(),
        revision = randomUUID();
      await trx
        .insertInto('mutation_results')
        .values({
          id,
          financial_space_id: fresh.financialSpaceId,
          actor_id: actorId,
          operation_id: 'createTransaction',
          idempotency_key_hash: id.replaceAll('-', '').repeat(2),
          request_digest: '0'.repeat(64),
          result_resource_type: 'journal_entry',
          result_resource_id: id,
        })
        .execute();
      await writeJournalDrafts(trx, fresh.financialSpaceId, [
        {
          entry: {
            id,
            financial_space_id: fresh.financialSpaceId,
            origin: 'api',
            entry_kind: 'expense',
            opening_account_id: null,
            current_revision_id: revision,
          },
          revision: {
            id: revision,
            financial_space_id: fresh.financialSpaceId,
            journal_entry_id: id,
            revision_number: 1,
            operation: 'create',
            state: 'posted',
            entry_kind: 'expense',
            effective_date: '2026-10-01',
            timezone: 'UTC',
            actor_id: actorId,
            correlation_id: id,
            committed_at: new Date(),
            ledger_version: String(index + 2),
            transaction_category_id: fresh.category,
          },
          postings: [
            {
              financial_space_id: fresh.financialSpaceId,
              journal_entry_id: id,
              revision_id: revision,
              posting_index: 0,
              account_id: fresh.account,
              asset_id: fresh.asset,
              quantity: String(quantity),
              reconciliation_line_id: null,
            },
            {
              financial_space_id: fresh.financialSpaceId,
              journal_entry_id: id,
              revision_id: revision,
              posting_index: 1,
              account_id: fresh.unmapped,
              asset_id: fresh.asset,
              quantity: String(-quantity),
              reconciliation_line_id: null,
            },
          ],
        },
      ]);
      expect(
        (
          await sql<{
            ready: boolean;
          }>`SELECT ${projectionReady(trx, fresh.financialSpaceId)} ready`.execute(trx)
        ).rows[0]!.ready,
      ).toBe(false);
    }
  });
  await withTenantContext(db, fresh, async (trx) => {
    expect(
      await trx
        .selectFrom('ledger_read_state')
        .select(['financial_version', 'operation_count'])
        .where('financial_space_id', '=', fresh.financialSpaceId)
        .execute(),
    ).toEqual([{ financial_version: '3', operation_count: '3' }]);
    expect(
      (
        await sql`SELECT quantity::text FROM ledger_account_day_totals WHERE financial_space_id=${fresh.financialSpaceId} AND account_id=${fresh.account}`.execute(
          trx,
        )
      ).rows,
    ).toEqual([{ quantity: '-155' }]);
  });

  const { readJournal } = await import('../../src/ledger/workspace.js');
  const { createAssetsService } = await import('../../src/assets/service.js');
  await withTenantContext(db, fresh, async (trx) => {
    const query = { uncategorized: true, limit: 1 };
    const assets = createAssetsService();
    const page = { summary: false, export: true };
    const read = (order: 'asc' | 'desc', cursor?: string) =>
      readJournal(trx, fresh.financialSpaceId, { ...query, order, cursor }, assets, page);
    const expected = await readJournal(trx, fresh.financialSpaceId, { ...query, limit: 5 }, assets);
    expect(expected.operations).toHaveLength(2);
    const first = await read('desc');
    expect(first.operations).toEqual(expected.operations.slice(0, 1));
    expect(first.next_cursor).toBeTruthy();
    const next = await read('desc', first.next_cursor!);
    expect(next.operations).toEqual(expected.operations.slice(1));
    expect(next.next_cursor).toBeNull();
    expect((await read('asc')).operations).toEqual(next.operations);
    const later = await readJournal(
      trx,
      fresh.financialSpaceId,
      { ...query, from: '2026-10-02' },
      assets,
      page,
    );
    expect(later.operations).toEqual([]);
  });
});
it('falls back to canonical money for missing, unknown-format, stale and disabled projections', async () => {
  const { prepareLedgerReadProjection, configureLedgerReadProjections } =
    await import('../../src/ledger/read-projections.js');
  const { readAccountBalanceSnapshot } = await import('../../src/ledger/journal.js');
  const { readOperationUsage } = await import('../../src/ledger/operation-quota.js');
  const read = () =>
    withTenantContext(db, context, async (trx) => ({
      balance: (await readAccountBalanceSnapshot(trx, financialSpaceId, account)).atoms,
      count: await readOperationUsage(trx, financialSpaceId),
      positions: await readAccountGroupPositions(trx, financialSpaceId),
      coverage: await readOverviewContext(trx, financialSpaceId),
    }));
  const expected = await read();
  expect(expected).toMatchObject({
    balance: -5n,
    count: 7n,
    coverage: { history_start: '2026-10-01' },
  });
  expect(await read()).toEqual(expected);
  for (const mode of ['unknown', 'stale', 'missing', 'disabled']) {
    await withTenantContext(db, context, async (trx) => {
      await sql`UPDATE ledger_account_day_totals SET quantity=99999,effective_date=effective_date-9000 WHERE financial_space_id=${financialSpaceId} AND account_id=${account}`.execute(
        trx,
      );
      await sql`UPDATE ledger_read_state SET operation_count=99999 WHERE financial_space_id=${financialSpaceId}`.execute(
        trx,
      );
      if (mode === 'unknown')
        await sql`UPDATE ledger_read_state SET format_version=2 WHERE financial_space_id=${financialSpaceId}`.execute(
          trx,
        );
      if (mode === 'stale')
        await sql`UPDATE ledger_read_state SET financial_version=0 WHERE financial_space_id=${financialSpaceId}`.execute(
          trx,
        );
      if (mode === 'missing')
        await trx
          .deleteFrom('ledger_read_state')
          .where('financial_space_id', '=', financialSpaceId)
          .execute();
    });
    if (mode === 'disabled') configureLedgerReadProjections(db, false);
    try {
      expect(await read(), mode).toEqual(expected);
    } finally {
      configureLedgerReadProjections(db, true);
    }
    await withTenantContext(db, context, (trx) =>
      sql`UPDATE ledger_read_state SET financial_version=0 WHERE financial_space_id=${financialSpaceId}`.execute(
        trx,
      ),
    );
    expect(await prepareLedgerReadProjection(db, context)).toMatchObject({ status: 'prepared' });
  }
});
it('keeps cursor pages exact when dense obsolete revisions exhaust candidate batches', async () => {
  const service = await transactionServices();
  const initial = {
    direction: 'income' as const,
    accountId: account,
    categoryId: income,
    amount: { assetId: asset, quantity: '0.01' },
    effectiveDate: '2026-10-21',
  };
  const p = await service.preview({ ...context, command: initial });
  if (!p.ok) throw new Error('synthetic preview');
  const created = await service.commit({
    ...context,
    command: initial,
    receipt: p.result.receipt,
    idempotencyKey: randomUUID(),
  });
  if (!created.ok) throw new Error('synthetic commit');
  let revision = created.result.journalEntryRevisionId;
  for (let n = 0; n < 21; n++) {
    const command = {
      entryId: created.result.journalEntryId,
      expectedRevisionId: revision,
      action: 'edit' as const,
      transaction: {
        ...initial,
        effectiveDate: n === 20 ? '2026-01-01' : n % 2 ? '2020-01-01' : '2026-10-21',
      },
    };
    const p = await service.corrections.preview({ ...context, command });
    if (!p.ok) throw new Error('synthetic dense preview');
    const result = await service.corrections.commit({
      ...context,
      command,
      receipt: p.result.receipt,
      idempotencyKey: randomUUID(),
    });
    if (!result.ok) throw new Error('synthetic dense commit');
    revision = result.result.journalEntryRevisionId;
  }
  const { formatAtomicQuantity } = await import('../../src/ledger/opening-amount.js');
  for (const categoryId of [undefined, income]) {
    const categoryPredicate = categoryId
      ? sql`AND EXISTS(SELECT 1 FROM postings cp JOIN category_backing_accounts cb ON cb.financial_space_id=cp.financial_space_id AND cb.account_id=cp.account_id WHERE cp.financial_space_id=${financialSpaceId} AND cp.revision_id=r.id AND cb.category_id=${categoryId})`
      : sql``;
    const matchingAtoms = await withTenantContext(
      db,
      context,
      async (trx) =>
        (
          await sql<{
            quantity: string;
          }>`SELECT coalesce(sum(p.quantity),0)::text quantity FROM postings p JOIN journal_entries e ON e.financial_space_id=p.financial_space_id AND e.id=p.journal_entry_id AND e.current_revision_id=p.revision_id JOIN journal_entry_revisions r ON r.financial_space_id=e.financial_space_id AND r.id=e.current_revision_id WHERE e.financial_space_id=${financialSpaceId} AND p.account_id=${account} AND r.state='posted' ${categoryPredicate}`.execute(
            trx,
          )
        ).rows[0]!.quantity,
    );
    for (const order of ['asc', 'desc'] as const) {
      const expected = await withTenantContext(db, context, async (trx) =>
        (
          await sql<{
            id: string;
          }>`SELECT e.id FROM journal_entries e JOIN journal_entry_revisions r ON r.financial_space_id=e.financial_space_id AND r.id=e.current_revision_id WHERE e.financial_space_id=${financialSpaceId} AND r.state='posted' ${categoryPredicate} ORDER BY r.effective_date ${sql.raw(order)},e.id ${sql.raw(order)}`.execute(
            trx,
          )
        ).rows.map((r) => r.id),
      );
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 30; page++) {
        const result = await service.journal(actorId, financialSpaceId, {
          limit: 1,
          order,
          ...(categoryId ? { category_id: categoryId } : {}),
          ...(cursor ? { cursor } : {}),
        });
        if (!result) throw new Error('synthetic page');
        expect(result.summary.find((r) => r.asset.id === asset)?.matching_change).toBe(
          formatAtomicQuantity(BigInt(matchingAtoms), 2),
        );
        seen.push(...result.operations.map((r) => r.id));
        if (!result.next_cursor) break;
        cursor = result.next_cursor;
      }
      expect(seen, order).toEqual(expected);
      expect(new Set(seen).size).toBe(seen.length);
    }
  }
});
it('prepares only explicitly selected live owner and space pairs with counts-only progress', async () => {
  const { prepareLedgerReadScopes } = await import('../../src/ledger/projection-preparation.js');
  const progress: unknown[] = [];
  const result = await prepareLedgerReadScopes(
    db,
    [
      context,
      { actorId, financialSpaceId: randomUUID() },
      { actorId: randomUUID(), financialSpaceId },
    ],
    { onProgress: (p) => progress.push(p) },
  );
  expect(result).toEqual({
    total: 3,
    processed: 3,
    prepared: 0,
    already_ready: 1,
    deferred: 0,
    denied: 2,
    disabled: 0,
    mismatches: 0,
  });
  expect(progress).toHaveLength(3);
  expect(JSON.stringify(progress)).not.toContain(actorId);
  expect(JSON.stringify(progress)).not.toContain(financialSpaceId);
});
it('holds current owner admission while rebuilding and releasing preparation', async () => {
  const { prepareLedgerReadProjection } = await import('../../src/ledger/read-projections.js');
  await withTenantContext(db, context, (trx) =>
    sql`UPDATE ledger_read_state SET financial_version=0 WHERE financial_space_id=${financialSpaceId}`.execute(
      trx,
    ),
  );
  await withSuperuser(database.superuserUrl, (c) =>
    c.query(`CREATE FUNCTION synthetic_projection_owner_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.5); RETURN NEW; END $$;
    CREATE TRIGGER synthetic_projection_owner_delay BEFORE INSERT ON ledger_account_day_totals FOR EACH STATEMENT EXECUTE FUNCTION synthetic_projection_owner_delay()`),
  );
  const preparing = prepareLedgerReadProjection(db, context);
  try {
    await withSuperuser(database.superuserUrl, async (c) => {
      let waiting = false;
      for (let n = 0; n < 100; n++) {
        const r = await c.query<{ waiting: boolean }>(
          "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='PgSleep' AND application_name='valtally-server') AS waiting",
        );
        if (r.rows[0]!.waiting) {
          waiting = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(waiting).toBe(true);
      await c.query('BEGIN');
      try {
        await expect(
          c.query('SELECT id FROM financial_spaces WHERE id=$1 FOR NO KEY UPDATE NOWAIT', [
            financialSpaceId,
          ]),
        ).rejects.toMatchObject({ code: '55P03' });
      } finally {
        await c.query('ROLLBACK');
      }
    });
  } finally {
    await preparing;
    await withSuperuser(database.superuserUrl, (c) =>
      c.query(
        'DROP TRIGGER synthetic_projection_owner_delay ON ledger_account_day_totals; DROP FUNCTION synthetic_projection_owner_delay()',
      ),
    );
  }
});
