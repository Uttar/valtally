import { randomUUID } from 'node:crypto';
import { withTenantContext } from '../../src/tenancy.js';
import { createCategoriesService } from '../../src/ledger/categories.js';
import { createTransactionsService } from '../../src/ledger/transactions.js';
import { readJournalReport, readAnalysisFlows } from '../../src/ledger/reports.js';
import { readBudgetActuals } from '../../src/ledger/budget-actuals.js';
import { convertAtoms } from '../../src/assets/valuation.js';
import type { JournalCorrectionCommand } from '../../src/ledger/corrections.js';
import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpacesService } from '../../src/access/spaces.js';
import { createAssetsService } from '../../src/assets/service.js';
import { createAuditWriter } from '../../src/audit/service.js';
import { createMutationResults } from '../../src/commands/results.js';
import { createTransferPreviewReceipt } from '../../src/commands/transfer-receipt.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { createOutboxWriter, type OutboxWriter } from '../../src/events/outbox.js';
import { createAccountOpeningsService } from '../../src/ledger/openings.js';
import {
  createTransfersService,
  type TransferPreviewOutcome,
  type TransfersService,
} from '../../src/ledger/transfers.js';
import { createOverviewService } from '../../src/reporting/overview.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

const discardDatabaseErrors = { error() {} };
const OWNER = '10000000-0000-4000-8000-000000000001';
const SPACE = '20000000-0000-4000-8000-000000000002';
const EUR = '30000000-0000-4000-8000-000000000003';
const BTC = '40000000-0000-4000-8000-000000000004';
const EUR_SOURCE = '50000000-0000-4000-8000-000000000005';
const EUR_DESTINATION = '60000000-0000-4000-8000-000000000006';
const BTC_DESTINATION = '70000000-0000-4000-8000-000000000007';
const FOREIGN_SPACE = '80000000-0000-4000-8000-000000000008';
const FOREIGN_ASSET = '90000000-0000-4000-8000-000000000009';
const FOREIGN_ACCOUNT = 'a0000000-0000-4000-8000-00000000000a';

let database: TestDatabase;
let runtime: Database;
let masterKey: Buffer;

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function safePreview(outcome: TransferPreviewOutcome) {
  return outcome.ok
    ? {
        ok: true,
        result: {
          command: outcome.result.command,
          consequences: outcome.result.consequences,
          projectedBalances: outcome.result.projectedBalances,
          executionRate: outcome.result.executionRate,
        },
      }
    : { ok: false, failure: outcome.failure };
}

function expiredReceipt(receipt: string): string {
  const encoded = receipt.split('.')[1];
  if (encoded === undefined) throw new Error('synthetic receipt payload is absent');
  const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as [
    number,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  return createTransferPreviewReceipt(masterKey, {
    actorId: payload[2],
    financialSpaceId: payload[3],
    commandDigest: payload[4],
    resourceDigest: payload[5],
    ledgerVersion: payload[6],
    expiresAt: new Date('2000-01-01T00:00:00.000Z'),
  });
}

async function seed(): Promise<void> {
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO public.users (id, username, password_hash, is_owner)
       VALUES ($1, 'synthetic-owner', '$argon2id$synthetic', true)`,
      [OWNER],
    );
    await client.query(
      `INSERT INTO public.assets
         (id, financial_space_id, code, kind, decimal_places, display_precision)
       VALUES ($1, $3, 'EUR', 'fiat', 2, 2), ($2, $3, 'BTC', 'crypto', 8, 8)`,
      [EUR, BTC, SPACE],
    );
    await client.query(
      `INSERT INTO public.financial_spaces
         (id, name, base_asset_id, timezone, default_locale)
       VALUES ($1, 'Synthetic space', $2, 'UTC', 'en')`,
      [SPACE, EUR],
    );
    await client.query(
      `INSERT INTO public.financial_space_members (financial_space_id, user_id)
       VALUES ($1, $2)`,
      [SPACE, OWNER],
    );
    await client.query(
      `INSERT INTO public.accounts
         (id, financial_space_id, name, account_type, accounting_role, asset_policy, asset_id)
       VALUES
         ($1, $4, 'Synthetic source', 'bank', 'asset', 'single_asset', $5),
         ($2, $4, 'Synthetic destination', 'generic', 'liability', 'single_asset', $5),
         ($3, $4, 'Synthetic BTC', 'bank', 'asset', 'single_asset', $6)`,
      [EUR_SOURCE, EUR_DESTINATION, BTC_DESTINATION, SPACE, EUR, BTC],
    );
    await client.query(
      `INSERT INTO public.assets
         (id, financial_space_id, code, kind, decimal_places, display_precision)
       VALUES ($1, $2, 'CHF', 'fiat', 2, 2)`,
      [FOREIGN_ASSET, FOREIGN_SPACE],
    );
    await client.query(
      `INSERT INTO public.financial_spaces
         (id, name, base_asset_id, timezone, default_locale, archived_at)
       VALUES ($1, 'Foreign synthetic space', $2, 'UTC', 'en', now())`,
      [FOREIGN_SPACE, FOREIGN_ASSET],
    );
    await client.query(
      `INSERT INTO public.accounts
         (id, financial_space_id, name, account_type, accounting_role, asset_policy, asset_id)
       VALUES ($1, $2, 'Foreign synthetic account', 'bank', 'asset', 'single_asset', $3)`,
      [FOREIGN_ACCOUNT, FOREIGN_SPACE, FOREIGN_ASSET],
    );
    await client.query('COMMIT');
  });
}

function service(outbox: OutboxWriter = createOutboxWriter()): TransfersService {
  const assets = createAssetsService();
  return createTransfersService({
    db: runtime.db,
    spaces: createSpacesService({ db: runtime.db, assets }),
    assets,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox,
    masterKey,
  });
}

beforeEach(async () => {
  database = await createTestDatabase();
  const migration = createMigrationDatabase(database.migrationUrl, discardDatabaseErrors);
  try {
    await migrateToLatest(
      migration.db,
      await loadMigrationCatalog(productionMigrationsDirectory()),
    );
  } finally {
    await migration.close();
  }
  await seed();
  runtime = createRuntimeDatabase(database.runtimeUrl, discardDatabaseErrors);
  masterKey = randomBytes(32);
});

afterEach(async () => {
  masterKey?.fill(0);
  await runtime?.close();
  await database?.drop();
});

describe('transfers ledger', () => {
  it('previews exact same-asset and FX topology without producing state', async () => {
    const transfers = service();
    const same = await transfers.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: {
        sourceAccountId: EUR_SOURCE,
        destinationAccountId: EUR_DESTINATION,
        sourceAmount: { assetId: EUR, quantity: '12.34' },
        destinationAmount: { assetId: EUR, quantity: '12.34' },
        effectiveDate: today(),
      },
    });
    expect(safePreview(same)).toMatchObject({
      ok: true,
      result: {
        consequences: [
          { leg: 'source', accountId: EUR_SOURCE, assetId: EUR, quantity: '-12.34' },
          { leg: 'destination', accountId: EUR_DESTINATION, assetId: EUR, quantity: '12.34' },
        ],
        executionRate: null,
      },
    });

    const fx = await transfers.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: {
        sourceAccountId: EUR_SOURCE,
        destinationAccountId: BTC_DESTINATION,
        sourceAmount: { assetId: EUR, quantity: '10' },
        destinationAmount: { assetId: BTC, quantity: '0.00025' },
        effectiveDate: today(),
      },
    });
    expect(safePreview(fx)).toMatchObject({
      ok: true,
      result: {
        consequences: [
          { leg: 'source', accountId: EUR_SOURCE, assetId: EUR, quantity: '-10' },
          { leg: 'source_trading', assetId: EUR, quantity: '10' },
          { leg: 'destination_trading', assetId: BTC, quantity: '-0.00025' },
          { leg: 'destination', accountId: BTC_DESTINATION, assetId: BTC, quantity: '0.00025' },
        ],
        executionRate: { numerator: '1', denominator: '40000' },
      },
    });

    const counts = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ entries: string; trading: string }>(
        `SELECT (SELECT count(*)::text FROM public.journal_entries) entries,
                (SELECT count(*)::text FROM public.trading_accounts) trading`,
      ),
    );
    expect(counts.rows[0]).toEqual({ entries: '0', trading: '0' });
  });

  it('commits FX atomically, retains exact execution provenance and reads it for both accounts', async () => {
    const transfers = service();
    const command = {
      sourceAccountId: EUR_SOURCE,
      destinationAccountId: BTC_DESTINATION,
      sourceAmount: { assetId: EUR, quantity: '10' },
      destinationAmount: { assetId: BTC, quantity: '0.00025' },
      effectiveDate: today(),
    };
    const preview = await transfers.preview({ actorId: OWNER, financialSpaceId: SPACE, command });
    if (!preview.ok) throw new Error('synthetic transfer preview failed');
    const request = {
      actorId: OWNER,
      financialSpaceId: SPACE,
      command,
      receipt: preview.result.receipt,
      idempotencyKey: 'synthetic-fx',
    };
    const finalCharacter = request.receipt.at(-1);
    const tamperedReceipt = `${request.receipt.slice(0, -1)}${finalCharacter === 'a' ? 'b' : 'a'}`;
    expect(await transfers.commit({ ...request, receipt: tamperedReceipt })).toEqual({
      ok: false,
      failure: { kind: 'preview_receipt_invalid' },
    });
    expect(
      await transfers.commit({ ...request, receipt: expiredReceipt(request.receipt) }),
    ).toEqual({
      ok: false,
      failure: { kind: 'preview_receipt_expired' },
    });
    const [committed, raced] = await Promise.all([
      transfers.commit(request),
      transfers.commit(request),
    ]);
    expect(committed).toMatchObject({ ok: true, result: { ledgerVersion: '1' } });
    expect(raced).toEqual(committed);
    expect(
      await transfers.commit({ ...request, receipt: expiredReceipt(request.receipt) }),
    ).toEqual(committed);

    const source = await transfers.list(OWNER, SPACE, { accountId: EUR_SOURCE, limit: 10 });
    const destination = await transfers.list(OWNER, SPACE, {
      accountId: BTC_DESTINATION,
      limit: 10,
    });
    expect(source?.transfers).toHaveLength(1);
    expect(destination?.transfers[0]).toEqual(source?.transfers[0]);
    expect(source?.transfers[0]).toMatchObject({
      kind: 'fx',
      sourceAccountId: EUR_SOURCE,
      destinationAccountId: BTC_DESTINATION,
      sourceQuantity: '10',
      destinationQuantity: '0.00025',
      executionRate: { numerator: '1', denominator: '40000' },
      ledgerVersion: '1',
    });

    const stored = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{
        postings: string[];
        numerator: string;
        denominator: string;
        trading: string;
        assets: string;
      }>(
        `SELECT
           ARRAY(SELECT quantity::text FROM public.postings ORDER BY posting_index) postings,
           revision.execution_rate_numerator::text numerator,
           revision.execution_rate_denominator::text denominator,
           (SELECT count(*)::text FROM public.trading_accounts) trading,
           (SELECT count(*)::text FROM public.assets) assets
         FROM public.journal_entry_revisions revision`,
      ),
    );
    expect(stored.rows[0]).toEqual({
      postings: ['-1000', '1000', '-25000', '25000'],
      numerator: '1',
      denominator: '40000',
      trading: '2',
      assets: '3',
    });
  });

  it('rejects foreign resources and stale ledger or account bindings', async () => {
    const transfers = service();
    const command = (quantity: string) => ({
      sourceAccountId: EUR_SOURCE,
      destinationAccountId: EUR_DESTINATION,
      sourceAmount: { assetId: EUR, quantity },
      destinationAmount: { assetId: EUR, quantity },
      effectiveDate: today(),
    });
    expect(
      safePreview(
        await transfers.preview({
          actorId: OWNER,
          financialSpaceId: SPACE,
          command: { ...command('1'), destinationAccountId: FOREIGN_ACCOUNT },
        }),
      ),
    ).toEqual({ ok: false, failure: { kind: 'not_found' } });
    expect(
      safePreview(
        await transfers.preview({
          actorId: OWNER,
          financialSpaceId: FOREIGN_SPACE,
          command: {
            sourceAccountId: FOREIGN_ACCOUNT,
            destinationAccountId: EUR_DESTINATION,
            sourceAmount: { assetId: FOREIGN_ASSET, quantity: '1' },
            destinationAmount: { assetId: EUR, quantity: '1' },
            effectiveDate: today(),
          },
        }),
      ),
    ).toEqual({ ok: false, failure: { kind: 'not_found' } });

    const winner = await transfers.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: command('1'),
    });
    const ledgerStale = await transfers.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: command('2'),
    });
    if (!winner.ok || !ledgerStale.ok) throw new Error('synthetic stale previews failed');
    expect(
      await transfers.commit({
        actorId: OWNER,
        financialSpaceId: SPACE,
        command: winner.result.command,
        receipt: winner.result.receipt,
        idempotencyKey: 'synthetic-ledger-winner',
      }),
    ).toMatchObject({ ok: true, result: { ledgerVersion: '1' } });
    expect(
      await transfers.commit({
        actorId: OWNER,
        financialSpaceId: SPACE,
        command: ledgerStale.result.command,
        receipt: ledgerStale.result.receipt,
        idempotencyKey: 'synthetic-ledger-stale',
      }),
    ).toEqual({ ok: false, failure: { kind: 'preview_receipt_stale' } });

    const resourceStale = await transfers.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: command('3'),
    });
    if (!resourceStale.ok) throw new Error('synthetic resource preview failed');
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('UPDATE public.accounts SET version = version + 1 WHERE id = $1', [
        EUR_DESTINATION,
      ]);
    });
    expect(
      await transfers.commit({
        actorId: OWNER,
        financialSpaceId: SPACE,
        command: resourceStale.result.command,
        receipt: resourceStale.result.receipt,
        idempotencyKey: 'synthetic-resource-stale',
      }),
    ).toEqual({ ok: false, failure: { kind: 'preview_receipt_stale' } });
  });

  it('commits 78-digit atomic quantities and pages one stable current entry at a time', async () => {
    const transfers = service();
    const sourceAtoms = '9'.repeat(78);
    const destinationAtoms = `${'9'.repeat(77)}8`;
    const extreme = {
      sourceAccountId: EUR_SOURCE,
      destinationAccountId: BTC_DESTINATION,
      sourceAmount: { assetId: EUR, quantity: `${'9'.repeat(76)}.99` },
      destinationAmount: {
        assetId: BTC,
        quantity: `${'9'.repeat(70)}.${'9'.repeat(7)}8`,
      },
      effectiveDate: today(),
    };
    const preview = await transfers.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: extreme,
    });
    if (!preview.ok) throw new Error('synthetic extreme preview failed');
    const extremeCommit = await transfers.commit({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: extreme,
      receipt: preview.result.receipt,
      idempotencyKey: 'synthetic-extreme',
    });
    if (!extremeCommit.ok) throw new Error('synthetic extreme commit failed');

    const nextCommand = {
      sourceAccountId: EUR_SOURCE,
      destinationAccountId: EUR_DESTINATION,
      sourceAmount: { assetId: EUR, quantity: '1' },
      destinationAmount: { assetId: EUR, quantity: '1' },
      effectiveDate: today(),
    };
    const nextPreview = await transfers.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: nextCommand,
    });
    if (!nextPreview.ok) throw new Error('synthetic pagination preview failed');
    const nextCommit = await transfers.commit({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: nextCommand,
      receipt: nextPreview.result.receipt,
      idempotencyKey: 'synthetic-page-next',
    });
    if (!nextCommit.ok) throw new Error('synthetic pagination commit failed');

    const first = await transfers.list(OWNER, SPACE, { accountId: EUR_SOURCE, limit: 1 });
    const second = await transfers.list(OWNER, SPACE, {
      accountId: EUR_SOURCE,
      cursor: first?.nextCursor ?? undefined,
      limit: 1,
    });
    expect(first).toMatchObject({
      transfers: [{ id: nextCommit.result.journalEntryId, ledgerVersion: '2' }],
      nextCursor: '2:2',
    });
    expect(second).toMatchObject({
      transfers: [
        {
          id: extremeCommit.result.journalEntryId,
          sourceQuantity: extreme.sourceAmount.quantity,
          destinationQuantity: extreme.destinationAmount.quantity,
          ledgerVersion: '1',
        },
      ],
      nextCursor: null,
    });
    const stored = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{
        source_quantity: string;
        destination_quantity: string;
        numerator: string;
        denominator: string;
      }>(
        `SELECT execution_source_quantity::text source_quantity,
                execution_destination_quantity::text destination_quantity,
                execution_rate_numerator::text numerator,
                execution_rate_denominator::text denominator
           FROM public.journal_entry_revisions
          WHERE journal_entry_id = $1`,
        [extremeCommit.result.journalEntryId],
      ),
    );
    expect(stored.rows[0]).toEqual({
      source_quantity: sourceAtoms,
      destination_quantity: destinationAtoms,
      numerator: (BigInt(destinationAtoms) / 2n).toString(),
      denominator: (BigInt(sourceAtoms) * 500_000n).toString(),
    });
  });

  it('rejects invalid shapes and rolls back trading accounts with every producer effect', async () => {
    const transfers = service();
    const base = {
      sourceAccountId: EUR_SOURCE,
      destinationAccountId: EUR_DESTINATION,
      sourceAmount: { assetId: EUR, quantity: '1' },
      destinationAmount: { assetId: EUR, quantity: '1' },
      effectiveDate: today(),
    };
    for (const command of [
      { ...base, destinationAccountId: EUR_SOURCE },
      { ...base, destinationAmount: { assetId: EUR, quantity: '2' } },
      { ...base, sourceAmount: { assetId: BTC, quantity: '1' } },
      { ...base, sourceAmount: { assetId: EUR, quantity: '0' } },
    ]) {
      expect(
        safePreview(await transfers.preview({ actorId: OWNER, financialSpaceId: SPACE, command })),
      ).toMatchObject({
        ok: false,
      });
    }

    const fx = {
      ...base,
      destinationAccountId: BTC_DESTINATION,
      destinationAmount: { assetId: BTC, quantity: '0.1' },
    };
    const preview = await transfers.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: fx,
    });
    if (!preview.ok) throw new Error('synthetic transfer preview failed');
    const refusingOutbox: OutboxWriter = {
      append: () => Promise.reject(new Error('synthetic refusal')),
    };
    await expect(
      service(refusingOutbox).commit({
        actorId: OWNER,
        financialSpaceId: SPACE,
        command: fx,
        receipt: preview.result.receipt,
        idempotencyKey: 'synthetic-rollback',
      }),
    ).rejects.toThrow('synthetic refusal');
    const counts = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<Record<string, string>>(
        `SELECT
           (SELECT count(*)::text FROM public.trading_accounts) trading,
           (SELECT count(*)::text FROM public.journal_entries) entries,
           (SELECT count(*)::text FROM public.postings) postings,
           (SELECT count(*)::text FROM public.mutation_results) results,
           (SELECT count(*)::text FROM public.audit_events) audits,
           (SELECT count(*)::text FROM public.outbox_events) events,
           (SELECT count(*)::text FROM public.ledger_versions) versions`,
      ),
    );
    expect(counts.rows[0]).toEqual({
      trading: '0',
      entries: '0',
      postings: '0',
      results: '0',
      audits: '0',
      events: '0',
      versions: '0',
    });

    const openings = createAccountOpeningsService({
      db: runtime.db,
      spaces: createSpacesService({ db: runtime.db, assets: createAssetsService() }),
      assets: createAssetsService(),
      mutations: createMutationResults(),
      audit: createAuditWriter(),
      outbox: createOutboxWriter(),
      masterKey,
    });
    expect(await openings.getBalance(OWNER, SPACE, EUR_SOURCE)).toMatchObject({ quantity: '0' });
  });

  it('reports exact user-only positions and leaves nonzero foreign value explicitly unknown', async () => {
    const transfers = service();
    const command = {
      sourceAccountId: EUR_SOURCE,
      destinationAccountId: BTC_DESTINATION,
      sourceAmount: { assetId: EUR, quantity: '10' },
      destinationAmount: { assetId: BTC, quantity: '0.00025' },
      effectiveDate: today(),
    };
    const preview = await transfers.preview({ actorId: OWNER, financialSpaceId: SPACE, command });
    if (!preview.ok) throw new Error('synthetic transfer preview failed');
    await transfers.commit({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command,
      receipt: preview.result.receipt,
      idempotencyKey: 'synthetic-overview',
    });

    const assets = createAssetsService();
    const overview = await createOverviewService({
      db: runtime.db,
      spaces: createSpacesService({ db: runtime.db, assets }),
      assets,
    }).read(OWNER, SPACE, { activityLimit: 1 });
    expect(overview).toMatchObject({
      ledgerVersion: '1',
      reportingAsset: { id: EUR, code: 'EUR' },
      positions: [
        { asset: { id: BTC }, quantity: '0.00025' },
        { asset: { id: EUR }, quantity: '-10' },
      ],
      knownSubtotal: { asset: { id: EUR }, quantity: '-10' },
      unvaluedPositions: [{ asset: { id: BTC }, quantity: '0.00025' }],
      valuationComplete: false,
      recentActivity: [{ kind: 'transfer', ledgerVersion: '1' }],
    });
    expect(overview?.recentActivity).toHaveLength(1);
    const { readPeriodReport, readSelectedExport } = await import('../../src/reporting/journal.js');
    const { withTenantContext } = await import('../../src/tenancy.js');
    const reportOwners = { assets, spaces: createSpacesService({ db: runtime.db, assets }) };
    const reportContext = { actorId: OWNER, financialSpaceId: SPACE };
    for (const [assetId, closing] of [
      [EUR, '-10'],
      [BTC, '0.00025'],
    ] as const) {
      const report = await withTenantContext(runtime.db, reportContext, (trx) =>
        readPeriodReport(trx, reportOwners, OWNER, SPACE, { asset_id: assetId, group: 'months' }),
      );
      expect(report!.totals).toEqual({
        opening: '0',
        change: closing,
        closing,
        income: '0',
        expense: '0',
      });
      const exported = await withTenantContext(runtime.db, reportContext, (trx) =>
        readSelectedExport(trx, reportOwners, OWNER, SPACE, { asset_id: assetId, limit: 50 }),
      );
      expect(exported!.operations).toHaveLength(1);
      expect(exported!.operations[0]!.legs).toHaveLength(2);
      expect(exported!.operations[0]!.legs.map((leg) => leg.asset.id).sort()).toEqual(
        [EUR, BTC].sort(),
      );
    }

    // Cross the collection page boundary with real nonzero user positions. The
    // overview is a complete aggregate; only its activity collection is bounded.
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        `INSERT INTO public.assets
           (id, financial_space_id, code, kind, decimal_places, display_precision)
         SELECT ('b0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
                $1, 'SYN' || lpad(i::text, 3, '0'), 'crypto', 2, 2
           FROM generate_series(0, 199) AS i`,
        [SPACE],
      );
      await client.query(
        `INSERT INTO public.accounts
           (id, financial_space_id, name, account_type, accounting_role, asset_policy, asset_id)
         SELECT ('c0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
                $1, 'Synthetic boundary ' || i::text, 'generic', 'asset', 'single_asset',
                ('b0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid
           FROM generate_series(0, 199) AS i`,
        [SPACE],
      );
    });
    const openings = createAccountOpeningsService({
      db: runtime.db,
      spaces: createSpacesService({ db: runtime.db, assets }),
      assets,
      mutations: createMutationResults(),
      audit: createAuditWriter(),
      outbox: createOutboxWriter(),
      masterKey,
    });
    for (let index = 0; index < 200; index += 1) {
      const suffix = String(index).padStart(12, '0');
      const request = {
        actorId: OWNER,
        financialSpaceId: SPACE,
        accountId: `c0000000-0000-4000-8000-${suffix}`,
        command: {
          amount: { assetId: `b0000000-0000-4000-8000-${suffix}`, quantity: '1' },
          effectiveDate: today(),
        },
      };
      const openingPreview = await openings.preview(request);
      if (!openingPreview.ok || openingPreview.result.receipt === null)
        throw new Error('synthetic boundary opening preview failed');
      const opened = await openings.commit({
        ...request,
        receipt: openingPreview.result.receipt,
        idempotencyKey: `synthetic-boundary-${suffix}`,
      });
      expect(opened.ok).toBe(true);
    }
    const completeAggregate = await createOverviewService({
      db: runtime.db,
      spaces: createSpacesService({ db: runtime.db, assets }),
      assets,
    }).read(OWNER, SPACE, { activityLimit: 1 });
    const syntheticCodes = Array.from(
      { length: 200 },
      (_, index) => `SYN${String(index).padStart(3, '0')}`,
    );
    expect(completeAggregate?.positions.map((position) => position.asset.code)).toEqual([
      'BTC',
      'EUR',
      ...syntheticCodes,
    ]);
    expect(completeAggregate?.unvaluedPositions.map((position) => position.asset.code)).toEqual([
      'BTC',
      ...syntheticCodes,
    ]);
    expect(completeAggregate?.unvaluedPositions.map((position) => position.quantity)).toEqual([
      '0.00025',
      ...Array.from({ length: 200 }, () => '1'),
    ]);
    expect(completeAggregate).toMatchObject({
      ledgerVersion: '201',
      valuationComplete: false,
      knownSubtotal: { quantity: '-10' },
    });
    expect(completeAggregate?.recentActivity).toHaveLength(1);
    const sameCommand = {
      ...command,
      destinationAccountId: EUR_DESTINATION,
      destinationAmount: { assetId: EUR, quantity: '10' },
    };
    const samePreview = await transfers.preview({ ...reportContext, command: sameCommand });
    if (!samePreview.ok) throw new Error('synthetic same-unit report transfer');
    expect(
      (
        await transfers.commit({
          ...reportContext,
          command: sameCommand,
          receipt: samePreview.result.receipt,
          idempotencyKey: 'same-unit-report',
        })
      ).ok,
    ).toBe(true);
    for (const [accountId, closing] of [
      [undefined, '-10'],
      [EUR_SOURCE, '-20'],
      [EUR_DESTINATION, '10'],
    ] as const) {
      const report = await withTenantContext(runtime.db, reportContext, (trx) =>
        readPeriodReport(trx, reportOwners, OWNER, SPACE, {
          asset_id: EUR,
          account_id: accountId,
          group: 'months',
        }),
      );
      expect(report!.totals).toEqual({
        opening: '0',
        change: closing,
        closing,
        income: '0',
        expense: '0',
      });
    }
  });
});

it('rejects archived tags on new transfers while replaying a saved transfer after archive', async () => {
  const { withTenantContext } = await import('../../src/tenancy.js');
  const { setReferenceConfiguration } = await import('../../src/ledger/reference-configuration.js');
  const transfers = service();
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const request = {
    ...context,
    command: {
      sourceAccountId: EUR_SOURCE,
      destinationAccountId: EUR_DESTINATION,
      sourceAmount: { assetId: EUR, quantity: '12.34' },
      destinationAmount: { assetId: EUR, quantity: '12.34' },
      effectiveDate: today(),
      tags: ['Synthetic archived transfer tag'],
    },
  };
  const ready = await transfers.preview(request);
  if (!ready.ok) throw new Error('synthetic tagged transfer preview');
  const commit = {
    ...request,
    receipt: ready.result.receipt,
    idempotencyKey: 'transfer-before-tag-archive',
  };
  const saved = await transfers.commit(commit);
  if (!saved.ok) throw new Error('synthetic tagged transfer commit');
  const tagId = await withTenantContext(
    runtime.db,
    context,
    async (trx) =>
      (
        await trx
          .selectFrom('tags')
          .select('id')
          .where('financial_space_id', '=', SPACE)
          .executeTakeFirstOrThrow()
      ).id,
  );
  const byId = { ...request, command: { ...request.command, tags: [], tagIds: [tagId] } };
  const beforeArchive = await transfers.preview(byId);
  if (!beforeArchive.ok) throw new Error('synthetic pre-archive preview');
  await withTenantContext(runtime.db, context, (trx) =>
    setReferenceConfiguration(
      trx,
      createSpacesService({ db: runtime.db, assets: createAssetsService() }),
      {
        ...context,
        id: tagId,
        kind: 'tag',
        expectedVersion: 1,
        idempotencyKey: 'transfer-tag-archive',
        archived: true,
      },
      { mechanism: 'owner_session' },
    ),
  );
  expect(await transfers.preview(request)).toMatchObject({
    ok: false,
    failure: { kind: 'not_found' },
  });
  expect(await transfers.preview(byId)).toMatchObject({
    ok: false,
    failure: { kind: 'not_found' },
  });
  expect(
    await transfers.commit({
      ...byId,
      receipt: beforeArchive.result.receipt,
      idempotencyKey: 'new-transfer-after-archive',
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'not_found' } });
  expect(await transfers.commit(commit)).toEqual(saved);
  expect((await transfers.list(OWNER, SPACE, { limit: 10 }))!.transfers).toHaveLength(1);
});

async function feeFixture(sameAsset = false) {
  const assets = createAssetsService();
  const dependencies = {
    db: runtime.db,
    assets,
    spaces: createSpacesService({ db: runtime.db, assets }),
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
    masterKey,
  };
  const categories = createCategoriesService(dependencies);
  const category = await categories.create({
    actorId: OWNER,
    financialSpaceId: SPACE,
    idempotencyKey: randomUUID(),
    direction: 'expense',
    name: 'Synthetic transfer fee',
  });
  if (!category.ok) throw new Error('synthetic fee category missing');
  const transactions = createTransactionsService({ ...dependencies, categories });
  const command = {
    sourceAccountId: EUR_SOURCE,
    destinationAccountId: sameAsset ? EUR_DESTINATION : BTC_DESTINATION,
    sourceAmount: { assetId: EUR, quantity: '100' },
    destinationAmount: { assetId: sameAsset ? EUR : BTC, quantity: sameAsset ? '100' : '92' },
    effectiveDate: '2020-01-15',
    fee: {
      asset_id: EUR,
      quantity: '2',
      category_id: category.result.id,
      included_in_source: false,
    },
  };
  return { transactions, command, category: category.result, transfers: service() };
}

it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false],
])(
  'posts one exact same-asset=%s entry with an included=%s fee and replays once',
  async (sameAsset, included) => {
    const { transfers, command: original } = await feeFixture(sameAsset);
    const command = {
      ...original,
      destinationAmount: sameAsset
        ? { assetId: EUR, quantity: included ? '98' : '100' }
        : original.destinationAmount,
      fee: { ...original.fee, included_in_source: included },
    };
    const context = { actorId: OWNER, financialSpaceId: SPACE };
    const preview = await transfers.preview({ ...context, command });
    if (!preview.ok) throw new Error('fee preview failed');
    expect(preview.result).toMatchObject({
      sourceExchangeQuantity: included ? '98' : '100',
      sourceDebitQuantity: included ? '100' : '102',
      feeCategoryName: 'Synthetic transfer fee',
      executionRate: sameAsset
        ? null
        : included
          ? { numerator: '46', denominator: '49' }
          : { numerator: '23', denominator: '25' },
    });
    expect(preview.result.consequences).toHaveLength(sameAsset ? 4 : 6);
    expect(preview.result.consequences.slice(sameAsset ? 2 : 4)).toEqual([
      { leg: 'fee_source', accountId: EUR_SOURCE, assetId: EUR, quantity: '-2' },
      { leg: 'fee_category', assetId: EUR, quantity: '2' },
    ]);
    const request = {
      ...context,
      command,
      receipt: preview.result.receipt,
      idempotencyKey: randomUUID(),
    };
    const saved = await transfers.commit(request);
    expect(saved.ok).toBe(true);
    expect(await transfers.commit(request)).toEqual(saved);
    const rows = await withTenantContext(runtime.db, context, async (trx) => ({
      entries: await trx.selectFrom('journal_entries').selectAll().execute(),
      revisions: await trx.selectFrom('journal_entry_revisions').selectAll().execute(),
      postings: await trx.selectFrom('postings').selectAll().orderBy('posting_index').execute(),
      events: await withSuperuser(
        database.superuserUrl,
        async (client) =>
          (
            await client.query<{ id: string }>(
              "SELECT id FROM outbox_events WHERE event_type = 'journal_entry.created'",
            )
          ).rows,
      ),
    }));
    expect(rows.entries).toHaveLength(1);
    expect(rows.revisions).toHaveLength(1);
    expect(rows.events).toHaveLength(1);
    expect(rows.revisions[0]).toMatchObject({
      fee_quantity: '200',
      fee_asset_id: EUR,
      fee_category_id: command.fee.category_id,
      fee_included_in_source: included,
      execution_source_quantity: sameAsset ? null : included ? '9800' : '10000',
    });
    expect(rows.postings).toHaveLength(sameAsset ? 4 : 6);
    for (const asset of [EUR, BTC])
      expect(
        rows.postings
          .filter((p) => p.asset_id === asset)
          .reduce((sum, p) => sum + BigInt(p.quantity), 0n),
      ).toBe(0n);
    const listed = await transfers.list(OWNER, SPACE, { limit: 10 });
    expect(listed?.transfers[0]).toMatchObject({
      sourceQuantity: included ? '100' : '102',
      sourceExchangeQuantity: included ? '98' : '100',
      fee: command.fee,
    });
  },
);

it('rejects invalid fee quantities, another asset, mismatched same-asset principal and foreign category identity', async () => {
  const { transfers, command } = await feeFixture();
  for (const fee of [
    { ...command.fee, quantity: '0' },
    { ...command.fee, quantity: '-1' },
    { ...command.fee, quantity: '0.001' },
    { ...command.fee, included_in_source: true, quantity: '100' },
    { ...command.fee, asset_id: BTC },
  ])
    expect(
      (
        await transfers.preview({
          actorId: OWNER,
          financialSpaceId: SPACE,
          command: { ...command, fee },
        })
      ).ok,
    ).toBe(false);
  expect(
    (
      await transfers.preview({
        actorId: OWNER,
        financialSpaceId: SPACE,
        command: {
          ...command,
          destinationAccountId: EUR_DESTINATION,
          destinationAmount: command.sourceAmount,
          fee: { ...command.fee, included_in_source: true },
        },
      })
    ).ok,
  ).toBe(false);
  const foreign = randomUUID();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "INSERT INTO public.categories(id,financial_space_id,name,direction) VALUES($1,$2,'Synthetic foreign fee','expense')",
      [foreign, FOREIGN_SPACE],
    ),
  );
  expect(
    await transfers.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: { ...command, fee: { ...command.fee, category_id: foreign } },
    }),
  ).toEqual({ ok: false, failure: { kind: 'not_found' } });
});

it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false],
])(
  'preserves/removes/restores same-asset=%s included=%s fee snapshots with unique reconciliation identities',
  async (sameAsset, included) => {
    const { transfers, transactions, command: base } = await feeFixture(sameAsset);
    const command = {
      ...base,
      sourceAmount: { assetId: EUR, quantity: included ? '4' : '2' },
      destinationAmount: sameAsset ? { assetId: EUR, quantity: '2' } : base.destinationAmount,
      fee: { ...base.fee, included_in_source: included },
    }; // principal and fee both 2
    const context = { actorId: OWNER, financialSpaceId: SPACE };
    const ready = await transfers.preview({ ...context, command });
    if (!ready.ok) throw new Error('fee preview failed');
    const saved = await transfers.commit({
      ...context,
      command,
      receipt: ready.result.receipt,
      idempotencyKey: randomUUID(),
    });
    if (!saved.ok) throw new Error('fee commit failed');
    let revision = saved.result.journalEntryRevisionId;
    const entry = saved.result.journalEntryId;
    const correct = async (
      change: Omit<JournalCorrectionCommand, 'entryId' | 'expectedRevisionId'>,
    ) => {
      const request = {
        ...context,
        command: { ...change, entryId: entry, expectedRevisionId: revision },
      };
      const preview = await transactions.corrections.preview(request);
      if (!preview.ok) throw new Error('fee correction preview failed');
      const result = await transactions.corrections.commit({
        ...request,
        receipt: preview.result.receipt,
        idempotencyKey: randomUUID(),
      });
      if (!result.ok) throw new Error('fee correction failed');
      revision = result.result.journalEntryRevisionId;
      return preview.result;
    };
    const { fee, ...withoutFee } = command;
    const unchanged = await correct({
      action: 'edit',
      transfer: { ...withoutFee, comment: 'Synthetic edit' },
    });
    expect(unchanged.fee).toEqual(fee);
    expect(unchanged.balance_changes.every((c) => c.change === '0')).toBe(true);
    await correct({ action: 'delete' });
    const deleted = await transactions.corrections.history(OWNER, SPACE, entry, { limit: 20 });
    expect(deleted?.revisions[0]).toMatchObject({
      state: 'deleted',
      fee: command.fee,
      fee_asset: { id: EUR, code: 'EUR' },
      legs: [],
    });
    await correct({ action: 'restore', restoreRevisionId: saved.result.journalEntryRevisionId });
    const history = await transactions.corrections.history(OWNER, SPACE, entry, { limit: 20 });
    expect(history?.revisions[0]?.legs).toHaveLength(2);
    expect(history?.revisions[0]?.legs.find((l) => l.account_id === EUR_SOURCE)?.quantity).toBe(
      '-4',
    );
    const journal = await transactions.journal(OWNER, SPACE, { limit: 10, account_id: EUR_SOURCE });
    expect(journal?.operations[0]?.legs).toHaveLength(2);
    expect(
      journal?.operations[0]?.legs.find((leg) => leg.account_id === EUR_SOURCE)?.quantity,
    ).toBe('-4');
    expect(journal?.summary.find((row) => row.asset.id === EUR)?.expense).toBe('2');
    const lines = await withTenantContext(runtime.db, context, (trx) =>
      trx
        .selectFrom('postings')
        .select(['revision_id', 'reconciliation_line_id'])
        .where('financial_space_id', '=', SPACE)
        .where('account_id', '=', EUR_SOURCE)
        .execute(),
    );
    for (const rev of new Set(lines.map((l) => l.revision_id)))
      expect(
        new Set(lines.filter((l) => l.revision_id === rev).map((l) => l.reconciliation_line_id))
          .size,
      ).toBe(2);
    const removedFee = await correct({
      action: 'edit',
      transfer: {
        ...withoutFee,
        destinationAmount: sameAsset ? withoutFee.sourceAmount : withoutFee.destinationAmount,
        fee: null,
      },
    });
    expect(removedFee.fee).toBeNull();
    expect(removedFee.balance_changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ account_id: EUR_SOURCE, change: included ? '0' : '2' }),
      ]),
    );
    await correct({ action: 'restore', restoreRevisionId: saved.result.journalEntryRevisionId });
    expect((await transfers.list(OWNER, SPACE, { limit: 10 }))?.transfers[0]).toMatchObject({
      fee: command.fee,
      sourceQuantity: '4',
    });
  },
);

it.each([false, true])(
  'attributes a same-asset=%s fee once to its expense category/source account and groups ordinary expenses before reference rounding',
  async (sameAsset) => {
    const { transfers, transactions, command: original, category } = await feeFixture(sameAsset);
    const context = { actorId: OWNER, financialSpaceId: SPACE };
    const command = { ...original, fee: { ...original.fee, quantity: '0.01' } };
    const ready = await transfers.preview({ ...context, command });
    if (!ready.ok) throw new Error('fee preview failed');
    await transfers.commit({
      ...context,
      command,
      receipt: ready.result.receipt,
      idempotencyKey: randomUUID(),
    });
    const expense = {
      direction: 'expense' as const,
      accountId: EUR_SOURCE,
      categoryId: category.id,
      amount: { assetId: EUR, quantity: '0.01' },
      effectiveDate: command.effectiveDate,
    };
    const e = await transactions.preview({ ...context, command: expense });
    if (!e.ok) throw new Error('expense preview failed');
    await transactions.commit({
      ...context,
      command: expense,
      receipt: e.result.receipt,
      idempotencyKey: randomUUID(),
    });
    const plain = await transactions.journal(OWNER, SPACE, { kind: 'expense', limit: 50 });
    const inclusive = await transactions.journal(OWNER, SPACE, {
      kind: 'expense',
      include_transfer_fees: true,
      category_id: category.id,
      include_subcategories: true,
      limit: 50,
    });
    expect(plain?.operations).toHaveLength(1);
    expect(inclusive?.operations).toHaveLength(2);
    expect(inclusive?.operations.filter((row) => row.kind === 'transfer')).toHaveLength(1);
    expect(inclusive?.summary.find((row) => row.asset.id === EUR)?.expense).toBe('0.02');
    expect(
      (await transactions.journal(OWNER, SPACE, { uncategorized: true, limit: 50 }))?.operations,
    ).toHaveLength(0);
    await withTenantContext(runtime.db, context, async (trx) => {
      const query = {
        asset_id: EUR,
        from: '2020-01-01',
        to: '2020-01-31',
        group: 'categories' as const,
      };
      for (const filter of [{}, { account_id: EUR_SOURCE }, { category_id: category.id }]) {
        const report = await readJournalReport(trx, SPACE, { ...query, ...filter });
        expect(report?.totals.expense).toBe('2');
        expect(report?.categories).toHaveLength(1);
      }
      expect(
        (
          await readJournalReport(trx, SPACE, {
            ...query,
            account_id: sameAsset ? EUR_DESTINATION : BTC_DESTINATION,
          })
        )?.totals.expense,
      ).toBe('0');
      const budget = await readBudgetActuals(trx, SPACE, [category.id], '2020-01-01', '2020-02-01');
      expect(budget).toEqual([
        { asset_id: EUR, atoms: '1', effective_date: command.effectiveDate },
        { asset_id: EUR, atoms: '1', effective_date: command.effectiveDate },
      ]);
      const flows = await readAnalysisFlows(trx, SPACE, { from: '2020-01-01', to: '2020-01-31' });
      expect(flows.rows).toHaveLength(1);
      expect(flows.rows[0]).toMatchObject({ entry_kind: 'expense', atoms: '-2' });
      expect(convertAtoms(-BigInt(flows.rows[0]!.atoms), 2, 2, '0.5', false)).toBe(1n);
    });
  },
);

it.each([false, true])(
  'rolls back same-asset=%s fee postings, result, category backing and audit when outbox fails',
  async (sameAsset) => {
    const { command } = await feeFixture(sameAsset);
    const context = { actorId: OWNER, financialSpaceId: SPACE };
    const read = () =>
      withTenantContext(runtime.db, context, async (trx) => ({
        entries: await trx.selectFrom('journal_entries').selectAll().execute(),
        revisions: await trx.selectFrom('journal_entry_revisions').selectAll().execute(),
        postings: await trx.selectFrom('postings').selectAll().execute(),
        backing: await trx.selectFrom('category_backing_accounts').selectAll().execute(),
        results: await trx.selectFrom('mutation_results').selectAll().execute(),
        audit: await withSuperuser(
          database.superuserUrl,
          async (client) =>
            (await client.query<Record<string, unknown>>('SELECT * FROM audit_events ORDER BY id'))
              .rows,
        ),
      }));
    const before = await read();
    const transfers = service({
      append() {
        return Promise.reject(new Error('synthetic outbox refusal'));
      },
    });
    const preview = await transfers.preview({ ...context, command });
    if (!preview.ok) throw new Error('fee preview failed');
    await expect(
      transfers.commit({
        ...context,
        command,
        receipt: preview.result.receipt,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow('synthetic outbox refusal');
    expect(await read()).toEqual(before);
  },
);

it.each([false, true])(
  'replays a saved same-asset=%s fee after category archival but rejects a new fee and mismatched direct-SQL metadata',
  async (sameAsset) => {
    const { command, transfers } = await feeFixture(sameAsset);
    const context = { actorId: OWNER, financialSpaceId: SPACE };
    const ready = await transfers.preview({ ...context, command });
    if (!ready.ok) throw new Error('fee preview failed');
    const request = {
      ...context,
      command,
      receipt: ready.result.receipt,
      idempotencyKey: randomUUID(),
    };
    const result = await transfers.commit(request);
    if (!result.ok) throw new Error('fee save failed');
    await withSuperuser(database.superuserUrl, (client) =>
      client.query('UPDATE public.categories SET archived_at=now(),version=version+1 WHERE id=$1', [
        command.fee.category_id,
      ]),
    );
    expect(await transfers.commit(request)).toEqual(result);
    expect((await transfers.preview({ ...context, command })).ok).toBe(false);
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('BEGIN');
      try {
        const entry = randomUUID(),
          revision = randomUUID();
        await client.query(
          `INSERT INTO public.journal_entries(id,financial_space_id,origin,entry_kind,current_revision_id)
        SELECT $1,financial_space_id,origin,entry_kind,$2 FROM public.journal_entries WHERE id=$3`,
          [entry, revision, result.result.journalEntryId],
        );
        await client.query(
          `INSERT INTO public.journal_entry_revisions(id,financial_space_id,journal_entry_id,revision_number,operation,state,effective_date,timezone,actor_id,correlation_id,committed_at,ledger_version,execution_source_asset_id,execution_source_quantity,execution_destination_asset_id,execution_destination_quantity,execution_rate_numerator,execution_rate_denominator,fee_quantity,fee_asset_id,fee_category_id,fee_included_in_source,entry_kind,transfer_source_account_id,transfer_destination_account_id)
        SELECT $1,financial_space_id,$2,1,'create','posted',effective_date,timezone,actor_id,correlation_id,committed_at,ledger_version+1,execution_source_asset_id,execution_source_quantity,execution_destination_asset_id,execution_destination_quantity,execution_rate_numerator,execution_rate_denominator,fee_quantity+1,fee_asset_id,fee_category_id,fee_included_in_source,entry_kind,transfer_source_account_id,transfer_destination_account_id FROM public.journal_entry_revisions WHERE id=$3`,
          [revision, entry, result.result.journalEntryRevisionId],
        );
        await client.query(
          `INSERT INTO public.postings(financial_space_id,journal_entry_id,revision_id,posting_index,account_id,asset_id,quantity,reconciliation_line_id)
        SELECT financial_space_id,$1,$2,posting_index,account_id,asset_id,quantity,CASE WHEN reconciliation_line_id IS NULL THEN NULL ELSE gen_random_uuid() END FROM public.postings WHERE revision_id=$3`,
          [entry, revision, result.result.journalEntryRevisionId],
        );
        await expect(client.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
      } finally {
        await client.query('ROLLBACK');
      }
    });
  },
);

it('transfer continuation rejects edits and deletions of its cursor revision', async () => {
  const { transfers, transactions, command } = await feeFixture();
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  for (let index = 0; index < 2; index++) {
    const ready = await transfers.preview({ ...context, command });
    if (!ready.ok) throw new Error('cursor transfer preview');
    expect(
      (
        await transfers.commit({
          ...context,
          command,
          receipt: ready.result.receipt,
          idempotencyKey: `cursor-seed-${index}`,
        })
      ).ok,
    ).toBe(true);
  }
  for (const action of ['edit', 'delete'] as const) {
    const page = await transfers.list(OWNER, SPACE, { limit: 1 });
    const row = page!.transfers[0]!;
    const change = {
      ...context,
      command: {
        action,
        entryId: row.id,
        expectedRevisionId: row.revisionId,
        ...(action === 'edit'
          ? { transfer: { ...command, comment: 'Synthetic cursor edit' } }
          : {}),
      },
    };
    const ready = await transactions.corrections.preview(change);
    if (!ready.ok) throw new Error('cursor transfer correction preview');
    expect(
      (
        await transactions.corrections.commit({
          ...change,
          receipt: ready.result.receipt,
          idempotencyKey: `cursor-${action}`,
        })
      ).ok,
    ).toBe(true);
    await expect(
      transfers.list(OWNER, SPACE, { limit: 1, cursor: page!.nextCursor! }),
    ).rejects.toThrow('precondition_failed');
  }
});

it('journal batches details once per page while preserving mixed asset item scales', async () => {
  const { readJournal } = await import('../../src/ledger/workspace.js');
  const { readAccountBalances } = await import('../../src/ledger/account-balances.js');
  const { transactions, category } = await feeFixture();
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  for (const [accountId, assetId, quantity] of [
    [EUR_SOURCE, EUR, '1.23'],
    [BTC_DESTINATION, BTC, '0.00000001'],
  ] as const) {
    const command = {
      direction: 'expense' as const,
      accountId,
      categoryId: category.id,
      amount: { assetId, quantity },
      effectiveDate: today(),
      items: [{ name: 'Synthetic exact item', amount: quantity }],
    };
    const ready = await transactions.preview({ ...context, command });
    if (!ready.ok) throw new Error('mixed item preview');
    expect(
      (
        await transactions.commit({
          ...context,
          command,
          receipt: ready.result.receipt,
          idempotencyKey: accountId,
        })
      ).ok,
    ).toBe(true);
  }
  const counts = { fields: 0, items: 0 };
  const observed = runtime.db.withPlugin({
    transformQuery({ node }) {
      const sql = JSON.stringify(node);
      if (sql.includes('journal_revision_fields')) counts.fields++;
      if (sql.includes('journal_revision_items')) counts.items++;
      return node;
    },
    transformResult({ result }) {
      return Promise.resolve(result);
    },
  });
  const journal = await withTenantContext(observed, context, (trx) =>
    readJournal(trx, SPACE, { limit: 50 }, createAssetsService(), { summary: false }),
  );
  expect(journal.operations).toHaveLength(2);
  expect(journal.operations.flatMap((row) => row.items.map((item) => item.amount)).sort()).toEqual([
    '0.00000001',
    '1.23',
  ]);
  expect(counts).toEqual({ fields: 1, items: 1 });
  const balances = await withTenantContext(runtime.db, context, (trx) =>
    readAccountBalances(trx, SPACE, [EUR_SOURCE, BTC_DESTINATION]),
  );
  expect(balances?.find((row) => row.accountId === EUR_SOURCE)).toMatchObject({
    quantity: '-1.23',
    ledgerVersion: '2',
  });
  expect(balances?.find((row) => row.accountId === BTC_DESTINATION)).toMatchObject({
    quantity: '-0.00000001',
    ledgerVersion: '2',
  });
});
