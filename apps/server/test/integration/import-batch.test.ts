import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { JournalCorrectionCommand } from '../../src/ledger/corrections.js';
import { sql } from 'kysely';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  sqlstateOf,
  type Database,
} from '../../src/database.js';
import { IMPORT_PROMOTION_BUDGET } from '../../src/ingestion/promotion-budget.js';
import { createImportStagingService } from '../../src/ingestion/staging.js';
import type { StagedCandidate } from '../../src/ingestion/candidate.js';
import type { ImportMetadata } from '../../src/ingestion/contracts.js';
import { createAssetsService } from '../../src/assets/service.js';
import { createSpacesService } from '../../src/access/spaces.js';
import { createAccountsService } from '../../src/ledger/accounts.js';
import { createCategoriesService } from '../../src/ledger/categories.js';
import { createMutationResults } from '../../src/commands/results.js';
import { createAuditWriter } from '../../src/audit/service.js';
import { createOutboxWriter } from '../../src/events/outbox.js';
import {
  createImportApplicationService,
  type ResolvedImportPlan,
} from '../../src/ingestion/application.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { withTenantContext } from '../../src/tenancy.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

// Project before constructing an assertion error: SQL exceptions may carry bound values.
function safeDatabaseFailure(label: string, error: unknown): never {
  throw new Error(`${label}: ${sqlstateOf(error)}`);
}
const OWNER = '10000000-0000-4000-8000-000000000001';
const SPACE = '20000000-0000-4000-8000-000000000002';
const ASSET = '30000000-0000-4000-8000-000000000003';
const context = { actorId: OWNER, financialSpaceId: SPACE };
let database: TestDatabase;
let runtime: Database;
let masterKey: Buffer;
const quiet = { error() {} };

beforeEach(async () => {
  try {
    database = await createTestDatabase();
    const migration = createMigrationDatabase(database.migrationUrl, quiet);
    try {
      await migrateToLatest(
        migration.db,
        await loadMigrationCatalog(productionMigrationsDirectory()),
      );
    } finally {
      await migration.close();
    }
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('BEGIN');
      await client.query(
        "INSERT INTO users (id, username, password_hash, is_owner) VALUES ($1, 'synthetic-import-owner', '$argon2id$synthetic', true)",
        [OWNER],
      );
      await client.query(
        "INSERT INTO assets (id, financial_space_id, code, kind, decimal_places, display_precision) VALUES ($1, $2, 'EUR', 'fiat', 2, 2)",
        [ASSET, SPACE],
      );
      await client.query(
        "INSERT INTO financial_spaces (id, name, base_asset_id, timezone, default_locale) VALUES ($1, 'Synthetic import space', $2, 'UTC', 'en')",
        [SPACE, ASSET],
      );
      await client.query(
        'INSERT INTO financial_space_members (financial_space_id, user_id) VALUES ($1, $2)',
        [SPACE, OWNER],
      );
      await client.query('COMMIT');
    });
    runtime = createRuntimeDatabase(database.runtimeUrl, quiet);
    masterKey = randomBytes(32);
  } catch {
    throw new Error('synthetic import setup failed');
  }
});
afterEach(async () => {
  masterKey?.fill(0);
  try {
    await runtime?.close();
    await database?.drop();
  } catch {
    throw new Error('synthetic import cleanup failed');
  }
});

function plan(): ResolvedImportPlan {
  return {
    assets: ['EUR', 'USD'].map((code) => ({
      code,
      kind: 'fiat',
      decimalPlaces: 2,
      displayPrecision: 2,
      network: null,
      contractAddress: null,
    })),
    accounts: [0, 0, 1].map((asset, index) => ({
      name: `Synthetic account ${String(index)}`,
      asset,
      role: index === 1 ? 'liability' : 'asset',
    })),
    categories: [
      { name: 'Synthetic expense', direction: 'expense' },
      { name: 'Synthetic income', direction: 'income' },
    ],
    tags: ['Synthetic exact; tag'],
    files: [{ digest: '1'.repeat(64), rows: 4 }],
    entries: [
      {
        kind: 'opening',
        account: 0,
        quantity: '10',
        effectiveDate: '2020-01-01',
        source: { openingAccount: 0 },
      },
      {
        kind: 'expense',
        account: 0,
        category: 0,
        quantity: '1.23',
        tag: 0,
        effectiveDate: '2020-01-02',
        source: { file: 0, ordinal: 1 },
      },
      {
        kind: 'income',
        account: 1,
        category: 1,
        quantity: '2',
        effectiveDate: '2020-01-02',
        source: { file: 0, ordinal: 2 },
      },
      {
        kind: 'transfer',
        account: 0,
        destinationAccount: 1,
        quantity: '3',
        destinationQuantity: '3',
        effectiveDate: '2020-01-02',
        source: { file: 0, ordinal: 3 },
      },
      {
        kind: 'transfer',
        account: 0,
        destinationAccount: 2,
        quantity: '4',
        destinationQuantity: '5',
        effectiveDate: '2020-01-02',
        source: { file: 0, ordinal: 4 },
      },
    ],
  };
}

async function aggregate() {
  return withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<Record<string, string>>(`SELECT
      (SELECT count(*)::text FROM assets) assets,
      (SELECT count(*)::text FROM accounts) accounts,
      (SELECT count(*)::text FROM categories) categories,
      (SELECT count(*)::text FROM category_backing_accounts) backings,
      (SELECT count(*)::text FROM trading_accounts) trading,
      (SELECT count(*)::text FROM journal_entries) entries,
      (SELECT count(*)::text FROM journal_entry_revisions) revisions,
      (SELECT count(*)::text FROM postings) postings,
      (SELECT count(*)::text FROM import_results) imports,
      (SELECT count(*)::text FROM import_source_links) links,
      (SELECT count(*)::text FROM tags) tags,
      (SELECT count(*)::text FROM journal_revision_tags) tagged,
      (SELECT count(*)::text FROM mutation_results) results,
      (SELECT count(*)::text FROM audit_events) audits,
      (SELECT count(*)::text FROM outbox_events) events,
      (SELECT coalesce(max(version),0)::text FROM ledger_versions) ledger_version,
      (SELECT coalesce(max(last_sequence),0)::text FROM space_event_sequences) event_sequence`);
    return result.rows[0];
  });
}
async function apply(value: ResolvedImportPlan, expectedLedgerVersion = '0') {
  const service = createImportApplicationService({ db: runtime.db, masterKey });
  return withTenantContext(runtime.db, context, (trx) =>
    service.applyInContext(
      trx,
      { ...context, expectedLedgerVersion, plan: value },
      { mechanism: 'owner_session' },
    ),
  );
}

it('applies every semantic kind in one real transaction and replays one whole-set result', async () => {
  try {
    const result = await apply(plan());
    const before = await aggregate();
    const replay = await apply(plan());
    expect(result.resultId === replay.resultId).toBe(true);
    expect(replay.replayed).toBe(true);
    expect(await aggregate()).toEqual(before);
    expect(before).toMatchObject({
      entries: '5',
      revisions: '5',
      postings: '12',
      imports: '1',
      links: '5',
      tags: '1',
      tagged: '1',
      ledger_version: '5',
    });
  } catch (error) {
    safeDatabaseFailure('mixed owner application/replay contract failed', error);
  }
});

it.each([
  {
    label: 'longer active timer',
    limit: '45s',
    beforeMs: 3000,
    repeatMs: 18000,
    tailMs: 7000,
    envelopeMs: 27000,
  },
  {
    label: 'tighter active timer',
    limit: '5s',
    beforeMs: 1000,
    repeatMs: 2000,
    tailMs: 4000,
    envelopeMs: 6500,
  },
])(
  'terminates and rolls back despite $label and repeated application calls',
  async ({ label, limit, beforeMs, repeatMs, tailMs, envelopeMs }) => {
    const before = await aggregate().catch((error) =>
      safeDatabaseFailure('timer aggregate observer failed', error),
    );
    const service = createImportApplicationService({ db: runtime.db, masterKey });
    let applied = false,
      replayed = false,
      completed = false,
      state = 'no_error';
    const started = performance.now();
    try {
      await withTenantContext(runtime.db, context, async (trx) => {
        try {
          await sql`SELECT set_config('transaction_timeout', ${limit}, true)`.execute(trx);
          await sql`SELECT pg_sleep(${beforeMs / 1000})`.execute(trx);
          const request = { ...context, expectedLedgerVersion: '0', plan: plan() };
          await service.applyInContext(trx, request, { mechanism: 'owner_session' });
          applied = true;
          await sql`SELECT pg_sleep(${repeatMs / 1000})`.execute(trx);
          replayed = (await service.applyInContext(trx, request, { mechanism: 'owner_session' }))
            .replayed;
          await sql`SELECT pg_sleep(${tailMs / 1000})`.execute(trx);
        } catch (error) {
          state = sqlstateOf(error);
          safeDatabaseFailure('synthetic timer probe terminated', error);
        }
      });
      completed = true;
    } catch (error) {
      if (state === 'no_error') state = sqlstateOf(error);
    }
    const elapsedMs = Math.round(performance.now() - started);
    const unchanged =
      JSON.stringify(
        await aggregate().catch((error) =>
          safeDatabaseFailure('timer aggregate observer failed', error),
        ),
      ) === JSON.stringify(before);
    const afterDisconnect = await withTenantContext(runtime.db, context, (trx) =>
      trx
        .selectFrom('journal_entries')
        .select(({ fn }) => fn.countAll<string>().as('count'))
        .executeTakeFirstOrThrow(),
    ).catch((error) => safeDatabaseFailure('timer runtime observer failed', error));
    const recovered = afterDisconnect.count === '0';
    console.log(
      JSON.stringify({
        checkpoint: 'active-timer',
        label,
        elapsedMs,
        state,
        applied,
        replayed,
        completed,
        unchanged,
        recovered,
      }),
    );
    expect({ applied, replayed, completed, state, unchanged, recovered }).toEqual({
      applied: true,
      replayed: true,
      completed: false,
      state: '25P04',
      unchanged: true,
      recovered: true,
    });
    expect(elapsedMs < envelopeMs).toBe(true);
  },
);

it('rejects changed replay, stale versions and invalid semantics with complete rollback', async () => {
  try {
    const initial = await aggregate();
    for (const bad of [
      { ...plan(), tags: ['\u0000'] },
      {
        ...plan(),
        entries: plan().entries.map((entry) => ({ ...entry, effectiveDate: '0000-01-01' })),
      },
      {
        ...plan(),
        entries: plan().entries.map((entry, index) =>
          index === 1 ? { ...entry, quantity: '0.001' } : entry,
        ),
      },
      {
        ...plan(),
        entries: plan().entries.map((entry, index) =>
          index === 1 ? { ...entry, effectiveDate: '2020-02-30' } : entry,
        ),
      },
      {
        ...plan(),
        entries: plan().entries.map((entry, index) =>
          index === 1 ? { ...entry, kind: 'income' as const, category: 0 } : entry,
        ),
      },
      {
        ...plan(),
        entries: plan().entries.map((entry, index) =>
          index === 3 && entry.kind === 'transfer' ? { ...entry, destinationQuantity: '4' } : entry,
        ),
      },
    ]) {
      let rejected = false;
      try {
        await apply(bad);
      } catch {
        rejected = true;
      }
      expect(rejected).toBe(true);
      expect(await aggregate()).toEqual(initial);
    }
    let stale = false;
    try {
      await apply(plan(), '1');
    } catch {
      stale = true;
    }
    expect(stale).toBe(true);
    expect(await aggregate()).toEqual(initial);
    await apply(plan());
    const committed = await aggregate();
    let conflict = false;
    try {
      await apply({ ...plan(), tags: ['Synthetic correction'] });
    } catch {
      conflict = true;
    }
    expect(conflict).toBe(true);
    expect(await aggregate()).toEqual(committed);
  } catch {
    throw new Error('import rejection/rollback contract failed');
  }
});

function fullMix(): ResolvedImportPlan {
  const value = plan();
  const accounts: ResolvedImportPlan['accounts'] = Array.from({ length: 62 }, (_, index) => ({
    name: `Synthetic mix account ${String(index)}`,
    asset: index % 4,
    role: index % 7 === 0 ? 'liability' : 'asset',
  }));
  const entries: ResolvedImportPlan['entries'][number][] = accounts.map((_, account) => ({
    kind: 'opening',
    account,
    quantity: '100',
    effectiveDate: '2020-01-01',
    source: { openingAccount: account },
  }));
  let occurrence = 0;
  const rows = Array.from({ length: 15 }, () => 0);
  for (const [kind, count] of [
    ['expense', 10000],
    ['income', 1400],
    ['same_asset', 376],
    ['fx', 162],
  ] as const) {
    for (let index = 0; index < count; index += 1) {
      const file = occurrence % 15;
      const ordinal = Math.floor(occurrence / 15) + 1;
      occurrence += 1;
      rows[file] = ordinal;
      const account = index % 62;
      const common = {
        account,
        quantity: '1.23',
        effectiveDate: '2020-01-02',
        tag: index % 104,
        source: { file, ordinal },
      };
      if (kind === 'expense' || kind === 'income') {
        entries.push({ ...common, kind, category: (index % 130) + (kind === 'income' ? 130 : 0) });
      } else {
        entries.push({
          ...common,
          kind: 'transfer',
          destinationAccount: kind === 'same_asset' ? (account + 4) % 60 : (account + 1) % 62,
          destinationQuantity: kind === 'same_asset' ? '1.23' : '2.46',
        });
      }
    }
  }
  return {
    ...value,
    accounts,
    entries,
    assets: ['EUR', 'USD', 'GBP', 'RUB'].map((code) => ({
      code,
      kind: 'fiat',
      decimalPlaces: 2,
      displayPrecision: 2,
      network: null,
      contractAddress: null,
    })),
    categories: Array.from({ length: 260 }, (_, index) => ({
      name: `Synthetic mix category ${String(index)}`,
      direction: index < 130 ? 'expense' : 'income',
    })),
    tags: Array.from({ length: 104 }, (_, index) => `Synthetic exact tag ${String(index)};one`),
    files: rows.map((count, index) => ({
      digest: (index + 1).toString(16).padStart(64, '0'),
      rows: count,
    })),
  };
}

async function stageFullMix(value: ResolvedImportPlan) {
  const assets = createAssetsService(),
    spaces = createSpacesService({ db: runtime.db, assets }),
    mutations = createMutationResults(),
    audit = createAuditWriter();
  const accounts = createAccountsService({
    db: runtime.db,
    assets,
    spaces,
    mutations,
    audit,
    outbox: createOutboxWriter(),
  });
  const categories = createCategoriesService({ db: runtime.db, spaces, mutations, audit });
  const staging = createImportStagingService({
    db: runtime.db,
    masterKey,
    assets,
    spaces,
    accounts,
    categories,
  });
  const candidates: StagedCandidate[] = value.entries
    .flatMap<StagedCandidate>((entry) => {
      if (entry.kind === 'opening' || !('file' in entry.source)) return [];
      const account = value.accounts[entry.account]!,
        asset = value.assets[account.asset]!;
      const destination =
        entry.kind === 'transfer' ? value.accounts[entry.destinationAccount]! : null;
      const destinationAsset = destination === null ? null : value.assets[destination.asset]!;
      const fx = destinationAsset !== null && destinationAsset.code !== asset.code;
      return [
        {
          file_handle: `f${String(entry.source.file + 1)}`,
          file_sha256: value.files[entry.source.file]!.digest,
          record: entry.source.ordinal,
          effective_date: entry.effectiveDate,
          operation:
            entry.kind === 'transfer' ? (fx ? 'fx_transfer' : 'same_asset_transfer') : entry.kind,
          source_account: account.name,
          source_currency: asset.code,
          source_quantity: entry.quantity,
          destination:
            entry.kind === 'transfer'
              ? {
                  account: destination!.name,
                  currency: destinationAsset!.code,
                  quantity: entry.destinationQuantity,
                }
              : null,
          category:
            entry.kind === 'expense' || entry.kind === 'income'
              ? { name: value.categories[entry.category]!.name, direction: entry.kind }
              : null,
          tag: entry.tag === undefined ? null : value.tags[entry.tag]!,
          comment: 'Synthetic retained staging text',
          provenance: {
            reporting_quantity: entry.quantity,
            reporting_currency: asset.code,
            advisory_rate: fx ? '2' : null,
            source_precision: 2,
            comparison_precision: 2,
            system_category: entry.kind === 'transfer' ? '' : 'Synthetic provenance',
            transfer_category: entry.kind === 'transfer' ? 'Synthetic transfer' : null,
          },
          warnings: [],
        },
      ];
    })
    .sort(
      (a, b) =>
        Number(a.file_handle.slice(1)) - Number(b.file_handle.slice(1)) || a.record - b.record,
    );
  const created = await staging.run(OWNER, SPACE, {
    kind: 'create',
    key: 'mix-stage',
    files: value.files.map((file, index) => ({
      file_handle: `f${String(index + 1)}`,
      file_sha256: file.digest,
      row_count: file.rows,
      bytes: file.rows * 250,
    })),
  });
  if (!created.ok || !('id' in created.data))
    throw new Error('synthetic staging preparation failed');
  let draft: ImportMetadata = created.data;
  for (let offset = 0; offset < candidates.length; offset += 200) {
    const appended = await staging.run(OWNER, SPACE, {
      kind: 'append',
      id: draft.id,
      etag: draft.etag,
      key: `mix-stage/${String(offset)}`,
      offset,
      candidates: candidates.slice(offset, offset + 200),
    });
    if (!appended.ok || !('id' in appended.data))
      throw new Error('synthetic staging preparation failed');
    draft = appended.data;
  }
  const finalized = await staging.run(OWNER, SPACE, {
    kind: 'finalize',
    id: draft.id,
    etag: draft.etag,
    key: 'mix-stage/finalize',
  });
  if (!finalized.ok || !('id' in finalized.data))
    throw new Error('synthetic staging preparation failed');
  return { staging, draft: finalized.data };
}

it('measures the complete 12000-entry mixed owner transaction against the helper budget', async () => {
  // Keep the same pooled session after tiny transactions have warmed PostgreSQL
  // trigger plans. A later import must fit the unchanged deadline too.
  const beforeWarm = await aggregate();
  const warmRollback = new Error('synthetic plan warmup rollback');
  for (let index = 0; index < 2; index += 1) {
    await expect(
      withTenantContext(runtime.db, context, async (trx) => {
        const plannerSettings = () =>
          sql`SELECT current_setting('plan_cache_mode') AS plans, current_setting('enable_seqscan') AS scans`.execute(
            trx,
          );
        const beforeSettings = await plannerSettings();
        await createImportApplicationService({ db: runtime.db, masterKey }).applyInContext(
          trx,
          { ...context, expectedLedgerVersion: '0', plan: plan() },
          { mechanism: 'owner_session' },
        );
        await sql`SET CONSTRAINTS ALL IMMEDIATE`.execute(trx);
        expect((await plannerSettings()).rows).toEqual(beforeSettings.rows);
        throw warmRollback;
      }),
    ).rejects.toBe(warmRollback);
  }
  expect(await aggregate()).toEqual(beforeWarm);
  const value = fullMix(); // Synthetic source preparation is outside the transaction timer.
  const { staging, draft } = await stageFullMix(value); // Real staging is prepared outside promotion timing.
  const service = createImportApplicationService({ db: runtime.db, masterKey });
  let purgeMs = 0;
  let applicationMs = 0;
  let constraintsMs = 0;
  const started = performance.now();
  try {
    await withTenantContext(runtime.db, context, async (trx) => {
      const applicationStarted = performance.now();
      await service.applyInContext(
        trx,
        { ...context, expectedLedgerVersion: '0', plan: value },
        { mechanism: 'owner_session' },
      );
      applicationMs = performance.now() - applicationStarted;
      const purgeStarted = performance.now();
      const purged = await staging.runInContext(trx, OWNER, SPACE, {
        kind: 'cancel',
        id: draft.id,
        etag: draft.etag,
        key: 'mix-measured-purge',
      });
      if (!purged.ok) throw new Error('synthetic measured purge failed');
      purgeMs = performance.now() - purgeStarted;
      const constraintsStarted = performance.now();
      await sql`SET CONSTRAINTS ALL IMMEDIATE`.execute(trx);
      constraintsMs = performance.now() - constraintsStarted;
    });
  } catch (error) {
    console.info(
      JSON.stringify({
        checkpoint: 'warm-import-failure',
        applicationMs: Math.round(applicationMs),
        purgeMs: Math.round(purgeMs),
        elapsedMs: Math.round(performance.now() - started),
      }),
    );
    safeDatabaseFailure('full-mix owner transaction failed before qualification', error);
  }
  const transactionMs = performance.now() - started; // Includes successful COMMIT.
  let counts: Record<string, string> | undefined;
  let shape: Record<string, string> | undefined;
  try {
    counts = await aggregate();
    shape = await withSuperuser(database.superuserUrl, async (client) => {
      const result = await client.query<Record<string, string>>(`SELECT
        (SELECT count(*)::text FROM assets) assets,
        (SELECT count(*)::text FROM accounts WHERE visibility = 'user') user_accounts,
        (SELECT count(*)::text FROM accounts WHERE visibility = 'system') system_accounts,
        (SELECT count(*)::text FROM categories) categories,
        (SELECT count(*)::text FROM category_backing_accounts) category_backings,
        (SELECT count(*)::text FROM journal_entries WHERE entry_kind = 'opening') openings,
        (SELECT count(*)::text FROM journal_entries WHERE entry_kind = 'expense') expenses,
        (SELECT count(*)::text FROM journal_entries WHERE entry_kind = 'income') incomes,
        (SELECT count(*)::text FROM journal_entries WHERE entry_kind = 'transfer') transfers,
        (SELECT count(*)::text FROM journal_entry_revisions WHERE execution_source_asset_id IS NOT NULL) fx,
        (SELECT count(*)::text FROM import_source_links WHERE file_identity IS NOT NULL) occurrences,
        (SELECT count(*)::text FROM (SELECT revision_id, asset_id FROM postings GROUP BY revision_id, asset_id HAVING sum(quantity) <> 0) broken) unbalanced`);
      return result.rows[0];
    });
    expect(counts).toMatchObject({
      entries: '12000',
      revisions: '12000',
      postings: '24324',
      imports: '1',
      links: '12000',
      tags: '104',
      tagged: '11938',
      results: '323',
      audits: '12426',
      events: '12062',
      ledger_version: '12000',
      event_sequence: '12062',
    });
    const retained = await withSuperuser(database.superuserUrl, async (client) => {
      const result = await client.query<{ empty: boolean }>(
        "SELECT NOT EXISTS(SELECT 1 FROM import_candidates) AND NOT EXISTS(SELECT 1 FROM import_proposals) AND NOT EXISTS(SELECT 1 FROM import_drafts WHERE files <> '[]'::jsonb) AS empty",
      );
      return result.rows[0]?.empty;
    });
    expect(retained).toBe(true);
    expect(shape).toMatchObject({
      assets: '4',
      user_accounts: '62',
      categories: '260',
      openings: '62',
      expenses: '10000',
      incomes: '1400',
      transfers: '538',
      fx: '162',
      occurrences: '11938',
      unbalanced: '0',
    });
  } catch {
    throw new Error('full-mix aggregate effect verification failed');
  }
  console.info(
    JSON.stringify({
      checkpoint: 'full-mix',
      budgetMs: IMPORT_PROMOTION_BUDGET.transactionMs,
      totalBudgetMs: IMPORT_PROMOTION_BUDGET.totalMs,
      reservedResponseMs: IMPORT_PROMOTION_BUDGET.responseHeadroomMs,
      transactionMs: Math.round(transactionMs),
      applicationMs: Math.round(applicationMs),
      deferredConstraintsMs: Math.round(constraintsMs),
      purgeMs: Math.round(purgeMs),
      purgedCandidates: draft.candidate_count,
      purgedProposals: draft.proposal_count,
      beginContextAndCommitMs: Math.round(transactionMs - applicationMs - constraintsMs - purgeMs),
      remainingHttpMarginMs: Math.round(IMPORT_PROMOTION_BUDGET.totalMs - transactionMs),
      counts,
      shape,
      sameAssetTransfers: 376,
      sourceFiles: 15,
      realCommit: true,
      decision:
        transactionMs <= IMPORT_PROMOTION_BUDGET.transactionMs
          ? 'fits-database-only-http-unmeasured'
          : 'stop',
    }),
  );
  expect(
    transactionMs,
    'complete mixed transaction must fit before unmeasured HTTP overhead',
  ).toBeLessThanOrEqual(IMPORT_PROMOTION_BUDGET.transactionMs);
});

it('serializes duplicate source sets and rolls back owner effects when source-link persistence fails', async () => {
  try {
    const initial = await aggregate();
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        `CREATE FUNCTION public.synthetic_import_refusal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic refusal'; END $$`,
      );
      await client.query(
        `CREATE TRIGGER synthetic_import_refusal BEFORE INSERT ON public.import_source_links FOR EACH ROW EXECUTE FUNCTION public.synthetic_import_refusal()`,
      );
    });
    let refused = false;
    try {
      await apply(plan());
    } catch {
      refused = true;
    }
    expect(refused).toBe(true);
    expect(await aggregate()).toEqual(initial);
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('DROP TRIGGER synthetic_import_refusal ON public.import_source_links');
      await client.query('DROP FUNCTION public.synthetic_import_refusal()');
    });
    const results = await Promise.all([apply(plan()), apply(plan())]);
    expect(results.map((result) => result.replayed).sort()).toEqual([false, true]);
    expect(results[0]?.resultId === results[1]?.resultId).toBe(true);
    expect(await aggregate()).toMatchObject({ entries: '5', imports: '1', links: '5' });
  } catch (error) {
    safeDatabaseFailure('source failure/concurrency contract failed', error);
  }
});

it('denies foreign tenant application and enforces composite links and runtime grants', async () => {
  try {
    await apply(plan());
    const before = await aggregate();
    const foreign = '40000000-0000-4000-8000-000000000004';
    const service = createImportApplicationService({ db: runtime.db, masterKey });
    let denied = false;
    try {
      await withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: foreign }, (trx) =>
        service.applyInContext(
          trx,
          { actorId: OWNER, financialSpaceId: foreign, expectedLedgerVersion: '0', plan: plan() },
          { mechanism: 'owner_session' },
        ),
      );
    } catch {
      denied = true;
    }
    expect(denied).toBe(true);
    const visible = await withTenantContext(
      runtime.db,
      { actorId: OWNER, financialSpaceId: foreign },
      async (trx) => {
        const result = await sql<{ count: string }>`SELECT (
        (SELECT count(*) FROM import_results) + (SELECT count(*) FROM import_source_links)
        + (SELECT count(*) FROM tags) + (SELECT count(*) FROM journal_revision_tags))::text AS count`.execute(
          trx,
        );
        return result.rows[0]?.count;
      },
    );
    expect(visible).toBe('0');
    const safe = await withSuperuser(database.superuserUrl, async (client) => {
      const result = await client.query<{ checked: boolean }>(`SELECT bool_and(
        c.relrowsecurity AND c.relforcerowsecurity
        AND has_table_privilege('valtally_runtime', c.oid, 'SELECT')
        AND has_table_privilege('valtally_runtime', c.oid, 'INSERT')
        AND NOT has_table_privilege('valtally_runtime', c.oid, 'UPDATE')
        AND NOT has_table_privilege('valtally_runtime', c.oid, 'DELETE')
      ) checked FROM pg_class c WHERE c.oid = ANY(ARRAY[
        'public.import_results'::regclass, 'public.import_source_links'::regclass,
        'public.tags'::regclass, 'public.journal_revision_tags'::regclass])`);
      return result.rows[0]?.checked;
    });
    expect(safe).toBe(true);
    let compositeDenied = false;
    try {
      await withSuperuser(database.superuserUrl, async (client) => {
        await client.query(`UPDATE public.import_source_links SET revision_id = $1`, [foreign]);
      });
    } catch (error) {
      compositeDenied = sqlstateOf(error) === '23503';
    }
    expect(compositeDenied).toBe(true);
    expect(await aggregate()).toEqual(before);
  } catch (error) {
    safeDatabaseFailure('import tenant/composite contract failed', error);
  }
});

it('keeps original import replay and source identities stable through every ordinary imported correction and deletion', async () => {
  const imported = plan();
  const result = await apply(imported);
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const mutations = createMutationResults();
  const audit = createAuditWriter();
  const outbox = createOutboxWriter();
  const categories = createCategoriesService({ db: runtime.db, spaces, mutations, audit });
  const { createTransactionsService } = await import('../../src/ledger/transactions.js');
  const transactions = createTransactionsService({
    db: runtime.db,
    spaces,
    assets,
    mutations,
    audit,
    outbox,
    categories,
    masterKey,
  });
  const originalLinks = await withSuperuser(
    database.superuserUrl,
    async (client) =>
      (await client.query<Record<string, unknown>>('SELECT * FROM import_source_links ORDER BY id'))
        .rows,
  );
  const journal = await transactions.journal(OWNER, SPACE, { limit: 50 });
  if (!journal) throw new Error('synthetic import journal');
  const { setAccountArchived } = await import('../../src/ledger/account-archive.js');
  const { setAssetPresentation } = await import('../../src/assets/presentation.js');
  const identities = new Set(
    journal.operations.flatMap((entry) => entry.legs.map((leg) => leg.asset.id)),
  );
  const accounts = new Set(
    journal.operations.flatMap((entry) => entry.legs.map((leg) => leg.account_id)),
  );
  await withTenantContext(runtime.db, context, async (trx) => {
    for (const id of identities)
      await setAssetPresentation(
        trx,
        spaces,
        {
          ...context,
          id,
          expectedVersion: 1,
          idempotencyKey: 'import-label-' + id,
          displayName: 'Synthetic display only',
          shortDesignation: 'SYN',
        },
        { mechanism: 'owner_session' },
      );
    for (const id of accounts)
      await setAccountArchived(
        trx,
        spaces,
        {
          ...context,
          id,
          expectedVersion: 1,
          idempotencyKey: 'import-archive-' + id,
          archived: true,
        },
        { mechanism: 'owner_session' },
      );
    const { setReferenceConfiguration } =
      await import('../../src/ledger/reference-configuration.js');
    const categoryIds = new Set(
      journal.operations.flatMap((entry) => (entry.category ? [entry.category.id] : [])),
    );
    const tagIds = (
      await trx.selectFrom('tags').select('id').where('financial_space_id', '=', SPACE).execute()
    ).map((tag) => tag.id);
    for (const id of categoryIds)
      await setReferenceConfiguration(
        trx,
        spaces,
        {
          ...context,
          id,
          kind: 'category',
          expectedVersion: 1,
          idempotencyKey: 'import-category-' + id,
          name: 'Renamed imported category',
          archived: true,
        },
        { mechanism: 'owner_session' },
      );
    for (const id of tagIds)
      await setReferenceConfiguration(
        trx,
        spaces,
        {
          ...context,
          id,
          kind: 'tag',
          expectedVersion: 1,
          idempotencyKey: 'import-tag-' + id,
          archived: true,
        },
        { mechanism: 'owner_session' },
      );
  });
  const labelledSummary = (await transactions.journal(OWNER, SPACE, { limit: 50 }))!.summary;
  const finances = (rows: typeof journal.summary) =>
    rows.map(({ asset, opening, change, closing, income, expense, matching_change }) => ({
      id: asset.id,
      code: asset.code,
      decimal_places: asset.decimal_places,
      opening,
      change,
      closing,
      income,
      expense,
      matching_change,
    }));
  expect(finances(labelledSummary)).toEqual(finances(journal.summary));
  // All imported operation families remain correctable while archived, and the
  // exact original import cannot reset labels, lifecycle, later revisions or links.
  for (const entry of journal.operations) {
    if (entry.kind === 'opening') continue;
    const initial = (await transactions.corrections.history(OWNER, SPACE, entry.id, { limit: 1 }))!
      .revisions[0]!;
    let expected = entry.revision_id;
    const source = initial.legs.find((leg) => leg.quantity.startsWith('-')) ?? initial.legs[0]!;
    const destination = initial.legs.find((leg) => leg.account_id !== source.account_id);
    const metadata = {
      effectiveDate: '2019-01-01',
      comment: 'Synthetic manual imported correction',
    };
    const edited: Pick<JournalCorrectionCommand, 'transaction' | 'transfer'> =
      initial.kind === 'transfer'
        ? {
            transfer: {
              ...metadata,
              sourceAccountId: source.account_id,
              destinationAccountId: destination!.account_id,
              sourceAmount: { assetId: source.asset.id, quantity: '7' },
              destinationAmount: {
                assetId: destination!.asset.id,
                quantity: destination!.asset.id === source.asset.id ? '7' : '8',
              },
            },
          }
        : {
            transaction: {
              ...metadata,
              direction: initial.kind === 'income' ? 'income' : 'expense',
              accountId: source.account_id,
              categoryId: initial.category_id!,
              amount: { assetId: source.asset.id, quantity: '7' },
            },
          };
    for (const action of ['edit', 'restore', 'delete', 'restore'] as const) {
      const command: JournalCorrectionCommand = {
        ...(action === 'edit' ? edited : {}),
        entryId: entry.id,
        expectedRevisionId: expected,
        action,
        ...(action === 'restore' ? { restoreRevisionId: initial.revision_id } : {}),
      };
      const request = { ...context, command };
      const preview = await transactions.corrections.preview(request);
      expect(preview.ok).toBe(true);
      if (!preview.ok) throw new Error('import correction preview');
      const committed = await transactions.corrections.commit({
        ...request,
        receipt: preview.result.receipt,
        idempotencyKey: `${entry.id}-${action}-${expected}`,
      });
      expect(committed.ok).toBe(true);
      if (!committed.ok) throw new Error('import correction commit');
      expected = committed.result.journalEntryRevisionId;
      const before = await aggregate();
      const beforeReplay = await transactions.corrections.history(OWNER, SPACE, entry.id, {
        limit: 1,
      });
      expect(await apply(imported)).toMatchObject({ resultId: result.resultId, replayed: true });
      expect(await aggregate()).toEqual(before);
      await withTenantContext(runtime.db, context, async (trx) => {
        for (const id of identities)
          expect(await assets.readAsset(trx, { financialSpaceId: SPACE, id })).toMatchObject({
            displayName: 'Synthetic display only',
            shortDesignation: 'SYN',
          });
        const archived = await trx
          .selectFrom('accounts')
          .select('id')
          .where('financial_space_id', '=', SPACE)
          .where('id', 'in', [...accounts])
          .where('archived_at', 'is not', null)
          .execute();
        expect(archived).toHaveLength(accounts.size);
      });
      const current = await transactions.corrections.history(OWNER, SPACE, entry.id, { limit: 1 });
      expect(current).toEqual(beforeReplay);
      expect(current?.current_revision_id).toBe(expected);
      if (action === 'edit') {
        expect(current?.revisions[0]?.comment).toBe(metadata.comment);
        expect(current?.revisions[0]?.effective_date).toBe(metadata.effectiveDate);
        expect(current?.revisions[0]?.tags).toEqual(initial.tags);
        expect(
          current?.revisions[0]?.legs.find((leg) => leg.account_id === source.account_id)?.quantity,
        ).toBe(initial.kind === 'income' ? '7' : '-7');
      }
      expect(current?.revisions[0]?.state).toBe(action === 'delete' ? 'deleted' : 'posted');
    }
  }
  expect(
    await withSuperuser(
      database.superuserUrl,
      async (client) =>
        (
          await client.query<Record<string, unknown>>(
            'SELECT * FROM import_source_links ORDER BY id',
          )
        ).rows,
    ),
  ).toEqual(originalLinks);
  expect((await transactions.journal(OWNER, SPACE, { limit: 50 }))?.summary).toEqual(
    labelledSummary,
  );
  expect(
    await withSuperuser(database.superuserUrl, async (client) => {
      try {
        await client.query(
          `WITH fresh AS (INSERT INTO tags(id,financial_space_id,name) VALUES(gen_random_uuid(),$1,'Synthetic forbidden append') RETURNING id,financial_space_id) INSERT INTO journal_revision_tags(financial_space_id,revision_id,tag_id) SELECT fresh.financial_space_id,r.id,fresh.id FROM fresh JOIN journal_entry_revisions r ON r.financial_space_id=fresh.financial_space_id LIMIT 1`,
          [SPACE],
        );
        return 'accepted';
      } catch (error) {
        return sqlstateOf(error);
      }
    }),
  ).toBe('23514');
});

it('verifies imported revisions without export and commits/replays one atomic correction batch', async () => {
  const imported = await apply(plan());
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const mutations = createMutationResults(),
    audit = createAuditWriter(),
    outbox = createOutboxWriter();
  const categories = createCategoriesService({ db: runtime.db, spaces, mutations, audit });
  const { createTransactionsService } = await import('../../src/ledger/transactions.js');
  const { verifyImportResults, importOperationsDigest } =
    await import('../../src/ingestion/verification.js');
  const transactions = createTransactionsService({
    db: runtime.db,
    spaces,
    assets,
    mutations,
    audit,
    outbox,
    categories,
    masterKey,
  });
  const journal = (await transactions.journal(OWNER, SPACE, { limit: 50 }))!;
  const digest = importOperationsDigest(journal.operations);
  const results = [{ result_id: imported.resultId, operations_digest: digest }];
  const verify = (version: string) =>
    withTenantContext(runtime.db, context, (trx) =>
      verifyImportResults(trx, SPACE, assets, results, version),
    );
  const initialVersion = journal.ledger_version;
  expect(await verify(initialVersion)).toMatchObject({
    verified: true,
    results: [{ entry_count: 5, unchanged_count: 5 }],
  });
  await expect(verify('0')).rejects.toThrow('precondition_failed');
  const commands = journal.operations
    .filter((item) => item.kind !== 'opening')
    .slice(0, 2)
    .map((item) => ({
      entryId: item.id,
      expectedRevisionId: item.revision_id,
      action: 'delete' as const,
    }));
  const batch = (extra: { receipt?: string; idempotencyKey?: string } = {}, selected = commands) =>
    withTenantContext(runtime.db, context, (trx) =>
      transactions.corrections.batchInContext(
        trx,
        { ...context, commands: selected, ...extra },
        { mechanism: 'owner_session' },
      ),
    );
  const preview = await batch();
  if (preview.kind !== 'preview') throw new Error('synthetic batch preview');
  const before = await aggregate();
  await expect(
    batch({ receipt: preview.receipt, idempotencyKey: 'batch' }, [
      commands[0]!,
      { ...commands[1]!, expectedRevisionId: OWNER },
    ]),
  ).rejects.toThrow();
  expect(await aggregate()).toEqual(before);
  const applied = await batch({ receipt: preview.receipt, idempotencyKey: 'batch' });
  expect(applied.kind).toBe('committed');
  const after = await aggregate();
  expect(await batch({ receipt: preview.receipt, idempotencyKey: 'batch' })).toEqual(applied);
  expect(await aggregate()).toEqual(after);
  expect(await verify(String(BigInt(initialVersion) + 2n))).toMatchObject({ verified: false });
  await expect(
    batch({ receipt: preview.receipt, idempotencyKey: 'batch' }, [...commands].reverse()),
  ).rejects.toThrow('idempotency_conflict');
});
