import { createSpacesService } from '../../src/access/spaces.js';
import { createMutationResults } from '../../src/commands/results.js';
import { createAuditWriter } from '../../src/audit/service.js';
import { createOutboxWriter } from '../../src/events/outbox.js';
import { createCategoriesService } from '../../src/ledger/categories.js';
import { createTransactionsService } from '../../src/ledger/transactions.js';
import { createTransfersService } from '../../src/ledger/transfers.js';
import { createAccountOpeningsService } from '../../src/ledger/openings.js';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Kysely, PostgresDialect, CompiledQuery, type Transaction } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  createImportApplicationService,
  type ResolvedImportPlan,
} from '../../src/ingestion/application.js';
import { readLinkedImportSources } from '../../src/ingestion/repository.js';
import { createAssetsService } from '../../src/assets/service.js';
import { createMigrationDatabase, type DatabaseSchema } from '../../src/database.js';
import { readAccountGroupPositions } from '../../src/ledger/account-groups.js';
import { readOverviewContext } from '../../src/ledger/overview.js';
import { readJournal } from '../../src/ledger/workspace.js';
import { readJournalReport, readAnalysisFlows } from '../../src/ledger/reports.js';
import { activateOperationQuota, configureSpacePlanPolicy } from '../../src/access/space-plan.js';
import { readOperationUsage } from '../../src/ledger/operation-quota.js';
import { readAccountBalances } from '../../src/ledger/account-balances.js';
import { readAccountBalanceSnapshot, readFinancialSnapshot } from '../../src/ledger/journal.js';
import { readDebtPositions } from '../../src/ledger/debt-positions.js';
import { bankHistoryMatches } from '../../src/ledger/import-batch.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { withTenantContext } from '../../src/tenancy.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

const actor = randomUUID();
const emptyAccount = randomUUID();
const mediumActor = randomUUID();
const largeActor = randomUUID();
let database: TestDatabase;
let db: Kysely<DatabaseSchema>;
let foreignSpace: string;
let fixture: { actor: string; space: string; asset: string; account: string; category: string };
let mediumFixture: typeof fixture;
let largeFixture: typeof fixture;
let hundredThousandFixture: typeof fixture;
let queries: { sql: string; parameters: readonly unknown[] }[] | undefined;
let planNumber = 0;
interface Plan {
  'Node Type': string;
  'Shared Hit Blocks': number;
  'Shared Read Blocks': number;
  'Temp Written Blocks'?: number;
  'Actual Rows': number;
  'Actual Loops': number;
  'Relation Name'?: string;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Join Filter'?: number;
  Plans?: Plan[];
}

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
  await withSuperuser(database.superuserUrl, async (c) => {
    await c.query('BEGIN');
    await c.query(
      `CREATE TEMP TABLE fixture_spaces AS SELECT i,gen_random_uuid() space,gen_random_uuid() asset,
      gen_random_uuid() account,gen_random_uuid() backing,gen_random_uuid() category,
      gen_random_uuid() income_backing,gen_random_uuid() income_category,
      CASE WHEN i=95 THEN $1::uuid WHEN i=70 THEN $2::uuid WHEN i=96 THEN $3::uuid ELSE gen_random_uuid() END actor,
      CASE WHEN i=96 THEN 16000 WHEN i=97 THEN 100000 WHEN i<70 THEN 100 WHEN i<95 THEN 1000 ELSE 10000 END entries FROM generate_series(0,99) i`,
      [actor, mediumActor, largeActor],
    );
    await c.query(`INSERT INTO users(id,username,password_hash,is_owner)
      SELECT actor,'synthetic-read-cost-'||i,'$argon2id$synthetic',false FROM fixture_spaces`);
    await c.query(`INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision)
      SELECT asset,space,'EUR','fiat',2,2 FROM fixture_spaces`);
    await c.query(`INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale)
      SELECT space,'Synthetic read cost',asset,'UTC','en' FROM fixture_spaces`);
    await c.query(
      `INSERT INTO financial_space_members(financial_space_id,user_id,role) SELECT space,actor,'owner' FROM fixture_spaces`,
    );
    await c.query(`INSERT INTO accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id,visibility,system_purpose)
      SELECT account,space,'Synthetic bank','bank','asset','single_asset',asset,'user',NULL FROM fixture_spaces
      UNION ALL SELECT backing,space,'Synthetic backing','system','expense','single_asset',asset,'system','category' FROM fixture_spaces
      UNION ALL SELECT income_backing,space,'Synthetic income backing','system','income','single_asset',asset,'system','category' FROM fixture_spaces`);
    await c.query(`INSERT INTO categories(id,financial_space_id,name,direction)
      SELECT category,space,'Synthetic expense','expense' FROM fixture_spaces
      UNION ALL SELECT income_category,space,'Synthetic income','income' FROM fixture_spaces`);
    await c.query(`INSERT INTO categories(financial_space_id,name,direction)
      SELECT space,'Synthetic unused '||n,'expense' FROM fixture_spaces CROSS JOIN generate_series(1,58) n`);
    await c.query(`INSERT INTO category_backing_accounts(financial_space_id,category_id,category_direction,asset_id,account_id)
      SELECT space,category,'expense',asset,backing FROM fixture_spaces
      UNION ALL SELECT space,income_category,'income',asset,income_backing FROM fixture_spaces`);
    await c.query(`CREATE TEMP TABLE fixture_entries AS SELECT f.*,n,gen_random_uuid() entry,gen_random_uuid() revision,
      CASE WHEN n%2=0 THEN 'income' ELSE 'expense' END kind,
      CASE WHEN n%2=0 THEN income_category ELSE category END selected_category,
      CASE WHEN n%2=0 THEN income_backing ELSE backing END selected_backing,
      CASE WHEN n%2=0 THEN 100 ELSE -100 END quantity
      FROM fixture_spaces f CROSS JOIN LATERAL generate_series(1,f.entries) n`);
    await c.query(`INSERT INTO journal_entries(id,financial_space_id,origin,entry_kind,current_revision_id)
      SELECT entry,space,'api',kind,revision FROM fixture_entries`);
    await c.query(
      `INSERT INTO mutation_results(id,financial_space_id,actor_id,operation_id,idempotency_key_hash,request_digest,result_resource_type,result_resource_id)
      SELECT entry,space,actor,'createTransaction',repeat(md5(entry::text),2),repeat('0',64),'journal_entry',entry FROM fixture_entries`,
    );
    await c.query(
      `INSERT INTO journal_entry_revisions(id,financial_space_id,journal_entry_id,revision_number,operation,state,
      effective_date,timezone,actor_id,correlation_id,committed_at,ledger_version,entry_kind,transaction_category_id)
      SELECT revision,space,entry,1,'create','posted',DATE '2025-01-01'+(n%365),'UTC',actor,entry,now(),n,kind,selected_category
      FROM fixture_entries`,
    );
    await c.query(`INSERT INTO postings(financial_space_id,journal_entry_id,revision_id,posting_index,account_id,asset_id,quantity)
      SELECT space,entry,revision,0,account,asset,quantity FROM fixture_entries
      UNION ALL SELECT space,entry,revision,1,selected_backing,asset,-quantity FROM fixture_entries`);
    await c.query(
      `INSERT INTO ledger_versions(financial_space_id,version) SELECT space,entries FROM fixture_spaces`,
    );
    await c.query(
      `INSERT INTO accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id)
      SELECT $1,space,'Synthetic empty','bank','asset','single_asset',asset FROM fixture_spaces WHERE i=95`,
      [emptyAccount],
    );
    await c.query('ANALYZE');
    fixture = (
      await c.query<typeof fixture>(
        'SELECT actor,space,asset,account,category FROM fixture_spaces WHERE i=95',
      )
    ).rows[0]!;
    mediumFixture = (
      await c.query<typeof fixture>(
        'SELECT actor,space,asset,account,category FROM fixture_spaces WHERE i=70',
      )
    ).rows[0]!;
    largeFixture = (
      await c.query<typeof fixture>(
        'SELECT actor,space,asset,account,category FROM fixture_spaces WHERE i=96',
      )
    ).rows[0]!;
    hundredThousandFixture = (
      await c.query<typeof fixture>(
        'SELECT actor,space,asset,account,category FROM fixture_spaces WHERE i=97',
      )
    ).rows[0]!;
    const resultId = randomUUID();
    await c.query(
      `INSERT INTO import_results(id,financial_space_id,adapter_version,source_set_identity,plan_digest,file_manifest,entry_count)
       VALUES($1,$2,'migration.read-cost.v1',repeat('a',64),repeat('b',64),'[]',10000)`,
      [resultId, fixture.space],
    );
    await c.query(
      `INSERT INTO import_source_links(financial_space_id,import_result_id,source_identity,journal_entry_id,revision_id)
       SELECT financial_space_id,$2,repeat(md5(id::text),2),id,current_revision_id
       FROM journal_entries WHERE financial_space_id=$1`,
      [fixture.space, resultId],
    );
    foreignSpace = (await c.query<{ space: string }>('SELECT space FROM fixture_spaces WHERE i=96'))
      .rows[0]!.space;
    await c.query('COMMIT');
  });
  db = new Kysely<DatabaseSchema>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({
        connectionString: database.runtimeUrl,
        max: 1,
        statement_timeout: 10_000,
      }),
    }),
    log: (event) => {
      if (event.level === 'query') queries?.push(event.query);
    },
  });
}, 90_000);

afterAll(async () => {
  await db?.destroy();
  await database?.drop();
});

it('keeps import matching within one bounded read-work budget for a page of source rows', async () => {
  await withTenantContext(
    db,
    { actorId: fixture.actor, financialSpaceId: fixture.space },
    async (trx) => {
      const rows = Array.from({ length: 100 }, () => ({
        id: randomUUID(),
        date: '2025-01-02',
        amount: '1',
        direction: 'expense' as const,
      }));
      const account = { id: fixture.account, assetId: fixture.asset, decimalPlaces: 2 };
      const measured = await measure(trx, () =>
        bankHistoryMatches(trx, fixture.space, account, rows),
      );
      expect(measured.result.size).toBe(100);
      for (const row of rows) {
        expect(measured.result.get(row.id)?.matches).toHaveLength(10);
        expect(measured.result.get(row.id)?.next_matches_offset).toBe(10);
      }
      expect(measured.statements, 'matches a source page without one history query per row').toBe(
        1,
      );
      expect(measured.blocks).toBeLessThan(20_000);
      expect(measured.rowLookups).toBeLessThan(2_000);
      expect(measured.visitedRows).toBeLessThan(500_000);
      const last = await bankHistoryMatches(trx, fixture.space, account, [rows[0]!], {
        rowId: rows[0]!.id,
        offset: 10,
      });
      expect(last.get(rows[0]!.id)?.matches).toHaveLength(4);
      expect(last.get(rows[0]!.id)?.next_matches_offset).toBeNull();
      const mixedPages = await bankHistoryMatches(
        trx,
        fixture.space,
        account,
        [rows[0]!, rows[1]!],
        { rowId: rows[0]!.id, offset: 10 },
      );
      expect(mixedPages.get(rows[0]!.id)?.matches).toHaveLength(4);
      expect(mixedPages.get(rows[1]!.id)?.matches).toHaveLength(10);
      expect(mixedPages.get(rows[1]!.id)?.next_matches_offset).toBe(10);
      const foreign = await bankHistoryMatches(trx, foreignSpace, account, [rows[0]!]);
      expect(foreign.get(rows[0]!.id)?.matches).toEqual([]);
      const match = measured.result.get(rows[0]!.id)!.matches[0]!;
      const targeted = await bankHistoryMatches(trx, fixture.space, account, [rows[0]!], {
        target: { journalEntryId: match.journal_entry_id, revisionId: match.revision_id },
      });
      expect(targeted.get(rows[0]!.id)?.matches).toEqual([match]);
    },
  );
});

async function measure<T>(
  trx: Transaction<DatabaseSchema>,
  run: () => Promise<T>,
  includeReadState = false,
) {
  queries = [];
  let result: T;
  let emitted: NonNullable<typeof queries>;
  try {
    result = await run();
    emitted = queries;
  } finally {
    queries = undefined;
  }
  let explained = 0;
  const cost = {
    custom: {
      blocks: 0,
      rowLookups: 0,
      visitedRows: 0,
      tempWrites: 0,
      historyRows: 0,
      stateScans: 0,
      summaryHistoryPlanNodes: 0,
    },
    generic: {
      blocks: 0,
      rowLookups: 0,
      visitedRows: 0,
      tempWrites: 0,
      historyRows: 0,
      stateScans: 0,
      summaryHistoryPlanNodes: 0,
    },
  };
  const visit = (node: Plan, total: typeof cost.custom, summary: boolean) => {
    const loops = node['Actual Loops'];
    if (node['Relation Name'] === 'ledger_read_state') total.stateScans += loops;
    if (
      ['journal_entries', 'journal_entry_revisions', 'postings'].includes(
        node['Relation Name'] ?? '',
      )
    ) {
      total.historyRows += (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0)) * loops;
      // Even an unexecuted branch has to be planned on every custom-plan call.
      if (summary) total.summaryHistoryPlanNodes++;
    }
    total.visitedRows += node['Node Type'].includes('Scan')
      ? (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0)) * loops
      : (node['Rows Removed by Join Filter'] ?? 0) * loops;
    if (node['Relation Name'] && node['Node Type'].includes('Index')) total.rowLookups += loops;
    node.Plans?.forEach((child) => visit(child, total, summary));
  };
  const literal = (value: unknown) => {
    if (value === null) return 'NULL';
    if (typeof value === 'string') return pg.escapeLiteral(value);
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    throw new Error('Unsupported synthetic plan parameter');
  };
  for (const query of emitted) {
    if (
      !/^(select|with)/i.test(query.sql.trimStart()) ||
      (!/(postings|journal_entries|ledger_account_day_totals|ledger_flow_day_totals)/.test(
        query.sql,
      ) &&
        !(includeReadState && query.sql.includes('ledger_read_state')))
    )
      continue;
    for (const mode of ['custom', 'generic'] as const) {
      let statement = 'EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ' + query.sql;
      let parameters = [...query.parameters];
      if (mode === 'generic') {
        await trx.executeQuery(CompiledQuery.raw('SET LOCAL plan_cache_mode=force_generic_plan'));
        await trx.executeQuery(CompiledQuery.raw('PREPARE read_cost_diagnostic AS ' + query.sql));
        statement =
          'EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) EXECUTE read_cost_diagnostic(' +
          query.parameters.map(literal).join(',') +
          ')';
        parameters = [];
      }
      let plan;
      try {
        plan = await trx.executeQuery<{ 'QUERY PLAN': { Plan: Plan }[] }>(
          CompiledQuery.raw(statement, parameters),
        );
      } finally {
        if (mode === 'generic') {
          await trx.executeQuery(CompiledQuery.raw('DEALLOCATE read_cost_diagnostic'));
          await trx.executeQuery(CompiledQuery.raw('SET LOCAL plan_cache_mode=auto'));
        }
      }
      explained++;
      const root = plan.rows[0]!['QUERY PLAN'][0]!.Plan;
      const planDirectory = process.env['VALTALLY_READ_COST_PLAN_DIRECTORY'];
      if (planDirectory) {
        mkdirSync(planDirectory, { recursive: true, mode: 0o700 });
        writeFileSync(
          join(planDirectory, `plan-${++planNumber}.json`),
          JSON.stringify({ mode, sql: query.sql, explain: plan.rows[0]!['QUERY PLAN'] }, null, 2),
          { mode: 0o600 },
        );
      }
      cost[mode].blocks += root['Shared Hit Blocks'] + root['Shared Read Blocks'];
      cost[mode].tempWrites += root['Temp Written Blocks'] ?? 0;
      visit(root, cost[mode], query.sql.includes('summary_accounts'));
    }
  }
  expect(explained, 'measures emitted Ledger read SQL').toBeGreaterThan(0);
  return {
    result,
    statements: explained / 2,
    blocks: cost.custom.blocks,
    genericBlocks: cost.generic.blocks,
    tempWrites: cost.custom.tempWrites,
    genericTempWrites: cost.generic.tempWrites,
    rowLookups: Math.max(cost.custom.rowLookups, cost.generic.rowLookups),
    visitedRows: Math.max(cost.custom.visitedRows, cost.generic.visitedRows),
    historyRows: Math.max(cost.custom.historyRows, cost.generic.historyRows),
    stateScans: Math.max(cost.custom.stateScans, cost.generic.stateScans),
    summaryHistoryPlanNodes: Math.max(
      cost.custom.summaryHistoryPlanNodes,
      cost.generic.summaryHistoryPlanNodes,
    ),
  };
}

// These fail when per-posting index probes replace bounded set scans, even if sums stay right.
it.each([
  [1000, false],
  [1000, true],
  [10000, false],
  [10000, true],
] as const)(
  'keeps date-filtered journal page and summary within a linear read-work budget (entries=%s, account scope=%s)',
  async (size, scoped) => {
    const selected = size === 1000 ? mediumFixture : fixture;
    await withTenantContext(
      db,
      { actorId: selected.actor, financialSpaceId: selected.space },
      async (trx) => {
        const measured = await measure(trx, () =>
          readJournal(
            trx,
            selected.space,
            {
              limit: 50,
              from: '2025-01-01',
              to: '2025-12-31',
              ...(scoped ? { account_id: selected.account } : {}),
            },
            createAssetsService(),
          ),
        );
        expect(measured.result.operations).toHaveLength(50);
        expect(measured.rowLookups, 'page metadata is loaded in batches').toBeLessThan(140);
        expect(measured.visitedRows, 'summary scans eligible user postings').toBeLessThan(
          13 * size + 1_000,
        );
        // Common date/account reads must not resolve the same current snapshot
        // again just to decide which already-scoped postings match the period.
        expect(measured.visitedRows).toBeLessThan(18 * size + 1_000);
        expect(measured.result.summary[0]).toMatchObject({
          closing: '0',
          matching_change: '0',
          income: size === 1000 ? '500' : '5000',
          expense: size === 1000 ? '500' : '5000',
        });
        process.stdout.write(
          JSON.stringify({
            read: 'journal',
            entries: size,
            accountScope: scoped,
            blocks: measured.blocks,
            genericBlocks: measured.genericBlocks,
            rowLookups: measured.rowLookups,
            visitedRows: measured.visitedRows,
          }) + '\n',
        );
        expect(measured.blocks).toBeLessThan(20_000);
        // A generic account-index scan may fetch each freshly inserted heap tuple
        // before vacuum marks pages all-visible. Keep that cost linear in history;
        // custom-plan, visited-row and repeated-index-lookup budgets stay unchanged.
        expect(measured.genericBlocks).toBeLessThan(5_000 + 3 * size);
        expect(measured.rowLookups).toBeLessThan(2_000);
        expect(measured.visitedRows).toBeLessThan(500_000);
      },
    );
  },
);

it.each([1000, 10000])(
  'keeps overview and debt positions within a linear read-work budget (entries=%s)',
  async (size) => {
    const selected = size === 1000 ? mediumFixture : fixture;
    await withTenantContext(
      db,
      { actorId: selected.actor, financialSpaceId: selected.space },
      async (trx) => {
        const measured = await measure(trx, async () => ({
          overview: await readFinancialSnapshot(trx, selected.space, 5),
          debt: await readDebtPositions(trx, selected.space, [selected.account]),
        }));
        expect(measured.result.overview.positions).toEqual([]);
        expect(measured.result.overview.recentActivity).toHaveLength(5);
        expect(measured.result.overview.ledgerVersion).toBe(String(size));
        expect(measured.result.debt).toEqual([
          {
            account_id: selected.account,
            debits: size === 1000 ? '50000' : '500000',
            credits: size === 1000 ? '50000' : '500000',
            first_date: '2025-01-01',
            non_principal_activity: true,
          },
        ]);
        process.stdout.write(
          JSON.stringify({
            read: 'overview-debt',
            entries: size,
            blocks: measured.blocks,
            genericBlocks: measured.genericBlocks,
            rowLookups: measured.rowLookups,
            visitedRows: measured.visitedRows,
          }) + '\n',
        );
        expect(measured.blocks).toBeLessThan(20_000);
        // A generic account-index scan may fetch each freshly inserted heap tuple
        // before vacuum marks pages all-visible. Keep that cost linear in history;
        // custom-plan, visited-row and repeated-index-lookup budgets stay unchanged.
        expect(measured.genericBlocks).toBeLessThan(5_000 + 3 * size);
        expect(measured.rowLookups).toBeLessThan(2_000);
        expect(measured.visitedRows).toBeLessThan(500_000);
      },
    );
  },
);

it.each([
  [1000, false],
  [1000, true],
  [10000, false],
  [10000, true],
] as const)(
  'keeps category-report allocations within a linear read-work budget (entries=%s, account scope=%s)',
  async (size, scoped) => {
    const selected = size === 1000 ? mediumFixture : fixture;
    await withTenantContext(
      db,
      { actorId: selected.actor, financialSpaceId: selected.space },
      async (trx) => {
        const measured = await measure(trx, () =>
          readJournalReport(trx, selected.space, {
            asset_id: selected.asset,
            group: 'categories',
            ...(scoped ? { account_id: selected.account } : {}),
            from: '2025-01-01',
            to: '2025-12-31',
          }),
        );
        expect(measured.result?.totals).toEqual({
          opening: '0',
          change: '0',
          closing: '0',
          income: size === 1000 ? '50000' : '500000',
          expense: size === 1000 ? '50000' : '500000',
        });
        expect(measured.statements, 'reuses one Ledger scan for report totals and categories').toBe(
          1,
        );
        expect(measured.result?.categories).toEqual([
          {
            id: selected.category,
            name: 'Synthetic expense',
            expense: size === 1000 ? '50000' : '500000',
          },
        ]);
        process.stdout.write(
          JSON.stringify({
            read: 'report',
            entries: size,
            accountScope: scoped,
            blocks: measured.blocks,
            genericBlocks: measured.genericBlocks,
            rowLookups: measured.rowLookups,
            visitedRows: measured.visitedRows,
          }) + '\n',
        );
        expect(measured.blocks).toBeLessThan(20_000);
        // A generic account-index scan may fetch each freshly inserted heap tuple
        // before vacuum marks pages all-visible. Keep that cost linear in history;
        // custom-plan, visited-row and repeated-index-lookup budgets stay unchanged.
        expect(measured.genericBlocks).toBeLessThan(5_000 + 3 * size);
        expect(measured.rowLookups).toBeLessThan(2_000);
        expect(measured.visitedRows).toBeLessThan(500_000);
      },
    );
  },
);

it('preserves filtered summary and report amounts while scoping to one account and category', async () => {
  await withTenantContext(db, { actorId: actor, financialSpaceId: fixture.space }, async (trx) => {
    // 27 complete 365-day cycles plus days 1..145: 4,222 entries precede June 1.
    const selection = {
      from: '2025-06-01',
      to: '2025-12-31',
      account_id: fixture.account,
      category_id: fixture.category,
    };
    const journal = await readJournal(
      trx,
      fixture.space,
      { ...selection, limit: 1 },
      createAssetsService(),
    );
    expect(journal.summary[0]).toMatchObject({
      opening: '0',
      change: '0',
      closing: '0',
      matching_change: '-2889',
      income: '0',
      expense: '2889',
    });
    const report = await readJournalReport(trx, fixture.space, {
      ...selection,
      asset_id: fixture.asset,
      group: 'categories',
    });
    expect(report?.totals).toEqual({
      opening: '-211100',
      change: '-288900',
      closing: '-500000',
      income: '0',
      expense: '288900',
    });
    expect(report?.categories).toEqual([
      { id: fixture.category, name: 'Synthetic expense', expense: '288900' },
    ]);
    const valued = await readJournal(
      trx,
      fixture.space,
      { ...selection, limit: 1, value_summary: true },
      createAssetsService(),
      { summary: true, valueSummary: true },
    );
    expect(valued.summary).toEqual(journal.summary);
    expect(valued.summary_positions).toEqual([
      expect.objectContaining({
        account_id: fixture.account,
        account_group: 'money',
        closing: '0',
        matching_change: '-288900',
      }),
    ]);
    const foreign = await readJournal(trx, foreignSpace, { limit: 1 }, createAssetsService());
    expect(foreign.operations).toEqual([]);
    expect(foreign.summary).toEqual([]);
    const period = { from: '2025-01-01', to: '2025-12-31', limit: 1 };
    const source = await readJournal(trx, fixture.space, period, createAssetsService());
    const operation = source.operations[0]!;
    const selected = await readJournal(trx, fixture.space, period, createAssetsService(), {
      summary: true,
      entryIds: [operation.id],
    });
    expect(selected.operations).toHaveLength(1);
    expect(selected.summary[0]?.closing).toBe('0');
    expect(selected.summary[0]?.matching_change).toBe(operation.legs[0]!.quantity);
  });
});

it.each([
  [1000, false],
  [1000, true],
  [10000, false],
  [10000, true],
] as const)(
  'keeps account balances within a linear read-work budget (entries=%s, preview snapshot=%s)',
  async (size, snapshot) => {
    const selected = size === 1000 ? mediumFixture : fixture;
    await withTenantContext(
      db,
      { actorId: selected.actor, financialSpaceId: selected.space },
      async (trx) => {
        const measured = await measure(trx, async () =>
          snapshot
            ? [await readAccountBalanceSnapshot(trx, selected.space, selected.account)]
            : await readAccountBalances(trx, selected.space, [selected.account]),
        );
        expect(measured.result).toEqual([
          expect.objectContaining(
            snapshot
              ? { atoms: 0n, ledgerVersion: String(size), financialVersion: String(size) }
              : {
                  accountId: selected.account,
                  quantity: '0',
                  ledgerVersion: String(size),
                },
          ),
        ]);
        process.stdout.write(
          JSON.stringify({
            read: 'balances',
            snapshot,
            entries: size,
            blocks: measured.blocks,
            genericBlocks: measured.genericBlocks,
            rowLookups: measured.rowLookups,
            visitedRows: measured.visitedRows,
          }) + '\n',
        );
        expect(measured.blocks).toBeLessThan(20_000);
        // A generic account-index scan may fetch each freshly inserted heap tuple
        // before vacuum marks pages all-visible. Keep that cost linear in history;
        // custom-plan, visited-row and repeated-index-lookup budgets stay unchanged.
        expect(measured.genericBlocks).toBeLessThan(5_000 + 3 * size);
        expect(measured.rowLookups).toBeLessThan(2_000);
        expect(measured.visitedRows).toBeLessThan(500_000);
      },
    );
  },
);

it('keeps a selective account read-work budget independent of unrelated account history', async () => {
  await withTenantContext(db, { actorId: actor, financialSpaceId: fixture.space }, async (trx) => {
    const journal = await measure(trx, () =>
      readJournal(
        trx,
        fixture.space,
        { limit: 1, account_id: emptyAccount },
        createAssetsService(),
      ),
    );
    expect(journal.result.operations).toEqual([]);
    expect(journal.result.summary[0]).toMatchObject({ closing: '0', matching_change: '0' });
    expect(journal.blocks).toBeLessThan(500);
    expect(journal.genericBlocks).toBeLessThan(500);
    const report = await measure(trx, () =>
      readJournalReport(trx, fixture.space, {
        asset_id: fixture.asset,
        group: 'categories',
        account_id: emptyAccount,
      }),
    );
    expect(report.result?.totals).toEqual({
      opening: '0',
      change: '0',
      closing: '0',
      income: '0',
      expense: '0',
    });
    expect(report.blocks).toBeLessThan(500);
    expect(report.genericBlocks).toBeLessThan(500);
  });
});

it.each([1000, 10000])(
  'keeps hosted quota counting within a linear read-work budget (entries=%s)',
  async (size) => {
    const selected = size === 1000 ? mediumFixture : fixture;
    await withTenantContext(
      db,
      { actorId: selected.actor, financialSpaceId: selected.space },
      async (trx) => {
        const measured = await measure(trx, () => readOperationUsage(trx, selected.space));
        expect(measured.result).toBe(BigInt(size));
        process.stdout.write(
          JSON.stringify({
            read: 'quota',
            entries: size,
            ...measured,
            result: String(measured.result),
          }) + '\n',
        );
        expect(measured.rowLookups).toBeLessThan(20);
        expect(measured.visitedRows).toBeLessThan(4 * size + 1000);
        expect(measured.blocks).toBeLessThan(2000);
      },
    );
  },
);
it.each([
  [1000, false],
  [1000, true],
  [10000, false],
  [10000, true],
] as const)(
  'keeps report analysis within a linear read-work budget (entries=%s, scoped=%s)',
  async (size, scoped) => {
    const selected = size === 1000 ? mediumFixture : fixture;
    await withTenantContext(
      db,
      { actorId: selected.actor, financialSpaceId: selected.space },
      async (trx) => {
        const measured = await measure(trx, () =>
          readAnalysisFlows(trx, selected.space, {
            from: '2025-01-01',
            to: '2025-12-31',
            ...(scoped ? { account_id: selected.account } : {}),
          }),
        );
        expect(measured.result.rows).toHaveLength(730);
        expect(new Set(measured.result.rows.map((row) => row.name))).toEqual(
          new Set(['Synthetic income', 'Synthetic expense']),
        );
        expect(
          measured.result.rows
            .filter((row) => row.entry_kind === 'income')
            .reduce((sum, row) => sum + BigInt(row.atoms), 0n),
        ).toBe(BigInt(size) * 50n);
        expect(
          measured.result.rows
            .filter((row) => row.entry_kind === 'expense')
            .reduce((sum, row) => sum + BigInt(row.atoms), 0n),
        ).toBe(-BigInt(size) * 50n);
        expect(measured.result.rows.reduce((sum, row) => sum + BigInt(row.atoms), 0n)).toBe(0n);
        process.stdout.write(
          JSON.stringify({
            read: 'analysis',
            entries: size,
            scoped,
            statements: measured.statements,
            blocks: measured.blocks,
            genericBlocks: measured.genericBlocks,
            rowLookups: measured.rowLookups,
            visitedRows: measured.visitedRows,
          }) + '\n',
        );
        expect(
          measured.rowLookups,
          'category paths must not be re-read for every flow or date',
        ).toBeLessThan(160);
        expect(measured.visitedRows).toBeLessThan(18 * size + 5000);
        expect(measured.blocks).toBeLessThan(10000);
        expect(measured.genericBlocks).toBeLessThan(5_000 + 3 * size);
      },
    );
  },
);

it('keeps file-only import source-history read-work budget independent of prior imports', async () => {
  const masterKey = randomBytes(32);
  try {
    const service = createImportApplicationService({ db, masterKey });
    await withTenantContext(
      db,
      { actorId: fixture.actor, financialSpaceId: fixture.space },
      async (trx) => {
        const version = await trx
          .selectFrom('ledger_versions')
          .select('version')
          .where('financial_space_id', '=', fixture.space)
          .executeTakeFirstOrThrow();
        const plan: ResolvedImportPlan = {
          assets: [
            {
              code: 'EUR',
              kind: 'fiat',
              decimalPlaces: 2,
              displayPrecision: 2,
              network: null,
              contractAddress: null,
            },
          ],
          accounts: [
            { id: fixture.account, version: 1, name: 'Synthetic bank', asset: 0, role: 'asset' },
          ],
          categories: [
            { id: fixture.category, version: 1, name: 'Synthetic expense', direction: 'expense' },
          ],
          tags: [],
          files: [{ digest: 'c'.repeat(64), rows: 1 }],
          entries: [
            {
              kind: 'expense',
              account: 0,
              category: 0,
              quantity: '1',
              effectiveDate: '2025-01-02',
              source: { file: 0, ordinal: 1 },
            },
          ],
        };
        queries = [];
        let captured: NonNullable<typeof queries>;
        let result;
        try {
          result = await service.applyInContext(
            trx,
            {
              actorId: fixture.actor,
              financialSpaceId: fixture.space,
              expectedLedgerVersion: String(version.version),
              plan,
            },
            { mechanism: 'owner_session' },
          );
          captured = queries;
        } finally {
          queries = undefined;
        }
        expect(result.entryCount).toBe(1);
        expect(
          captured.filter(
            (query) => /^select/i.test(query.sql) && query.sql.includes('"import_source_links"'),
          ),
          'file-only promotion must not deserialize all historical source links',
        ).toHaveLength(0);
        const replay = await service.applyInContext(
          trx,
          {
            actorId: fixture.actor,
            financialSpaceId: fixture.space,
            expectedLedgerVersion: String(version.version),
            plan,
          },
          { mechanism: 'owner_session' },
        );
        expect(replay.resultId).toBe(result.resultId);
        expect(replay.replayed).toBe(true);
        // A new file can repeat the same opening identity without posting it twice.
        for (const [digest, expectedEntries, expectedVersion] of [
          ['d', 2, BigInt(version.version) + 1n],
          ['e', 1, BigInt(version.version) + 3n],
        ] as const) {
          const openingPlan: ResolvedImportPlan = {
            ...plan,
            files: ['c', 'd', ...(digest === 'e' ? ['e'] : [])].map((value) => ({
              digest: value.repeat(64),
              rows: 1,
            })),
            entries: [
              {
                kind: 'opening',
                account: 0,
                quantity: '10',
                effectiveDate: '2020-01-01',
                source: { openingAccount: 0 },
              },
              ...['c', 'd', ...(digest === 'e' ? ['e'] : [])].map((_, file) => ({
                ...plan.entries[0]!,
                source: { file, ordinal: 1 },
              })),
            ],
          };
          queries = [];
          try {
            const applied = await service.applyInContext(
              trx,
              {
                actorId: fixture.actor,
                financialSpaceId: fixture.space,
                expectedLedgerVersion: String(expectedVersion),
                plan: openingPlan,
              },
              { mechanism: 'owner_session' },
            );
            captured = queries;
            expect(applied.entryCount).toBe(expectedEntries);
          } finally {
            queries = undefined;
          }
          const sourceReads = captured.filter(
            (query) => /^select/i.test(query.sql) && query.sql.includes('"import_source_links"'),
          );
          expect(sourceReads).toHaveLength(1);
          expect(sourceReads[0]!.sql).toContain('"source_identity" in');
          expect(sourceReads[0]!.parameters).toHaveLength(2);
        }
        const after = await trx
          .selectFrom('ledger_versions')
          .select('version')
          .where('financial_space_id', '=', fixture.space)
          .executeTakeFirstOrThrow();
        expect(BigInt(after.version)).toBe(BigInt(version.version) + 4n);
      },
    );
  } finally {
    masterKey.fill(0);
  }
});

it('bounds opening source identity read-work budget and preserves tenant isolation', async () => {
  const sourceIds = await withSuperuser(database.superuserUrl, async (client) =>
    (
      await client.query<{ source_identity: string }>(
        'SELECT source_identity FROM import_source_links WHERE financial_space_id=$1 ORDER BY source_identity LIMIT 1001',
        [fixture.space],
      )
    ).rows.map((row) => row.source_identity),
  );
  expect(sourceIds).toHaveLength(1001);
  await withTenantContext(
    db,
    { actorId: fixture.actor, financialSpaceId: fixture.space },
    async (trx) => {
      queries = [];
      try {
        expect(await readLinkedImportSources(trx, fixture.space, [])).toEqual(new Set());
        expect(queries).toHaveLength(0);
        const linked = await readLinkedImportSources(trx, fixture.space, [
          ...sourceIds,
          ...sourceIds,
          'f'.repeat(64),
        ]);
        expect([...linked].sort()).toEqual(sourceIds);
        expect(queries).toHaveLength(2);
        expect(Math.max(...queries.map((query) => query.parameters.length))).toBeLessThanOrEqual(
          1001,
        );
      } finally {
        queries = undefined;
      }
      expect(await readLinkedImportSources(trx, foreignSpace, sourceIds)).toEqual(new Set());
    },
  );
});

it('keeps report materialization inside its read-work budget above 10000 entries', async () => {
  await withTenantContext(
    db,
    { actorId: largeFixture.actor, financialSpaceId: largeFixture.space },
    async (trx) => {
      await trx.executeQuery(CompiledQuery.raw("SET LOCAL work_mem='4MB'"));
      const report = await measure(trx, () =>
        readJournalReport(trx, largeFixture.space, {
          asset_id: largeFixture.asset,
          account_id: largeFixture.account,
          group: 'categories',
          from: '2025-01-01',
          to: '2025-12-31',
        }),
      );
      expect(report.result?.totals).toEqual({
        opening: '0',
        change: '0',
        closing: '0',
        income: '800000',
        expense: '800000',
      });
      expect(
        report.tempWrites,
        'scoped report must not spill wide posting tuples at16000entries',
      ).toBe(0);
      expect(report.genericTempWrites).toBe(0);
      const analysis = await measure(trx, () =>
        readAnalysisFlows(trx, largeFixture.space, {
          account_id: largeFixture.account,
          from: '2025-01-01',
          to: '2025-12-31',
        }),
      );
      expect(analysis.result.rows).toHaveLength(730);
      expect(
        analysis.result.rows
          .filter((row) => row.entry_kind === 'income')
          .reduce((sum, row) => sum + BigInt(row.atoms), 0n),
      ).toBe(800000n);
      expect(
        analysis.result.rows
          .filter((row) => row.entry_kind === 'expense')
          .reduce((sum, row) => sum + BigInt(row.atoms), 0n),
      ).toBe(-800000n);
      expect(analysis.tempWrites).toBe(0);
      expect(analysis.genericTempWrites).toBe(0);
    },
  );
});

it.each(['trial', 'free'] as const)(
  'keeps hosted import quota history read-work budget bounded for %s admission',
  async (state) => {
    const selected = state === 'trial' ? mediumFixture : largeFixture;
    const masterKey = randomBytes(32);
    configureSpacePlanPolicy(db, {
      apiVersion: 1,
      operationLimit: '100000',
      trialCalendarMonths: state === 'trial' ? 2 : 0,
      existingSpaceGraceCalendarMonths: state === 'trial' ? 2 : 0,
    });
    try {
      await activateOperationQuota(db);
      const context = { actorId: selected.actor, financialSpaceId: selected.space };
      const before = await withTenantContext(db, context, (trx) =>
        readOperationUsage(trx, selected.space),
      );
      const service = createImportApplicationService({ db, masterKey });
      queries = [];
      let captured: NonNullable<typeof queries>;
      try {
        await withTenantContext(db, context, async (trx) => {
          const version = await trx
            .selectFrom('ledger_versions')
            .select('version')
            .where('financial_space_id', '=', selected.space)
            .executeTakeFirstOrThrow();
          const result = await service.applyInContext(
            trx,
            {
              ...context,
              expectedLedgerVersion: String(version.version),
              plan: {
                assets: [
                  {
                    code: 'EUR',
                    kind: 'fiat',
                    decimalPlaces: 2,
                    displayPrecision: 2,
                    network: null,
                    contractAddress: null,
                  },
                ],
                accounts: [
                  {
                    id: selected.account,
                    version: 1,
                    name: 'Synthetic bank',
                    asset: 0,
                    role: 'asset',
                  },
                ],
                categories: [
                  {
                    id: selected.category,
                    version: 1,
                    name: 'Synthetic expense',
                    direction: 'expense',
                  },
                ],
                tags: [],
                files: [{ digest: (state === 'trial' ? 'a' : 'f').repeat(64), rows: 1 }],
                entries: [
                  {
                    kind: 'expense',
                    account: 0,
                    category: 0,
                    quantity: '1',
                    effectiveDate: '2025-01-02',
                    source: { file: 0, ordinal: 1 },
                  },
                ],
              },
            },
            { mechanism: 'owner_session' },
          );
          expect(result.entryCount).toBe(1);
        });
        captured = queries;
      } finally {
        queries = undefined;
      }
      const counts = captured.filter(
        (query) =>
          /^select/i.test(query.sql) &&
          query.sql.includes('count(*)::text') &&
          query.sql.includes('"journal_entries"'),
      );
      expect(counts, 'quota admission must not recount both before and after history').toHaveLength(
        state === 'trial' ? 0 : 1,
      );
      expect(
        await withTenantContext(db, context, (trx) => readOperationUsage(trx, selected.space)),
      ).toBe(before + 1n);
    } finally {
      configureSpacePlanPolicy(db, undefined);
      masterKey.fill(0);
    }
  },
);

it.each(['transaction', 'transfer', 'opening', 'correction'] as const)(
  'keeps commit-only balance history read-work budget independent of history (%s)',
  async (kind) => {
    const masterKey = randomBytes(32);
    const assets = createAssetsService();
    const spaces = createSpacesService({ db, assets });
    const mutations = createMutationResults();
    const audit = createAuditWriter();
    const outbox = createOutboxWriter();
    const categories = createCategoriesService({ db, spaces, mutations, audit });
    const options = { db, assets, spaces, mutations, audit, outbox, masterKey };
    const transactions = createTransactionsService({ ...options, categories });
    const transfers = createTransfersService(options);
    const openings = createAccountOpeningsService(options);
    const context = { actorId: fixture.actor, financialSpaceId: fixture.space };
    const transaction = {
      ...context,
      command: {
        direction: 'expense' as const,
        accountId: fixture.account,
        categoryId: fixture.category,
        amount: { assetId: fixture.asset, quantity: '1' },
        effectiveDate: '2025-01-02',
      },
    };
    const balanceRead = (query: { sql: string }) =>
      /^select/i.test(query.sql) && query.sql.includes('"postings"') && /\bsum\(/i.test(query.sql);
    async function preview<T>(run: () => Promise<T>) {
      queries = [];
      try {
        const result = await run();
        expect(
          queries.some(balanceRead),
          'preview retains exact historical balance consequences',
        ).toBe(true);
        return result;
      } finally {
        queries = undefined;
      }
    }
    try {
      let commit: () => Promise<{ readonly ok: boolean }>;
      const account = kind === 'opening' ? emptyAccount : fixture.account;
      let change = -100n;
      if (kind === 'transaction') {
        const ready = await preview(() => transactions.preview(transaction));
        if (!ready.ok) throw new Error('synthetic transaction preview');
        commit = () =>
          transactions.commit({
            ...transaction,
            receipt: ready.result.receipt,
            idempotencyKey: randomUUID(),
          });
      } else if (kind === 'transfer') {
        const request = {
          ...context,
          command: {
            sourceAccountId: fixture.account,
            destinationAccountId: emptyAccount,
            sourceAmount: { assetId: fixture.asset, quantity: '1' },
            destinationAmount: { assetId: fixture.asset, quantity: '1' },
            effectiveDate: '2025-01-02',
          },
        };
        const ready = await preview(() => transfers.preview(request));
        if (!ready.ok) throw new Error('synthetic transfer preview');
        commit = () =>
          transfers.commit({
            ...request,
            receipt: ready.result.receipt,
            idempotencyKey: randomUUID(),
          });
      } else if (kind === 'opening') {
        const request = {
          ...context,
          accountId: emptyAccount,
          command: {
            amount: { assetId: fixture.asset, quantity: '1' },
            effectiveDate: '2020-01-01',
          },
        };
        const ready = await preview(() => openings.preview(request));
        if (!ready.ok || !ready.result.receipt) throw new Error('synthetic opening preview');
        const receipt = ready.result.receipt;
        commit = () => openings.commit({ ...request, receipt, idempotencyKey: randomUUID() });
        change = 100n;
      } else {
        const seedPreview = await transactions.preview(transaction);
        if (!seedPreview.ok) throw new Error('synthetic correction seed preview');
        const seed = await transactions.commit({
          ...transaction,
          receipt: seedPreview.result.receipt,
          idempotencyKey: randomUUID(),
        });
        if (!seed.ok) throw new Error('synthetic correction seed');
        const request = {
          ...context,
          command: {
            action: 'edit' as const,
            entryId: seed.result.journalEntryId,
            expectedRevisionId: seed.result.journalEntryRevisionId,
            transaction: {
              ...transaction.command,
              amount: { assetId: fixture.asset, quantity: '2' },
            },
          },
        };
        const ready = await preview(() => transactions.corrections.preview(request));
        if (!ready.ok) throw new Error('synthetic correction preview');
        commit = () =>
          transactions.corrections.commit({
            ...request,
            receipt: ready.result.receipt,
            idempotencyKey: randomUUID(),
          });
      }
      const before = await withTenantContext(db, context, (trx) =>
        readAccountBalanceSnapshot(trx, fixture.space, account),
      );
      queries = [];
      let captured: NonNullable<typeof queries>;
      try {
        expect((await commit()).ok).toBe(true);
        captured = queries;
      } finally {
        queries = undefined;
      }
      expect(
        captured.filter(balanceRead),
        'commit only consumes version, never historical atoms',
      ).toHaveLength(0);
      const after = await withTenantContext(db, context, (trx) =>
        readAccountBalanceSnapshot(trx, fixture.space, account),
      );
      expect(after.atoms).toBe(before.atoms + change);
      expect(BigInt(after.financialVersion)).toBe(BigInt(before.financialVersion) + 1n);
    } finally {
      masterKey.fill(0);
    }
  },
);
it.each([1000, 10000, 100000] as const)(
  'keeps ready Ledger totals within a history-independent read-work budget (entries=%s)',
  async (size) => {
    const { prepareLedgerReadProjection } = await import('../../src/ledger/read-projections.js');
    const selected =
      size === 1000 ? mediumFixture : size === 10000 ? fixture : hundredThousandFixture;
    const context = { actorId: selected.actor, financialSpaceId: selected.space };
    const calls = {
      balances: (trx: Transaction<DatabaseSchema>) =>
        readAccountBalances(trx, selected.space, [selected.account]),
      capital: (trx: Transaction<DatabaseSchema>) => readAccountGroupPositions(trx, selected.space),
      coverage: (trx: Transaction<DatabaseSchema>) => readOverviewContext(trx, selected.space),
      previewBalance: (trx: Transaction<DatabaseSchema>) =>
        readAccountBalanceSnapshot(trx, selected.space, selected.account),
      quota: (trx: Transaction<DatabaseSchema>) => readOperationUsage(trx, selected.space),
      financialSnapshot: (trx: Transaction<DatabaseSchema>) =>
        readFinancialSnapshot(trx, selected.space, 10),
      journal: (trx: Transaction<DatabaseSchema>) =>
        readJournal(
          trx,
          selected.space,
          { limit: 50, from: '2025-01-01', to: '2025-12-31' },
          createAssetsService(),
        ),
      report: (trx: Transaction<DatabaseSchema>) =>
        readJournalReport(trx, selected.space, {
          asset_id: selected.asset,
          from: '2025-01-01',
          to: '2025-12-31',
          group: 'categories',
        }),
      analysis: (trx: Transaction<DatabaseSchema>) =>
        readAnalysisFlows(trx, selected.space, { from: '2025-01-01', to: '2025-12-31' }),
    };
    const categoryPage = (trx: Transaction<DatabaseSchema>) =>
      readJournal(
        trx,
        selected.space,
        {
          limit: 3,
          from: '2025-03-01',
          to: '2025-03-14',
          category_id: selected.category,
          account_id: selected.account,
        },
        createAssetsService(),
        { summary: true, valueSummary: true },
      );
    const canonical = new Map<string, unknown>();
    await withTenantContext(db, context, async (trx) => {
      canonical.set('category-page', await categoryPage(trx));
      for (const [name, call] of Object.entries(calls)) canonical.set(name, await call(trx));
    });
    expect(await prepareLedgerReadProjection(db, context)).toMatchObject({ status: 'prepared' });
    await withTenantContext(db, context, async (trx) => {
      await trx.executeQuery(CompiledQuery.raw("SET LOCAL work_mem='4MB'"));
      const category = await measure(trx, () => categoryPage(trx));
      expect(category.result).toEqual(canonical.get('category-page'));
      expect(category.result.operations).toHaveLength(3);
      expect(category.tempWrites + category.genericTempWrites).toBe(0);
      // The absence of uncategorized entries must not scan every posted revision.
      const probe = await measure(trx, () =>
        readJournal(
          trx,
          selected.space,
          { limit: 1, state: 'posted', uncategorized: true },
          createAssetsService(),
          { summary: false, export: true },
        ),
      );
      expect(probe.result.operations).toEqual([]);
      expect(probe.result.next_cursor).toBeNull();
      expect(probe.historyRows).toBe(0);
      expect(probe.visitedRows).toBeLessThan(15000);
      expect(probe.tempWrites + probe.genericTempWrites).toBe(0);
    });
    for (const [name, call] of Object.entries(calls))
      await withTenantContext(db, context, async (trx) => {
        await trx.executeQuery(CompiledQuery.raw("SET LOCAL work_mem='4MB'"));
        const measured = await measure<unknown>(trx, () => call(trx));
        expect(measured.result, name + ' stays exactly equal to the canonical result').toEqual(
          canonical.get(name),
        );
        expect(
          measured.historyRows,
          name + ' may inspect page entries, never the whole history',
        ).toBeLessThan(name === 'journal' || name === 'financialSnapshot' ? 2000 : 1);
        expect(
          measured.visitedRows,
          name + ' work is bounded by day buckets and page size',
        ).toBeLessThan(15000);
        expect(measured.tempWrites).toBe(0);
        expect(measured.genericTempWrites).toBe(0);
        if (name === 'journal')
          expect(
            measured.summaryHistoryPlanNodes,
            'ready summaries must avoid planning the unused historical fallback',
          ).toBe(0);
        process.stdout.write(
          JSON.stringify({
            read: 'ready-' + name,
            entries: size,
            historyRows: measured.historyRows,
            visitedRows: measured.visitedRows,
            blocks: measured.blocks,
            genericBlocks: measured.genericBlocks,
          }) + '\n',
        );
      });
  },
  90_000,
);

it.each([1000, 10000, 100000] as const)(
  'keeps one changed revision contribution within a history-independent read-work budget (%s)',
  async (size) => {
    const selected =
      size === 1000 ? mediumFixture : size === 10000 ? fixture : hundredThousandFixture;
    const { readProjectionContributions } =
      await import('../../src/ledger/projection-contributions.js');
    await withTenantContext(
      db,
      { actorId: selected.actor, financialSpaceId: selected.space },
      async (trx) => {
        const revision = await trx
          .selectFrom('journal_entries')
          .where('financial_space_id', '=', selected.space)
          .select('current_revision_id')
          .executeTakeFirstOrThrow();
        const measured = await measure(trx, () =>
          readProjectionContributions(trx, selected.space, [revision.current_revision_id]),
        );
        expect(measured.result.accounts.length).toBe(2);
        expect(measured.result.accounts.reduce((sum, r) => sum + BigInt(r.quantity), 0n)).toBe(0n);
        expect(measured.statements).toBe(2);
        process.stdout.write(
          JSON.stringify({
            read: 'changed-contribution',
            entries: size,
            historyRows: measured.historyRows,
            visitedRows: measured.visitedRows,
          }) + '\n',
        );
        expect(measured.historyRows).toBeLessThan(100);
        expect(measured.visitedRows).toBeLessThan(2000);
        expect(measured.tempWrites).toBe(0);
        expect(measured.genericTempWrites).toBe(0);
      },
    );
  },
);

it.each([1000, 10000, 100000] as const)(
  'keeps ready write admission within a history-independent read-work budget (entries=%s)',
  async (size) => {
    const selected =
      size === 1000 ? mediumFixture : size === 10000 ? fixture : hundredThousandFixture;
    const { prepareLedgerReadProjection } = await import('../../src/ledger/read-projections.js');
    const { acquireLedgerWriteLock } = await import('../../src/ledger/journal.js');
    const context = { actorId: selected.actor, financialSpaceId: selected.space };
    expect(['prepared', 'already_ready']).toContain(
      (await prepareLedgerReadProjection(db, context)).status,
    );
    await withTenantContext(db, context, async (trx) => {
      const measured = await measure(trx, () => acquireLedgerWriteLock(trx, selected.space), true);
      process.stdout.write(
        JSON.stringify({
          read: 'ready-write-admission',
          entries: size,
          historyRows: measured.historyRows,
          stateScans: measured.stateScans,
          visitedRows: measured.visitedRows,
        }) + '\n',
      );
      expect(measured.statements).toBe(1);
      expect(
        measured.historyRows,
        'a ready writer must not ask whether retained history is empty',
      ).toBe(0);
      expect(
        measured.stateScans,
        'ready state must not be read once per scalar column',
      ).toBeLessThan(3);
      expect(measured.visitedRows).toBeLessThan(500);
    });
  },
);
it.each([1000, 10000, 100000] as const)(
  'keeps current category journal paging within a bounded read-work budget (entries=%s)',
  async (size) => {
    const selected =
      size === 1000 ? mediumFixture : size === 10000 ? fixture : hundredThousandFixture;
    await withTenantContext(
      db,
      { actorId: selected.actor, financialSpaceId: selected.space },
      async (trx) => {
        const measured = await measure(trx, () =>
          readJournal(
            trx,
            selected.space,
            { limit: 50, category_id: selected.category, from: '2025-01-01', to: '2025-12-31' },
            createAssetsService(),
            { summary: false },
          ),
        );
        expect(measured.result.operations).toHaveLength(50);
        expect(measured.result.operations.every((r) => r.kind === 'expense')).toBe(true);
        process.stdout.write(
          JSON.stringify({
            read: 'category-page',
            entries: size,
            historyRows: measured.historyRows,
            visitedRows: measured.visitedRows,
          }) + '\n',
        );
        expect(measured.historyRows).toBeLessThan(2000);
        expect(measured.visitedRows).toBeLessThan(15000);
      },
    );
  },
);

it.each([1000, 10000, 100000] as const)(
  'keeps unprepared write admission within a tenant-bounded read-work budget (entries=%s)',
  async (size) => {
    const selected =
      size === 1000 ? mediumFixture : size === 10000 ? fixture : hundredThousandFixture;
    const { acquireLedgerWriteLock } = await import('../../src/ledger/journal.js');
    await withTenantContext(
      db,
      { actorId: selected.actor, financialSpaceId: selected.space },
      async (trx) => {
        await trx
          .deleteFrom('ledger_read_state')
          .where('financial_space_id', '=', selected.space)
          .execute();
        const measured = await measure(
          trx,
          () => acquireLedgerWriteLock(trx, selected.space),
          true,
        );
        process.stdout.write(
          JSON.stringify({
            read: 'unprepared-write-admission',
            entries: size,
            historyRows: measured.historyRows,
            visitedRows: measured.visitedRows,
          }) + '\n',
        );
        expect(measured.statements).toBe(1);
        expect(measured.historyRows).toBeLessThan(2);
        expect(measured.visitedRows).toBeLessThan(500);
      },
    );
  },
);
