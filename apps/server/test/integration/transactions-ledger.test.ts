import type { JournalCorrectionCommand } from '../../src/ledger/corrections.js';
import {
  activateOperationQuota,
  configureSpacePlanPolicy,
  ensureSpacePlan,
} from '../../src/access/space-plan.js';
import { acquireLedgerWriteLock } from '../../src/ledger/journal.js';
import { readOperationUsage } from '../../src/ledger/operation-quota.js';
import { readLedgerUsage } from '../../src/ledger/usage.js';
import { createTransfersService, type TransfersService } from '../../src/ledger/transfers.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { withTenantContext } from '../../src/tenancy.js';

import { sql, type Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';

import { createSpacesService } from '../../src/access/spaces.js';
import { createAssetsService } from '../../src/assets/service.js';
import { createAuditWriter, type AuditWriter } from '../../src/audit/service.js';
import { createMutationResults } from '../../src/commands/results.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
  type DatabaseSchema,
} from '../../src/database.js';
import { createOutboxWriter, type OutboxWriter } from '../../src/events/outbox.js';
import { createCategoriesService, type CategoriesService } from '../../src/ledger/categories.js';
import { createAccountOpeningsService } from '../../src/ledger/openings.js';
import {
  createTransactionsService,
  type TransactionPreviewOutcome,
  type TransactionsService,
} from '../../src/ledger/transactions.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

const discardDatabaseErrors = { error() {} };
const OWNER = '10000000-0000-4000-8000-000000000001';
const SPACE = '20000000-0000-4000-8000-000000000002';
const ASSET = '30000000-0000-4000-8000-000000000003';
const OTHER_ASSET = '40000000-0000-4000-8000-000000000004';
const ASSET_ACCOUNT = '50000000-0000-4000-8000-000000000005';
const LIABILITY_ACCOUNT = '60000000-0000-4000-8000-000000000006';
const OTHER_ASSET_ACCOUNT = '70000000-0000-4000-8000-000000000007';
const FOREIGN_SPACE = '80000000-0000-4000-8000-000000000008';
const FOREIGN_ASSET = '90000000-0000-4000-8000-000000000009';
const FOREIGN_ACCOUNT = 'a0000000-0000-4000-8000-00000000000a';
const FOREIGN_CATEGORY = 'b0000000-0000-4000-8000-00000000000b';

let database: TestDatabase;
let runtime: Database;
let masterKey: Buffer;

it('invalidates journal summary continuation when a zero-balance account is added or archived', async () => {
  const { transactions } = services();
  const { createAccountsService } = await import('../../src/ledger/accounts.js');
  const { setAccountArchived } = await import('../../src/ledger/account-archive.js');
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const accounts = createAccountsService({
    db: runtime.db,
    assets,
    spaces,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
  });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const before = (await transactions.journal(OWNER, SPACE, { limit: 1 }))!;
  const added = await accounts.create({
    ...context,
    idempotencyKey: randomUUID(),
    name: 'Synthetic new unit',
    accountType: 'generic',
    accountingRole: 'asset',
    assetPolicy: {
      kind: 'single_asset',
      asset: {
        code: 'SYN',
        kind: 'fiat',
        decimalPlaces: 2,
        displayPrecision: 2,
        network: null,
        contractAddress: null,
      },
    },
  });
  if (!added.ok) throw new Error('synthetic account addition');
  const read = (snapshot: typeof before) =>
    transactions.journal(OWNER, SPACE, {
      limit: 1,
      summary_cursor: ASSET,
      ledger_version: snapshot.ledger_version,
      selection_version: snapshot.selection_version,
    });
  await expect(read(before)).rejects.toMatchObject({ code: 'precondition_failed' });
  const fresh = (await transactions.journal(OWNER, SPACE, { limit: 1 }))!;
  await withTenantContext(runtime.db, context, (trx) =>
    setAccountArchived(
      trx,
      spaces,
      {
        ...context,
        id: added.result.accountId,
        expectedVersion: 1,
        idempotencyKey: randomUUID(),
        archived: true,
      },
      { mechanism: 'owner_session' },
    ),
  );
  await expect(read(fresh)).rejects.toMatchObject({ code: 'precondition_failed' });
});

it.each(['asc', 'desc'] as const)(
  'rejects journal continuation after a date crosses the %s boundary',
  async (order) => {
    const { categories, transactions } = services();
    const categoryId = await createCategory(categories, 'expense', 'Synthetic pagination');
    const context = { actorId: OWNER, financialSpaceId: SPACE };
    for (const effectiveDate of ['2020-01-01', '2020-01-02', '2020-01-03']) {
      const request = {
        ...context,
        command: {
          direction: 'expense' as const,
          accountId: ASSET_ACCOUNT,
          categoryId,
          amount: { assetId: ASSET, quantity: '1' },
          effectiveDate,
        },
      };
      const ready = await transactions.preview(request);
      if (!ready.ok) throw new Error('synthetic pagination preview');
      expect(
        (
          await transactions.commit({
            ...request,
            receipt: ready.result.receipt,
            idempotencyKey: randomUUID(),
          })
        ).ok,
      ).toBe(true);
    }
    const selection = { limit: 1, order, account_id: ASSET_ACCOUNT };
    const first = (await transactions.journal(OWNER, SPACE, selection))!;
    const continuation = {
      ...selection,
      cursor: first.next_cursor!,
      ledger_version: first.ledger_version,
      selection_version: first.selection_version,
    };
    const second = (await transactions.journal(OWNER, SPACE, continuation))!;
    expect(second.operations[0]!.id).not.toBe(first.operations[0]!.id);
    await expect(
      transactions.journal(OWNER, SPACE, {
        ...continuation,
        order: order === 'asc' ? 'desc' : 'asc',
      }),
    ).rejects.toMatchObject({ code: 'precondition_failed' });
    // First move an unread row before the boundary (omission), then a read row after it (duplication).
    for (const [unread, date] of [
      [true, order === 'asc' ? '2019-12-31' : '2020-01-04'],
      [false, order === 'asc' ? '2020-01-05' : '2019-12-30'],
    ] as const) {
      const before = (await transactions.journal(OWNER, SPACE, selection))!;
      const row = unread
        ? (await transactions.journal(OWNER, SPACE, { ...selection, limit: 50 }))!.operations.at(
            -1,
          )!
        : before.operations[0]!;
      const request = {
        ...context,
        command: {
          action: 'edit' as const,
          entryId: row.id,
          expectedRevisionId: row.revision_id,
          transaction: {
            direction: 'expense' as const,
            accountId: ASSET_ACCOUNT,
            categoryId,
            amount: { assetId: ASSET, quantity: '1' },
            effectiveDate: date,
          },
        },
      };
      const ready = await transactions.corrections.preview(request);
      if (!ready.ok) throw new Error('synthetic pagination correction');
      expect(
        (
          await transactions.corrections.commit({
            ...request,
            receipt: ready.result.receipt,
            idempotencyKey: randomUUID(),
          })
        ).ok,
      ).toBe(true);
      const versions = {
        ledger_version: before.ledger_version,
        selection_version: before.selection_version,
      };
      await expect(
        transactions.journal(OWNER, SPACE, {
          ...selection,
          ...versions,
          cursor: before.next_cursor!,
        }),
      ).rejects.toMatchObject({ code: 'precondition_failed' });
      await expect(
        transactions.journal(OWNER, SPACE, { ...selection, ...versions, summary_cursor: ASSET }),
      ).rejects.toMatchObject({ code: 'precondition_failed' });
      const restarted = (await transactions.journal(OWNER, SPACE, { ...selection, limit: 50 }))!;
      expect(new Set(restarted.operations.map((item) => item.id)).size).toBe(3);
      expect(restarted.summary.find((item) => item.asset.id === ASSET)?.closing).toBe('-3');
    }
  },
);

it('renames and groups a used account without rewriting immutable history or balances', async () => {
  const { setAccountOrganization } = await import('../../src/ledger/account-organization.js');
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic organization category');
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const request = {
    ...context,
    command: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '12.34' },
      effectiveDate: '2020-01-01',
    },
  };
  const ready = await transactions.preview(request);
  if (!ready.ok) throw new Error('synthetic organization preview failed');
  const committed = await transactions.commit({
    ...request,
    receipt: ready.result.receipt,
    idempotencyKey: 'organization-history',
  });
  if (!committed.ok) throw new Error('synthetic organization commit failed');
  const before = await transactions.journal(OWNER, SPACE, { limit: 10 });
  const snapshot = () =>
    withSuperuser(database.superuserUrl, async (client) => {
      const result = await client.query<{ revisions: unknown; postings: unknown }>(
        'SELECT (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.journal_entry_revisions r WHERE financial_space_id=$1) AS revisions, (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.postings p WHERE financial_space_id=$1) AS postings',
        [SPACE],
      );
      return result.rows;
    });
  const history = await snapshot();
  await withTenantContext(runtime.db, context, (trx) =>
    setAccountOrganization(
      trx,
      createSpacesService({ db: runtime.db, assets: createAssetsService() }),
      {
        ...context,
        id: ASSET_ACCOUNT,
        idempotencyKey: 'organization-used',
        expectedVersion: 1,
        name: 'Synthetic renamed account',
        groupName: 'Everyday',
        accountGroup: 'investments',
        favorite: true,
      },
      { mechanism: 'owner_session' },
    ),
  );
  const after = await transactions.journal(OWNER, SPACE, { limit: 10 });
  expect(after!.summary).toEqual(before!.summary);
  expect(after!.operations.map((row) => row.id)).toEqual(before!.operations.map((row) => row.id));
  expect(after!.operations[0]!.legs[0]).toMatchObject({
    account_name: 'Synthetic renamed account',
    quantity: '-12.34',
  });
  expect(await snapshot()).toEqual(history);
  const { readAccountGroupPositions } = await import('../../src/ledger/account-groups.js');
  const groups = await withTenantContext(runtime.db, context, (trx) =>
    readAccountGroupPositions(trx, SPACE),
  );
  expect(
    groups.find((row) => row.account_group === 'investments' && row.asset_id === ASSET),
  ).toMatchObject({ atoms: '-1234', account_count: '1' });
  expect(
    groups.find((row) => row.account_group === 'liabilities' && row.asset_id === ASSET),
  ).toMatchObject({ atoms: '0', account_count: '1' });
  expect(groups.some((row) => row.asset_id === FOREIGN_ASSET)).toBe(false);

  expect(
    await transactions.commit({
      ...request,
      receipt: ready.result.receipt,
      idempotencyKey: 'organization-history',
    }),
  ).toEqual(committed);
});

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function safePreviewOutcome(outcome: TransactionPreviewOutcome) {
  return outcome.ok
    ? {
        ok: true,
        result: {
          command: outcome.result.command,
          consequences: outcome.result.consequences,
          projectedBalance: outcome.result.projectedBalance,
        },
      }
    : { ok: false, failure: outcome.failure };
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
       VALUES ($1, $3, 'EUR', 'fiat', 2, 2), ($2, $3, 'USD', 'fiat', 2, 2)`,
      [ASSET, OTHER_ASSET, SPACE],
    );
    await client.query(
      `INSERT INTO public.financial_spaces
         (id, name, base_asset_id, timezone, default_locale)
       VALUES ($1, 'Synthetic space', $2, 'UTC', 'en')`,
      [SPACE, ASSET],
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
         ($1, $4, 'Synthetic asset', 'bank', 'asset', 'single_asset', $5),
         ($2, $4, 'Synthetic liability', 'generic', 'liability', 'single_asset', $5),
         ($3, $4, 'Synthetic other asset', 'bank', 'asset', 'single_asset', $6)`,
      [ASSET_ACCOUNT, LIABILITY_ACCOUNT, OTHER_ASSET_ACCOUNT, SPACE, ASSET, OTHER_ASSET],
    );
    await client.query('COMMIT');
  });
}

/** One EUR costs two USD, so the exact USD-to-EUR quote is 0.5. */
async function seedCurrentMarketQuote(): Promise<void> {
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      "INSERT INTO market_instruments(id,kind,code) VALUES('fiat:EUR','fiat','EUR') ON CONFLICT(id) DO NOTHING",
    );
    await client.query(
      `INSERT INTO market_observations(instrument_id,series,day,rate_atoms,rate_scale,inverse,observed_at,fetched_at,source)
       VALUES('fiat:EUR','current',current_date,2,0,false,statement_timestamp(),statement_timestamp(),'Frankfurter')`,
    );
  });
}

function services(options: { readonly outbox?: OutboxWriter; readonly audit?: AuditWriter } = {}): {
  readonly categories: CategoriesService;
  readonly transactions: TransactionsService;
  readonly transfers: TransfersService;
  readonly db: Kysely<DatabaseSchema>;
} {
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const mutations = createMutationResults();
  const audit = options.audit ?? createAuditWriter();
  const categories = createCategoriesService({
    db: runtime.db,
    spaces,
    mutations,
    audit,
  });
  return {
    db: runtime.db,
    categories,
    transfers: createTransfersService({
      db: runtime.db,
      spaces,
      assets,
      mutations,
      audit,
      outbox: options.outbox ?? createOutboxWriter(),
      masterKey,
    }),
    transactions: createTransactionsService({
      db: runtime.db,
      spaces,
      assets,
      categories,
      mutations,
      audit,
      outbox: options.outbox ?? createOutboxWriter(),
      masterKey,
    }),
  };
}

async function createCategory(
  categories: CategoriesService,
  direction: 'expense' | 'income',
  name: string,
  idempotencyKey = `category-${direction}`,
): Promise<string> {
  const outcome = await categories.create({
    actorId: OWNER,
    financialSpaceId: SPACE,
    idempotencyKey,
    direction,
    name,
  });
  if (!outcome.ok) throw new Error('synthetic category creation failed');
  return outcome.result.id;
}

async function producerCounts(): Promise<Record<string, string>> {
  return withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<Record<string, string>>(
      `SELECT
         (SELECT count(*)::text FROM public.journal_entries) entries,
         (SELECT count(*)::text FROM public.journal_entry_revisions) revisions,
         (SELECT count(*)::text FROM public.postings) postings,
         (SELECT count(*)::text FROM public.category_backing_accounts) backings,
         (SELECT count(*)::text FROM public.mutation_results) results,
         (SELECT count(*)::text FROM public.audit_events) audits,
         (SELECT count(*)::text FROM public.outbox_events) events`,
    );
    return result.rows[0] ?? {};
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
  vi.unstubAllGlobals();
  masterKey?.fill(0);
  await runtime?.close();
  await database?.drop();
});

describe('categorized transactions', () => {
  it('creates retry-safe flat categories and previews exact golden legs without mutation', async () => {
    const refusingAudit: AuditWriter = {
      append() {
        return Promise.reject(new Error('synthetic category audit refusal'));
      },
    };
    await expect(
      services({ audit: refusingAudit }).categories.create({
        actorId: OWNER,
        financialSpaceId: SPACE,
        idempotencyKey: 'category-rollback',
        direction: 'expense',
        name: 'Synthetic rolled back category',
      }),
    ).rejects.toThrow('synthetic category audit refusal');
    const rolledBack = await withSuperuser(database.superuserUrl, async (client) => {
      const result = await client.query<{ categories: string; results: string; audits: string }>(
        `SELECT
          (SELECT count(*)::text FROM public.categories) categories,
          (SELECT count(*)::text FROM public.mutation_results) results,
          (SELECT count(*)::text FROM public.audit_events) audits`,
      );
      return result.rows[0];
    });
    expect(rolledBack).toEqual({ categories: '0', results: '0', audits: '0' });

    const { categories, transactions } = services();
    const expenseId = await createCategory(categories, 'expense', 'Synthetic expense');
    const incomeId = await createCategory(categories, 'income', 'Synthetic income');
    const replay = await categories.create({
      actorId: OWNER,
      financialSpaceId: SPACE,
      idempotencyKey: 'category-expense',
      direction: 'expense',
      name: 'Synthetic expense',
    });
    expect(replay).toMatchObject({ ok: true, result: { id: expenseId } });
    expect(
      await categories.create({
        actorId: OWNER,
        financialSpaceId: SPACE,
        idempotencyKey: 'category-expense',
        direction: 'expense',
        name: 'Changed synthetic expense',
      }),
    ).toEqual({ ok: false, failure: { kind: 'idempotency_conflict' } });

    const page = await categories.list(OWNER, SPACE, { limit: 10 });
    expect(page?.categories).toEqual(
      expect.arrayContaining([
        {
          id: expenseId,
          name: 'Synthetic expense',
          parent_id: null,
          path: 'Synthetic expense',
          depth: 1,
          has_children: false,
          direction: 'expense',
          version: 1,
          archived: false,
          icon: null,
          color: null,
          sort_order: 0,
        },
        {
          id: incomeId,
          name: 'Synthetic income',
          parent_id: null,
          path: 'Synthetic income',
          depth: 1,
          has_children: false,
          direction: 'income',
          version: 1,
          archived: false,
          icon: null,
          color: null,
          sort_order: 0,
        },
      ]),
    );

    const before = await withSuperuser(database.superuserUrl, async (client) => {
      const rows = await client.query<{ entries: string; postings: string; backing: string }>(
        `SELECT
           (SELECT count(*)::text FROM public.journal_entries) entries,
           (SELECT count(*)::text FROM public.postings) postings,
           (SELECT count(*)::text FROM public.category_backing_accounts) backing`,
      );
      return rows.rows[0];
    });
    for (const [direction, accountId, categoryId, user, category] of [
      ['expense', ASSET_ACCOUNT, expenseId, '-12.34', '12.34'],
      ['expense', LIABILITY_ACCOUNT, expenseId, '-12.34', '12.34'],
      ['income', ASSET_ACCOUNT, incomeId, '12.34', '-12.34'],
      ['income', LIABILITY_ACCOUNT, incomeId, '12.34', '-12.34'],
    ] as const) {
      const preview = await transactions.preview({
        actorId: OWNER,
        financialSpaceId: SPACE,
        command: {
          direction,
          accountId,
          categoryId,
          amount: { assetId: ASSET, quantity: '12.34' },
          effectiveDate: today(),
        },
      });
      expect(safePreviewOutcome(preview)).toMatchObject({
        ok: true,
        result: {
          command: { direction, accountId, categoryId },
          consequences: [
            { leg: 'account', accountId, quantity: user },
            { leg: 'category', categoryId, quantity: category },
          ],
          projectedBalance: { quantity: user },
        },
      });
    }
    const after = await withSuperuser(database.superuserUrl, async (client) => {
      const rows = await client.query<{ entries: string; postings: string; backing: string }>(
        `SELECT
           (SELECT count(*)::text FROM public.journal_entries) entries,
           (SELECT count(*)::text FROM public.postings) postings,
           (SELECT count(*)::text FROM public.category_backing_accounts) backing`,
      );
      return rows.rows[0];
    });
    expect(after).toEqual(before);
  });

  it('rejects invalid positive quantities and persisted foreign resources without producer effects', async () => {
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO public.assets
           (id, financial_space_id, code, kind, decimal_places, display_precision)
         VALUES ($1, $2, 'GBP', 'fiat', 2, 2)`,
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
      await client.query(
        `INSERT INTO public.categories (id, financial_space_id, name, direction)
         VALUES ($1, $2, 'Foreign synthetic category', 'expense')`,
        [FOREIGN_CATEGORY, FOREIGN_SPACE],
      );
      await client.query('COMMIT');
    });
    const { categories, transactions } = services();
    const categoryId = await createCategory(categories, 'expense', 'Synthetic expense');
    const command = {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '1' },
      effectiveDate: today(),
    };
    const valid = await transactions.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command,
    });
    if (!valid.ok) throw new Error('synthetic transaction preview failed');
    const before = await producerCounts();

    for (const quantity of ['0', '-1', '1.001', '01']) {
      const changed = { ...command, amount: { ...command.amount, quantity } };
      expect(
        safePreviewOutcome(
          await transactions.preview({
            actorId: OWNER,
            financialSpaceId: SPACE,
            command: changed,
          }),
        ),
      ).toEqual({
        ok: false,
        failure: { kind: 'validation_failed', fields: ['amount.quantity'] },
      });
      expect(
        await transactions.commit({
          actorId: OWNER,
          financialSpaceId: SPACE,
          idempotencyKey: `invalid-quantity-${quantity}`,
          command: changed,
          receipt: valid.result.receipt,
        }),
      ).toEqual({
        ok: false,
        failure: { kind: 'validation_failed', fields: ['amount.quantity'] },
      });
    }
    for (const changed of [
      { ...command, accountId: FOREIGN_ACCOUNT },
      { ...command, categoryId: FOREIGN_CATEGORY },
    ]) {
      expect(
        safePreviewOutcome(
          await transactions.preview({
            actorId: OWNER,
            financialSpaceId: SPACE,
            command: changed,
          }),
        ),
      ).toEqual({ ok: false, failure: { kind: 'not_found' } });
      expect(
        await transactions.commit({
          actorId: OWNER,
          financialSpaceId: SPACE,
          idempotencyKey: `foreign-${changed.accountId}-${changed.categoryId}`,
          command: changed,
          receipt: valid.result.receipt,
        }),
      ).toEqual({ ok: false, failure: { kind: 'not_found' } });
    }
    expect(await producerCounts()).toEqual(before);
  });

  it('pages one account by immutable boundaries and rejects changed snapshots', async () => {
    const { categories, transactions } = services();
    const categoryId = await createCategory(categories, 'expense', 'Synthetic expense');
    const commit = async (accountId: string, quantity: string, key: string): Promise<string> => {
      const command = {
        direction: 'expense' as const,
        accountId,
        categoryId,
        amount: { assetId: ASSET, quantity },
        effectiveDate: today(),
      };
      const preview = await transactions.preview({
        actorId: OWNER,
        financialSpaceId: SPACE,
        command,
      });
      if (!preview.ok) throw new Error('synthetic transaction preview failed');
      const outcome = await transactions.commit({
        actorId: OWNER,
        financialSpaceId: SPACE,
        idempotencyKey: key,
        command,
        receipt: preview.result.receipt,
      });
      if (!outcome.ok) throw new Error('synthetic transaction commit failed');
      return outcome.result.journalEntryId;
    };

    const oldest = await commit(ASSET_ACCOUNT, '1', 'account-page-oldest');
    const otherAccount = await commit(LIABILITY_ACCOUNT, '2', 'other-account-middle');
    const cursorEntry = await commit(ASSET_ACCOUNT, '3', 'account-page-cursor');
    const first = await transactions.list(OWNER, SPACE, { accountId: ASSET_ACCOUNT, limit: 1 });
    expect(first).toMatchObject({
      transactions: [{ id: cursorEntry, accountId: ASSET_ACCOUNT, ledgerVersion: '3' }],
      nextCursor: '3:3',
    });

    const second = await transactions.list(OWNER, SPACE, {
      accountId: ASSET_ACCOUNT,
      cursor: first?.nextCursor ?? undefined,
      limit: 1,
    });
    expect(second).toMatchObject({
      transactions: [{ id: oldest, accountId: ASSET_ACCOUNT, ledgerVersion: '1' }],
      nextCursor: null,
    });
    await expect(
      transactions.list(OWNER, SPACE, { accountId: ASSET_ACCOUNT, cursor: otherAccount, limit: 1 }),
    ).rejects.toThrow('validation_failed');
    const newest = await commit(ASSET_ACCOUNT, '4', 'account-page-newest');
    await expect(
      transactions.list(OWNER, SPACE, {
        accountId: ASSET_ACCOUNT,
        cursor: first!.nextCursor!,
        limit: 1,
      }),
    ).rejects.toThrow('precondition_failed');
    expect(
      await transactions.list(OWNER, SPACE, { accountId: ASSET_ACCOUNT, limit: 1 }),
    ).toMatchObject({ transactions: [{ id: newest, ledgerVersion: '4' }] });
    for (const action of ['edit', 'delete'] as const) {
      const page = await transactions.list(OWNER, SPACE, { accountId: ASSET_ACCOUNT, limit: 1 });
      const row = page!.transactions[0]!;
      const change = {
        actorId: OWNER,
        financialSpaceId: SPACE,
        command: {
          entryId: row.id,
          expectedRevisionId: row.revisionId,
          action,
          ...(action === 'edit'
            ? {
                transaction: {
                  direction: 'expense' as const,
                  accountId: ASSET_ACCOUNT,
                  categoryId,
                  amount: { assetId: ASSET, quantity: '5' },
                  effectiveDate: today(),
                },
              }
            : {}),
        },
      };
      const ready = await transactions.corrections.preview(change);
      if (!ready.ok) throw new Error('cursor correction preview');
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
        transactions.list(OWNER, SPACE, {
          accountId: ASSET_ACCOUNT,
          cursor: page!.nextCursor!,
          limit: 1,
        }),
      ).rejects.toThrow('precondition_failed');
    }
  });

  it('makes a second distinct preview stale after the first advances the ledger', async () => {
    const { categories, transactions } = services();
    const categoryId = await createCategory(categories, 'income', 'Synthetic income');
    const command = (quantity: string) => ({
      direction: 'income' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity },
      effectiveDate: today(),
    });
    const first = await transactions.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: command('1'),
    });
    const stale = await transactions.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: command('2'),
    });
    if (!first.ok || !stale.ok) throw new Error('synthetic transaction preview failed');
    expect(
      await transactions.commit({
        actorId: OWNER,
        financialSpaceId: SPACE,
        idempotencyKey: 'ledger-winner',
        command: first.result.command,
        receipt: first.result.receipt,
      }),
    ).toMatchObject({ ok: true, result: { ledgerVersion: '1' } });
    expect(
      await transactions.commit({
        actorId: OWNER,
        financialSpaceId: SPACE,
        idempotencyKey: 'ledger-stale',
        command: stale.result.command,
        receipt: stale.result.receipt,
      }),
    ).toEqual({ ok: false, failure: { kind: 'preview_receipt_stale' } });
  });

  it('commits immutable current rows, reuses one category across assets, and updates balances', async () => {
    const { categories, transactions } = services();
    const expenseId = await createCategory(categories, 'expense', 'Synthetic expense');
    const inputs = [
      { accountId: ASSET_ACCOUNT, assetId: ASSET, quantity: '12.34' },
      { accountId: OTHER_ASSET_ACCOUNT, assetId: OTHER_ASSET, quantity: '5.67' },
    ];
    const committed = [];
    for (const [index, input] of inputs.entries()) {
      const command = {
        direction: 'expense' as const,
        accountId: input.accountId,
        categoryId: expenseId,
        amount: { assetId: input.assetId, quantity: input.quantity },
        effectiveDate: today(),
      };
      const preview = await transactions.preview({
        actorId: OWNER,
        financialSpaceId: SPACE,
        command,
      });
      if (!preview.ok) throw new Error('synthetic transaction preview failed');
      const request = {
        actorId: OWNER,
        financialSpaceId: SPACE,
        idempotencyKey: `expense-${String(index)}`,
        command: preview.result.command,
        receipt: preview.result.receipt,
      };
      if (index === 0) {
        const finalCharacter = request.receipt.at(-1);
        const tamperedReceipt = `${request.receipt.slice(0, -1)}${finalCharacter === 'a' ? 'b' : 'a'}`;
        expect(await transactions.commit({ ...request, receipt: tamperedReceipt })).toEqual({
          ok: false,
          failure: { kind: 'preview_receipt_invalid' },
        });
      }
      const [first, raced] = await Promise.all([
        transactions.commit(request),
        transactions.commit(request),
      ]);
      expect(raced).toEqual(first);
      const replay = await transactions.commit({ ...request, receipt: 'tampered' });
      expect(replay).toEqual(first);
      if (!first.ok) throw new Error('synthetic transaction commit failed');
      committed.push(first.result);
    }

    const firstPage = await transactions.list(OWNER, SPACE, { limit: 1 });
    const secondPage = await transactions.list(OWNER, SPACE, {
      limit: 1,
      cursor: firstPage?.nextCursor ?? undefined,
    });
    expect(firstPage?.transactions).toHaveLength(1);
    expect(secondPage?.transactions).toHaveLength(1);
    expect(firstPage?.transactions[0]).toMatchObject({
      kind: 'expense',
      category: { id: expenseId, direction: 'expense' },
    });
    expect(secondPage?.nextCursor).toBeNull();
    expect(new Set([firstPage?.transactions[0]?.id, secondPage?.transactions[0]?.id])).toEqual(
      new Set(committed.map(({ journalEntryId }) => journalEntryId)),
    );

    const state = await withSuperuser(database.superuserUrl, async (client) => {
      const rows = await client.query<{
        categories: string;
        backings: string;
        events: string;
        legacy_events: string;
      }>(
        `SELECT
           (SELECT count(*)::text FROM public.categories) categories,
           (SELECT count(*)::text FROM public.category_backing_accounts) backings,
           (SELECT count(*)::text FROM public.outbox_events
             WHERE event_type = 'journal_entry.created') events,
           (SELECT count(*)::text FROM public.outbox_events
             WHERE event_type = 'journal_entry.updated') legacy_events`,
      );
      return rows.rows[0];
    });
    expect(state).toEqual({ categories: '1', backings: '2', events: '2', legacy_events: '0' });

    const openings = createAccountOpeningsService({
      db: runtime.db,
      spaces: createSpacesService({ db: runtime.db, assets: createAssetsService() }),
      assets: createAssetsService(),
      mutations: createMutationResults(),
      audit: createAuditWriter(),
      outbox: createOutboxWriter(),
      masterKey,
    });
    expect(await openings.getBalance(OWNER, SPACE, ASSET_ACCOUNT)).toMatchObject({
      quantity: '-12.34',
      naturalQuantity: '-12.34',
      ledgerVersion: '2',
    });
    expect(await openings.getBalance(OWNER, SPACE, OTHER_ASSET_ACCOUNT)).toMatchObject({
      quantity: '-5.67',
      ledgerVersion: '2',
    });
  });

  it('rejects changed resources and rolls every producer effect back on failure', async () => {
    const refusingOutbox: OutboxWriter = {
      append() {
        return Promise.reject(new Error('synthetic outbox refusal'));
      },
    };
    const normal = services();
    const categoryId = await createCategory(normal.categories, 'income', 'Synthetic income');
    const command = {
      direction: 'income' as const,
      accountId: LIABILITY_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '1' },
      effectiveDate: today(),
    };
    const preview = await normal.transactions.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command,
    });
    if (!preview.ok) throw new Error('synthetic transaction preview failed');
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('UPDATE public.categories SET version = version + 1 WHERE id = $1', [
        categoryId,
      ]);
    });
    expect(
      await normal.transactions.commit({
        actorId: OWNER,
        financialSpaceId: SPACE,
        idempotencyKey: 'stale-category',
        command,
        receipt: preview.result.receipt,
      }),
    ).toEqual({ ok: false, failure: { kind: 'preview_receipt_stale' } });

    const retryPreview = await normal.transactions.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command,
    });
    if (!retryPreview.ok) throw new Error('synthetic retry preview failed');
    const before = await withSuperuser(database.superuserUrl, async (client) => {
      const result = await client.query<{ entries: string; results: string; events: string }>(
        `SELECT
          (SELECT count(*)::text FROM public.journal_entries) entries,
          (SELECT count(*)::text FROM public.mutation_results) results,
          (SELECT count(*)::text FROM public.outbox_events) events`,
      );
      return result.rows[0];
    });
    await expect(
      services({ outbox: refusingOutbox }).transactions.commit({
        actorId: OWNER,
        financialSpaceId: SPACE,
        idempotencyKey: 'rollback-income',
        command,
        receipt: retryPreview.result.receipt,
      }),
    ).rejects.toThrow('synthetic outbox refusal');
    const after = await withSuperuser(database.superuserUrl, async (client) => {
      const result = await client.query<{ entries: string; results: string; events: string }>(
        `SELECT
          (SELECT count(*)::text FROM public.journal_entries) entries,
          (SELECT count(*)::text FROM public.mutation_results) results,
          (SELECT count(*)::text FROM public.outbox_events) events`,
      );
      return result.rows[0];
    });
    expect(after).toEqual(before);
  });
});

describe('unified accounting workspace', () => {
  it('retains zero summary rows and archived counts for accounts without current postings', async () => {
    const { transactions } = services();
    // Disposable fixture: archiving an empty account must not remove its asset group.
    await withSuperuser(database.superuserUrl, (client) =>
      client.query('UPDATE accounts SET archived_at=now() WHERE id=$1', [OTHER_ASSET_ACCOUNT]),
    );
    const page = await transactions.journal(OWNER, SPACE, { limit: 1 });
    expect(page?.operations).toEqual([]);
    expect(page?.summary).toHaveLength(2);
    expect(page?.summary.find((row) => row.asset.id === OTHER_ASSET)).toMatchObject({
      opening: '0',
      change: '0',
      closing: '0',
      matching_change: '0',
      income: '0',
      expense: '0',
      archived_accounts: '1',
      archived_closing: '0',
    });
    const scoped = await transactions.journal(OWNER, SPACE, {
      limit: 1,
      account_id: OTHER_ASSET_ACCOUNT,
      from: '2020-01-01',
      to: '2020-12-31',
      kind: 'expense',
    });
    expect(scoped?.summary).toEqual(page?.summary.filter((row) => row.asset.id === OTHER_ASSET));
  });

  it('binds metadata, persists it atomically, and returns one operation with scope-correct totals across 12,000 entries', async () => {
    const { categories, transactions } = services();
    const categoryId = await createCategory(categories, 'expense', 'Synthetic journal category');
    const command = {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '1' },
      effectiveDate: '2020-01-01',
      comment: 'Synthetic older operation',
      tags: ['Synthetic journal tag'],
    };
    const request = { actorId: OWNER, financialSpaceId: SPACE, command };
    const preview = await transactions.preview(request);
    if (!preview.ok) throw new Error('synthetic preview failed');
    expect(
      await transactions.commit({
        ...request,
        command: { ...command, comment: 'Changed synthetic note' },
        receipt: preview.result.receipt,
        idempotencyKey: 'journal-changed',
      }),
    ).toEqual({ ok: false, failure: { kind: 'preview_receipt_invalid' } });
    const committed = await transactions.commit({
      ...request,
      receipt: preview.result.receipt,
      idempotencyKey: 'journal-seed',
    });
    if (!committed.ok) throw new Error('synthetic commit failed');
    expect(
      await transactions.commit({
        ...request,
        receipt: preview.result.receipt,
        idempotencyKey: 'journal-seed',
      }),
    ).toEqual(committed);
    // A disposable database fixture, never a retained history: clone balanced synthetic
    // postings to exercise complete-dataset bounds without 12,000 HTTP write round trips.
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('BEGIN');
      await client.query(
        `CREATE TEMP TABLE synthetic_journal AS SELECT gen_random_uuid() id,gen_random_uuid() revision_id,i FROM generate_series(1,11999) i`,
      );
      await client.query(
        `INSERT INTO journal_entries(id,financial_space_id,origin,entry_kind,current_revision_id)
        SELECT x.id,e.financial_space_id,e.origin,e.entry_kind,x.revision_id FROM synthetic_journal x CROSS JOIN journal_entries e WHERE e.id=$1`,
        [committed.result.journalEntryId],
      );
      await client.query(
        `INSERT INTO journal_entry_revisions(id,financial_space_id,journal_entry_id,revision_number,operation,state,effective_date,timezone,actor_id,correlation_id,committed_at,ledger_version,comment,entry_kind,transaction_category_id)
        SELECT x.revision_id,r.financial_space_id,x.id,1,'create','posted','2021-01-01'::date+(x.i%365),r.timezone,r.actor_id,r.correlation_id,r.committed_at,x.i+1,'Synthetic bulk operation',r.entry_kind,r.transaction_category_id FROM synthetic_journal x CROSS JOIN journal_entry_revisions r WHERE r.id=$1`,
        [committed.result.journalEntryRevisionId],
      );
      await client.query(
        `INSERT INTO postings(financial_space_id,journal_entry_id,revision_id,posting_index,account_id,asset_id,quantity,reconciliation_line_id)
        SELECT p.financial_space_id,x.id,x.revision_id,p.posting_index,p.account_id,p.asset_id,p.quantity,CASE WHEN p.reconciliation_line_id IS NULL THEN NULL ELSE gen_random_uuid() END FROM synthetic_journal x CROSS JOIN postings p WHERE p.journal_entry_id=$1`,
        [committed.result.journalEntryId],
      );
      await client.query(`UPDATE ledger_versions SET version=12000 WHERE financial_space_id=$1`, [
        SPACE,
      ]);
      // Refresh the disposable bulk fixture's statistics before deferred financial
      // constraints run; the preceding one-row seed otherwise leaves stale plans.
      await client.query(
        'ANALYZE public.journal_entries, public.journal_entry_revisions, public.postings',
      );
      await client.query('COMMIT');
    });
    const { readEntryChoices } = await import('../../src/ledger/entry-choices.js');
    const choicesStarted = performance.now();
    const ranked = await withTenantContext(
      runtime.db,
      { actorId: OWNER, financialSpaceId: SPACE },
      (trx) =>
        readEntryChoices(trx, SPACE, { kind: 'expense', limit: 1, search: 'Synthetic journal' }),
    );
    expect(ranked.recent).toEqual([expect.objectContaining({ id: categoryId, uses: '12000' })]);
    expect(performance.now() - choicesStarted).toBeLessThan(5000);
    for (const limit of [25, 100, 200, 201]) {
      const sized = await transactions.journal(OWNER, SPACE, { limit });
      expect(sized?.operations).toHaveLength(Math.min(limit, 200));
      expect(sized?.next_cursor).not.toBeNull();
    }
    const page = await transactions.journal(OWNER, SPACE, { limit: 50 });
    expect(page?.operations).toHaveLength(50);
    expect(page?.next_cursor).not.toBeNull();
    expect(page?.summary[0]).toMatchObject({
      opening: '0',
      change: '-12000',
      closing: '-12000',
      expense: '12000',
      income: '0',
    });
    const next = await transactions.journal(OWNER, SPACE, {
      limit: 50,
      cursor: page?.next_cursor ?? undefined,
    });
    expect(next?.operations).toHaveLength(50);
    expect(
      next?.operations.some((operation) =>
        page?.operations.some((prior) => prior.id === operation.id),
      ),
    ).toBe(false);
    const older = await transactions.journal(OWNER, SPACE, {
      limit: 50,
      search: 'older',
      from: '2020-01-01',
      to: '2021-12-31',
    });
    expect(older?.operations).toHaveLength(1);
    expect(older?.operations[0]).toMatchObject({
      id: committed.result.journalEntryId,
      comment: command.comment,
      tags: command.tags,
      kind: 'expense',
      effective_date: '2020-01-01',
    });
    expect(older?.summary[0]).toMatchObject({
      closing: '-12000',
      matching_change: '-1',
      expense: '1',
    });
    // A broad operation filter must count each current posting exactly once, both
    // across the whole space and through the selective account summary path.
    const expenses = await transactions.journal(OWNER, SPACE, {
      limit: 1,
      kind: 'expense',
      to: '2021-12-31',
    });
    expect(expenses?.summary.find((row) => row.asset.id === ASSET)).toMatchObject({
      closing: '-12000',
      matching_change: '-12000',
      expense: '12000',
      income: '0',
    });
    const scopedExpenses = await transactions.journal(OWNER, SPACE, {
      limit: 1,
      kind: 'expense',
      to: '2021-12-31',
      account_id: ASSET_ACCOUNT,
    });
    expect(scopedExpenses?.summary).toEqual(
      expenses?.summary.filter((row) => row.asset.id === ASSET),
    );
    const tag = await transactions.journal(OWNER, SPACE, { limit: 1, tag: command.tags[0] });
    expect(tag?.operations[0]?.id).toBe(committed.result.journalEntryId);
    const period = await transactions.journal(OWNER, SPACE, {
      limit: 1,
      from: '2021-01-01',
      to: '2021-12-31',
      kind: 'income',
    });
    expect(period?.operations).toHaveLength(0);
    expect(period?.summary[0]).toMatchObject({
      opening: '-1',
      change: '-11999',
      closing: '-12000',
      matching_change: '0',
      income: '0',
      expense: '0',
    });
    const ascending = await transactions.journal(OWNER, SPACE, {
      limit: 1,
      order: 'asc',
      category_id: categoryId,
    });
    expect(ascending?.operations[0]?.id).toBe(committed.result.journalEntryId);
    const foreign = await transactions.journal(OWNER, SPACE, {
      limit: 50,
      account_id: FOREIGN_ACCOUNT,
    });
    expect(foreign?.operations).toEqual([]);
    expect(foreign?.summary).toEqual([]);
    expect(await transactions.journal(FOREIGN_ACCOUNT, SPACE, { limit: 50 })).toBeUndefined();
    expect(await transactions.journal(OWNER, FOREIGN_SPACE, { limit: 50 })).toBeUndefined();
  }, 60000);
});

it('journal counts same-asset and FX transfers once and scopes every exact user leg without income or prices', async () => {
  const assets = createAssetsService();
  const transfers = createTransfersService({
    db: runtime.db,
    spaces: createSpacesService({ db: runtime.db, assets }),
    assets,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
    masterKey,
  });
  const { transactions } = services();
  for (const [destinationAccountId, destinationAssetId, destinationQuantity] of [
    [LIABILITY_ACCOUNT, ASSET, '2.34'],
    [OTHER_ASSET_ACCOUNT, OTHER_ASSET, '3.21'],
  ] as const) {
    const request = {
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: {
        sourceAccountId: ASSET_ACCOUNT,
        destinationAccountId,
        sourceAmount: { assetId: ASSET, quantity: '2.34' },
        destinationAmount: { assetId: destinationAssetId, quantity: destinationQuantity },
        effectiveDate: '2020-02-01',
        comment: 'Synthetic transfer metadata',
        tags: ['Synthetic transfer tag'],
      },
    };
    const preview = await transfers.preview(request);
    if (!preview.ok) throw new Error('synthetic transfer preview failed');
    expect(
      await transfers.commit({
        ...request,
        command: { ...request.command, tags: ['Changed tag'] },
        receipt: preview.result.receipt,
        idempotencyKey: destinationAccountId + '-changed',
      }),
    ).toEqual({ ok: false, failure: { kind: 'preview_receipt_invalid' } });
    const committed = await transfers.commit({
      ...request,
      receipt: preview.result.receipt,
      idempotencyKey: destinationAccountId,
    });
    expect(committed.ok).toBe(true);
    expect(
      await transfers.commit({
        ...request,
        receipt: preview.result.receipt,
        idempotencyKey: destinationAccountId,
      }),
    ).toEqual(committed);
  }
  const all = await transactions.journal(OWNER, SPACE, { limit: 50, kind: 'transfer' });
  expect(all?.operations).toHaveLength(2);
  expect(
    all?.operations.every(
      (operation) => operation.legs.length === 2 && operation.tags[0] === 'Synthetic transfer tag',
    ),
  ).toBe(true);
  expect(
    all?.summary.map((total) => ({
      assetId: total.asset.id,
      change: total.change,
      income: total.income,
      expense: total.expense,
    })),
  ).toEqual([
    { assetId: ASSET, change: '-2.34', income: '0', expense: '0' },
    { assetId: OTHER_ASSET, change: '3.21', income: '0', expense: '0' },
  ]);
  const source = await transactions.journal(OWNER, SPACE, { limit: 50, account_id: ASSET_ACCOUNT });
  expect(source?.operations).toHaveLength(2);
  expect(source?.summary[0]).toMatchObject({ change: '-4.68', income: '0', expense: '0' });
  const destination = await transactions.journal(OWNER, SPACE, {
    limit: 50,
    account_id: LIABILITY_ACCOUNT,
  });
  expect(destination?.operations).toHaveLength(1);
  expect(destination?.summary[0]).toMatchObject({ change: '2.34' });
  const tags = await transactions.tags(OWNER, SPACE, { limit: 1 });
  expect(tags?.tags).toHaveLength(1);
  expect(tags?.next_cursor).toBeNull();
  const tagged = await transactions.journal(OWNER, SPACE, { limit: 50, tag_id: tags?.tags[0]?.id });
  expect(tagged?.operations).toHaveLength(2);
});

it('rolls back new tags and journal metadata when the atomic event producer fails', async () => {
  const { categories, transactions } = services({
    outbox: {
      append() {
        return Promise.reject(new Error('synthetic event refusal'));
      },
    },
  });
  const categoryId = await createCategory(categories, 'expense', 'Synthetic rollback category');
  const request = {
    actorId: OWNER,
    financialSpaceId: SPACE,
    command: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '1' },
      effectiveDate: '2020-01-01',
      comment: 'Synthetic rollback comment',
      tags: ['Synthetic rollback tag'],
    },
  };
  const preview = await transactions.preview(request);
  if (!preview.ok) throw new Error('synthetic preview failed');
  await expect(
    transactions.commit({
      ...request,
      receipt: preview.result.receipt,
      idempotencyKey: 'rollback-tags',
    }),
  ).rejects.toThrow('synthetic event refusal');
  expect(await transactions.tags(OWNER, SPACE, { limit: 50 })).toEqual({
    tags: [],
    next_cursor: null,
  });
  expect((await transactions.journal(OWNER, SPACE, { limit: 50 }))?.operations).toEqual([]);
});

it('stores complete creation snapshots independently of stable entry metadata', async () => {
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic revision category');
  const request = {
    actorId: OWNER,
    financialSpaceId: SPACE,
    command: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '12.34' },
      effectiveDate: '2020-01-02',
    },
  };
  const preview = await transactions.preview(request);
  if (!preview.ok) throw new Error('synthetic preview refused');
  const committed = await transactions.commit({
    ...request,
    idempotencyKey: 'revision-seed',
    receipt: preview.result.receipt,
  });
  if (!committed.ok) throw new Error('synthetic commit refused');
  const snapshot = await withSuperuser(
    database.superuserUrl,
    async (client) =>
      (
        await client.query<{
          entry_kind: string;
          transaction_category_id: string;
          previous_revision_id: string | null;
        }>(
          `SELECT entry_kind, transaction_category_id, previous_revision_id
      FROM public.journal_entry_revisions WHERE id=$1`,
          [committed.result.journalEntryRevisionId],
        )
      ).rows[0],
  );
  expect(snapshot).toEqual({
    entry_kind: 'expense',
    transaction_category_id: categoryId,
    previous_revision_id: null,
  });
});

it('corrects stable entries across financial shapes, deletes without postings, restores snapshots and rejects stale drafts atomically', async () => {
  const { readAccountBalances } = await import('../../src/ledger/account-balances.js');
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic correction category');
  const incomeId = await createCategory(categories, 'income', 'Synthetic income category');
  const seedRequest = {
    actorId: OWNER,
    financialSpaceId: SPACE,
    command: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '12.34' },
      effectiveDate: '2020-01-02',
      merchant: 'Synthetic shop',
      comment: 'Original synthetic note',
      tags: [' comma, preserved '],
    },
  };
  const preview = await transactions.preview(seedRequest);
  if (!preview.ok) throw new Error('synthetic preview');
  const created = await transactions.commit({
    ...seedRequest,
    receipt: preview.result.receipt,
    idempotencyKey: 'correction-seed',
  });
  if (!created.ok) throw new Error('synthetic create');
  const expectBalances = async (quantities: string[], ledgerVersion: string) => {
    const ids = [ASSET_ACCOUNT, LIABILITY_ACCOUNT, OTHER_ASSET_ACCOUNT];
    const balances = await withTenantContext(
      runtime.db,
      { actorId: OWNER, financialSpaceId: SPACE },
      (trx) => readAccountBalances(trx, SPACE, ids),
    );
    expect(balances).toHaveLength(ids.length);
    for (const [index, accountId] of ids.entries())
      expect(balances?.find((balance) => balance.accountId === accountId)).toMatchObject({
        quantity: quantities[index],
        ledgerVersion,
      });
  };
  await expectBalances(['-12.34', '0', '0'], '1');
  const usage = () =>
    withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
      readLedgerUsage(trx, SPACE),
    );
  expect(await usage()).toMatchObject({ operations: '1', accounts: '3' });
  const entryId = created.result.journalEntryId;
  let expectedRevisionId = created.result.journalEntryRevisionId;
  const correct = async (
    command: import('../../src/ledger/corrections.js').JournalCorrectionCommand,
    key: string,
  ) => {
    const request = { actorId: OWNER, financialSpaceId: SPACE, command };
    const p = await transactions.corrections.preview(request);
    expect(p.ok).toBe(true);
    if (!p.ok) throw new Error('correction preview');
    const result = await transactions.corrections.commit({
      ...request,
      receipt: p.result.receipt,
      idempotencyKey: key,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('correction commit');
    expect(result.result.journalEntryId).toBe(entryId);
    expect(
      await transactions.corrections.commit({
        ...request,
        receipt: 'expired-replay',
        idempotencyKey: key,
      }),
    ).toEqual(result);
    expect((await usage()).operations).toBe(command.action === 'delete' ? '0' : '1');
    expectedRevisionId = result.result.journalEntryRevisionId;
    return result;
  };
  await correct(
    {
      entryId,
      expectedRevisionId,
      action: 'edit',
      transaction: {
        direction: 'income',
        accountId: LIABILITY_ACCOUNT,
        categoryId: incomeId,
        amount: { assetId: ASSET, quantity: '123.45' },
        effectiveDate: '2019-12-31',
      },
    },
    'correction-income',
  );
  await expectBalances(['0', '123.45', '0'], '2');
  let journal = await transactions.journal(OWNER, SPACE, { limit: 50 });
  expect(journal?.operations[0]).toMatchObject({
    id: entryId,
    kind: 'income',
    category: { id: incomeId },
    merchant: 'Synthetic shop',
    comment: 'Original synthetic note',
    tags: [' comma, preserved '],
  });
  expect(journal?.summary.find((s) => s.asset.id === ASSET)).toMatchObject({
    closing: '123.45',
    income: '123.45',
    expense: '0',
  });
  expect((await transactions.list(OWNER, SPACE, { limit: 50 }))?.transactions[0]).toMatchObject({
    kind: 'income',
  });
  // The original account has only an obsolete posting after the revision moved.
  const formerAccount = await transactions.journal(OWNER, SPACE, {
    limit: 1,
    account_id: ASSET_ACCOUNT,
  });
  expect(formerAccount?.operations).toEqual([]);
  expect(formerAccount?.summary).toHaveLength(1);
  expect(formerAccount?.summary[0]).toMatchObject({
    opening: '0',
    change: '0',
    closing: '0',
    matching_change: '0',
    income: '0',
    expense: '0',
  });
  const before = await producerCounts();
  expect(
    await transactions.corrections.preview({
      actorId: OWNER,
      financialSpaceId: FOREIGN_SPACE,
      command: { entryId, expectedRevisionId, action: 'delete' },
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'not_found' } });
  expect(
    await transactions.corrections.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: { entryId: FOREIGN_ACCOUNT, expectedRevisionId, action: 'delete' },
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'not_found' } });
  expect(
    await transactions.corrections.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: {
        entryId,
        expectedRevisionId,
        action: 'restore',
        restoreRevisionId: FOREIGN_ACCOUNT,
      },
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'not_found' } });
  expect(await producerCounts()).toEqual(before);
  expect(
    await transactions.corrections.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: {
        entryId,
        expectedRevisionId: created.result.journalEntryRevisionId,
        action: 'delete',
      },
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'journal_revision_conflict' } });
  expect(await producerCounts()).toEqual(before);
  await correct(
    {
      entryId,
      expectedRevisionId,
      action: 'edit',
      transfer: {
        sourceAccountId: ASSET_ACCOUNT,
        destinationAccountId: OTHER_ASSET_ACCOUNT,
        sourceAmount: { assetId: ASSET, quantity: '7' },
        destinationAmount: { assetId: OTHER_ASSET, quantity: '8.12' },
        effectiveDate: '2018-01-01',
        merchant: null,
      },
    },
    'correction-fx',
  );
  await expectBalances(['-7', '0', '8.12'], '3');
  journal = await transactions.journal(OWNER, SPACE, { limit: 50 });
  expect(journal?.operations[0]).toMatchObject({
    kind: 'transfer',
    category: null,
    merchant: null,
  });
  expect(journal?.operations[0]?.legs.map((p) => p.quantity)).toEqual(['-7', '8.12']);
  expect((await transactions.list(OWNER, SPACE, { limit: 50 }))?.transactions).toEqual([]);
  const fxRevision = expectedRevisionId;
  await correct({ entryId, expectedRevisionId, action: 'delete' }, 'correction-delete');
  await expectBalances(['0', '0', '0'], '4');
  expect((await transactions.journal(OWNER, SPACE, { limit: 50 }))?.operations).toEqual([]);
  expect(
    (await transactions.journal(OWNER, SPACE, { limit: 50 }))?.summary.every(
      (s) => s.closing === '0',
    ),
  ).toBe(true);
  const deleted = await transactions.corrections.history(OWNER, SPACE, entryId, { limit: 20 });
  expect(deleted?.revisions[0]).toMatchObject({ state: 'deleted', action: 'delete', legs: [] });
  await correct(
    { entryId, expectedRevisionId, action: 'restore', restoreRevisionId: fxRevision },
    'correction-restore-fx',
  );
  await expectBalances(['-7', '0', '8.12'], '5');
  expect(
    (await transactions.journal(OWNER, SPACE, { limit: 50 }))?.operations[0]?.legs.map(
      (p) => p.quantity,
    ),
  ).toEqual(['-7', '8.12']);
  await correct(
    {
      entryId,
      expectedRevisionId,
      action: 'restore',
      restoreRevisionId: created.result.journalEntryRevisionId,
    },
    'correction-restore-original',
  );
  await expectBalances(['-12.34', '0', '0'], '6');
  const history = await transactions.corrections.history(OWNER, SPACE, entryId, { limit: 3 });
  expect(history?.revisions.map((r) => r.revision_number)).toEqual([6, 5, 4]);
  expect(history?.next_cursor).toBe(4);
  expect(
    (
      await transactions.corrections.history(OWNER, SPACE, entryId, { limit: 3, cursor: 4 })
    )?.revisions.map((r) => r.revision_number),
  ).toEqual([3, 2, 1]);
  journal = await transactions.journal(OWNER, SPACE, { limit: 50 });
  expect(journal?.operations[0]).toMatchObject({
    kind: 'expense',
    merchant: 'Synthetic shop',
    comment: 'Original synthetic note',
    tags: [' comma, preserved '],
  });
  expect(journal?.summary.find((s) => s.asset.id === ASSET)?.closing).toBe('-12.34');
  expect(
    await transactions.commit({
      ...seedRequest,
      receipt: 'old-replay',
      idempotencyKey: 'correction-seed',
    }),
  ).toEqual(created);
  expect(
    (await transactions.journal(OWNER, SPACE, { limit: 50 }))?.operations[0]?.revision_id,
  ).toBe(expectedRevisionId);
  const beforePointerRewind = await producerCounts();
  await expect(
    withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, async (trx) => {
      await trx
        .updateTable('journal_entries')
        .set({ current_revision_id: created.result.journalEntryRevisionId })
        .where('financial_space_id', '=', SPACE)
        .where('id', '=', entryId)
        .execute();
    }),
  ).rejects.toMatchObject({ code: '23514' });
  expect(await producerCounts()).toEqual(beforePointerRewind);
});

it('preserves IDs, long metadata and source links, and rolls correction producers back together', async () => {
  const { transactions } = services();
  const categoryId = randomUUID();
  const command = {
    direction: 'expense' as const,
    accountId: ASSET_ACCOUNT,
    categoryId,
    amount: { assetId: ASSET, quantity: '1.23' },
    effectiveDate: '2020-01-01',
  };
  const longComment = 'Synthetic imported comment '.repeat(1000);
  const longTag = ' exact, synthetic tag '.repeat(100);
  const created = {
    result: { journalEntryId: randomUUID(), journalEntryRevisionId: randomUUID() },
  };
  await withSuperuser(database.superuserUrl, async (client) => {
    const entry = created.result.journalEntryId;
    const revision = created.result.journalEntryRevisionId;
    const correlation = randomUUID();
    const backing = randomUUID();
    const tag = randomUUID();
    await client.query('BEGIN');
    await client.query(
      'INSERT INTO public.categories(id,financial_space_id,name,direction) VALUES($1,$2,$3,$4)',
      [categoryId, SPACE, 'Synthetic migrated category', 'expense'],
    );
    await client.query(
      `INSERT INTO public.accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id,visibility,system_purpose)
      VALUES($1,$2,'Synthetic category backing','system','expense','single_asset',$3,'system','category')`,
      [backing, SPACE, ASSET],
    );
    await client.query(
      `INSERT INTO public.category_backing_accounts(financial_space_id,category_id,category_direction,asset_id,account_id)
      VALUES($1,$2,'expense',$3,$4)`,
      [SPACE, categoryId, ASSET, backing],
    );
    await client.query(
      `INSERT INTO public.mutation_results(id,financial_space_id,actor_id,operation_id,idempotency_key_hash,request_digest,result_resource_type,result_resource_id)
      VALUES($1,$2,$3,'createTransaction',repeat('a',64),repeat('b',64),'journal_entry',$4)`,
      [correlation, SPACE, OWNER, entry],
    );
    await client.query(
      `INSERT INTO public.ledger_versions(financial_space_id,version) VALUES($1,1)`,
      [SPACE],
    );
    await client.query(
      `INSERT INTO public.journal_entries(id,financial_space_id,origin,entry_kind,current_revision_id)
      VALUES($1,$2,'manual','expense',$3)`,
      [entry, SPACE, revision],
    );
    await client.query(
      `INSERT INTO public.journal_entry_revisions(id,financial_space_id,journal_entry_id,revision_number,operation,state,effective_date,timezone,actor_id,correlation_id,committed_at,ledger_version,comment,entry_kind,transaction_category_id)
      VALUES($1,$2,$3,1,'create','posted','2020-01-01','UTC',$4,$5,now(),1,$6,'expense',$7)`,
      [revision, SPACE, entry, OWNER, correlation, longComment, categoryId],
    );
    await client.query(
      `INSERT INTO public.postings(financial_space_id,journal_entry_id,revision_id,posting_index,account_id,asset_id,quantity,reconciliation_line_id)
      VALUES($1,$2,$3,0,$4,$5,-123,gen_random_uuid()),($1,$2,$3,1,$6,$5,123,NULL)`,
      [SPACE, entry, revision, ASSET_ACCOUNT, ASSET, backing],
    );
    await client.query('INSERT INTO public.tags(id,financial_space_id,name) VALUES($1,$2,$3)', [
      tag,
      SPACE,
      longTag,
    ]);
    await client.query(
      'INSERT INTO public.journal_revision_tags(id,financial_space_id,revision_id,tag_id) VALUES(gen_random_uuid(),$1,$2,$3)',
      [SPACE, revision, tag],
    );
    await client.query('COMMIT');
  });
  const counts = await producerCounts();
  expect(await producerCounts()).toEqual(counts);
  const change = {
    actorId: OWNER,
    financialSpaceId: SPACE,
    command: {
      entryId: created.result.journalEntryId,
      expectedRevisionId: created.result.journalEntryRevisionId,
      action: 'edit' as const,
      transaction: { ...command, amount: { assetId: ASSET, quantity: '4.56' } },
    },
  };
  const ready = await transactions.corrections.preview(change);
  if (!ready.ok) throw new Error('upgrade preview');
  const refusal: OutboxWriter = {
    append() {
      return Promise.reject(new Error('synthetic correction rollback'));
    },
  };
  await expect(
    services({ outbox: refusal }).transactions.corrections.commit({
      ...change,
      receipt: ready.result.receipt,
      idempotencyKey: 'migrated-edit',
    }),
  ).rejects.toThrow('synthetic correction rollback');
  expect(await producerCounts()).toEqual(counts);
  expect(
    (
      await transactions.corrections.commit({
        ...change,
        receipt: ready.result.receipt,
        idempotencyKey: 'migrated-edit',
      })
    ).ok,
  ).toBe(true);
  const history = await transactions.corrections.history(
    OWNER,
    SPACE,
    created.result.journalEntryId,
    { limit: 20 },
  );
  expect(history?.revisions.map((r) => r.comment)).toEqual([longComment, longComment]);
  expect(history?.revisions[0]?.tags).toEqual(history?.revisions[1]?.tags);
  expect(history?.revisions[0]?.tags[0]?.name).toBe(longTag);
  expect(history?.revisions[1]?.revision_id).toBe(created.result.journalEntryRevisionId);
  const lines = await withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<{ revision_id: string; reconciliation_line_id: string }>(
      'SELECT revision_id,reconciliation_line_id FROM public.postings WHERE journal_entry_id=$1 AND reconciliation_line_id IS NOT NULL',
      [created.result.journalEntryId],
    );
    return result.rows;
  });
  expect(lines).toHaveLength(2);
  expect(new Set(lines.map((line) => line.reconciliation_line_id)).size).toBe(2);
  expect(
    (
      await transactions.journal(OWNER, SPACE, {
        limit: 50,
        tag_id: history?.revisions[0]?.tags[0]?.id,
      })
    )?.operations[0]?.legs[0]?.quantity,
  ).toBe('-4.56');
  const metadataOnly = {
    ...change,
    command: {
      ...change.command,
      expectedRevisionId: history!.current_revision_id,
      transaction: { ...change.command.transaction, comment: 'Synthetic metadata correction' },
    },
  };
  const metadataPreview = await transactions.corrections.preview(metadataOnly);
  if (!metadataPreview.ok) throw new Error('metadata correction preview');
  const metadataResult = await transactions.corrections.commit({
    ...metadataOnly,
    receipt: metadataPreview.result.receipt,
    idempotencyKey: 'metadata-only-edit',
  });
  if (!metadataResult.ok) throw new Error('metadata correction commit');
  await withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<{ reconciliation_line_id: string }>(
      'SELECT reconciliation_line_id FROM public.postings WHERE revision_id=$1 AND reconciliation_line_id IS NOT NULL',
      [metadataResult.result.journalEntryRevisionId],
    );
    expect(result.rows[0]?.reconciliation_line_id).toBe(
      lines.find((line) => line.revision_id === history!.current_revision_id)
        ?.reconciliation_line_id,
    );
  });
});

it('keeps archived financial effects and correctable snapshots while ranking current exact tags', async () => {
  const { setAccountArchived } = await import('../../src/ledger/account-archive.js');
  const { setAssetPresentation } = await import('../../src/assets/presentation.js');
  const { readEntryChoices } = await import('../../src/ledger/entry-choices.js');
  const { categories, transactions } = services();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const categoryId = await createCategory(categories, 'expense', 'Synthetic setup category');
  const tag = ' exact, imported tag '.repeat(8);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      'INSERT INTO public.tags(id,financial_space_id,name) VALUES(gen_random_uuid(),$1,$2)',
      [SPACE, tag],
    ),
  );
  const existing = await transactions.tags(OWNER, SPACE, { limit: 10 });
  const tagId = existing!.tags[0]!.id;
  const command = {
    direction: 'expense' as const,
    accountId: ASSET_ACCOUNT,
    categoryId,
    amount: { assetId: ASSET, quantity: '12.34' },
    effectiveDate: '2020-01-01',
    tagIds: [tagId],
    comment: ' exact synthetic comment ',
  };
  const request = { actorId: OWNER, financialSpaceId: SPACE, command };
  const preview = await transactions.preview(request);
  if (!preview.ok) throw new Error('synthetic preview');
  const committed = await transactions.commit({
    ...request,
    receipt: preview.result.receipt,
    idempotencyKey: 'setup-entry',
  });
  if (!committed.ok) throw new Error('synthetic commit');
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  await withTenantContext(runtime.db, context, (trx) =>
    setAssetPresentation(
      trx,
      spaces,
      {
        ...context,
        id: ASSET,
        expectedVersion: 1,
        idempotencyKey: 'setup-label',
        displayName: 'Travel unit',
        shortDesignation: 'TRV',
      },
      { mechanism: 'owner_session' },
    ),
  );
  await withTenantContext(runtime.db, context, (trx) =>
    setAccountArchived(
      trx,
      spaces,
      {
        ...context,
        id: ASSET_ACCOUNT,
        expectedVersion: 1,
        idempotencyKey: 'setup-archive',
        archived: true,
      },
      { mechanism: 'owner_session' },
    ),
  );
  expect(await transactions.preview(request)).toMatchObject({ ok: false });
  expect(
    await transactions.commit({
      ...request,
      receipt: preview.result.receipt,
      idempotencyKey: 'setup-entry',
    }),
  ).toEqual(committed);
  const page = await transactions.journal(OWNER, SPACE, { limit: 10 });
  expect(page!.operations[0]!.legs[0]).toMatchObject({
    quantity: '-12.34',
    asset: { id: ASSET, code: 'EUR', display_name: 'Travel unit', short_designation: 'TRV' },
  });
  expect(page!.summary.find((row) => row.asset.id === ASSET)).toMatchObject({
    closing: '-12.34',
    archived_accounts: '1',
    archived_closing: '-12.34',
  });
  const suggestions = await withTenantContext(runtime.db, context, (trx) =>
    readEntryChoices(trx, SPACE, { kind: 'tag', search: ' exact, imported ', limit: 1 }),
  );
  expect(suggestions.recent).toEqual([
    expect.objectContaining({ id: tagId, name: tag, uses: '1' }),
  ]);
  const correction = {
    entryId: committed.result.journalEntryId,
    expectedRevisionId: committed.result.journalEntryRevisionId,
    action: 'edit' as const,
    transaction: { ...command, amount: { assetId: ASSET, quantity: '13.45' } },
  };
  const corrected = await transactions.corrections.preview({ ...context, command: correction });
  expect(corrected).toMatchObject({ ok: true });
  if (!corrected.ok) throw new Error('archived correction preview');
  const saved = await transactions.corrections.commit({
    ...context,
    command: correction,
    receipt: corrected.result.receipt,
    idempotencyKey: 'archive-correction',
  });
  if (!saved.ok) throw new Error('archived correction commit');
  const snapshot = await transactions.corrections.history(
    OWNER,
    SPACE,
    committed.result.journalEntryId,
    { limit: 10 },
  );
  expect(snapshot!.revisions[0]).toMatchObject({
    comment: command.comment,
    tags: [{ id: tagId, name: tag }],
  });
  const remove = {
    entryId: committed.result.journalEntryId,
    expectedRevisionId: saved.result.journalEntryRevisionId,
    action: 'delete' as const,
  };
  const removeReady = await transactions.corrections.preview({ ...context, command: remove });
  if (!removeReady.ok) throw new Error('archived deletion preview');
  const removed = await transactions.corrections.commit({
    ...context,
    command: remove,
    receipt: removeReady.result.receipt,
    idempotencyKey: 'archive-delete',
  });
  if (!removed.ok) throw new Error('archived deletion');
  const deletedChoices = await withTenantContext(runtime.db, context, (trx) =>
    readEntryChoices(trx, SPACE, { kind: 'tag', limit: 1 }),
  );
  expect(deletedChoices.recent).toEqual([]);
  expect(deletedChoices.matches).toEqual([expect.objectContaining({ id: tagId, uses: '0' })]);
  const restore = {
    ...remove,
    expectedRevisionId: removed.result.journalEntryRevisionId,
    action: 'restore' as const,
    restoreRevisionId: saved.result.journalEntryRevisionId,
  };
  const restoreReady = await transactions.corrections.preview({ ...context, command: restore });
  if (!restoreReady.ok) throw new Error('archived restore preview');
  expect(
    (
      await transactions.corrections.commit({
        ...context,
        command: restore,
        receipt: restoreReady.result.receipt,
        idempotencyKey: 'archive-restore',
      })
    ).ok,
  ).toBe(true);
  expect(
    (await transactions.journal(OWNER, SPACE, { limit: 10 }))!.summary.find(
      (row) => row.asset.id === ASSET,
    ),
  ).toMatchObject({ closing: '-13.45', archived_closing: '-13.45' });
  expect(
    (
      await withTenantContext(runtime.db, context, (trx) =>
        readEntryChoices(trx, SPACE, { kind: 'tag', limit: 1 }),
      )
    ).recent[0]?.uses,
  ).toBe('1');
  await withTenantContext(runtime.db, context, (trx) =>
    setAccountArchived(
      trx,
      spaces,
      {
        ...context,
        id: ASSET_ACCOUNT,
        expectedVersion: 2,
        idempotencyKey: 'setup-unarchive',
        archived: false,
      },
      { mechanism: 'owner_session' },
    ),
  );
  expect((await transactions.preview(request)).ok).toBe(true);
});

it('ranks full current history deterministically and searches/pages exact unused names without other-space leakage', async () => {
  const { readEntryChoices } = await import('../../src/ledger/entry-choices.js');
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic ranking category');
  const ids = Array.from({ length: 15 }, () => randomUUID()).sort();
  const names = ids.map((_, i) =>
    i === 14 ? ' exact, %_\\ tag ' : 'Synthetic ranked ' + String(i).padStart(2, '0'),
  );
  await withSuperuser(database.superuserUrl, async (client) => {
    for (let i = 0; i < ids.length; i++)
      await client.query('INSERT INTO public.tags(id,financial_space_id,name) VALUES($1,$2,$3)', [
        ids[i],
        SPACE,
        names[i],
      ]);
  });
  for (let i = 0; i < 12; i++) {
    const command = {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '0.01' },
      effectiveDate: '2020-01-' + String(i + 1).padStart(2, '0'),
      tagIds: [ids[i]!, ...(i > 0 && i < 6 ? [ids[0]!] : [])],
    };
    const request = { actorId: OWNER, financialSpaceId: SPACE, command };
    const preview = await transactions.preview(request);
    if (!preview.ok) throw new Error('rank fixture preview');
    expect(
      (
        await transactions.commit({
          ...request,
          receipt: preview.result.receipt,
          idempotencyKey: 'rank-' + i,
        })
      ).ok,
    ).toBe(true);
  }
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const read = (query: { limit: number; cursor?: string; search?: string }) =>
    withTenantContext(runtime.db, context, (trx) =>
      readEntryChoices(trx, SPACE, { kind: 'tag', ...query }),
    );
  const first = await read({ limit: 1 });
  expect(first.recent.map((row) => row.id)).toEqual(ids.slice(7, 12).reverse());
  expect(first.frequent[0]).toMatchObject({ id: ids[0], uses: '6' });
  expect(await read({ limit: 1 })).toEqual(first);
  const remaining = [];
  let page = first;
  for (let count = 0; count < 16; count++) {
    remaining.push(...page.matches.map((row) => row.id));
    if (!page.next_cursor) break;
    page = await read({ limit: 1, cursor: page.next_cursor });
  }
  expect(
    new Set([...first.recent, ...first.frequent].map((row) => row.id).concat(remaining)).size,
  ).toBe(15);
  expect(remaining).toEqual([...remaining].sort());
  const exact = await read({ limit: 1, search: '%_\\' });
  expect(exact.matches.map((row) => ({ id: row.id, name: row.name }))).toEqual([
    { id: ids[14], name: names[14] },
  ]);
  expect((await transactions.journal(OWNER, SPACE, { limit: 1 }))!.operations).toHaveLength(1);
  expect(first.recent).toHaveLength(5);
  await withSuperuser(database.superuserUrl, async (client) => {
    const entry = randomUUID(),
      revision = randomUUID(),
      correlation = randomUUID();
    await client.query('BEGIN');
    const version = await client.query<{ version: string }>(
      'UPDATE ledger_versions SET version=version+1 WHERE financial_space_id=$1 RETURNING version::text',
      [SPACE],
    );
    await client.query(
      `INSERT INTO mutation_results(id,financial_space_id,actor_id,operation_id,idempotency_key_hash,request_digest,result_resource_type,result_resource_id) VALUES($1,$2,$3,'createTransaction',repeat('f',64),repeat('e',64),'journal_entry',$4)`,
      [correlation, SPACE, OWNER, entry],
    );
    await client.query(
      `INSERT INTO journal_entries(id,financial_space_id,origin,entry_kind,current_revision_id) VALUES($1,$2,'manual','expense',$3)`,
      [entry, SPACE, revision],
    );
    await client.query(
      `INSERT INTO journal_entry_revisions(id,financial_space_id,journal_entry_id,revision_number,operation,state,effective_date,timezone,actor_id,correlation_id,committed_at,ledger_version,entry_kind,transaction_category_id) VALUES($1,$2,$3,1,'create','posted','2099-01-01','UTC',$4,$5,'2000-01-01',$6,'expense',$7)`,
      [revision, SPACE, entry, OWNER, correlation, version.rows[0]!.version, categoryId],
    );
    await client.query(
      `INSERT INTO postings(financial_space_id,journal_entry_id,revision_id,posting_index,account_id,asset_id,quantity,reconciliation_line_id)
      SELECT $1,$2,$3,p.posting_index,p.account_id,p.asset_id,p.quantity,CASE WHEN p.reconciliation_line_id IS NULL THEN NULL ELSE gen_random_uuid() END
      FROM postings p JOIN journal_entry_revisions r ON r.financial_space_id=p.financial_space_id AND r.id=p.revision_id WHERE p.financial_space_id=$1 AND r.ledger_version=1`,
      [SPACE, entry, revision],
    );
    await client.query(
      'INSERT INTO journal_revision_tags(id,financial_space_id,revision_id,tag_id) VALUES(gen_random_uuid(),$1,$2,$3)',
      [SPACE, revision, ids[13]],
    );
    await client.query('COMMIT');
  });
  const backdated = {
    actorId: OWNER,
    financialSpaceId: SPACE,
    command: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '0.01' },
      effectiveDate: '1900-01-01',
      tagIds: [ids[14]!],
    },
  };
  const ready = await transactions.preview(backdated);
  if (!ready.ok) throw new Error('backdated ranking preview');
  expect(
    (
      await transactions.commit({
        ...backdated,
        receipt: ready.result.receipt,
        idempotencyKey: 'recent-backdated',
      })
    ).ok,
  ).toBe(true);
  const latest = await read({ limit: 1 });
  expect(latest.recent.map((row) => row.id)).toEqual([ids[14], ...ids.slice(8, 12).reverse()]);
  expect((await read({ limit: 1, search: names[13]! })).recent[0]?.last_used).toContain(
    '2000-01-01',
  );
});

it('keeps encoded oversized recent suggestions reachable as complete bounded exact-ID pages', async () => {
  const { readEntryChoices } = await import('../../src/ledger/entry-choices.js');
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic bounded choices');
  const ids = Array.from({ length: 5 }, () => randomUUID()).sort();
  const name = '\u0001'.repeat(60000);
  await withSuperuser(database.superuserUrl, async (client) => {
    for (const id of ids)
      await client.query('INSERT INTO public.tags(id,financial_space_id,name) VALUES($1,$2,$3)', [
        id,
        SPACE,
        name,
      ]);
  });
  for (const id of ids) {
    const request = {
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: {
        direction: 'expense' as const,
        accountId: ASSET_ACCOUNT,
        categoryId,
        amount: { assetId: ASSET, quantity: '0.01' },
        effectiveDate: '2020-01-01',
        tagIds: [id],
      },
    };
    const p = await transactions.preview(request);
    if (!p.ok) throw new Error('bounded tag preview');
    expect(
      (await transactions.commit({ ...request, receipt: p.result.receipt, idempotencyKey: id })).ok,
    ).toBe(true);
  }
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let index = 0; index < 6; index++) {
    const page = await withTenantContext(
      runtime.db,
      { actorId: OWNER, financialSpaceId: SPACE },
      (trx) =>
        readEntryChoices(trx, SPACE, { kind: 'tag', limit: 50, ...(cursor ? { cursor } : {}) }),
    );
    expect(Buffer.byteLength(JSON.stringify(page)) < 900000).toBe(true);
    expect(page.recent).toEqual([]);
    expect(page.matches.every((row) => row.name === name && row.section === 'matches')).toBe(true);
    seen.push(...page.matches.map((row) => row.id));
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  expect(seen).toEqual(ids);
});

it('archives and renames used references while retaining exact history, replay and edit/restore', async () => {
  const { setReferenceConfiguration } = await import('../../src/ledger/reference-configuration.js');
  const { readEntryChoices } = await import('../../src/ledger/entry-choices.js');
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic lifecycle category');
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const command = {
    direction: 'expense' as const,
    accountId: ASSET_ACCOUNT,
    categoryId,
    amount: { assetId: ASSET, quantity: '12.34' },
    effectiveDate: '2020-01-01',
    tags: ['Synthetic lifecycle tag'],
  };
  const ready = await transactions.preview({ ...context, command });
  if (!ready.ok) throw new Error('synthetic reference preview');
  const commit = {
    ...context,
    command,
    receipt: ready.result.receipt,
    idempotencyKey: 'reference-original',
  };
  const saved = await transactions.commit(commit);
  if (!saved.ok) throw new Error('synthetic reference commit');
  const tags = await transactions.tags(OWNER, SPACE, { limit: 10 });
  const tagId = tags!.tags[0]!.id;
  const prior = await transactions.journal(OWNER, SPACE, { limit: 10 });
  const digest = () =>
    withSuperuser(
      database.superuserUrl,
      async (client) =>
        (
          await client.query<{ digest: string }>(
            "SELECT md5(string_agg(to_jsonb(r)::text,'' ORDER BY id)) AS digest FROM public.journal_entry_revisions r UNION ALL SELECT md5(string_agg(to_jsonb(p)::text,'' ORDER BY id)) FROM public.postings p",
          )
        ).rows,
    );
  const snapshot = await digest();
  for (const [kind, id] of [
    ['category', categoryId],
    ['tag', tagId],
  ] as const) {
    await withTenantContext(runtime.db, context, (trx) =>
      setReferenceConfiguration(
        trx,
        createSpacesService({ db: runtime.db, assets: createAssetsService() }),
        {
          ...context,
          kind,
          id,
          expectedVersion: 1,
          idempotencyKey: `archive-${kind}`,
          name: `Renamed ${kind}`,
          archived: true,
        },
        { mechanism: 'owner_session' },
      ),
    );
  }
  expect(await digest()).toEqual(snapshot);
  const after = await transactions.journal(OWNER, SPACE, { limit: 10 });
  expect(after!.summary).toEqual(prior!.summary);
  expect(after!.operations[0]!.tags).toEqual(['Renamed tag']);
  expect(await transactions.commit(commit)).toEqual(saved);
  expect(
    await transactions.preview({ ...context, command: { ...command, tags: [], tagIds: [tagId] } }),
  ).toMatchObject({ ok: false, failure: { kind: 'not_found' } });
  for (const kind of ['tag', 'expense'] as const) {
    const choices = await withTenantContext(runtime.db, context, (trx) =>
      readEntryChoices(trx, SPACE, { kind, limit: 10 }),
    );
    expect([...choices.recent, ...choices.frequent, ...choices.matches]).toEqual([]);
  }
  const edit = {
    entryId: saved.result.journalEntryId,
    expectedRevisionId: saved.result.journalEntryRevisionId,
    action: 'edit' as const,
    transaction: {
      ...command,
      tags: [],
      tagIds: [tagId],
      amount: { assetId: ASSET, quantity: '13.45' },
    },
  };
  const editPreview = await transactions.corrections.preview({ ...context, command: edit });
  if (!editPreview.ok) throw new Error('synthetic reference edit preview');
  const edited = await transactions.corrections.commit({
    ...context,
    command: edit,
    receipt: editPreview.result.receipt,
    idempotencyKey: 'reference-edit',
  });
  if (!edited.ok) throw new Error('synthetic reference edit');
  const remove = {
    entryId: edit.entryId,
    expectedRevisionId: edited.result.journalEntryRevisionId,
    action: 'delete' as const,
  };
  const removal = await transactions.corrections.preview({ ...context, command: remove });
  if (!removal.ok) throw new Error('synthetic reference delete preview');
  const removed = await transactions.corrections.commit({
    ...context,
    command: remove,
    receipt: removal.result.receipt,
    idempotencyKey: 'reference-delete',
  });
  if (!removed.ok) throw new Error('synthetic reference delete');
  const restore = {
    ...remove,
    expectedRevisionId: removed.result.journalEntryRevisionId,
    action: 'restore' as const,
    restoreRevisionId: edited.result.journalEntryRevisionId,
  };
  const restoration = await transactions.corrections.preview({ ...context, command: restore });
  if (!restoration.ok) throw new Error('synthetic reference restore preview');
  expect(
    (
      await transactions.corrections.commit({
        ...context,
        command: restore,
        receipt: restoration.result.receipt,
        idempotencyKey: 'reference-restore',
      })
    ).ok,
  ).toBe(true);
  expect((await transactions.journal(OWNER, SPACE, { limit: 10 }))!.summary).toEqual(
    expect.arrayContaining([expect.objectContaining({ closing: '-13.45' })]),
  );
});

it('selects the active tag when an archived tag shares its exact name', async () => {
  const { categories, transactions } = services();
  const categoryId = await createCategory(
    categories,
    'expense',
    'Synthetic duplicate tag category',
  );
  const archived = '00000000-0000-4000-8000-000000000001',
    active = randomUUID();
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      'INSERT INTO public.tags(id,financial_space_id,name,archived_at) VALUES($1,$2,$3,now()),($4,$2,$3,NULL)',
      [archived, SPACE, 'Shared synthetic tag', active],
    );
  });
  const request = {
    actorId: OWNER,
    financialSpaceId: SPACE,
    command: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '1' },
      effectiveDate: '2020-01-01',
      tags: ['Shared synthetic tag'],
    },
  };
  const ready = await transactions.preview(request);
  expect(ready.ok).toBe(true);
  if (!ready.ok) throw new Error('synthetic duplicate tag preview');
  expect(
    (
      await transactions.commit({
        ...request,
        receipt: ready.result.receipt,
        idempotencyKey: 'duplicate-name',
      })
    ).ok,
  ).toBe(true);
  const operation = (await transactions.journal(OWNER, SPACE, { limit: 10 }))!.operations[0]!;
  const history = await transactions.corrections.history(OWNER, SPACE, operation.id, { limit: 1 });
  expect(history!.revisions[0]!.tags).toEqual([{ id: active, name: 'Shared synthetic tag' }]);
});

it('reconciles per-unit reports and selected export after backdated corrections without changing financial history', async () => {
  const { readPeriodReport, readSelectedExport } = await import('../../src/reporting/journal.js');
  const { categories, transactions } = services();
  const openings = createAccountOpeningsService({
    db: runtime.db,
    spaces: createSpacesService({ db: runtime.db, assets: createAssetsService() }),
    assets: createAssetsService(),
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
    masterKey,
  });
  const owners = {
    assets: createAssetsService(),
    spaces: createSpacesService({ db: runtime.db, assets: createAssetsService() }),
  };
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const expenseId = await createCategory(categories, 'expense', 'Synthetic report expense');
  const incomeId = await createCategory(categories, 'income', 'Synthetic report income');
  const openingRequest = {
    ...context,
    accountId: ASSET_ACCOUNT,
    command: { amount: { assetId: ASSET, quantity: '100' }, effectiveDate: '2019-12-01' },
  };
  const opening = await openings.preview(openingRequest);
  if (!opening.ok || !opening.result.receipt) throw new Error('synthetic report opening');
  expect(
    (
      await openings.commit({
        ...openingRequest,
        receipt: opening.result.receipt,
        idempotencyKey: 'report-opening',
      })
    ).ok,
  ).toBe(true);
  const post = async (
    direction: 'income' | 'expense',
    quantity: string,
    date: string,
    foreign = false,
  ) => {
    const request = {
      ...context,
      command: {
        direction,
        accountId: foreign ? OTHER_ASSET_ACCOUNT : ASSET_ACCOUNT,
        categoryId: direction === 'expense' ? expenseId : incomeId,
        amount: { assetId: foreign ? OTHER_ASSET : ASSET, quantity },
        effectiveDate: date,
        comment: '=SUM(1,2)\n"synthetic export"',
        tags: ['Synthetic export membership'],
      },
    };
    const preview = await transactions.preview(request);
    if (!preview.ok) throw new Error('synthetic report preview');
    const saved = await transactions.commit({
      ...request,
      receipt: preview.result.receipt,
      idempotencyKey: randomUUID(),
    });
    if (!saved.ok) throw new Error('synthetic report commit');
    return saved.result;
  };
  await post('income', '50', '2020-01-10');
  const edited = await post('expense', '12.34', '2020-01-20');
  await post('income', '20', '2020-02-10');
  await post('expense', '7.66', '2020-02-20');
  await post('expense', '9007199254740993.01', '2020-01-20', true);
  const query = { asset_id: ASSET, from: '2020-01-15', to: '2020-02-15', group: 'months' as const };
  const read = (q: import('../../src/ledger/reports.js').JournalReportQuery) =>
    withTenantContext(runtime.db, context, (trx) => readPeriodReport(trx, owners, OWNER, SPACE, q));
  const report = await read(query);
  expect(report?.totals).toEqual({
    opening: '150',
    change: '7.66',
    closing: '157.66',
    income: '20',
    expense: '12.34',
  });
  expect(report?.months).toEqual([
    { month: '2020-01', income: '0', expense: '12.34', change: '-12.34', closing: '137.66' },
    { month: '2020-02', income: '20', expense: '0', change: '20', closing: '157.66' },
  ]);
  const { readAnalysis, resolveAnalysis } = await import('../../src/plugins/reports/analysis.js');
  await seedCurrentMarketQuote();
  try {
    const analysisQuery = { from: '2020-01-15', to: '2020-02-15' };
    const analysis = () =>
      withTenantContext(runtime.db, context, (trx) =>
        readAnalysis(trx, owners.spaces, OWNER, SPACE, analysisQuery),
      ).then(resolveAnalysis);
    const valued = await analysis();
    expect(valued?.totals).toEqual({
      income: '20',
      expense: '4503599627370508.84',
      net: '-4503599627370488.84',
    });
    expect(valued?.unvalued_assets).toEqual([]);
    expect(valued?.categories.find((row) => row.id === expenseId)?.expense).toBe(
      valued?.totals.expense,
    );
    expect(
      (
        await withTenantContext(runtime.db, context, (trx) =>
          readAnalysis(trx, owners.spaces, OWNER, SPACE, { ...analysisQuery, asset_id: ASSET }),
        ).then(resolveAnalysis)
      )?.totals.expense,
    ).toBe('12.34');
    // Expire the disposable public observation; tenant financial history is unchanged.
    await withSuperuser(database.superuserUrl, (client) =>
      client.query("UPDATE market_observations SET observed_at=now()-interval '8 days'"),
    );
    const missing = await analysis();
    expect(missing?.totals.expense).toBe('12.34');
    expect(missing?.unvalued_assets.map((asset) => asset.id)).toEqual([OTHER_ASSET]);
    const original = await transactions.journal(OWNER, SPACE, { limit: 50 });
    const currentSpace = await owners.spaces.readForActor(OWNER, SPACE);
    const changed = await owners.spaces.updateSettings({
      userId: OWNER,
      spaceId: SPACE,
      expectedVersion: currentSpace!.version,
      baseAssetId: OTHER_ASSET,
    });
    expect(changed.ok).toBe(true);
    if (!changed.ok) throw new Error('base currency update failed');
    expect(changed.space.baseAsset.id).toBe(OTHER_ASSET);
    expect(
      (
        await owners.spaces.updateSettings({
          userId: OWNER,
          spaceId: SPACE,
          expectedVersion: currentSpace!.version,
          baseAssetId: ASSET,
        })
      ).ok,
    ).toBe(false);
    expect(await transactions.journal(OWNER, SPACE, { limit: 50 })).toEqual(original);
    const evidence = await withSuperuser(
      database.superuserUrl,
      async (client) =>
        (
          await client.query<{ audits: string; events: string; results: string }>(
            "SELECT (SELECT count(*)::text FROM audit_events WHERE action='space.reporting_currency_updated') AS audits, (SELECT count(*)::text FROM outbox_events WHERE event_type='space.updated') AS events, (SELECT count(*)::text FROM mutation_results WHERE operation_id='updateSpaceSettings') AS results",
          )
        ).rows[0],
    );
    expect(evidence).toEqual({ audits: '1', events: '1', results: '1' });
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "CREATE FUNCTION public.synthetic_reject_currency_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic currency event refusal'; END $$; CREATE TRIGGER synthetic_reject_currency_event BEFORE INSERT ON public.outbox_events FOR EACH ROW EXECUTE FUNCTION public.synthetic_reject_currency_event();",
      ),
    );
    try {
      await expect(
        owners.spaces.updateSettings({
          userId: OWNER,
          spaceId: SPACE,
          expectedVersion: changed.space.version,
          baseAssetId: ASSET,
        }),
      ).rejects.toThrow('synthetic currency event refusal');
      expect(await owners.spaces.readForActor(OWNER, SPACE)).toEqual(changed.space);
      const rolledBack = await withSuperuser(
        database.superuserUrl,
        async (client) =>
          (
            await client.query<{ audits: string; results: string }>(
              "SELECT (SELECT count(*)::text FROM audit_events WHERE action='space.reporting_currency_updated') AS audits, (SELECT count(*)::text FROM mutation_results WHERE operation_id='updateSpaceSettings') AS results",
            )
          ).rows[0],
      );
      expect(rolledBack).toEqual({ audits: '1', results: '1' });
    } finally {
      await withSuperuser(database.superuserUrl, (client) =>
        client.query(
          'DROP TRIGGER synthetic_reject_currency_event ON public.outbox_events; DROP FUNCTION public.synthetic_reject_currency_event();',
        ),
      );
    }

    expect(
      (
        await owners.spaces.updateSettings({
          userId: OWNER,
          spaceId: SPACE,
          expectedVersion: changed.space.version,
          baseAssetId: ASSET,
        })
      ).ok,
    ).toBe(true);
  } finally {
    // Synthetic public reference data is owned by this disposable test database.
    await withSuperuser(database.superuserUrl, (client) =>
      client.query('DELETE FROM market_observations'),
    );
  }
  expect((await read({ ...query, group: 'categories' }))?.categories).toEqual([
    { id: expenseId, name: 'Synthetic report expense', expense: '12.34' },
  ]);
  expect((await read({ ...query, category_id: expenseId }))?.totals).toEqual({
    opening: '0',
    change: '-12.34',
    closing: '-12.34',
    income: '0',
    expense: '12.34',
  });
  const reportTag = await withTenantContext(runtime.db, context, (trx) =>
    trx
      .selectFrom('tags')
      .select('id')
      .where('financial_space_id', '=', SPACE)
      .where('name', '=', 'Synthetic export membership')
      .executeTakeFirstOrThrow(),
  );
  expect((await read({ ...query, tag_id: reportTag.id }))?.totals).toEqual({
    opening: '50',
    change: '7.66',
    closing: '57.66',
    income: '20',
    expense: '12.34',
  });
  expect((await read({ ...query, tag_id: reportTag.id, category_id: incomeId }))?.months).toEqual([
    { month: '2020-02', income: '20', expense: '0', change: '20', closing: '70' },
  ]);
  expect((await read({ ...query, tag_id: randomUUID() }))?.totals).toEqual({
    opening: '0',
    change: '0',
    closing: '0',
    income: '0',
    expense: '0',
  });
  expect((await read({ ...query, asset_id: OTHER_ASSET }))?.totals.expense).toBe(
    '9007199254740993.01',
  );
  expect(await read({ ...query, asset_id: FOREIGN_ASSET })).toBeUndefined();
  expect(await read({ ...query, account_id: FOREIGN_ACCOUNT })).toBeUndefined();
  const selection = { asset_id: ASSET, from: query.from, to: query.to, limit: 1 };
  const first = await withTenantContext(runtime.db, context, (trx) =>
    readSelectedExport(trx, owners, OWNER, SPACE, selection),
  );
  expect(first?.next_cursor).not.toBeNull();
  const second = await withTenantContext(runtime.db, context, (trx) =>
    readSelectedExport(trx, owners, OWNER, SPACE, {
      ...selection,
      cursor: first!.next_cursor!,
      ledger_version: first!.ledger_version,
      selection_version: first!.selection_version,
    }),
  );
  expect(second?.next_cursor).toBeNull();
  const journal = await transactions.journal(OWNER, SPACE, { ...selection, limit: 50 });
  expect([...first!.operations, ...second!.operations]).toEqual(journal!.operations);
  expect(journal!.summary[0]).toMatchObject(report!.totals);
  let revision = edited.journalEntryRevisionId;
  const correct = async (
    command: import('../../src/ledger/corrections.js').JournalCorrectionCommand,
  ) => {
    const request = { ...context, command };
    const preview = await transactions.corrections.preview(request);
    if (!preview.ok) throw new Error('synthetic report correction preview');
    const result = await transactions.corrections.commit({
      ...request,
      receipt: preview.result.receipt,
      idempotencyKey: randomUUID(),
    });
    if (!result.ok) throw new Error('synthetic report correction commit');
    revision = result.result.journalEntryRevisionId;
  };
  await correct({
    entryId: edited.journalEntryId,
    expectedRevisionId: revision,
    action: 'edit',
    transaction: {
      direction: 'expense',
      accountId: ASSET_ACCOUNT,
      categoryId: expenseId,
      amount: { assetId: ASSET, quantity: '2.34' },
      effectiveDate: '2020-01-05',
    },
  });
  expect((await read(query))?.totals).toEqual({
    opening: '147.66',
    change: '20',
    closing: '167.66',
    income: '20',
    expense: '0',
  });
  await expect(read({ ...query, ledger_version: report!.ledger_version })).rejects.toMatchObject({
    code: 'precondition_failed',
  });
  await expect(
    withTenantContext(runtime.db, context, (trx) =>
      readSelectedExport(trx, owners, OWNER, SPACE, {
        ...selection,
        cursor: first!.next_cursor!,
        ledger_version: first!.ledger_version,
        selection_version: first!.selection_version,
      }),
    ),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  await correct({ entryId: edited.journalEntryId, expectedRevisionId: revision, action: 'delete' });
  expect((await read(query))?.totals.closing).toBe('170');
  await correct({
    entryId: edited.journalEntryId,
    expectedRevisionId: revision,
    action: 'restore',
    restoreRevisionId: edited.journalEntryRevisionId,
  });
  expect((await read(query))?.totals).toEqual(report!.totals);
  const { setReferenceConfiguration } = await import('../../src/ledger/reference-configuration.js');
  await withTenantContext(runtime.db, context, (trx) =>
    setReferenceConfiguration(
      trx,
      owners.spaces,
      {
        ...context,
        kind: 'category',
        id: expenseId,
        expectedVersion: 1,
        idempotencyKey: 'archive-report-category',
        archived: true,
      },
      { mechanism: 'owner_session' },
    ),
  );
  expect((await read({ ...query, group: 'categories' }))?.categories[0]?.expense).toBe('12.34');
  // Configuration edits do not allocate a financial version, but text matching
  // must still retain the same membership across every exported page.
  for (const kind of ['category', 'tag'] as const) {
    const text = kind === 'category' ? 'Synthetic report expense' : 'Synthetic export membership';
    const filter = kind === 'category' ? { search: text } : { tag: text };
    const exportQuery = { asset_id: ASSET, ...filter, limit: 1 };
    const start = await withTenantContext(runtime.db, context, (trx) =>
      readSelectedExport(trx, owners, OWNER, SPACE, exportQuery),
    );
    expect(start!.next_cursor).not.toBeNull();
    const stableQuery = { asset_id: ASSET, category_id: expenseId, limit: 1 };
    const stable = await withTenantContext(runtime.db, context, (trx) =>
      readSelectedExport(trx, owners, OWNER, SPACE, stableQuery),
    );
    const history = await transactions.corrections.history(OWNER, SPACE, start!.operations[0]!.id, {
      limit: 1,
    });
    const id = kind === 'category' ? expenseId : history!.revisions[0]!.tags[0]!.id;
    await withTenantContext(runtime.db, context, (trx) =>
      setReferenceConfiguration(
        trx,
        owners.spaces,
        {
          ...context,
          kind,
          id,
          expectedVersion: kind === 'category' ? 2 : 1,
          name: `Renamed synthetic export ${kind}`,
          archived: kind === 'category',
          idempotencyKey: `export-rename-${kind}`,
        },
        { mechanism: 'owner_session' },
      ),
    );
    await expect(
      withTenantContext(runtime.db, context, (trx) =>
        readSelectedExport(trx, owners, OWNER, SPACE, {
          ...exportQuery,
          cursor: start!.next_cursor!,
          ledger_version: start!.ledger_version,
          selection_version: start!.selection_version,
        }),
      ),
    ).rejects.toMatchObject({ code: 'precondition_failed' });
    const continued = await withTenantContext(runtime.db, context, (trx) =>
      readSelectedExport(trx, owners, OWNER, SPACE, {
        ...stableQuery,
        cursor: stable!.next_cursor!,
        ledger_version: stable!.ledger_version,
        selection_version: stable!.selection_version,
      }),
    );
    expect(continued!.operations).toHaveLength(1);
    expect(continued!.ledger_version).toBe(start!.ledger_version);
  }
});

it('pages complete category and monthly reports without resetting cumulative closing balances', async () => {
  const { readPeriodReport } = await import('../../src/reporting/journal.js');
  const { categories, transactions } = services();
  const owners = {
    assets: createAssetsService(),
    spaces: createSpacesService({ db: runtime.db, assets: createAssetsService() }),
  };
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  for (let index = 0; index < 51; index++) {
    const category = await categories.create({
      ...context,
      direction: 'expense',
      name: `Synthetic report page ${index}`,
      idempotencyKey: `report-category-${index}`,
    });
    if (!category.ok) throw new Error('synthetic report category');
    const categoryId = category.result.id;
    const date = new Date(Date.UTC(2010, index, 1)).toISOString().slice(0, 10);
    const request = {
      ...context,
      command: {
        direction: 'expense' as const,
        categoryId,
        accountId: ASSET_ACCOUNT,
        amount: { assetId: ASSET, quantity: '1' },
        effectiveDate: date,
      },
    };
    const preview = await transactions.preview(request);
    if (!preview.ok) throw new Error('synthetic paged report preview');
    expect(
      (
        await transactions.commit({
          ...request,
          receipt: preview.result.receipt,
          idempotencyKey: `report-page-${index}`,
        })
      ).ok,
    ).toBe(true);
  }
  for (const group of ['categories', 'months'] as const) {
    const read = (cursor?: string, ledger_version?: string) =>
      withTenantContext(runtime.db, context, (trx) =>
        readPeriodReport(trx, owners, OWNER, SPACE, {
          group,
          asset_id: ASSET,
          cursor,
          ledger_version,
        }),
      );
    const first = await read();
    expect(first![group]).toHaveLength(50);
    expect(first?.totals).toMatchObject({ closing: '-51', expense: '51' });
    const last = await read(first!.next_cursor!, first!.ledger_version);
    expect(last![group]).toHaveLength(1);
    expect(last?.next_cursor).toBeNull();
    if (group === 'months')
      expect(last?.months[0]).toMatchObject({ month: '2014-03', change: '-1', closing: '-51' });
  }
});

it('preserves optional choices through revisions and filters joint current ownership without multiplying money', async () => {
  const { setPerson, setTransactionField, setOwners, readOwners, listHousehold } =
    await import('../../src/ledger/household.js');
  const { setStructure, setAccountWallet } = await import('../../src/ledger/structure.js');
  const { readRevisionFields, readRevisionParticipant } =
    await import('../../src/ledger/transaction-fields.js');
  const { readJournalReport } = await import('../../src/ledger/reports.js');
  const { categories, transactions } = services();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const auth = { mechanism: 'owner_session' as const };
  const person = randomUUID(),
    other = randomUUID(),
    field = randomUUID(),
    option = randomUUID(),
    alternative = randomUUID(),
    wallet = randomUUID();
  const config = (id: string, expectedVersion = 0) => ({
    ...context,
    id,
    expectedVersion,
    idempotencyKey: randomUUID(),
  });
  const inSpace = <T>(fn: (trx: import('kysely').Transaction<DatabaseSchema>) => Promise<T>) =>
    withTenantContext(runtime.db, context, fn);
  const definition = {
    name: 'Synthetic necessity',
    archived: false,
    applies_to: ['expense' as const],
    options: [
      { id: option, name: 'Necessary', archived: false },
      { id: alternative, name: 'Optional', archived: false },
    ],
  };
  const first = config(field);
  await inSpace(async (trx) => {
    await setPerson(trx, spaces, config(person), { name: 'Synthetic Alex', archived: false }, auth);
    await setPerson(trx, spaces, config(other), { name: 'Synthetic Sam', archived: false }, auth);
    await setTransactionField(trx, spaces, first, definition, auth);
    await setStructure(
      trx,
      spaces,
      config(wallet),
      {
        kind: 'wallet',
        value: { name: 'Synthetic joint wallet', archived: false, kind: 'cash', service_id: null },
      },
      auth,
    );
    await setOwners(trx, spaces, config(wallet, 1), 'wallet', [person, other], auth);
    await setAccountWallet(trx, spaces, { ...config(ASSET_ACCOUNT, 1), walletId: wallet }, auth);
  });
  expect(await inSpace((trx) => readOwners(trx, SPACE, 'account', ASSET_ACCOUNT))).toMatchObject({
    person_ids: [person, other].sort(),
    inherited_from_wallet: wallet,
  });
  await expect(
    inSpace((trx) => setOwners(trx, spaces, config(ASSET_ACCOUNT, 2), 'account', [person], auth)),
  ).rejects.toMatchObject({ code: 'validation_failed' });
  await expect(
    inSpace((trx) =>
      setOwners(trx, spaces, config(LIABILITY_ACCOUNT, 1), 'account', [randomUUID()], auth),
    ),
  ).rejects.toMatchObject({ code: 'not_found' });
  expect(
    (
      await withTenantContext(runtime.db, { ...context, financialSpaceId: FOREIGN_SPACE }, (trx) =>
        listHousehold(trx, FOREIGN_SPACE),
      )
    ).fields,
  ).toEqual([]);
  const categoryId = await createCategory(categories, 'expense', 'Synthetic field category');
  const financial = {
    direction: 'expense' as const,
    accountId: ASSET_ACCOUNT,
    categoryId,
    amount: { assetId: ASSET, quantity: '12.34' },
    effectiveDate: '2020-01-02',
  };
  const foreignPerson = randomUUID();
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO public.assets
         (id, financial_space_id, code, kind, decimal_places, display_precision)
       VALUES ($1, $2, 'GBP', 'fiat', 2, 2)`,
      [FOREIGN_ASSET, FOREIGN_SPACE],
    );
    await client.query(
      `INSERT INTO public.financial_spaces
         (id, name, base_asset_id, timezone, default_locale, archived_at)
       VALUES ($1, 'Foreign synthetic space', $2, 'UTC', 'en', now())`,
      [FOREIGN_SPACE, FOREIGN_ASSET],
    );
    await client.query(
      "INSERT INTO household_people(id, financial_space_id, name, version) VALUES ($1, $2, 'Synthetic foreign participant', 1)",
      [foreignPerson, FOREIGN_SPACE],
    );
    await client.query('COMMIT');
  });
  expect(
    await transactions.preview({
      ...context,
      command: { ...financial, participantId: foreignPerson },
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'not_found' } });
  const command = {
    ...financial,
    participantId: other,
    customFields: [{ field_id: field, option_id: option }],
  };
  expect(
    await transactions.preview({
      ...context,
      command: { ...command, customFields: [...command.customFields, ...command.customFields] },
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'validation_failed' } });
  expect(
    await transactions.preview({
      ...context,
      command: { ...command, customFields: [{ field_id: field, option_id: randomUUID() }] },
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'not_found' } });
  expect(
    await transactions.preview({
      ...context,
      command: { ...command, participantId: randomUUID() },
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'not_found' } });
  const p = await transactions.preview({ ...context, command });
  if (!p.ok) throw new Error('synthetic field preview failed');
  expect(
    await transactions.commit({
      ...context,
      command: { ...command, participantId: person },
      receipt: p.result.receipt,
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'preview_receipt_invalid' } });

  expect(
    await transactions.commit({
      ...context,
      command: { ...command, customFields: [{ field_id: field, option_id: alternative }] },
      receipt: p.result.receipt,
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'preview_receipt_invalid' } });
  const key = randomUUID();
  const made = await transactions.commit({
    ...context,
    command,
    receipt: p.result.receipt,
    idempotencyKey: key,
  });
  if (!made.ok) throw new Error('synthetic field commit failed');
  const original = made.result.journalEntryRevisionId,
    entryId = made.result.journalEntryId;
  const selected = await transactions.journal(OWNER, SPACE, {
    limit: 10,
    person_id: person,
    field_id: field,
    option_id: option,
  });
  expect(selected?.operations).toHaveLength(1);
  expect(selected?.operations[0]?.participant).toEqual({ id: other, name: 'Synthetic Sam' });
  expect(selected?.operations[0]?.custom_fields).toEqual([
    { field_id: field, option_id: option, field_name: definition.name, option_name: 'Necessary' },
  ]);
  expect(selected?.summary[0]?.expense).toBe('12.34');
  const report = await inSpace((trx) =>
    readJournalReport(trx, SPACE, {
      asset_id: ASSET,
      group: 'categories',
      person_id: person,
      field_id: field,
      option_id: option,
    }),
  );
  expect(report?.totals.expense).toBe('1234');
  const archived = {
    ...definition,
    options: definition.options.map((o) => ({ ...o, archived: true })),
  };
  await inSpace((trx) => setTransactionField(trx, spaces, config(field, 1), archived, auth));
  await inSpace((trx) =>
    setPerson(trx, spaces, config(other, 1), { name: 'Synthetic Sam', archived: true }, auth),
  );
  expect(
    await transactions.preview({ ...context, command: { ...financial, participantId: other } }),
  ).toMatchObject({
    ok: false,
    failure: { kind: 'validation_failed', fields: ['participant_id'] },
  });

  await inSpace((trx) => setTransactionField(trx, spaces, first, definition, auth)); // Exact replay is not a stale overwrite.
  expect(
    await transactions.commit({ ...context, command, receipt: 'expired', idempotencyKey: key }),
  ).toEqual(made);
  expect(await transactions.preview({ ...context, command })).toMatchObject({
    ok: false,
    failure: { kind: 'validation_failed' },
  });
  await expect(
    inSpace((trx) =>
      setTransactionField(
        trx,
        spaces,
        config(field, 2),
        { ...archived, name: 'Changed meaning' },
        auth,
      ),
    ),
  ).rejects.toMatchObject({ code: 'validation_failed' });
  let current = original;
  async function correct(
    action: 'edit' | 'delete' | 'restore',
    customFields?: { field_id: string; option_id: string }[],
    participantId?: string | null,
  ) {
    const change = {
      entryId,
      expectedRevisionId: current,
      action,
      ...(action === 'restore'
        ? { restoreRevisionId: original }
        : action === 'edit'
          ? {
              transaction: {
                ...financial,
                ...(customFields === undefined ? {} : { customFields }),
                ...(participantId === undefined ? {} : { participantId }),
              },
            }
          : {}),
    };
    const ready = await transactions.corrections.preview({ ...context, command: change });
    if (!ready.ok) throw new Error('synthetic field correction preview failed');
    const result = await transactions.corrections.commit({
      ...context,
      command: change,
      receipt: ready.result.receipt,
      idempotencyKey: randomUUID(),
    });
    if (!result.ok) throw new Error('synthetic field correction commit failed');
    current = result.result.journalEntryRevisionId;
    return inSpace((trx) => readRevisionFields(trx, SPACE, current));
  }
  expect(await correct('edit')).toHaveLength(1);
  expect(await inSpace((trx) => readRevisionParticipant(trx, SPACE, current))).toEqual({
    id: other,
    name: 'Synthetic Sam',
  });
  await correct('edit', undefined, null);
  expect(await inSpace((trx) => readRevisionParticipant(trx, SPACE, current))).toBeNull();
  expect(await correct('edit', [])).toEqual([]);
  expect(await correct('delete')).toEqual([]);
  expect(await correct('restore')).toHaveLength(1);
  expect(await inSpace((trx) => readRevisionParticipant(trx, SPACE, current))).toEqual({
    id: other,
    name: 'Synthetic Sam',
  });
  expect(
    await withTenantContext(runtime.db, { ...context, financialSpaceId: FOREIGN_SPACE }, (trx) =>
      readRevisionParticipant(trx, FOREIGN_SPACE, original),
    ),
  ).toBeNull();
  expect(await inSpace((trx) => readRevisionFields(trx, SPACE, original))).toHaveLength(1);
  await expect(
    inSpace((trx) =>
      trx
        .insertInto('journal_revision_fields')
        .values({
          financial_space_id: SPACE,
          revision_id: original,
          field_id: field,
          option_id: alternative,
        })
        .execute(),
    ),
  ).rejects.toMatchObject({ code: '23514' });
  await inSpace((trx) =>
    setPerson(trx, spaces, config(other, 2), { name: 'Synthetic Sam', archived: false }, auth),
  );
  // Ownership moves change selection, not journal money or identity.
  await inSpace((trx) => setOwners(trx, spaces, config(wallet, 2), 'wallet', [other], auth));
  expect(
    (await transactions.journal(OWNER, SPACE, { limit: 10, person_id: person }))?.operations,
  ).toHaveLength(0);
  expect(
    (await transactions.journal(OWNER, SPACE, { limit: 10, person_id: other }))?.summary[0]
      ?.expense,
  ).toBe('12.34');
  expect((await transactions.journal(OWNER, SPACE, { limit: 10 }))?.summary[0]?.expense).toBe(
    '12.34',
  );
});

it('binds optional fields on FX transfer preview, exact replay and correction with atomic rollback', async () => {
  const { setTransactionField, setPerson } = await import('../../src/ledger/household.js');
  const { readRevisionFields, readRevisionParticipant } =
    await import('../../src/ledger/transaction-fields.js');
  const assets = createAssetsService(),
    spaces = createSpacesService({ db: runtime.db, assets });
  const transfers = createTransfersService({
    db: runtime.db,
    spaces,
    assets,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
    masterKey,
  });
  const { transactions } = services();
  const context = { actorId: OWNER, financialSpaceId: SPACE },
    person = randomUUID(),
    field = randomUUID(),
    option = randomUUID();
  await withTenantContext(runtime.db, context, (trx) =>
    setTransactionField(
      trx,
      spaces,
      { ...context, id: field, expectedVersion: 0, idempotencyKey: randomUUID() },
      {
        name: 'Synthetic transfer purpose',
        archived: false,
        applies_to: ['transfer'],
        options: [{ id: option, name: 'Synthetic saving', archived: false }],
      },
      { mechanism: 'owner_session' },
    ),
  );
  await withTenantContext(runtime.db, context, (trx) =>
    setPerson(
      trx,
      spaces,
      { ...context, id: person, expectedVersion: 0, idempotencyKey: randomUUID() },
      { name: 'Synthetic transfer participant', archived: false },
      { mechanism: 'owner_session' },
    ),
  );
  const command = {
    participantId: person,
    sourceAccountId: ASSET_ACCOUNT,
    destinationAccountId: OTHER_ASSET_ACCOUNT,
    sourceAmount: { assetId: ASSET, quantity: '12.34' },
    destinationAmount: { assetId: OTHER_ASSET, quantity: '10' },
    effectiveDate: '2020-01-01',
    customFields: [{ field_id: field, option_id: option }],
  };
  const ready = await transfers.preview({ ...context, command });
  if (!ready.ok) throw new Error('synthetic transfer preview failed');
  expect(
    await transfers.commit({
      ...context,
      command: { ...command, participantId: null },
      receipt: ready.result.receipt,
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'preview_receipt_invalid' } });
  expect(
    await transfers.commit({
      ...context,
      command: { ...command, customFields: [] },
      receipt: ready.result.receipt,
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'preview_receipt_invalid' } });
  const key = randomUUID(),
    made = await transfers.commit({
      ...context,
      command,
      receipt: ready.result.receipt,
      idempotencyKey: key,
    });
  if (!made.ok) throw new Error('synthetic transfer commit failed');
  expect(
    await transfers.commit({ ...context, command, receipt: 'expired', idempotencyKey: key }),
  ).toEqual(made);
  const change = {
    entryId: made.result.journalEntryId,
    expectedRevisionId: made.result.journalEntryRevisionId,
    action: 'edit' as const,
    transfer: { ...command, participantId: null, customFields: [] },
  };
  const p = await transactions.corrections.preview({ ...context, command: change });
  if (!p.ok) throw new Error('synthetic transfer correction preview failed');
  const broken = services({
    outbox: {
      append() {
        throw new Error('synthetic outbox refusal');
      },
    },
  });
  const before = await producerCounts();
  await expect(
    broken.transactions.corrections.commit({
      ...context,
      command: change,
      receipt: p.result.receipt,
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toThrow('synthetic outbox refusal');
  expect(await producerCounts()).toEqual(before);
  expect(
    await withTenantContext(runtime.db, context, (trx) =>
      readRevisionParticipant(trx, SPACE, made.result.journalEntryRevisionId),
    ),
  ).toEqual({ id: person, name: 'Synthetic transfer participant' });
  const corrected = await transactions.corrections.commit({
    ...context,
    command: change,
    receipt: p.result.receipt,
    idempotencyKey: randomUUID(),
  });
  if (!corrected.ok) throw new Error('synthetic transfer correction failed');
  expect(
    await withTenantContext(runtime.db, context, (trx) =>
      readRevisionParticipant(trx, SPACE, corrected.result.journalEntryRevisionId),
    ),
  ).toBeNull();
  expect(
    await withTenantContext(runtime.db, context, (trx) =>
      readRevisionFields(trx, SPACE, corrected.result.journalEntryRevisionId),
    ),
  ).toEqual([]);
  expect(
    await withTenantContext(runtime.db, context, (trx) =>
      readRevisionFields(trx, SPACE, made.result.journalEntryRevisionId),
    ),
  ).toHaveLength(1);
});

async function compareCategorySummary(categoryId: string, day: string) {
  const { readJournal } = await import('../../src/ledger/workspace.js');
  const { configureLedgerReadProjections, readProjectionReady } =
    await import('../../src/ledger/read-projections.js');
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  return withTenantContext(runtime.db, context, async (trx) => {
    expect(await readProjectionReady(trx, SPACE)).toBe(true);
    const read = () =>
      readJournal(
        trx,
        SPACE,
        {
          category_id: categoryId,
          from: day,
          to: day,
          limit: 1,
        },
        createAssetsService(),
        { summary: true, valueSummary: true },
      );
    const ready = await read();
    configureLedgerReadProjections(trx, false);
    expect(ready).toEqual(await read());
    return ready.summary.find((row) => row.asset.id === ASSET);
  });
}

it('keeps itemized revision history and exact category reports without duplicating the account flow', async () => {
  const { readJournalReport } = await import('../../src/ledger/reports.js');
  const { categories, transactions } = services();
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const a = await categories.create({
    ...context,
    name: 'Synthetic item food',
    direction: 'expense',
    idempotencyKey: 'item-food',
  });
  const b = await categories.create({
    ...context,
    name: 'Synthetic item household',
    direction: 'expense',
    idempotencyKey: 'item-household',
  });
  if (!a.ok || !b.ok) throw new Error('synthetic categories');
  const items = [
    { name: 'Synthetic food', amount: '6' },
    {
      name: 'Synthetic soap',
      amount: '10',
      category_id: b.result.id,
      quantity: '2',
      unit_price: '6',
      discount: '2',
    },
  ];
  const command = {
    direction: 'expense' as const,
    accountId: ASSET_ACCOUNT,
    categoryId: a.result.id,
    amount: { assetId: ASSET, quantity: '30' },
    effectiveDate: '2020-01-01',
    items,
  };
  const p = await transactions.preview({ ...context, command });
  if (!p.ok) throw new Error('synthetic items preview');
  expect(
    p.result.consequences
      .filter((c) => c.leg === 'category')
      .map((c) => c.quantity)
      .sort(),
  ).toEqual(['10', '20']);
  const request = {
    ...context,
    command,
    receipt: p.result.receipt,
    idempotencyKey: 'itemized-create',
  };
  const saved = await transactions.commit(request);
  if (!saved.ok) throw new Error('synthetic item commit');
  const { readProjectionContributions } =
    await import('../../src/ledger/projection-contributions.js');
  const contribution = await withTenantContext(runtime.db, context, (trx) =>
    readProjectionContributions(trx, SPACE, [saved.result.journalEntryRevisionId]),
  );
  expect(contribution.accounts).toHaveLength(3);
  expect(
    contribution.flows,
    'category-flow maintenance must stay linear in item allocations and exclude immutable system accounts',
  ).toHaveLength(2);
  expect(contribution.flows.map((r) => ({ account: r.account_id, quantity: r.quantity }))).toEqual(
    expect.arrayContaining([
      { account: ASSET_ACCOUNT, quantity: '-2000' },
      { account: ASSET_ACCOUNT, quantity: '-1000' },
    ]),
  );
  expect(await transactions.commit(request)).toEqual(saved);
  const readReport = () =>
    withTenantContext(runtime.db, context, (trx) =>
      readJournalReport(trx, SPACE, { asset_id: ASSET, group: 'categories' }),
    );
  const report = await readReport();
  expect(report!.totals.expense).toBe('3000');
  expect(report!.categories).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: a.result.id, expense: '2000' }),
      expect.objectContaining({ id: b.result.id, expense: '1000' }),
    ]),
  );
  expect(
    (await transactions.journal(OWNER, SPACE, { limit: 10, category_id: b.result.id }))!.operations,
  ).toHaveLength(1);
  // A matching item selects the entire purchase for the journal, even
  // though the category report allocates only 10 to this category.
  expect(await compareCategorySummary(b.result.id, command.effectiveDate)).toMatchObject({
    expense: '30',
    matching_change: '-30',
    change: '-30',
  });
  const plain: Omit<typeof command, 'items'> & { items?: typeof command.items } = { ...command };
  delete plain.items;
  const edit = {
    entryId: saved.result.journalEntryId,
    expectedRevisionId: saved.result.journalEntryRevisionId,
    action: 'edit' as const,
    transaction: { ...plain, comment: 'Synthetic hidden detail edit' },
  };
  const ep = await transactions.corrections.preview({ ...context, command: edit });
  if (!ep.ok) throw new Error('synthetic edit preview');
  const edited = await transactions.corrections.commit({
    ...context,
    command: edit,
    receipt: ep.result.receipt,
    idempotencyKey: 'item-edit',
  });
  if (!edited.ok) throw new Error('synthetic edit');
  expect((await transactions.journal(OWNER, SPACE, { limit: 10 }))!.operations[0]!.items).toEqual(
    items,
  );
  const remove = {
    entryId: edit.entryId,
    expectedRevisionId: edited.result.journalEntryRevisionId,
    action: 'delete' as const,
  };
  const dp = await transactions.corrections.preview({ ...context, command: remove });
  if (!dp.ok) throw new Error('synthetic delete preview');
  const deleted = await transactions.corrections.commit({
    ...context,
    command: remove,
    receipt: dp.result.receipt,
    idempotencyKey: 'item-delete',
  });
  if (!deleted.ok) throw new Error('synthetic delete');
  expect((await readReport())!.totals.expense).toBe('0');
  const restore = {
    ...remove,
    expectedRevisionId: deleted.result.journalEntryRevisionId,
    action: 'restore' as const,
    restoreRevisionId: saved.result.journalEntryRevisionId,
  };
  const rp = await transactions.corrections.preview({ ...context, command: restore });
  if (!rp.ok) throw new Error('synthetic restore preview');
  const restored = await transactions.corrections.commit({
    ...context,
    command: restore,
    receipt: rp.result.receipt,
    idempotencyKey: 'item-restore',
  });
  if (!restored.ok) throw new Error('synthetic restore');
  expect((await transactions.journal(OWNER, SPACE, { limit: 10 }))!.operations[0]!.items).toEqual(
    items,
  );
  expect((await readReport())!.categories).toEqual(report!.categories);
  await expect(
    withTenantContext(runtime.db, context, (trx) =>
      trx
        .insertInto('journal_revision_items')
        .values({
          financial_space_id: SPACE,
          revision_id: restored.result.journalEntryRevisionId,
          item_index: 2,
          asset_id: ASSET,
          name: 'Synthetic forbidden append',
          amount_atoms: '1',
          category_id: null,
          quantity: null,
          unit: null,
          unit_price_atoms: null,
          discount_atoms: null,
        })
        .execute(),
    ),
  ).rejects.toThrow();
  const clear = {
    ...edit,
    expectedRevisionId: restored.result.journalEntryRevisionId,
    transaction: { ...plain, items: [] },
  };
  const cp = await transactions.corrections.preview({ ...context, command: clear });
  if (!cp.ok) throw new Error('synthetic clear preview');
  expect(
    (
      await transactions.corrections.commit({
        ...context,
        command: clear,
        receipt: cp.result.receipt,
        idempotencyKey: 'item-clear',
      })
    ).ok,
  ).toBe(true);
  expect((await transactions.journal(OWNER, SPACE, { limit: 10 }))!.operations[0]!.items).toEqual(
    [],
  );
});

it('rejects cross-space item categories before producing financial state', async () => {
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic item isolation');
  const result = await transactions.preview({
    actorId: OWNER,
    financialSpaceId: SPACE,
    command: {
      direction: 'expense',
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '1' },
      effectiveDate: '2020-01-01',
      items: [{ name: 'Synthetic foreign item', amount: '1', category_id: FOREIGN_CATEGORY }],
    },
  });
  expect(result).toEqual({ ok: false, failure: { kind: 'not_found' } });
  expect((await transactions.journal(OWNER, SPACE, { limit: 10 }))!.operations).toEqual([]);
});

it('isolates display settings by actor and space and rejects simultaneous changes to one version', async () => {
  const { readSpaceDisplay, updateSpaceDisplay } =
    await import('../../src/access/display-preferences.js');
  const read = (actor: string, space: string) =>
    withTenantContext(runtime.db, { actorId: actor, financialSpaceId: space }, (trx) =>
      readSpaceDisplay(trx, actor, space),
    );
  const change = (pageSize: 25 | 100) =>
    withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
      updateSpaceDisplay(trx, OWNER, SPACE, { expected_version: 0, journal: { pageSize } }),
    );
  const results = await Promise.allSettled([change(25), change(100)]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((r) => r.status === 'rejected')?.reason).toMatchObject({
    code: 'precondition_failed',
  });
  const display = await read(OWNER, SPACE);
  expect(display.version).toBe(1);
  expect([25, 100]).toContain(display.journal?.pageSize);
  const updated = await withTenantContext(
    runtime.db,
    { actorId: OWNER, financialSpaceId: SPACE },
    (trx) =>
      updateSpaceDisplay(trx, OWNER, SPACE, {
        expected_version: 1,
        account_groups: { property: true },
      }),
  );
  expect(updated).toEqual({ ...display, version: 2, account_groups: { property: true } });
  expect(await read(OWNER, FOREIGN_SPACE)).toEqual({ version: 0 });
  expect(await read(randomUUID(), SPACE)).toEqual({ version: 0 });
});

it('defaults optional features off and preserves omitted flags during locale changes with stale-write protection', async () => {
  const { createPreferencesService } = await import('../../src/access/preferences.js');
  const preferences = createPreferencesService(runtime.db);
  const before = await preferences.read(OWNER);
  expect(before).toMatchObject({
    transactionItemization: false,
    quick_undo: false,
    historical_rates: false,
    fx_fees: false,
    category_appearance: false,
    journal_url_state: false,
  });
  const enabled = await preferences.write(OWNER, 'en', before.version, true, {
    quick_undo: true,
    historical_rates: true,
    fx_fees: true,
    category_appearance: true,
    journal_url_state: true,
  });
  if (!enabled.ok) throw new Error('synthetic preference');
  const localized = await preferences.write(OWNER, 'ru', enabled.preferences.version);
  if (!localized.ok) throw new Error('synthetic locale');
  expect(localized.preferences).toMatchObject({
    transactionItemization: true,
    quick_undo: true,
    historical_rates: true,
    fx_fees: true,
    category_appearance: true,
    journal_url_state: true,
  });
  expect(
    await preferences.write(OWNER, 'en', before.version, false, { quick_undo: false }),
  ).toEqual({
    ok: false,
    failure: 'precondition_failed',
  });
  const disabled = await preferences.write(OWNER, 'ru', localized.preferences.version, false, {
    quick_undo: false,
  });
  if (!disabled.ok) throw new Error('synthetic preference disable');
  expect(disabled.preferences).toMatchObject({
    transactionItemization: false,
    quick_undo: false,
    fx_fees: true,
    journal_url_state: true,
  });
  expect(await preferences.read(OWNER)).toEqual(disabled.preferences);
});

it('stores account appearance independently and preserves it on partial and stale updates', async () => {
  const { createPreferencesService } = await import('../../src/access/preferences.js');
  const preferences = createPreferencesService(runtime.db);
  const initial = await preferences.read(OWNER);
  expect(initial.appearance).toBeNull();
  const appearance = { mode: 'dark', theme: 'indigo', layout: 'summary-first' } as const;
  const saved = await preferences.write(
    OWNER,
    'en',
    initial.version,
    undefined,
    {},
    undefined,
    appearance,
  );
  if (!saved.ok) throw new Error('synthetic appearance');
  expect((await preferences.read(OWNER)).appearance).toEqual(appearance);
  const localized = await preferences.write(OWNER, 'ru', saved.preferences.version);
  if (!localized.ok) throw new Error('synthetic locale');
  expect(localized.preferences.appearance).toEqual(appearance);
  expect(
    await preferences.write(OWNER, 'en', saved.preferences.version, undefined, {}, undefined, null),
  ).toEqual({ ok: false, failure: 'precondition_failed' });
  expect((await preferences.read(OWNER)).appearance).toEqual(appearance);
  const cleared = await preferences.write(
    OWNER,
    'ru',
    localized.preferences.version,
    undefined,
    {},
    undefined,
    null,
  );
  expect(cleared).toMatchObject({ ok: true, preferences: { appearance: null, uiLocale: 'ru' } });
  expect((await preferences.read(OWNER)).appearance).toBeNull();
});

it('stores exact manual rates with replay, ownership and version protection without changing postings', async () => {
  const { setAssetRate, readRateConfigurations, rateConfiguration } =
    await import('../../src/assets/rates.js');
  const { readValuation, resolveValuation } = await import('../../src/reporting/valuation.js');
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const other = await withTenantContext(runtime.db, context, (trx) =>
    assets.resolveAssetDefinition(trx, {
      financialSpaceId: SPACE,
      definition: {
        code: 'USD',
        kind: 'fiat',
        decimalPlaces: 2,
        displayPrecision: 2,
        network: null,
        contractAddress: null,
      },
    }),
  );
  if (!other.ok) throw new Error('synthetic currency');
  const command = {
    ...context,
    id: other.asset.id,
    expectedVersion: 1,
    idempotencyKey: 'manual-rate',
    source: 'manual' as const,
    quoteAssetId: ASSET,
    rate: '0.912345678901234567890123456789',
  };
  const run = (value: Parameters<typeof setAssetRate>[2]) =>
    withTenantContext(runtime.db, context, (trx) =>
      setAssetRate(trx, spaces, value, { mechanism: 'owner_session' }),
    );
  const before = await withTenantContext(runtime.db, context, (trx) =>
    trx.selectFrom('postings').selectAll().orderBy('id').execute(),
  );
  expect(await run(command)).toEqual({ resource_id: other.asset.id });
  expect(await run(command)).toEqual({ resource_id: other.asset.id });
  await expect(run({ ...command, rate: '2' })).rejects.toMatchObject({
    code: 'idempotency_conflict',
  });
  await expect(run({ ...command, idempotencyKey: 'stale-rate' })).rejects.toMatchObject({
    code: 'precondition_failed',
  });
  await expect(
    run({ ...command, id: FOREIGN_ASSET, idempotencyKey: 'foreign-rate' }),
  ).rejects.toMatchObject({ code: 'not_found' });
  await expect(
    run({ ...command, quoteAssetId: FOREIGN_ASSET, idempotencyKey: 'foreign-pair' }),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  for (const rate of ['0', '-1', '1e3']) {
    await expect(
      run({ ...command, expectedVersion: 2, rate, idempotencyKey: `invalid-${rate}` }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  }
  await withTenantContext(runtime.db, context, async (trx) => {
    const config = (await readRateConfigurations(trx, SPACE)).find(
      (row) => row.id === other.asset.id,
    )!;
    expect(rateConfiguration(config)).toMatchObject({
      source: 'manual',
      version: 2,
      rate: command.rate,
    });
    expect(await trx.selectFrom('postings').selectAll().orderBy('id').execute()).toEqual(before);
  });
  const valuation = await withTenantContext(runtime.db, context, (trx) =>
    readValuation(trx, spaces, OWNER, SPACE),
  ).then(resolveValuation);
  expect(valuation?.rates.find((row) => row.asset.id === other.asset.id)?.quote).toMatchObject({
    source: 'Manual',
    rate: command.rate,
    inverse: false,
  });
  // A downstream failure rolls back rate, result, audit and outbox together.
  await expect(
    withTenantContext(runtime.db, context, async (trx) => {
      await setAssetRate(
        trx,
        spaces,
        { ...command, expectedVersion: 2, idempotencyKey: 'rollback-rate', rate: '2' },
        { mechanism: 'owner_session' },
      );
      throw new Error('synthetic downstream failure');
    }),
  ).rejects.toThrow('synthetic downstream failure');
  await withTenantContext(runtime.db, context, async (trx) => {
    expect(
      rateConfiguration(
        (await readRateConfigurations(trx, SPACE)).find((row) => row.id === other.asset.id)!,
      ),
    ).toMatchObject({ version: 2, rate: command.rate });
  });
  await withSuperuser(database.superuserUrl, async (client) => {
    const audit = await client.query(
      "SELECT id FROM public.audit_events WHERE financial_space_id=$1 AND action='asset.rate_updated'",
      [SPACE],
    );
    expect(audit.rows).toHaveLength(1);
  });
  await run({
    ...command,
    expectedVersion: 2,
    idempotencyKey: 'automatic-rate',
    source: 'automatic',
    rate: null,
  });
});

it('freezes budget membership, rejects overlaps and tracks current category spending exactly', async () => {
  const { setBudget, listBudgets, budgetActivity } =
    await import('../../src/plugins/budgets/service.js');
  const { setReferenceConfiguration } = await import('../../src/ledger/reference-configuration.js');
  const { categories, transactions } = services();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const root = await createCategory(categories, 'expense', 'Synthetic food');
  async function child(name: string, parentId: string) {
    const result = await categories.create({
      ...context,
      idempotencyKey: randomUUID(),
      direction: 'expense',
      name,
      parentId,
    });
    if (!result.ok) throw new Error('synthetic category failed');
    return result.result.id;
  }
  const leaf = await child('Synthetic groceries', root);
  const third = await child('Synthetic third level', leaf);
  const fourth = await child('Synthetic fourth level', third);
  expect(
    await categories.create({
      ...context,
      idempotencyKey: randomUUID(),
      direction: 'income',
      name: 'Synthetic wrong direction',
      parentId: root,
    }),
  ).toMatchObject({ ok: false });
  expect(
    await categories.create({
      ...context,
      idempotencyKey: randomUUID(),
      direction: 'expense',
      name: 'Synthetic foreign parent',
      parentId: FOREIGN_CATEGORY,
    }),
  ).toMatchObject({ ok: false });
  const command = {
    ...context,
    id: randomUUID().replace(/^./, 'a'),
    idempotencyKey: randomUUID(),
    expectedVersion: 0,
    month: '2020-01',
    categoryId: root,
    assetId: ASSET,
    limit: '100',
    archived: false,
  };
  const write = (c: typeof command) =>
    withTenantContext(runtime.db, context, (trx) =>
      setBudget(trx, spaces, c, { mechanism: 'owner_session' }),
    );
  await write(command);
  await write(command);
  await expect(
    write({ ...command, id: randomUUID(), idempotencyKey: randomUUID(), categoryId: fourth }),
  ).rejects.toMatchObject({ code: 'validation_failed' });
  const later = await child('Synthetic restaurant added later', root);
  const expense = {
    ...context,
    command: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId: fourth,
      amount: { assetId: ASSET, quantity: '12.34' },
      effectiveDate: '2020-01-15',
    },
  };
  const preview = await transactions.preview(expense);
  if (!preview.ok) throw new Error('synthetic preview failed');
  const posted = await transactions.commit({
    ...expense,
    receipt: preview.result.receipt,
    idempotencyKey: randomUUID(),
  });
  if (!posted.ok) throw new Error('synthetic posting failed');
  const read = () =>
    withTenantContext(runtime.db, context, (trx) => listBudgets(trx, SPACE, '2020-01'));
  const current = (await read()).budgets[0]!;
  expect(current).toMatchObject({ limit: '100', actual: '12.34', remaining: '87.66' });
  expect(current.members.map((m) => m.id)).toEqual(
    expect.arrayContaining([root, leaf, third, fourth]),
  );
  expect(current.members.map((m) => m.id)).not.toContain(later);
  const activity = await withTenantContext(runtime.db, context, (trx) =>
    budgetActivity(trx, SPACE, command.id),
  );
  expect(activity.operations).toHaveLength(1);
  expect(activity.operations[0]?.quantity).toBe('12.34');
  const uppercaseActivity = await withTenantContext(runtime.db, context, (trx) =>
    budgetActivity(trx, SPACE, command.id.toUpperCase()),
  );
  expect(uppercaseActivity).toEqual(activity);
  await withTenantContext(runtime.db, context, (trx) =>
    setReferenceConfiguration(
      trx,
      spaces,
      {
        ...context,
        id: leaf,
        kind: 'category',
        idempotencyKey: randomUUID(),
        expectedVersion: 1,
        archived: false,
        parentId: null,
      },
      { mechanism: 'owner_session' },
    ),
  );
  expect((await read()).budgets[0]?.actual).toBe('12.34');
  const { readReportVersion } = await import('../../src/ledger/reports.js');
  await expect(
    withTenantContext(runtime.db, context, (trx) =>
      readReportVersion(trx, SPACE, activity.ledger_version),
    ),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  const remove = {
    entryId: posted.result.journalEntryId,
    expectedRevisionId: posted.result.journalEntryRevisionId,
    action: 'delete' as const,
  };
  const dp = await transactions.corrections.preview({ ...context, command: remove });
  if (!dp.ok) throw new Error('synthetic deletion preview failed');
  const deleted = await transactions.corrections.commit({
    ...context,
    command: remove,
    receipt: dp.result.receipt,
    idempotencyKey: randomUUID(),
  });
  expect(deleted.ok).toBe(true);
  expect((await read()).budgets[0]?.actual).toBe('0');
  await expect(
    write({ ...command, idempotencyKey: randomUUID(), expectedVersion: 8, limit: '50' }),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  const foreign = await withTenantContext(
    runtime.db,
    { actorId: OWNER, financialSpaceId: FOREIGN_SPACE },
    (trx) =>
      trx.selectFrom('budget_allocations').select('id').where('id', '=', command.id).execute(),
  );
  expect(foreign).toEqual([]);
  await withSuperuser(database.superuserUrl, async (client) => {
    const r = await client.query(
      "SELECT relforcerowsecurity FROM pg_class WHERE oid IN ('public.budget_allocations'::regclass,'public.budget_members'::regclass)",
    );
    expect(r.rows).toEqual([{ relforcerowsecurity: true }, { relforcerowsecurity: true }]);
  });
});

it('tracks only posted income allocations in a target, its activity and the scoped journal', async () => {
  const { setBudget, listBudgets, resolveBudgets, budgetActivity } =
    await import('../../src/plugins/budgets/service.js');
  const { readBudgetOverview, resolveBudgetOverview } =
    await import('../../src/plugins/budgets/overview.js');
  const { prepareBudgetJournalQuery } = await import('../../src/plugins/budgets/journal-scope.js');
  const { readJournal } = await import('../../src/ledger/workspace.js');
  const { categories, transactions } = services();
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const salary = await createCategory(categories, 'income', 'Synthetic salary');
  const bonus = await createCategory(categories, 'income', 'Synthetic bonus', randomUUID());
  const target = {
    ...context,
    id: randomUUID(),
    idempotencyKey: randomUUID(),
    expectedVersion: 0,
    month: '2020-01',
    categoryId: salary,
    assetId: ASSET,
    limit: '100',
    archived: false,
  };
  const write = (command: typeof target) =>
    withTenantContext(runtime.db, context, (trx) =>
      setBudget(trx, spaces, command, { mechanism: 'owner_session' }),
    );
  const before = await producerCounts();
  await write(target);
  await write(target);
  expect((await producerCounts())['postings']).toBe(before['postings']);
  await expect(
    write({ ...target, id: randomUUID(), idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ code: 'validation_failed' });
  const command = {
    direction: 'income' as const,
    accountId: ASSET_ACCOUNT,
    categoryId: salary,
    amount: { assetId: ASSET, quantity: '125.25' },
    effectiveDate: '2020-01-15',
    items: [{ name: 'Synthetic bonus', category_id: bonus, amount: '25' }],
  };
  const preview = await transactions.preview({ ...context, command });
  if (!preview.ok) throw new Error('synthetic receipt preview failed');
  const posted = await transactions.commit({
    ...context,
    command,
    receipt: preview.result.receipt,
    idempotencyKey: randomUUID(),
  });
  if (!posted.ok) throw new Error('synthetic receipt failed');
  const read = () =>
    withTenantContext(runtime.db, context, (trx) => listBudgets(trx, SPACE, target.month));
  expect(await resolveBudgets(await read(), undefined)).toMatchObject({
    ledger_version: expect.any(String),
    budgets: [],
    income_budgets: [{ actual: '100.25', remaining: '-0.25', status: 'met' }],
  });
  const snapshot = await withTenantContext(runtime.db, context, (trx) =>
    readBudgetOverview(trx, spaces, OWNER, SPACE, target.month, 'month', false),
  );
  expect(await resolveBudgetOverview(snapshot!)).toMatchObject({
    groups: [],
    income: { months: [{ plan: '100', actual: '100.25' }] },
  });
  const activity = await withTenantContext(runtime.db, context, (trx) =>
    budgetActivity(trx, SPACE, target.id),
  );
  expect(activity.operations).toMatchObject([
    { id: posted.result.journalEntryId, quantity: '100.25' },
  ]);
  const journal = await withTenantContext(runtime.db, context, async (trx) =>
    readJournal(
      trx,
      SPACE,
      await prepareBudgetJournalQuery(trx, OWNER, SPACE, {
        kind: 'income',
        budget_category_id: salary,
        budget_year: '2020',
        limit: 50,
      }),
      assets,
    ),
  );
  expect(journal.operations).toMatchObject([
    { id: posted.result.journalEntryId, budget_amounts: [{ quantity: '100.25' }] },
  ]);
  await write({ ...target, idempotencyKey: randomUUID(), expectedVersion: 1, limit: '200' });
  expect((await read()).budgets[0]).toMatchObject({
    actual: '100.25',
    status: 'pending',
    remaining: '99.75',
  });
  await write({
    ...target,
    idempotencyKey: randomUUID(),
    expectedVersion: 2,
    limit: '200',
    archived: true,
  });
  expect((await read()).budgets[0]).toMatchObject({ archived: true, actual: '100.25' });
});

it('refuses restoring an active child under an archived parent even when parent is omitted', async () => {
  const { setReferenceConfiguration } = await import('../../src/ledger/reference-configuration.js');
  const { categories } = services();
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const root = await createCategory(categories, 'expense', 'Synthetic parent');
  const c = await categories.create({
    ...context,
    idempotencyKey: randomUUID(),
    name: 'Synthetic child',
    direction: 'expense',
    parentId: root,
  });
  if (!c.ok) throw new Error('synthetic category failed');
  const update = (id: string, expectedVersion: number, archived: boolean) =>
    withTenantContext(runtime.db, context, (trx) =>
      setReferenceConfiguration(
        trx,
        spaces,
        {
          ...context,
          id,
          expectedVersion,
          archived,
          kind: 'category',
          idempotencyKey: randomUUID(),
        },
        { mechanism: 'owner_session' },
      ),
    );
  await update(c.result.id, 1, true);
  await update(root, 1, true);
  await expect(update(c.result.id, 2, false)).rejects.toMatchObject({ code: 'validation_failed' });
});

it('tracks dedicated lent and borrowed debt accounts with replay, corrections and tenant isolation', async () => {
  const { setDebt, listDebts } = await import('../../src/plugins/debts/service.js');
  const { createAccountsService } = await import('../../src/ledger/accounts.js');
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const dependencies = {
    db: runtime.db,
    spaces,
    assets,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
  };
  const accounts = createAccountsService(dependencies);
  const transfers = createTransfersService({ ...dependencies, masterKey });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const read = () =>
    withTenantContext(runtime.db, context, (trx) => listDebts(trx, spaces, accounts, SPACE, OWNER));
  const write = (command: Parameters<typeof setDebt>[3]) =>
    withTenantContext(runtime.db, context, (trx) =>
      setDebt(trx, spaces, accounts, command, { mechanism: 'owner_session' }),
    );
  async function move(sourceAccountId: string, destinationAccountId: string, quantity: string) {
    const request = {
      ...context,
      command: {
        sourceAccountId,
        destinationAccountId,
        sourceAmount: { assetId: ASSET, quantity },
        destinationAmount: { assetId: ASSET, quantity },
        effectiveDate: '2020-01-01',
      },
    };
    const p = await transfers.preview(request);
    if (!p.ok) throw new Error('synthetic debt preview failed');
    const c = { ...request, idempotencyKey: randomUUID(), receipt: p.result.receipt };
    const r = await transfers.commit(c);
    if (!r.ok) throw new Error('synthetic debt commit failed');
    expect(await transfers.commit(c)).toEqual(r);
    return r.result;
  }
  for (const direction of ['lent', 'borrowed'] as const) {
    const c = {
      ...context,
      id: randomUUID(),
      idempotencyKey: randomUUID(),
      expectedVersion: 0,
      direction,
      counterparty: 'Synthetic debtor',
      due_date: null,
      note: '',
      account_id: null,
      asset_id: ASSET,
    };
    await write(c);
    await write(c);
    const draft = (await read()).debts.find((d) => d.id === c.id)!;
    expect(draft.state).toBe('draft');
    const lending = direction === 'lent';
    await move(
      lending ? ASSET_ACCOUNT : draft.account_id,
      lending ? draft.account_id : ASSET_ACCOUNT,
      lending ? '100' : '80',
    );
    const repayment = await move(
      lending ? draft.account_id : ASSET_ACCOUNT,
      lending ? ASSET_ACCOUNT : draft.account_id,
      lending ? '30' : '20',
    );
    expect((await read()).debts.find((d) => d.id === c.id)).toMatchObject({
      principal: lending ? '100' : '80',
      repaid: lending ? '30' : '20',
      remaining: lending ? '70' : '60',
      state: 'open',
    });
    await expect(
      write({ ...c, id: randomUUID(), idempotencyKey: randomUUID(), account_id: draft.account_id }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    const { transactions } = services();
    const command = {
      entryId: repayment.journalEntryId,
      expectedRevisionId: repayment.journalEntryRevisionId,
      action: 'delete' as const,
    };
    const dp = await transactions.corrections.preview({ ...context, command });
    if (!dp.ok) throw new Error('synthetic deletion preview failed');
    expect(
      (
        await transactions.corrections.commit({
          ...context,
          command,
          receipt: dp.result.receipt,
          idempotencyKey: randomUUID(),
        })
      ).ok,
    ).toBe(true);
    expect((await read()).debts.find((d) => d.id === c.id)?.repaid).toBe('0');
    await move(
      lending ? draft.account_id : ASSET_ACCOUNT,
      lending ? ASSET_ACCOUNT : draft.account_id,
      lending ? '100' : '80',
    );
    expect((await read()).debts.find((d) => d.id === c.id)?.state).toBe('settled');
    await write({
      ...c,
      account_id: draft.account_id,
      expectedVersion: 1,
      idempotencyKey: randomUUID(),
      counterparty: 'Corrected synthetic name',
    });
    await expect(
      write({
        ...c,
        account_id: draft.account_id,
        expectedVersion: 1,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'precondition_failed' });
  }
  const all = await read();
  expect(all.debts).toHaveLength(2);
  expect(all.totals).toHaveLength(1);
  expect(all.totals[0]).toMatchObject({ owed_to_me: '0', i_owe: '0' });
  expect(
    await withTenantContext(
      runtime.db,
      { actorId: OWNER, financialSpaceId: FOREIGN_SPACE },
      (trx) => trx.selectFrom('debts').select('id').execute(),
    ),
  ).toEqual([]);
  await withSuperuser(database.superuserUrl, async (client) => {
    const r = await client.query(
      "SELECT relforcerowsecurity FROM pg_class WHERE oid='public.debts'::regclass",
    );
    expect(r.rows).toEqual([{ relforcerowsecurity: true }]);
  });
});

it('links an existing opening without reposting and rolls back a debt with its newly created account', async () => {
  const { setDebt, listDebts } = await import('../../src/plugins/debts/service.js');
  const { createAccountsService } = await import('../../src/ledger/accounts.js');
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const dependencies = {
    db: runtime.db,
    spaces,
    assets,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
  };
  const accounts = createAccountsService(dependencies);
  const openings = createAccountOpeningsService({ ...dependencies, masterKey });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const open = {
    ...context,
    accountId: LIABILITY_ACCOUNT,
    command: { amount: { assetId: ASSET, quantity: '80' }, effectiveDate: '2020-01-01' },
  };
  const preview = await openings.preview(open);
  if (!preview.ok || !preview.result.receipt) throw new Error('synthetic opening preview failed');
  const posted = await openings.commit({
    ...open,
    receipt: preview.result.receipt,
    idempotencyKey: randomUUID(),
  });
  if (!posted.ok) throw new Error('synthetic opening commit failed');
  const c = {
    ...context,
    id: randomUUID(),
    idempotencyKey: randomUUID(),
    expectedVersion: 0,
    direction: 'borrowed' as const,
    counterparty: 'Synthetic existing debt',
    due_date: null,
    note: '',
    account_id: LIABILITY_ACCOUNT,
    asset_id: ASSET,
  };
  const before = await withTenantContext(runtime.db, context, (trx) =>
    trx.selectFrom('postings').selectAll().orderBy('id').execute(),
  );
  await withTenantContext(runtime.db, context, (trx) =>
    setDebt(trx, spaces, accounts, c, { mechanism: 'owner_session' }),
  );
  const linked = await withTenantContext(runtime.db, context, (trx) =>
    listDebts(trx, spaces, accounts, SPACE, OWNER),
  );
  expect(linked.debts[0]).toMatchObject({
    principal: '80',
    repaid: '0',
    remaining: '80',
    direction: 'borrowed',
  });
  expect(
    await withTenantContext(runtime.db, context, (trx) =>
      trx.selectFrom('postings').selectAll().orderBy('id').execute(),
    ),
  ).toEqual(before);
  const snapshot = () =>
    withTenantContext(runtime.db, context, async (trx) => ({
      accounts: await trx.selectFrom('accounts').select('id').orderBy('id').execute(),
      results: await trx.selectFrom('mutation_results').select('id').orderBy('id').execute(),
      audit: await withSuperuser(
        database.superuserUrl,
        async (client) =>
          (await client.query<Record<string, unknown>>('SELECT id FROM audit_events ORDER BY id'))
            .rows,
      ),
      events: await withSuperuser(
        database.superuserUrl,
        async (client) =>
          (await client.query<Record<string, unknown>>('SELECT id FROM outbox_events ORDER BY id'))
            .rows,
      ),
      debts: await trx.selectFrom('debts').select('id').orderBy('id').execute(),
    }));
  const baseline = await snapshot();
  await expect(
    withTenantContext(runtime.db, context, async (trx) => {
      await setDebt(
        trx,
        spaces,
        accounts,
        {
          ...c,
          id: randomUUID(),
          account_id: null,
          idempotencyKey: randomUUID(),
          asset_id: OTHER_ASSET,
        },
        { mechanism: 'owner_session' },
      );
      throw new Error('synthetic downstream failure');
    }),
  ).rejects.toThrow('synthetic downstream failure');
  expect(await snapshot()).toEqual(baseline);
  await withTenantContext(runtime.db, context, (trx) =>
    setDebt(
      trx,
      spaces,
      accounts,
      {
        ...c,
        id: randomUUID(),
        account_id: null,
        idempotencyKey: randomUUID(),
        asset_id: OTHER_ASSET,
      },
      { mechanism: 'owner_session' },
    ),
  );
  const mixed = await withTenantContext(runtime.db, context, (trx) =>
    listDebts(trx, spaces, accounts, SPACE, OWNER),
  );
  expect(mixed.totals.map((t) => t.asset.id).sort()).toEqual([ASSET, OTHER_ASSET].sort());
});

it('creates funded debt atomically, replays once and rolls back invalid funding', async () => {
  const { setDebt, listDebts } = await import('../../src/plugins/debts/service.js');
  const { createAccountsService } = await import('../../src/ledger/accounts.js');
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const deps = {
    db: runtime.db,
    spaces,
    assets,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
  };
  const accounts = createAccountsService(deps);
  const transfers = createTransfersService({ ...deps, masterKey });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const snapshot = () =>
    withTenantContext(runtime.db, context, async (trx) => ({
      accounts: await trx.selectFrom('accounts').selectAll().orderBy('id').execute(),
      debts: await trx.selectFrom('debts').selectAll().orderBy('id').execute(),
      entries: await trx.selectFrom('journal_entries').selectAll().orderBy('id').execute(),
      postings: await trx.selectFrom('postings').selectAll().orderBy('id').execute(),
      results: await trx.selectFrom('mutation_results').selectAll().orderBy('id').execute(),
      audit: await withSuperuser(
        database.superuserUrl,
        async (client) =>
          (await client.query<Record<string, unknown>>('SELECT * FROM audit_events ORDER BY id'))
            .rows,
      ),
      events: await withSuperuser(
        database.superuserUrl,
        async (client) =>
          (await client.query<Record<string, unknown>>('SELECT * FROM outbox_events ORDER BY id'))
            .rows,
      ),
    }));
  const command = {
    ...context,
    id: randomUUID(),
    idempotencyKey: randomUUID(),
    expectedVersion: 0,
    direction: 'lent' as const,
    counterparty: 'Synthetic funded debt',
    due_date: null,
    note: '',
    account_id: null,
    asset_id: ASSET,
    funding: { money_account_id: ASSET_ACCOUNT, quantity: '100', effective_date: '2020-01-01' },
  };
  const write = (c: Parameters<typeof setDebt>[3]) =>
    withTenantContext(runtime.db, context, (trx) =>
      setDebt(trx, spaces, accounts, c, { mechanism: 'owner_session' }, transfers),
    );
  const before = await snapshot();
  for (const change of [
    { quantity: '0' },
    { quantity: '-1' },
    { quantity: '1.001' },
    { money_account_id: FOREIGN_ACCOUNT },
    { money_account_id: OTHER_ASSET_ACCOUNT },
    { effective_date: '2020-02-30' },
  ]) {
    await expect(
      write({ ...command, funding: { ...command.funding, ...change } }),
    ).rejects.toBeInstanceOf(Error);
    expect(await snapshot()).toEqual(before);
  }
  await write(command);
  const after = await snapshot();
  await write(command);
  expect(await snapshot()).toEqual(after);
  expect(after.entries.length - before['entries'].length).toBe(1);
  const read = () =>
    withTenantContext(runtime.db, context, (trx) => listDebts(trx, spaces, accounts, SPACE, OWNER));
  expect((await read()).debts[0]).toMatchObject({
    principal: '100',
    remaining: '100',
    repaid: '0',
    first_date: '2020-01-01',
    state: 'open',
  });
  await expect(
    write({ ...command, funding: { ...command.funding, quantity: '200' } }),
  ).rejects.toMatchObject({ code: 'idempotency_conflict' });
  expect(await snapshot()).toEqual(after);
  await write({
    ...command,
    id: randomUUID(),
    idempotencyKey: randomUUID(),
    direction: 'borrowed',
    funding: { ...command.funding, quantity: '80' },
  });
  expect((await read()).totals[0]).toMatchObject({ owed_to_me: '100', i_owe: '80' });
  const beforeFailure = await snapshot();
  await expect(
    withTenantContext(runtime.db, context, async (trx) => {
      await setDebt(
        trx,
        spaces,
        accounts,
        { ...command, id: randomUUID(), idempotencyKey: randomUUID() },
        { mechanism: 'owner_session' },
        transfers,
      );
      throw new Error('synthetic downstream failure');
    }),
  ).rejects.toThrow('synthetic downstream failure');
  expect(await snapshot()).toEqual(beforeFailure);
});

it('atomically replaces schedules, keeps immutable paid history and monthly anchors, and replays before source checks', async () => {
  const { setSchedule, listSchedules, resolveSchedule } =
    await import('../../src/plugins/calendar/service.js');
  const { occurrenceDate } = await import('../../src/plugins/calendar/dates.js');
  const { categories, transactions, transfers } = services();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const owners = { spaces, transactions, transfers };
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const auth = { mechanism: 'owner_session' as const };
  const date = today();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic editable schedule');
  const create = {
    ...context,
    id: randomUUID(),
    expectedVersion: 0,
    idempotencyKey: randomUUID(),
    frequency: 'monthly' as const,
    mode: 'confirmation' as const,
    archived: false,
    transaction: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '12.34' },
      effectiveDate: date,
    },
  };
  type Input = Parameters<typeof setSchedule>[2];
  const write = (input: Input) =>
    withTenantContext(runtime.db, context, (trx) => setSchedule(trx, owners, input, auth));
  await write(create);
  await withTenantContext(runtime.db, context, (trx) =>
    resolveSchedule(
      trx,
      owners,
      {
        ...context,
        id: create.id,
        expectedVersion: 1,
        idempotencyKey: randomUUID(),
        date,
        action: 'post',
      },
      auth,
    ),
  );
  const next = occurrenceDate(date, 'monthly', 1)!;
  const replacement: Input = {
    ...create,
    id: randomUUID(),
    idempotencyKey: randomUUID(),
    replacesScheduleId: create.id,
    expectedReplacedVersion: 1,
    transaction: {
      ...create.transaction,
      effectiveDate: next,
      amount: { assetId: ASSET, quantity: '56.78' },
    },
  };
  const snapshot = () =>
    withTenantContext(runtime.db, context, async (trx) => ({
      schedules: await trx
        .selectFrom('payment_schedules')
        .selectAll()
        .select([
          sql<string>`start_date::text`.as('start_date'),
          sql<string | null>`next_date::text`.as('next_date'),
        ])
        .orderBy('id')
        .execute(),
      occurrences: await trx
        .selectFrom('payment_occurrences')
        .selectAll()
        .orderBy('schedule_id')
        .execute(),
      entries: await trx.selectFrom('journal_entries').selectAll().orderBy('id').execute(),
      results: await trx
        .selectFrom('mutation_results')
        .selectAll()
        .orderBy('idempotency_key_hash')
        .execute(),
      // Runtime can append but cannot inspect audit/outbox; use the existing test observer.
      audit: await withSuperuser(
        database.superuserUrl,
        async (client) =>
          (await client.query<Record<string, unknown>>('SELECT * FROM audit_events ORDER BY id'))
            .rows,
      ),
      outbox: await withSuperuser(
        database.superuserUrl,
        async (client) =>
          (await client.query<Record<string, unknown>>('SELECT * FROM outbox_events ORDER BY id'))
            .rows,
      ),
    }));
  const before = await snapshot();
  await expect(
    withTenantContext(runtime.db, context, async (trx) => {
      await setSchedule(trx, owners, replacement, auth);
      throw new Error('synthetic replacement rollback');
    }),
  ).rejects.toThrow('synthetic replacement rollback');
  expect(await snapshot()).toEqual(before);
  await expect(write({ ...replacement, expectedReplacedVersion: 2 })).rejects.toMatchObject({
    code: 'precondition_failed',
  });
  await expect(write({ ...replacement, replacesScheduleId: randomUUID() })).rejects.toMatchObject({
    code: 'not_found',
  });
  await expect(
    write({
      ...replacement,
      transaction: { ...create.transaction, accountId: FOREIGN_ACCOUNT, effectiveDate: next },
    }),
  ).rejects.toMatchObject({ code: 'not_found' });
  expect(await snapshot()).toEqual(before);
  await write(replacement);
  const after = await snapshot();
  expect(after.entries).toEqual(before.entries);
  expect(after.occurrences).toEqual(before.occurrences);
  await expect(
    withTenantContext(runtime.db, context, (trx) =>
      resolveSchedule(
        trx,
        owners,
        {
          ...context,
          id: replacement.id,
          expectedVersion: 1,
          idempotencyKey: randomUUID(),
          date,
          action: 'post',
        },
        auth,
      ),
    ),
  ).rejects.toMatchObject({ code: 'validation_failed' });
  expect(after.schedules.find((row) => row.id === create.id)).toMatchObject({
    archived: true,
    version: 2,
    amount_atoms: '1234',
  });
  expect(after.schedules.find((row) => row.id === replacement.id)).toMatchObject({
    start_date: date,
    next_index: 1,
    next_date: next,
    amount_atoms: '5678',
    archived: false,
  });
  await write(replacement);
  expect(await snapshot()).toEqual(after);
  await expect(write({ ...replacement, replacesScheduleId: randomUUID() })).rejects.toMatchObject({
    code: 'idempotency_conflict',
  });
  const read = (month: string, activeOnly = false) =>
    withTenantContext(runtime.db, context, (trx) =>
      listSchedules(trx, SPACE, month, undefined, activeOnly),
    );
  const history = (await read(date.slice(0, 7))).schedules;
  expect(history.find((row) => row.id === create.id)).toMatchObject({
    archived: true,
    transaction: { amount: { quantity: '12.34' } },
    occurrences: [{ effective_date: date, status: 'posted' }],
  });
  expect(history.find((row) => row.id === replacement.id)?.occurrences).toEqual([]);
  expect((await read(next.slice(0, 7), true)).schedules.map((row) => row.id)).toEqual([
    replacement.id,
  ]);
});

it.each([false, true])(
  'schedules exact transfers with cross-currency fee %s and posts only one occurrence',
  async (withFee) => {
    const { setSchedule, listSchedules, resolveSchedule } =
      await import('../../src/plugins/calendar/service.js');
    const { categories, transactions, transfers } = services();
    const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
    const owners = { spaces, transactions, transfers };
    const context = { actorId: OWNER, financialSpaceId: SPACE };
    const date = today();
    const feeCategory = withFee
      ? await createCategory(categories, 'expense', 'Synthetic scheduled fee')
      : undefined;
    const command = {
      sourceAccountId: ASSET_ACCOUNT,
      destinationAccountId: withFee ? OTHER_ASSET_ACCOUNT : LIABILITY_ACCOUNT,
      sourceAmount: { assetId: ASSET, quantity: '12.34' },
      destinationAmount: {
        assetId: withFee ? OTHER_ASSET : ASSET,
        quantity: withFee ? '13.21' : '12.34',
      },
      effectiveDate: date,
      ...(feeCategory
        ? {
            fee: {
              asset_id: ASSET,
              quantity: '0.34',
              category_id: feeCategory,
              included_in_source: true,
            },
          }
        : {}),
    };
    const create = {
      ...context,
      id: randomUUID(),
      expectedVersion: 0,
      idempotencyKey: randomUUID(),
      frequency: 'monthly' as const,
      mode: 'confirmation' as const,
      archived: false,
      transaction: command,
    };
    const auth = { mechanism: 'owner_session' as const };
    const write = (input: typeof create) =>
      withTenantContext(runtime.db, context, (trx) => setSchedule(trx, owners, input, auth));
    const entries = () =>
      withTenantContext(runtime.db, context, (trx) =>
        trx
          .selectFrom('journal_entries')
          .select('id')
          .where('financial_space_id', '=', SPACE)
          .execute(),
      );
    const before = await entries();
    await write(create);
    await write(create);
    expect(await entries()).toEqual(before);
    const read = () =>
      withTenantContext(runtime.db, context, (trx) => listSchedules(trx, SPACE, date.slice(0, 7)));
    expect((await read()).schedules[0]).toMatchObject({
      transaction: command,
      destination_asset_code: withFee ? 'USD' : 'EUR',
      occurrences: [{ effective_date: date, status: 'planned' }],
    });
    await expect(
      write({
        ...create,
        id: randomUUID(),
        idempotencyKey: randomUUID(),
        transaction: { ...command, destinationAccountId: FOREIGN_ACCOUNT },
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    const action = {
      ...context,
      id: create.id,
      expectedVersion: 1,
      idempotencyKey: randomUUID(),
      date,
      action: 'post' as const,
    };
    const resolve = (input: typeof action) =>
      withTenantContext(runtime.db, context, (trx) => resolveSchedule(trx, owners, input, auth));
    await Promise.all([resolve(action), resolve({ ...action, idempotencyKey: randomUUID() })]);
    expect((await entries()).length - before.length).toBe(1);
    const occurrence = (await read()).schedules[0]!.occurrences[0]!;
    expect(occurrence.status).toBe('posted');
    const sourcePostings = await withTenantContext(runtime.db, context, (trx) =>
      trx
        .selectFrom('postings')
        .select('quantity')
        .where('financial_space_id', '=', SPACE)
        .where('journal_entry_id', '=', occurrence.journal_entry_id!)
        .where('account_id', '=', ASSET_ACCOUNT)
        .execute(),
    );
    expect(sourcePostings.reduce((sum, posting) => sum + BigInt(posting.quantity), 0n)).toBe(
      -1234n,
    );
  },
);

it('keeps scheduled payments outside balances, atomically confirms once, reserves no-op replays, and enforces tenancy', async () => {
  const { setSchedule, listSchedules, listBudgetSchedules, resolveSchedule, automaticCandidates } =
    await import('../../src/plugins/calendar/service.js');
  const { readLedgerClock } = await import('../../src/ledger/journal.js');
  const { categories, transactions, transfers } = services();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const owners = { spaces, transactions, transfers };
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const today = await withTenantContext(
    runtime.db,
    context,
    async (trx) => (await readLedgerClock(trx, 'UTC')).localDate,
  );
  const categoryId = await createCategory(categories, 'expense', 'Synthetic scheduled expense');
  const create = {
    ...context,
    id: randomUUID(),
    expectedVersion: 0,
    idempotencyKey: randomUUID(),
    frequency: 'monthly' as const,
    mode: 'confirmation' as const,
    archived: false,
    transaction: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '12.34' },
      effectiveDate: today,
    },
  };
  const auth = { mechanism: 'owner_session' as const };
  const write = (c: typeof create) =>
    withTenantContext(runtime.db, context, (trx) => setSchedule(trx, owners, c, auth));
  const balance = () =>
    withTenantContext(runtime.db, context, (trx) =>
      trx
        .selectFrom('journal_entries')
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .where('financial_space_id', '=', SPACE)
        .executeTakeFirstOrThrow(),
    );
  const before = await balance();
  await write(create);
  await write(create);
  expect(await balance()).toEqual(before);
  const read = () =>
    withTenantContext(runtime.db, context, (trx) => listSchedules(trx, SPACE, today.slice(0, 7)));
  const viewRead = (view: 'month' | 'overdue' | 'management', month = today.slice(0, 7)) =>
    withTenantContext(runtime.db, context, (trx) =>
      listSchedules(trx, SPACE, month, undefined, false, view),
    );
  expect((await viewRead('month')).schedules).toEqual((await read()).schedules);
  expect(await viewRead('month', '0001-01')).toMatchObject({ schedules: [], has_schedules: true });
  expect((await viewRead('management', '0001-01')).schedules).toMatchObject([
    { id: create.id, occurrences: [] },
  ]);
  const budgetRead = (month = today.slice(0, 7), ids = [categoryId]) =>
    withTenantContext(runtime.db, context, (trx) =>
      listBudgetSchedules(trx, SPACE, month, undefined, ids),
    );
  const projection = (row: Awaited<ReturnType<typeof listSchedules>>['schedules'][number]) => ({
    id: row.id,
    transaction: row.transaction,
    occurrences: row.occurrences,
  });
  expect((await budgetRead()).schedules).toEqual((await read()).schedules.map(projection));
  expect((await budgetRead(today.slice(0, 7), [randomUUID()])).schedules).toEqual([]);
  expect((await read()).schedules).toHaveLength(1);
  expect((await read()).schedules[0]).toMatchObject({
    transaction: { amount: { quantity: '12.34' } },
    occurrences: [{ effective_date: today, status: 'planned' }],
  });
  const action = {
    ...context,
    id: create.id,
    expectedVersion: 1,
    idempotencyKey: randomUUID(),
    date: today,
    action: 'post' as const,
  };
  const resolve = (c: typeof action) =>
    withTenantContext(runtime.db, context, (trx) => resolveSchedule(trx, owners, c, auth));
  await Promise.all([resolve(action), resolve({ ...action, idempotencyKey: randomUUID() })]);
  expect(BigInt((await balance()).count) - BigInt(before.count)).toBe(1n);
  expect((await read()).schedules[0]?.occurrences[0]?.status).toBe('posted');
  const replay = { ...action, idempotencyKey: randomUUID() };
  await resolve(replay);
  await expect(resolve({ ...replay, id: randomUUID() })).rejects.toMatchObject({
    code: 'idempotency_conflict',
  });
  await expect(
    withTenantContext(runtime.db, context, (trx) =>
      resolveSchedule(
        trx,
        owners,
        { ...action, idempotencyKey: randomUUID(), action: 'skip' },
        auth,
      ),
    ),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  await expect(
    write({
      ...create,
      id: randomUUID(),
      idempotencyKey: randomUUID(),
      transaction: { ...create.transaction, accountId: FOREIGN_ACCOUNT },
    }),
  ).rejects.toMatchObject({ code: 'not_found' });
  expect(
    await withTenantContext(runtime.db, { financialSpaceId: FOREIGN_SPACE }, (trx) =>
      listSchedules(trx, FOREIGN_SPACE, today.slice(0, 7)),
    ),
  ).toMatchObject({ schedules: [] });
  expect(
    await withTenantContext(runtime.db, context, (trx) => automaticCandidates(trx, SPACE, today)),
  ).toHaveLength(0);
  await withTenantContext(runtime.db, context, (trx) =>
    setSchedule(
      trx,
      owners,
      {
        ...context,
        id: create.id,
        expectedVersion: 1,
        idempotencyKey: randomUUID(),
        mode: 'automatic',
        archived: true,
      },
      auth,
    ),
  );
  expect((await budgetRead()).schedules).toEqual((await read()).schedules.map(projection));
  expect((await viewRead('month')).schedules).toEqual((await read()).schedules);
  expect((await viewRead('management')).schedules).toEqual([]);
  expect((await viewRead('overdue')).schedules).toEqual([]);
  expect(
    await withTenantContext(runtime.db, { financialSpaceId: FOREIGN_SPACE }, (trx) =>
      listSchedules(trx, FOREIGN_SPACE, today.slice(0, 7), undefined, false, 'month'),
    ),
  ).toMatchObject({ schedules: [], has_schedules: false });
  expect((await budgetRead('2020-01')).schedules).toEqual([]);
  expect(
    await withTenantContext(runtime.db, { financialSpaceId: FOREIGN_SPACE }, (trx) =>
      listBudgetSchedules(trx, FOREIGN_SPACE, today.slice(0, 7), undefined, [categoryId]),
    ),
  ).toMatchObject({ schedules: [], next_cursor: null });
  expect((await read()).schedules[0]).toMatchObject({
    archived: true,
    next_date: null,
    occurrences: [{ status: 'posted' }],
  });
  expect(
    await withTenantContext(runtime.db, context, (trx) =>
      listSchedules(trx, SPACE, today.slice(0, 7), undefined, true),
    ),
  ).toMatchObject({ schedules: [], next_cursor: null });
  // None of these schedules recurs by February 1. An overlap-only filter would
  // publish an empty page with a cursor and make the calendar fetch the rest.
  await withTenantContext(runtime.db, context, async (trx) => {
    const template = await trx
      .selectFrom('payment_schedules')
      .selectAll()
      .where('financial_space_id', '=', SPACE)
      .where('id', '=', create.id)
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('payment_schedules')
      .values(
        Array.from({ length: 101 }, (_, index) => ({
          ...template,
          id: randomUUID(),
          archived: false,
          start_date: '2090-01-31',
          next_date: '2090-01-31',
          next_index: 0,
          end_date: '2090-02-01',
          frequency: index % 2 === 0 ? ('monthly' as const) : ('weekly' as const),
        })),
      )
      .execute();
  });
  expect(await viewRead('month', '2090-02')).toMatchObject({
    schedules: [],
    next_cursor: null,
    has_schedules: true,
  });
});

it('rolls back a scheduled Ledger posting when its audit fails and skips without changing finances', async () => {
  const { setSchedule, listSchedules, resolveSchedule } =
    await import('../../src/plugins/calendar/service.js');
  const { readLedgerClock } = await import('../../src/ledger/journal.js');
  const { categories, transactions, transfers } = services();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const today = await withTenantContext(
    runtime.db,
    context,
    async (trx) => (await readLedgerClock(trx, 'UTC')).localDate,
  );
  const categoryId = await createCategory(categories, 'income', 'Synthetic scheduled income');
  const id = randomUUID();
  const auth = { mechanism: 'owner_session' as const };
  await withTenantContext(runtime.db, context, (trx) =>
    setSchedule(
      trx,
      { spaces, transactions, transfers },
      {
        ...context,
        id,
        expectedVersion: 0,
        idempotencyKey: randomUUID(),
        frequency: 'once',
        mode: 'automatic',
        archived: false,
        transaction: {
          direction: 'income',
          accountId: ASSET_ACCOUNT,
          categoryId,
          amount: { assetId: ASSET, quantity: '9007199254740993.01' },
          effectiveDate: today,
        },
      },
      auth,
    ),
  );
  const action = {
    ...context,
    id,
    expectedVersion: 1,
    idempotencyKey: randomUUID(),
    date: today,
    action: 'post' as const,
  };
  const original = transactions.commitInContext.bind(transactions);
  const broken: TransactionsService = {
    ...transactions,
    async commitInContext(trx, req, attribution) {
      await original(trx, req, attribution);
      throw new Error('synthetic rollback');
    },
  };
  await expect(
    withTenantContext(runtime.db, context, (trx) =>
      resolveSchedule(trx, { spaces, transactions: broken, transfers }, action, {
        mechanism: 'scheduled',
      }),
    ),
  ).rejects.toThrow('synthetic rollback');
  const rows = await withTenantContext(runtime.db, context, (trx) =>
    listSchedules(trx, SPACE, today.slice(0, 7)),
  );
  expect(rows.schedules[0]).toMatchObject({
    transaction: { amount: { quantity: '9007199254740993.01' } },
    occurrences: [{ status: 'planned' }],
  });
  await withTenantContext(runtime.db, context, (trx) =>
    resolveSchedule(trx, { spaces, transactions, transfers }, { ...action, action: 'skip' }, auth),
  );
  const after = await withTenantContext(runtime.db, context, (trx) =>
    listSchedules(trx, SPACE, today.slice(0, 7)),
  );
  expect(after.schedules[0]).toMatchObject({
    next_date: null,
    occurrences: [{ status: 'skipped', journal_entry_id: null }],
  });
});

it.each([
  ['local', false],
  ['federated', false],
  ['local', true],
  ['federated', true],
] as const)(
  'scheduled-worker-tenant-isolation: %s transfer %s suspension and concurrent workers preserve one authorized occurrence',
  async (identity, transfer) => {
    if (identity === 'federated')
      await withSuperuser(database.superuserUrl, (client) =>
        client.query(
          'UPDATE users SET is_owner=false, password_hash=NULL, identity_issuer=$2, identity_subject=$3 WHERE id=$1',
          [OWNER, 'https://synthetic.invalid', 'synthetic-worker'],
        ),
      );
    const { startScheduleWorker } = await import('../../src/plugins/calendar/worker.js');
    const { setSchedule, listSchedules } = await import('../../src/plugins/calendar/service.js');
    const { createPluginPreferencesService } =
      await import('../../src/access/plugin-preferences.js');
    const { readLedgerClock } = await import('../../src/ledger/journal.js');
    const { categories, transactions, transfers } = services();
    const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
    const context = { actorId: OWNER, financialSpaceId: SPACE };
    const today = await withTenantContext(
      runtime.db,
      context,
      async (trx) => (await readLedgerClock(trx, 'UTC')).localDate,
    );
    const categoryId = await createCategory(categories, 'expense', 'Synthetic automatic expense');
    const id = randomUUID();
    await withTenantContext(runtime.db, context, (trx) =>
      setSchedule(
        trx,
        { spaces, transactions, transfers },
        {
          ...context,
          id,
          expectedVersion: 0,
          idempotencyKey: randomUUID(),
          frequency: 'once',
          mode: 'automatic',
          archived: false,
          transaction: transfer
            ? {
                sourceAccountId: ASSET_ACCOUNT,
                destinationAccountId: LIABILITY_ACCOUNT,
                sourceAmount: { assetId: ASSET, quantity: '1.23' },
                destinationAmount: { assetId: ASSET, quantity: '1.23' },
                effectiveDate: today,
              }
            : {
                direction: 'expense',
                accountId: ASSET_ACCOUNT,
                categoryId,
                amount: { assetId: ASSET, quantity: '1.23' },
                effectiveDate: today,
              },
        },
        { mechanism: 'owner_session' },
      ),
    );
    const preferences = createPluginPreferencesService(runtime.db);
    await preferences.write(OWNER, 'calendar', false, 0);
    const stopDisabled = startScheduleWorker(runtime.db, { spaces, transactions, transfers }, () =>
      Promise.resolve(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    await stopDisabled();
    const read = () =>
      withTenantContext(runtime.db, context, (trx) => listSchedules(trx, SPACE, today.slice(0, 7)));
    expect((await read()).schedules[0]?.occurrences[0]?.status).toBe('planned');
    await preferences.write(OWNER, 'calendar', true, 1);
    const stops = [
      startScheduleWorker(runtime.db, { spaces, transactions, transfers }, () =>
        Promise.resolve(true),
      ),
      startScheduleWorker(runtime.db, { spaces, transactions, transfers }, () =>
        Promise.resolve(true),
      ),
    ];
    try {
      await vi.waitFor(async () =>
        expect((await read()).schedules[0]?.occurrences[0]?.status).toBe('posted'),
      );
    } finally {
      await Promise.all(stops.map((stop) => stop()));
    }
    const occurrences = await withTenantContext(runtime.db, context, (trx) =>
      trx.selectFrom('payment_occurrences').selectAll().where('schedule_id', '=', id).execute(),
    );
    expect(occurrences).toHaveLength(1);
    expect(
      await withTenantContext(runtime.db, { financialSpaceId: FOREIGN_SPACE }, (trx) =>
        trx.selectFrom('payment_occurrences').select('id').execute(),
      ),
    ).toEqual([]);
  },
);

it('orders category metadata across pages without changing legacy UUID order, financial generations or omitted fields', async () => {
  const { setReferenceConfiguration, readReferenceConfiguration } =
    await import('../../src/ledger/reference-configuration.js');
  const { categories } = services();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const rows = [];
  for (const sort_order of [10, -10, -10]) {
    const result = await categories.create({
      ...context,
      idempotencyKey: randomUUID(),
      name: `Synthetic order ${rows.length}`,
      direction: 'expense',
      icon: 'food',
      color: '#123abc',
      sort_order,
    });
    if (!result.ok) throw new Error('synthetic category setup');
    rows.push(result.result);
  }
  const legacy = await categories.list(OWNER, SPACE, { limit: 50, search: 'Synthetic order' });
  expect(legacy!.categories.map((c) => c.id)).toEqual(rows.map((c) => c.id).sort());
  const expected = [...rows].sort(
    (a, b) => a.sort_order! - b.sort_order! || a.id.localeCompare(b.id),
  );
  const collected: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await categories.list(OWNER, SPACE, {
      limit: 1,
      search: 'Synthetic order',
      order: 'manual',
      ...(cursor ? { cursor } : {}),
    });
    collected.push(...page!.categories.map((c) => c.id));
    cursor = page!.nextCursor ?? undefined;
  } while (cursor);
  expect(collected).toEqual(expected.map((c) => c.id));
  expect(
    await categories.list(OWNER, SPACE, { limit: 1, order: 'manual', cursor: FOREIGN_CATEGORY }),
  ).toBeUndefined();
  const row = rows[0]!;
  const command = {
    ...context,
    id: row.id,
    expectedVersion: 1,
    idempotencyKey: randomUUID(),
    kind: 'category' as const,
    archived: false,
    name: 'Synthetic renamed category',
  };
  const run = (input: Parameters<typeof setReferenceConfiguration>[2]) =>
    withTenantContext(runtime.db, context, (trx) =>
      setReferenceConfiguration(trx, spaces, input, { mechanism: 'owner_session' }),
    );
  await run(command);
  await run(command);
  await expect(run({ ...command, icon: null })).rejects.toMatchObject({
    code: 'idempotency_conflict',
  });
  await withTenantContext(runtime.db, context, async (trx) => {
    expect(await readReferenceConfiguration(trx, SPACE, 'category', row.id)).toMatchObject({
      icon: 'food',
      color: '#123abc',
      sort_order: 10,
      version: 2,
    });
    expect(
      await trx
        .selectFrom('ledger_versions')
        .select('version')
        .where('financial_space_id', '=', SPACE)
        .execute(),
    ).toEqual([]);
    expect(
      await trx
        .selectFrom('postings')
        .select('id')
        .where('financial_space_id', '=', SPACE)
        .execute(),
    ).toEqual([]);
  });
  for (const invalid of [
    { icon: 'unknown' },
    { color: 'red' },
    { sort_order: 1.5 },
    { sort_order: 1000001 },
  ]) {
    await expect(
      run({ ...command, ...invalid, expectedVersion: 2, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  }
  await run({
    ...command,
    expectedVersion: 2,
    idempotencyKey: randomUUID(),
    icon: null,
    color: null,
    sort_order: 0,
  });
  await withTenantContext(runtime.db, context, async (trx) => {
    expect(await readReferenceConfiguration(trx, SPACE, 'category', row.id)).toMatchObject({
      icon: null,
      color: null,
      sort_order: 0,
      version: 3,
    });
  });
});

it('commits immutable historical prices, version, audit and one private invalidation atomically', async () => {
  const { createPriceObservation } = await import('../../src/assets/historical-rates.js');
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const command = {
    ...context,
    id: randomUUID(),
    idempotencyKey: 'historical-one',
    baseAssetId: OTHER_ASSET,
    quoteAssetId: ASSET,
    rate: '0.912345678901234567890123456789',
    observedAt: '2026-09-15T12:00:00.000Z',
    source: 'manual',
    priority: 100,
  };
  const run = (c: typeof command) =>
    withTenantContext(runtime.db, context, (trx) =>
      createPriceObservation(trx, spaces, c, { mechanism: 'owner_session' }),
    );
  const before = await producerCounts();
  const first = await run(command);
  expect(first).toMatchObject({ rate: command.rate, rate_version: '1' });
  await run({ ...command, id: randomUUID(), idempotencyKey: 'historical-two' });
  expect(await run(command)).toEqual(first);
  await expect(run({ ...command, rate: '2' })).rejects.toMatchObject({
    code: 'idempotency_conflict',
  });
  for (const rate of ['0', '-1', '1e3', `0.${'1'.repeat(31)}`])
    await expect(
      run({ ...command, id: randomUUID(), idempotencyKey: randomUUID(), rate }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  await expect(
    run({
      ...command,
      id: randomUUID(),
      idempotencyKey: 'wrong-pair',
      quoteAssetId: FOREIGN_ASSET,
    }),
  ).rejects.toMatchObject({ code: 'not_found' });
  const collision = { ...command, id: randomUUID() };
  const concurrent = await Promise.allSettled([
    run({ ...collision, idempotencyKey: 'race-a' }),
    run({ ...collision, idempotencyKey: 'race-b' }),
  ]);
  expect(concurrent.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(concurrent.find((r) => r.status === 'rejected')).toMatchObject({
    reason: { code: 'precondition_failed' },
  });
  await withSuperuser(database.superuserUrl, async (client) => {
    const versions = await client.query(
      'SELECT version::text FROM public.rate_versions WHERE financial_space_id=$1',
      [SPACE],
    );
    expect(versions.rows).toEqual([{ version: '3' }]);
    const events = await client.query(
      'SELECT payload,resource_id,event_type FROM public.outbox_events WHERE financial_space_id=$1 ORDER BY sequence',
      [SPACE],
    );
    expect(events.rows).toEqual(
      ['1', '2', '3'].map((rate_version) => ({
        payload: { version: 1, rate_version },
        resource_id: SPACE,
        event_type: 'rate.updated',
      })),
    );
    const audits = await client.query(
      "SELECT safe_metadata FROM public.audit_events WHERE financial_space_id=$1 AND action='price_observation.created'",
      [SPACE],
    );
    expect(audits.rows).toEqual(
      Array.from({ length: 3 }, () => ({ safe_metadata: { version: 1 } })),
    );
    const current = await client.query(
      'SELECT rate_version,manual_rate_atoms FROM public.assets WHERE id=$1',
      [OTHER_ASSET],
    );
    expect(current.rows).toEqual([{ rate_version: 1, manual_rate_atoms: null }]);
  });
  const committed = await producerCounts();
  expect({
    entries: committed['entries'],
    revisions: committed['revisions'],
    postings: committed['postings'],
  }).toEqual({
    entries: before['entries'],
    revisions: before['revisions'],
    postings: before['postings'],
  });
  for (const table of ['outbox_events', 'audit_events']) {
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        `CREATE FUNCTION public.reject_historical_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic historical refusal'; END $$; CREATE TRIGGER reject_historical BEFORE INSERT ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.reject_historical_write()`,
      );
    });
    await expect(
      run({ ...command, id: randomUUID(), idempotencyKey: `refuse-${table}` }),
    ).rejects.toThrow();
    await withSuperuser(database.superuserUrl, async (client) => {
      expect(
        (await client.query('SELECT count(*)::text AS count FROM public.price_observations')).rows,
      ).toEqual([{ count: '3' }]);
      expect((await client.query('SELECT version::text FROM public.rate_versions')).rows).toEqual([
        { version: '3' },
      ]);
      expect(
        (
          await client.query(
            'SELECT last_sequence::text AS version FROM public.space_event_sequences',
          )
        ).rows,
      ).toEqual([{ version: '3' }]);
      await client.query(
        `DROP TRIGGER reject_historical ON public.${table}; DROP FUNCTION public.reject_historical_write()`,
      );
    });
    expect(await producerCounts()).toEqual(committed);
  }
  await expect(
    withTenantContext(runtime.db, context, async (trx) => {
      await createPriceObservation(
        trx,
        spaces,
        { ...command, id: randomUUID(), idempotencyKey: 'explicit-rollback' },
        { mechanism: 'owner_session' },
      );
      throw new Error('synthetic rollback');
    }),
  ).rejects.toThrow('synthetic rollback');
  expect(await producerCounts()).toEqual(committed);
});

it('selects direct or exact inverse historical prices by priority, time and ID without looking forward', async () => {
  const { createPriceObservation, historicalValuation } =
    await import('../../src/assets/historical-rates.js');
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const record = (
    id: string,
    rate: string,
    priority: number,
    observedAt: string,
    inverse = false,
  ) =>
    withTenantContext(runtime.db, context, (trx) =>
      createPriceObservation(
        trx,
        spaces,
        {
          ...context,
          id,
          idempotencyKey: id,
          baseAssetId: inverse ? ASSET : OTHER_ASSET,
          quoteAssetId: inverse ? OTHER_ASSET : ASSET,
          rate,
          priority,
          observedAt,
          source: 'manual',
        },
        { mechanism: 'owner_session' },
      ),
    );
  const at = '2026-09-15T12:00:00.000Z';
  const query = {
    target_asset_id: ASSET,
    at,
    effective_date: null,
    timezone: null,
    positions: [
      { asset_id: OTHER_ASSET, quantity: '-9007199254740993.01' },
      { asset_id: ASSET, quantity: '2' },
    ],
  };
  const value = () =>
    withTenantContext(runtime.db, context, (trx) => historicalValuation(trx, SPACE, query));
  await record('10000000-0000-4000-8000-000000000010', '0.5', 50, at);
  await record('10000000-0000-4000-8000-000000000020', '3', 1, '2026-09-14T12:00:00.000Z', true);
  await record('10000000-0000-4000-8000-000000000030', '9', 0, '2026-09-15T12:00:00.001Z');
  const inverse = await value();
  expect(inverse).toMatchObject({
    known_subtotal: '-3002399751580329',
    incomplete: false,
    rate_version: '3',
    rounding: 'half_even',
  });
  expect(inverse.positions[0]).toMatchObject({
    value: '-3002399751580331',
    orientation: 'inverse',
    observation: { id: '10000000-0000-4000-8000-000000000020', rate: '3' },
  });
  await record('10000000-0000-4000-8000-000000000050', '0.5', 1, at);
  await record('10000000-0000-4000-8000-000000000040', '0.25', 1, at);
  const selected = await value();
  expect(selected.positions[0]).toMatchObject({
    value: '-2251799813685248.25',
    orientation: 'direct',
    observation: { id: '10000000-0000-4000-8000-000000000040' },
  });
  expect(await value()).toEqual(selected);
  const huge = {
    ...query,
    positions: [{ asset_id: OTHER_ASSET, quantity: `-${'9'.repeat(76)}.99` }],
  };
  await record(randomUUID(), '9'.repeat(48), 0, at);
  const large = await withTenantContext(runtime.db, context, (trx) =>
    historicalValuation(trx, SPACE, huge),
  );
  expect(large.positions[0]?.value?.length).toBeGreaterThan(110);
  expect(large.incomplete).toBe(false);
});

it('freezes historical local-date cutoffs and marks stale/future rates incomplete with stricter policies', async () => {
  const {
    createPriceObservation,
    historicalValuation,
    historicalCutoff,
    setHistoricalRatePolicy,
    readHistoricalRatePolicy,
  } = await import('../../src/assets/historical-rates.js');
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const run = <T>(f: (trx: import('kysely').Transaction<DatabaseSchema>) => Promise<T>) =>
    withTenantContext(runtime.db, context, f);
  const record = (at: string) =>
    run((trx) =>
      createPriceObservation(
        trx,
        spaces,
        {
          ...context,
          id: randomUUID(),
          idempotencyKey: randomUUID(),
          baseAssetId: OTHER_ASSET,
          quoteAssetId: ASSET,
          rate: '0.5',
          observedAt: at,
          source: 'manual',
          priority: 0,
        },
        { mechanism: 'owner_session' },
      ),
    );
  const query = {
    target_asset_id: ASSET,
    at: '2026-09-15T12:00:00.000Z',
    effective_date: null,
    timezone: null,
    positions: [
      { asset_id: ASSET, quantity: '7' },
      { asset_id: OTHER_ASSET, quantity: '1.03' },
    ],
  };
  await record('2026-09-15T12:00:00.001Z');
  expect(await run((trx) => historicalValuation(trx, SPACE, query))).toMatchObject({
    known_subtotal: '7',
    incomplete: true,
    unvalued_positions: [{ quantity: '1.03', value: null, reason: 'missing' }],
  });
  await record('2026-09-08T12:00:00.000Z');
  expect(await run((trx) => historicalValuation(trx, SPACE, query))).toMatchObject({
    known_subtotal: '7.52',
    incomplete: false,
  });
  expect(
    await run((trx) =>
      historicalValuation(trx, SPACE, {
        ...query,
        at: '2026-09-15T12:00:00.000Z',
        positions: [{ asset_id: OTHER_ASSET, quantity: '-1.03' }],
      }),
    ),
  ).toMatchObject({ known_subtotal: '-0.52' });
  const policy = {
    ...context,
    id: OTHER_ASSET,
    expectedVersion: 1,
    idempotencyKey: 'stricter',
    maxAgeSeconds: 604799,
  };
  await run((trx) => setHistoricalRatePolicy(trx, spaces, policy, { mechanism: 'owner_session' }));
  await run((trx) => setHistoricalRatePolicy(trx, spaces, policy, { mechanism: 'owner_session' }));
  expect(await run((trx) => historicalValuation(trx, SPACE, query))).toMatchObject({
    rate_version: '3',
    known_subtotal: '7',
    incomplete: true,
    unvalued_positions: [{ value: null, reason: 'stale' }],
  });
  expect(await run((trx) => readHistoricalRatePolicy(trx, SPACE, OTHER_ASSET))).toMatchObject({
    version: 2,
    max_age_seconds: 604799,
  });
  await expect(
    run((trx) =>
      setHistoricalRatePolicy(
        trx,
        spaces,
        { ...policy, idempotencyKey: 'stale-policy' },
        { mechanism: 'owner_session' },
      ),
    ),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  await expect(
    run((trx) =>
      setHistoricalRatePolicy(
        trx,
        spaces,
        { ...policy, idempotencyKey: 'too-old', expectedVersion: 2, maxAgeSeconds: 604801 },
        { mechanism: 'owner_session' },
      ),
    ),
  ).rejects.toMatchObject({ code: 'validation_failed' });
  for (const [effective_date, expected] of [
    ['2026-03-29', '2026-03-29T22:00:00.000Z'],
    ['2026-10-25', '2026-10-25T23:00:00.000Z'],
  ])
    expect(
      (
        await run((trx) =>
          historicalCutoff(trx, {
            at: null,
            effective_date: effective_date!,
            timezone: 'Europe/Paris',
          }),
        )
      ).date.toISOString(),
    ).toBe(expected);
  expect(
    await run((trx) =>
      historicalValuation(trx, SPACE, { ...query, at: '0001-01-01T00:00:00.000Z' }),
    ),
  ).toMatchObject({ known_subtotal: '7', incomplete: true });
  for (const effective_date of ['0000-01-01', '9999-12-31'])
    await expect(
      run((trx) => historicalCutoff(trx, { at: null, effective_date, timezone: 'UTC' })),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  for (const timezone of ['+01:00', 'UTC+1', 'Mars/Test'])
    await expect(
      run((trx) => historicalCutoff(trx, { at: null, effective_date: '2026-09-15', timezone })),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  await record('2026-03-29T21:59:59.999Z');
  await record('2026-03-29T22:00:00.000Z');
  const dateValue = await run((trx) =>
    historicalValuation(trx, SPACE, {
      ...query,
      at: null,
      effective_date: '2026-03-29',
      timezone: 'Europe/Paris',
    }),
  );
  expect(dateValue).toMatchObject({
    cutoff: '2026-03-29T22:00:00.000Z',
    cutoff_exclusive: true,
    positions: [{}, { observation: { observed_at: '2026-03-29T21:59:59.999Z' } }],
  });
});

it('confines historical rows and both pair references to their space with immutable exact storage', async () => {
  const { createPriceObservation, historicalValuation } =
    await import('../../src/assets/historical-rates.js');
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('BEGIN');
    await client.query(
      "INSERT INTO public.assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'GBP','fiat',2,2)",
      [FOREIGN_ASSET, FOREIGN_SPACE],
    );
    await client.query(
      "INSERT INTO public.financial_spaces(id,name,base_asset_id,timezone,default_locale,archived_at) VALUES($1,'Synthetic other space',$2,'UTC','en',now())",
      [FOREIGN_SPACE, FOREIGN_ASSET],
    );
    await client.query('COMMIT');
  });
  const command = {
    ...context,
    id: randomUUID(),
    idempotencyKey: 'owned-price',
    baseAssetId: OTHER_ASSET,
    quoteAssetId: ASSET,
    rate: '1.12345678901234567890123456789',
    observedAt: '2026-09-15T12:00:00.000Z',
    source: 'manual',
    priority: 1,
  };
  await withTenantContext(runtime.db, context, (trx) =>
    createPriceObservation(trx, spaces, command, { mechanism: 'owner_session' }),
  );
  for (const change of [{ baseAssetId: FOREIGN_ASSET }, { quoteAssetId: FOREIGN_ASSET }])
    await expect(
      withTenantContext(runtime.db, context, (trx) =>
        createPriceObservation(
          trx,
          spaces,
          { ...command, ...change, id: randomUUID(), idempotencyKey: randomUUID() },
          { mechanism: 'owner_session' },
        ),
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  await withTenantContext(
    runtime.db,
    { ...context, financialSpaceId: FOREIGN_SPACE },
    async (trx) => {
      expect(await trx.selectFrom('price_observations').selectAll().execute()).toEqual([]);
      expect(await trx.selectFrom('rate_versions').selectAll().execute()).toEqual([]);
      await expect(
        historicalValuation(trx, FOREIGN_SPACE, {
          target_asset_id: ASSET,
          at: command.observedAt,
          effective_date: null,
          timezone: null,
          positions: [{ asset_id: OTHER_ASSET, quantity: '1' }],
        }),
      ).rejects.toMatchObject({ code: 'not_found' });
    },
  );
  await withSuperuser(database.superuserUrl, async (client) => {
    const shape = await client.query(
      "SELECT numeric_precision,numeric_scale FROM information_schema.columns WHERE table_schema='public' AND table_name='price_observations' AND column_name='rate_atoms'",
    );
    expect(shape.rows).toEqual([{ numeric_precision: 78, numeric_scale: 0 }]);
    expect(
      (
        await client.query(
          "SELECT has_table_privilege('valtally_runtime','public.price_observations','UPDATE') AS update,has_table_privilege('valtally_runtime','public.price_observations','DELETE') AS delete",
        )
      ).rows,
    ).toEqual([{ update: false, delete: false }]);
    await expect(
      client.query(
        "INSERT INTO public.price_observations(id,financial_space_id,base_asset_id,quote_asset_id,rate_atoms,rate_scale,observed_at,source,priority,rate_version) VALUES($1,$2,$3,$4,1,0,$5,'manual',1,99)",
        [randomUUID(), SPACE, FOREIGN_ASSET, ASSET, command.observedAt],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });
});

it('bulk balances preserve exact scales and reject partial or foreign selections', async () => {
  const { readAccountBalances } = await import('../../src/ledger/account-balances.js');
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic balance category');
  const request = {
    actorId: OWNER,
    financialSpaceId: SPACE,
    command: {
      direction: 'expense' as const,
      accountId: LIABILITY_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '90071992547409.93' },
      effectiveDate: today(),
    },
  };
  const ready = await transactions.preview(request);
  if (!ready.ok) throw new Error('balance fixture preview');
  expect(
    (
      await transactions.commit({
        ...request,
        receipt: ready.result.receipt,
        idempotencyKey: 'bulk-balance',
      })
    ).ok,
  ).toBe(true);
  const read = (ids: string[]) =>
    withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
      readAccountBalances(trx, SPACE, ids),
    );
  const balances = await read([ASSET_ACCOUNT, LIABILITY_ACCOUNT, OTHER_ASSET_ACCOUNT]);
  expect(balances).toHaveLength(3);
  expect(balances?.find((b) => b.accountId === LIABILITY_ACCOUNT)).toMatchObject({
    quantity: '-90071992547409.93',
    naturalQuantity: '90071992547409.93',
    presentation: 'amount_owed',
    ledgerVersion: '1',
  });
  expect(balances?.find((b) => b.accountId === OTHER_ASSET_ACCOUNT)).toMatchObject({
    quantity: '0',
    asset: { id: OTHER_ASSET },
    ledgerVersion: '1',
  });
  expect(new Set(balances?.map((b) => b.ledgerVersion))).toEqual(new Set(['1']));
  const system = await withTenantContext(
    runtime.db,
    { actorId: OWNER, financialSpaceId: SPACE },
    (trx) =>
      trx
        .selectFrom('accounts')
        .select('id')
        .where('financial_space_id', '=', SPACE)
        .where('visibility', '=', 'system')
        .executeTakeFirstOrThrow(),
  );
  for (const ids of [
    [],
    [ASSET_ACCOUNT, ASSET_ACCOUNT],
    [ASSET_ACCOUNT, randomUUID()],
    [ASSET_ACCOUNT, FOREIGN_ACCOUNT],
    [ASSET_ACCOUNT, system.id],
  ])
    expect(await read(ids)).toBeUndefined();
});

it.each(['budget', 'debt'] as const)(
  'audit %s targets require the same space and an existing resource',
  async (target) => {
    const { categories } = services();
    const categoryId = await createCategory(categories, 'expense', 'Synthetic audit category');
    const id = randomUUID();
    await withSuperuser(database.superuserUrl, async (client) => {
      if (target === 'budget')
        await client.query(
          "INSERT INTO budget_allocations(id,financial_space_id,category_id,asset_id,start_date,end_date,timezone,limit_atoms) VALUES($1,$2,$3,$4,'2026-09-01','2026-10-01','UTC',100)",
          [id, SPACE, categoryId, ASSET],
        );
      else
        await client.query(
          "INSERT INTO debts(id,financial_space_id,account_id,direction,counterparty,note) VALUES($1,$2,$3,'lent','Synthetic party','')",
          [id, SPACE, ASSET_ACCOUNT],
        );
      await client.query('BEGIN');
      await client.query(
        "INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'EUR','fiat',2,2)",
        [FOREIGN_ASSET, FOREIGN_SPACE],
      );
      await client.query(
        "INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale,archived_at) VALUES($1,'Synthetic foreign space',$2,'UTC','en',now())",
        [FOREIGN_SPACE, FOREIGN_ASSET],
      );
      await client.query(
        'INSERT INTO financial_space_members(financial_space_id,user_id) VALUES($1,$2)',
        [FOREIGN_SPACE, OWNER],
      );
      await client.query('COMMIT');
    });
    const append = (space: string, resource: string) =>
      withSuperuser(database.superuserUrl, (client) =>
        client.query(
          "INSERT INTO audit_events(financial_space_id,actor_type,actor_id,action,target_type,target_id,source,correlation_id,safe_metadata) VALUES($1,'user',$2,$3,$4,$5,'api',$6,'{\"version\":1}')",
          [space, OWNER, `${target}.updated`, target, resource, randomUUID()],
        ),
      );
    await expect(append(SPACE, id)).resolves.toBeDefined();
    await expect(append(SPACE, randomUUID())).rejects.toMatchObject({
      code: '23503',
      constraint: `audit_events_${target}_fkey`,
    });
    await expect(append(FOREIGN_SPACE, id)).rejects.toMatchObject({
      code: '23503',
      constraint: `audit_events_${target}_fkey`,
    });
  },
);

it('resolves captured stored quotes without consulting providers or blocking Ledger writes', async () => {
  const { readAnalysis, resolveAnalysis } = await import('../../src/plugins/reports/analysis.js');
  const market = await import('../../src/assets/valuation.js');
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic delayed quote');
  await seedCurrentMarketQuote();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof market.publicRates>>>();
  const rates = vi.spyOn(market, 'publicRates').mockReturnValue(pending.promise);
  const pendingFetch = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>(() => pendingFetch.promise);
  vi.stubGlobal('fetch', fetcher);
  const report = withTenantContext(runtime.db, context, (trx) =>
    readAnalysis(trx, spaces, OWNER, SPACE, { from: '2020-01-01', to: '2020-02-01' }),
  ).then(resolveAnalysis);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const captured = await Promise.race([
      report,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('provider lookup blocked the report')), 3000);
      }),
    ]);
    clearTimeout(timeout);
    expect(captured?.totals).toEqual({ income: '0', expense: '0', net: '0' });
    expect(captured?.rates.find((row) => row.asset.id === OTHER_ASSET)?.rate).toBe('0.5');
    expect(rates).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    const write = async () => {
      const request = {
        ...context,
        command: {
          direction: 'expense' as const,
          accountId: ASSET_ACCOUNT,
          categoryId,
          amount: { assetId: ASSET, quantity: '1' },
          effectiveDate: '2020-01-02',
        },
      };
      const ready = await transactions.preview(request);
      if (!ready.ok) throw new Error('delayed quote fixture preview');
      return transactions.commit({
        ...request,
        receipt: ready.result.receipt,
        idempotencyKey: 'while-rate-pending',
      });
    };
    const committed = await Promise.race([
      write(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('public rate lookup blocked Ledger')), 3000);
      }),
    ]);
    expect(committed.ok).toBe(true);
    pending.resolve([]);
    expect((await report)?.totals).toEqual({ income: '0', expense: '0', net: '0' });
    expect((await transactions.list(OWNER, SPACE, { limit: 1 }))?.transactions).toHaveLength(1);
    const current = await withTenantContext(runtime.db, context, (trx) =>
      readAnalysis(trx, spaces, OWNER, SPACE, { from: '2020-01-01', to: '2020-02-01' }),
    ).then(resolveAnalysis);
    expect(current?.totals.expense).toBe('1');
  } finally {
    clearTimeout(timeout);
    pending.resolve([]);
    pendingFetch.resolve(new Response('', { status: 503 }));
    await report;
    rates.mockRestore();
  }
});

it('allows concurrent Ledger readers while excluding writers in the same space', async () => {
  const { sql } = await import('kysely');
  const { acquireLedgerReadLock, acquireLedgerWriteLock, LEDGER_WRITE_LOCK_NAMESPACE } =
    await import('../../src/ledger/journal.js');
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  await withTenantContext(runtime.db, context, async (reader) => {
    await acquireLedgerReadLock(reader, SPACE);
    await withTenantContext(runtime.db, context, async (other) => {
      await sql`select set_config('lock_timeout', '500ms', true)`.execute(other);
      await acquireLedgerReadLock(other, SPACE);
    });
    const attempt = await withTenantContext(runtime.db, context, async (writer) => {
      const result = await sql<{ acquired: boolean }>`select pg_try_advisory_xact_lock(
        hashtextextended(${SPACE}, hashtextextended(${LEDGER_WRITE_LOCK_NAMESPACE}, 0))
      ) as acquired`.execute(writer);
      return result.rows[0]!.acquired;
    });
    expect(attempt).toBe(false);
  });
  await withTenantContext(runtime.db, context, async (writer) => {
    await acquireLedgerWriteLock(writer, SPACE);
    // A composed writer can invoke a shared reader without upgrading its lock.
    await acquireLedgerReadLock(writer, SPACE);
    const attempt = await withTenantContext(runtime.db, context, async (reader) => {
      const result = await sql<{ acquired: boolean }>`select pg_try_advisory_xact_lock_shared(
        hashtextextended(${SPACE}, hashtextextended(${LEDGER_WRITE_LOCK_NAMESPACE}, 0))
      ) as acquired`.execute(reader);
      return result.rows[0]!.acquired;
    });
    expect(attempt).toBe(false);
  });
});

it('keeps a preview across unrelated metadata but invalidates selected metadata and report generations', async () => {
  const { setPerson } = await import('../../src/ledger/household.js');
  const { readReportVersion } = await import('../../src/ledger/reports.js');
  const { readAccountBalanceSnapshot } = await import('../../src/ledger/journal.js');
  const { categories, transactions } = services();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const auth = { mechanism: 'owner_session' as const };
  const participant = randomUUID(),
    unrelated = randomUUID();
  const change = (id: string, expectedVersion: number, name: string) =>
    withTenantContext(runtime.db, context, (trx) =>
      setPerson(
        trx,
        spaces,
        { ...context, id, expectedVersion, idempotencyKey: randomUUID() },
        { name, archived: false },
        auth,
      ),
    );
  await change(participant, 0, 'Synthetic selected person');
  const categoryId = await createCategory(categories, 'expense', 'Synthetic metadata category');
  const command = {
    direction: 'expense' as const,
    accountId: ASSET_ACCOUNT,
    categoryId,
    amount: { assetId: ASSET, quantity: '1' },
    effectiveDate: '2020-01-01',
    participantId: participant,
  };
  const first = await transactions.preview({ ...context, command });
  if (!first.ok) throw new Error('synthetic metadata preview failed');
  const generation = await withTenantContext(runtime.db, context, (trx) =>
    readReportVersion(trx, SPACE),
  );
  const before = await withTenantContext(runtime.db, context, (trx) =>
    readAccountBalanceSnapshot(trx, SPACE, ASSET_ACCOUNT),
  );
  await change(unrelated, 0, 'Synthetic unrelated person');
  const after = await withTenantContext(runtime.db, context, (trx) =>
    readAccountBalanceSnapshot(trx, SPACE, ASSET_ACCOUNT),
  );
  expect(after.financialVersion).toBe(before.financialVersion);
  expect(BigInt(after.ledgerVersion)).toBe(BigInt(before.ledgerVersion) + 1n);
  await expect(
    withTenantContext(runtime.db, context, (trx) => readReportVersion(trx, SPACE, generation)),
  ).rejects.toThrow('precondition_failed');
  expect(
    await transactions.commit({
      ...context,
      command,
      receipt: first.result.receipt,
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({ ok: true });
  const selected = await transactions.preview({ ...context, command });
  if (!selected.ok) throw new Error('synthetic selected preview failed');
  await change(participant, 1, 'Synthetic renamed selected person');
  expect(
    await transactions.commit({
      ...context,
      command,
      receipt: selected.result.receipt,
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({ ok: false, failure: { kind: 'preview_receipt_stale' } });
});

it.each(['lent', 'borrowed'] as const)(
  'atomically deletes %s debt activity with durable replay and unchanged unrelated balances',
  async (direction) => {
    const { setDebt, listDebts, deleteDebt } = await import('../../src/plugins/debts/service.js');
    const { createAccountsService } = await import('../../src/ledger/accounts.js');
    const { readDebtPositions } = await import('../../src/ledger/debt-positions.js');
    const assets = createAssetsService();
    const spaces = createSpacesService({ db: runtime.db, assets });
    const deps = {
      db: runtime.db,
      spaces,
      assets,
      mutations: createMutationResults(),
      audit: createAuditWriter(),
      outbox: createOutboxWriter(),
    };
    const accounts = createAccountsService(deps);
    const transfers = createTransfersService({ ...deps, masterKey });
    const context = { actorId: OWNER, financialSpaceId: SPACE };
    const auth = { mechanism: 'owner_session' as const };
    const read = () =>
      withTenantContext(runtime.db, context, (trx) =>
        listDebts(trx, spaces, accounts, SPACE, OWNER),
      );
    const create = async (quantity: string) => {
      const command = {
        ...context,
        id: randomUUID(),
        idempotencyKey: randomUUID(),
        expectedVersion: 0,
        direction,
        counterparty: 'Synthetic shared counterparty',
        due_date: null,
        note: '',
        account_id: null,
        asset_id: ASSET,
        funding: { money_account_id: ASSET_ACCOUNT, quantity, effective_date: '2020-01-01' },
      };
      await withTenantContext(runtime.db, context, (trx) =>
        setDebt(trx, spaces, accounts, command, auth, transfers),
      );
      return command;
    };
    const first = await create('100');
    const unrelated = await create('9');
    const debt = (await read()).debts.find((d) => d.id === first.id)!;
    const repayment = {
      ...context,
      command: {
        sourceAccountId: direction === 'lent' ? debt.account_id : ASSET_ACCOUNT,
        destinationAccountId: direction === 'lent' ? ASSET_ACCOUNT : debt.account_id,
        sourceAmount: { assetId: ASSET, quantity: '30' },
        destinationAmount: { assetId: ASSET, quantity: '30' },
        effectiveDate: '2020-01-02',
        comment: 'Synthetic repayment audit search',
        tags: ['Synthetic debt audit tag'],
      },
    };
    const ready = await transfers.preview(repayment);
    if (!ready.ok) throw new Error('synthetic repayment preview failed');
    expect(
      (
        await transfers.commit({
          ...repayment,
          receipt: ready.result.receipt,
          idempotencyKey: randomUUID(),
        })
      ).ok,
    ).toBe(true);
    const snapshot = () =>
      withTenantContext(runtime.db, context, async (trx) => ({
        debts: await trx.selectFrom('debts').selectAll().orderBy('id').execute(),
        accounts: await trx.selectFrom('accounts').selectAll().orderBy('id').execute(),
        entries: await trx.selectFrom('journal_entries').selectAll().orderBy('id').execute(),
        revisions: await trx
          .selectFrom('journal_entry_revisions')
          .selectAll()
          .orderBy('id')
          .execute(),
        postings: await trx.selectFrom('postings').selectAll().orderBy('id').execute(),
        results: await trx.selectFrom('mutation_results').selectAll().orderBy('id').execute(),
        versions: await trx.selectFrom('ledger_versions').selectAll().execute(),
        events: await withSuperuser(
          database.superuserUrl,
          async (client) =>
            (await client.query<{ id: string }>('SELECT id FROM outbox_events ORDER BY id')).rows,
        ),
        audit: await withSuperuser(
          database.superuserUrl,
          async (client) =>
            (await client.query<{ id: string }>('SELECT id FROM audit_events ORDER BY id')).rows,
        ),
      }));
    const data = await read();
    expect(data.debts.find((d) => d.id === first.id)?.remaining).toBe('70');
    const command = {
      ...context,
      id: first.id,
      expectedVersion: debt.version,
      expectedLedgerVersion: data.ledger_version,
      idempotencyKey: randomUUID(),
    };
    const remove = (c = command) =>
      withTenantContext(runtime.db, context, (trx) => deleteDebt(trx, spaces, c, auth));
    const before = await snapshot();
    await expect(remove({ ...command, expectedVersion: debt.version + 1 })).rejects.toMatchObject({
      code: 'precondition_failed',
    });
    await expect(remove({ ...command, expectedLedgerVersion: '0' })).rejects.toMatchObject({
      code: 'precondition_failed',
    });
    await expect(
      withTenantContext(runtime.db, { ...context, financialSpaceId: FOREIGN_SPACE }, (trx) =>
        deleteDebt(trx, spaces, { ...command, financialSpaceId: FOREIGN_SPACE }, auth),
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    // Simulate failure at the final event after all Ledger and debt writes.
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "CREATE FUNCTION public.synthetic_reject_debt_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type = 'debt.deleted' THEN RAISE EXCEPTION 'synthetic debt deletion refusal'; END IF; RETURN NEW; END $$; CREATE TRIGGER synthetic_reject_debt_delete BEFORE INSERT ON public.outbox_events FOR EACH ROW EXECUTE FUNCTION public.synthetic_reject_debt_delete();",
      ),
    );
    try {
      await expect(remove()).rejects.toThrow();
    } finally {
      await withSuperuser(database.superuserUrl, (client) =>
        client.query(
          'DROP TRIGGER synthetic_reject_debt_delete ON public.outbox_events; DROP FUNCTION public.synthetic_reject_debt_delete();',
        ),
      );
    }
    expect(await snapshot()).toEqual(before);
    expect(await remove()).toEqual({ resource_id: first.id });
    const after = await snapshot();
    expect(after.postings).toEqual(before.postings);
    const { readJournal } = await import('../../src/ledger/workspace.js');
    const deletedMatches = await withTenantContext(runtime.db, context, (trx) =>
      readJournal(
        trx,
        SPACE,
        {
          state: 'deleted',
          limit: 50,
          account_id: debt.account_id,
          search: 'Synthetic repayment audit search',
          tag: 'Synthetic debt audit tag',
        },
        assets,
      ),
    );
    expect(deletedMatches.operations).toHaveLength(1);
    expect(deletedMatches.operations[0]?.comment).toBe('Synthetic repayment audit search');
    expect(deletedMatches.summary[0]).toMatchObject({
      matching_change: '0',
      income: '0',
      expense: '0',
    });
    expect(after.revisions.length).toBe(before.revisions.length + 2);
    expect(
      after.revisions
        .filter((r) => !before.revisions.some((old) => old.id === r.id))
        .every((r) => r.state === 'deleted'),
    ).toBe(true);
    expect(after.accounts.find((a) => a.id === debt.account_id)?.archived_at).not.toBeNull();
    const remaining = await read();
    expect(remaining.debts.map((d) => d.id)).toEqual([unrelated.id]);
    expect(remaining.debts[0]?.remaining).toBe('9');
    const positions = await withTenantContext(runtime.db, context, (trx) =>
      readDebtPositions(trx, SPACE, [debt.account_id, ASSET_ACCOUNT]),
    );
    expect(positions.find((p) => p.account_id === debt.account_id)).toBeUndefined();
    const cash = positions.find((p) => p.account_id === ASSET_ACCOUNT)!;
    expect(BigInt(cash.debits) - BigInt(cash.credits)).toBe(direction === 'lent' ? -900n : 900n);
    expect(await remove()).toEqual({ resource_id: first.id });
    expect(await snapshot()).toEqual(after);
    await expect(remove({ ...command, expectedVersion: 2 })).rejects.toMatchObject({
      code: 'idempotency_conflict',
    });
    await expect(remove({ ...command, idempotencyKey: randomUUID() })).rejects.toMatchObject({
      code: 'not_found',
    });
    const { funding, ...metadata } = first;
    void funding;
    await expect(
      withTenantContext(runtime.db, context, (trx) =>
        setDebt(
          trx,
          spaces,
          accounts,
          {
            ...metadata,
            account_id: debt.account_id,
            expectedVersion: debt.version + 1,
            idempotencyKey: randomUUID(),
          },
          auth,
        ),
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    // A preview created before deletion cannot add an orphan repayment afterward.
    expect(
      (
        await transfers.commit({
          ...repayment,
          receipt: ready.result.receipt,
          idempotencyKey: randomUUID(),
        })
      ).ok,
    ).toBe(false);
    expect(await snapshot()).toEqual(after);
  },
);

it('deletes a settled linked debt including its opening and more than one batch of activity', async () => {
  const { setDebt, listDebts, deleteDebt } = await import('../../src/plugins/debts/service.js');
  const { createAccountsService } = await import('../../src/ledger/accounts.js');
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const deps = {
    db: runtime.db,
    spaces,
    assets,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
  };
  const accounts = createAccountsService(deps);
  const openings = createAccountOpeningsService({ ...deps, masterKey });
  const transfers = createTransfersService({ ...deps, masterKey });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const auth = { mechanism: 'owner_session' as const };
  const opening = {
    ...context,
    accountId: LIABILITY_ACCOUNT,
    command: { amount: { assetId: ASSET, quantity: '80' }, effectiveDate: '2020-01-01' },
  };
  const ready = await openings.preview(opening);
  if (!ready.ok || !ready.result.receipt) throw new Error('synthetic opening preview failed');
  expect(
    (
      await openings.commit({
        ...opening,
        receipt: ready.result.receipt,
        idempotencyKey: randomUUID(),
      })
    ).ok,
  ).toBe(true);
  const id = randomUUID();
  await withTenantContext(runtime.db, context, async (trx) => {
    await setDebt(
      trx,
      spaces,
      accounts,
      {
        ...context,
        id,
        idempotencyKey: randomUUID(),
        expectedVersion: 0,
        direction: 'borrowed',
        counterparty: 'Synthetic linked debt',
        due_date: null,
        note: '',
        account_id: LIABILITY_ACCOUNT,
        asset_id: ASSET,
      },
      auth,
    );
    for (let index = 0; index < 201; index++) {
      const repay = index === 200;
      const amount = { assetId: ASSET, quantity: repay ? '82' : '0.01' };
      const request = {
        ...context,
        command: {
          sourceAccountId: repay ? ASSET_ACCOUNT : LIABILITY_ACCOUNT,
          destinationAccountId: repay ? LIABILITY_ACCOUNT : ASSET_ACCOUNT,
          sourceAmount: amount,
          destinationAmount: amount,
          effectiveDate: '2020-01-02',
        },
      };
      const preview = await transfers.previewInContext(trx, request);
      if (!preview.ok) throw new Error('synthetic batch preview failed');
      const committed = await transfers.commitInContext(
        trx,
        { ...request, receipt: preview.result.receipt, idempotencyKey: randomUUID() },
        auth,
      );
      if (!committed.ok) throw new Error('synthetic batch commit failed');
    }
  });
  const data = await withTenantContext(runtime.db, context, (trx) =>
    listDebts(trx, spaces, accounts, SPACE, OWNER),
  );
  expect(data.debts[0]).toMatchObject({
    state: 'settled',
    remaining: '0',
    principal: '82',
    repaid: '82',
  });
  const command = {
    ...context,
    id,
    expectedVersion: 1,
    expectedLedgerVersion: data.ledger_version,
    idempotencyKey: randomUUID(),
  };
  const remove = () =>
    withTenantContext(runtime.db, context, (trx) => deleteDebt(trx, spaces, command, auth));
  const concurrent = await Promise.allSettled([remove(), remove()]);
  expect(concurrent.some((result) => result.status === 'fulfilled')).toBe(true);
  for (const result of concurrent) {
    if (result.status === 'fulfilled') expect(result.value).toEqual({ resource_id: id });
    else expect(result.reason).toMatchObject({ code: 'idempotency_in_progress' });
  }
  expect(await remove()).toEqual({ resource_id: id });
  const rows = await withTenantContext(runtime.db, context, (trx) =>
    trx.selectFrom('journal_entry_revisions').selectAll().execute(),
  );
  expect(rows.filter((r) => r.state === 'deleted')).toHaveLength(202);
  expect(rows.filter((r) => r.state === 'deleted' && r.entry_kind === 'opening')).toHaveLength(1);
  const balance = await openings.getBalance(OWNER, SPACE, ASSET_ACCOUNT);
  expect(balance?.quantity).toBe('0');
});

describe('four-level category hierarchy', () => {
  it('filters direction before sibling pagination and combines it with path search and archive', async () => {
    const { categories } = services();
    const name = `Synthetic direction ${randomUUID()}`;
    const ids: Record<'expense' | 'income', string[]> = { expense: [], income: [] };
    for (const direction of ['expense', 'income'] as const) {
      for (let index = 0; index < 2; index++) {
        const result = await categories.create({
          actorId: OWNER,
          financialSpaceId: SPACE,
          idempotencyKey: randomUUID(),
          direction,
          name: `${name} ${index}`,
          sort_order: index,
        });
        if (!result.ok) throw new Error('synthetic category creation failed');
        ids[direction].push(result.result.id);
      }
    }
    for (const direction of ['expense', 'income'] as const) {
      const found: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await categories.list(OWNER, SPACE, {
          direction,
          state: 'active',
          roots_only: true,
          search: name,
          order: 'manual',
          limit: 1,
          ...(cursor ? { cursor } : {}),
        });
        expect(page?.categories.every((row) => row.direction === direction)).toBe(true);
        found.push(...page!.categories.map((row) => row.id));
        cursor = page!.nextCursor ?? undefined;
      } while (cursor);
      expect(found).toEqual(ids[direction]);
    }
    const child = await categories.create({
      actorId: OWNER,
      financialSpaceId: SPACE,
      idempotencyKey: randomUUID(),
      direction: 'income',
      name: 'Synthetic archived child',
      parentId: ids.income[0]!,
    });
    if (!child.ok) throw new Error('synthetic category creation failed');
    await withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
      trx
        .updateTable('categories')
        .set({ archived_at: new Date() })
        .where('id', '=', child.result.id)
        .execute(),
    );
    const archived = await categories.list(OWNER, SPACE, {
      direction: 'income',
      state: 'archived',
      parent_id: ids.income[0]!,
      search: name,
      limit: 1,
    });
    expect(archived?.categories.map((row) => row.id)).toEqual([child.result.id]);
    const wrongDirection = await categories.list(OWNER, SPACE, {
      direction: 'expense',
      state: 'archived',
      parent_id: ids.income[0]!,
      search: name,
      limit: 1,
    });
    expect(wrongDirection?.categories).toEqual([]);
    const all = await categories.list(OWNER, SPACE, {
      state: 'active',
      search: name,
      roots_only: true,
      limit: 50,
    });
    expect(all?.categories).toHaveLength(4);
  });
  it('keeps complete paths, parent choices and tree pages while rejecting a fifth level', async () => {
    const { categories } = services();
    const ids: string[] = [];
    for (const name of ['Synthetic root', 'Branch', 'Group', 'Leaf']) {
      const result = await categories.create({
        actorId: OWNER,
        financialSpaceId: SPACE,
        idempotencyKey: randomUUID(),
        direction: 'expense',
        name,
        parentId: ids.at(-1) ?? null,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('category creation failed');
      ids.push(result.result.id);
    }
    const fifth = await categories.create({
      actorId: OWNER,
      financialSpaceId: SPACE,
      idempotencyKey: randomUUID(),
      direction: 'expense',
      name: 'Too deep',
      parentId: ids[3]!,
    });
    expect(fifth).toMatchObject({
      ok: false,
      failure: { kind: 'validation_failed', fields: ['parent_id'] },
    });
    const roots = await categories.list(OWNER, SPACE, { limit: 50, roots_only: true });
    expect(roots?.categories.find((c) => c.id === ids[0])).toMatchObject({
      depth: 1,
      has_children: true,
      path: 'Synthetic root',
    });
    expect(roots?.categories.some((c) => c.id === ids[1])).toBe(false);
    const children = await categories.list(OWNER, SPACE, { limit: 50, parent_id: ids[0]! });
    expect(children?.categories.map((c) => c.id)).toEqual([ids[1]]);
    expect(children?.categories[0]).toMatchObject({ depth: 2, path: 'Synthetic root › Branch' });
    const leaf = await withTenantContext(
      runtime.db,
      { actorId: OWNER, financialSpaceId: SPACE },
      (trx) => categories.readInContext(trx, SPACE, ids[3]!),
    );
    expect(leaf?.path).toBe('Synthetic root › Branch › Group › Leaf');
    const { readReferenceConfiguration } =
      await import('../../src/ledger/reference-configuration.js');
    const configured = await withTenantContext(
      runtime.db,
      { actorId: OWNER, financialSpaceId: SPACE },
      (trx) => readReferenceConfiguration(trx, SPACE, 'category', ids[3]!),
    );
    expect(configured).toMatchObject({ path: 'Synthetic root › Branch › Group › Leaf' });
    const page = await categories.list(OWNER, SPACE, { limit: 50, search: 'Synthetic root' });
    expect(page?.categories.find((c) => c.id === ids[3])?.path).toBe(
      'Synthetic root › Branch › Group › Leaf',
    );
    const { readEntryChoices } = await import('../../src/ledger/entry-choices.js');
    const choices = await withTenantContext(
      runtime.db,
      { actorId: OWNER, financialSpaceId: SPACE },
      (trx) =>
        readEntryChoices(trx, SPACE, { kind: 'expense', search: 'Synthetic root', limit: 50 }),
    );
    expect(choices.matches.map((c) => c.id)).toEqual(expect.arrayContaining(ids));
    const parents = await withTenantContext(
      runtime.db,
      { actorId: OWNER, financialSpaceId: SPACE },
      (trx) =>
        readEntryChoices(trx, SPACE, {
          kind: 'expense',
          search: 'Synthetic root',
          max_depth: '3',
          limit: 50,
        }),
    );
    expect(parents.matches.map((c) => c.id)).toEqual(expect.arrayContaining(ids.slice(0, 3)));
    expect(parents.matches.some((c) => c.id === ids[3])).toBe(false);
    expect(choices.matches.find((c) => c.id === ids[3])?.name).toBe(
      'Synthetic root › Branch › Group › Leaf',
    );
    const { validateCategoryParent } = await import('../../src/ledger/category-tree.js');
    await expect(
      withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
        validateCategoryParent(trx, SPACE, ids[0], 'expense', ids[2]!),
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    const other = await categories.create({
      actorId: OWNER,
      financialSpaceId: SPACE,
      idempotencyKey: randomUUID(),
      direction: 'expense',
      name: 'Other root',
    });
    if (!other.ok) throw new Error('category creation failed');
    await expect(
      withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
        validateCategoryParent(trx, SPACE, ids[0], 'expense', other.result.id),
      ),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
      validateCategoryParent(trx, SPACE, ids[1], 'expense', other.result.id),
    );
    const { transactions } = services();
    for (const categoryId of ids) {
      const request = {
        actorId: OWNER,
        financialSpaceId: SPACE,
        command: {
          direction: 'expense' as const,
          accountId: ASSET_ACCOUNT,
          categoryId,
          amount: { assetId: ASSET, quantity: '1' },
          effectiveDate: today(),
        },
      };
      const preview = await transactions.preview(request);
      expect(preview.ok).toBe(true);
      if (!preview.ok) throw new Error('tree transaction preview');
      expect(
        (
          await transactions.commit({
            ...request,
            receipt: preview.result.receipt,
            idempotencyKey: randomUUID(),
          })
        ).ok,
      ).toBe(true);
    }
    expect(
      (
        await transactions.journal(OWNER, SPACE, {
          limit: 50,
          category_id: ids[0]!,
          include_subcategories: true,
        })
      )?.operations,
    ).toHaveLength(4);
    expect(
      (
        await transactions.journal(OWNER, SPACE, {
          limit: 50,
          category_id: ids[0]!,
          include_subcategories: false,
        })
      )?.operations,
    ).toHaveLength(1);
    const { readJournalReport } = await import('../../src/ledger/reports.js');
    const report = await withTenantContext(
      runtime.db,
      { actorId: OWNER, financialSpaceId: SPACE },
      (trx) =>
        readJournalReport(trx, SPACE, {
          asset_id: ASSET,
          category_id: ids[0]!,
          include_subcategories: true,
          group: 'categories',
        }),
    );
    expect(report?.categories).toHaveLength(4);
    expect(report?.categories.find((c) => c.id === ids[3])?.name).toBe(
      'Synthetic root › Branch › Group › Leaf',
    );
    const { setReferenceConfiguration } =
      await import('../../src/ledger/reference-configuration.js');
    const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
    const move = (id: string, parentId: string, expectedVersion = 1) =>
      withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
        setReferenceConfiguration(
          trx,
          spaces,
          {
            actorId: OWNER,
            financialSpaceId: SPACE,
            kind: 'category',
            id,
            expectedVersion,
            idempotencyKey: randomUUID(),
            archived: false,
            parentId,
          },
          { mechanism: 'owner_session' },
        ),
      );
    await expect(move(ids[0]!, ids[3]!)).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(move(ids[0]!, other.result.id)).rejects.toMatchObject({
      code: 'validation_failed',
    });
    const unchanged = await categories.list(OWNER, SPACE, { limit: 50, parent_id: ids[0]! });
    expect(unchanged?.categories.map((c) => c.id)).toEqual([ids[1]]);
    await move(ids[1]!, other.result.id);
    const moved = await categories.list(OWNER, SPACE, { limit: 50, search: 'Other root' });
    expect(moved?.categories.find((c) => c.id === ids[3])?.path).toBe(
      'Other root › Branch › Group › Leaf',
    );
    expect(
      (
        await transactions.journal(OWNER, SPACE, {
          limit: 50,
          category_id: ids[0]!,
          include_subcategories: true,
        })
      )?.operations,
    ).toHaveLength(1);
    expect(
      (
        await transactions.journal(OWNER, SPACE, {
          limit: 50,
          category_id: other.result.id,
          include_subcategories: true,
        })
      )?.operations,
    ).toHaveLength(3);
    const income = await categories.create({
      actorId: OWNER,
      financialSpaceId: SPACE,
      idempotencyKey: randomUUID(),
      direction: 'income',
      name: 'Income root',
    });
    if (!income.ok) throw new Error('income fixture failed');
    await expect(move(ids[1]!, income.result.id, 2)).rejects.toMatchObject({
      code: 'validation_failed',
    });
    await expect(move(ids[1]!, randomUUID(), 2)).rejects.toMatchObject({
      code: 'validation_failed',
    });
    await expect(
      withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
        trx
          .insertInto('categories')
          .values({
            id: randomUUID(),
            financial_space_id: SPACE,
            direction: 'expense',
            name: 'Database fifth',
            parent_id: ids[3]!,
          })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

it('Overview root totals reconcile with Reports and drilldowns preserve allocations, revisions and space boundaries', async () => {
  const { readOverviewPeriod, resolveOverviewPeriod } =
    await import('../../src/reporting/overview-period.js');
  const { readAnalysis, resolveAnalysis } = await import('../../src/reporting/analysis.js');
  await seedCurrentMarketQuote();
  const { categories, transactions } = services();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const category = async (name: string, parentId?: string) => {
    const result = await categories.create({
      ...context,
      idempotencyKey: randomUUID(),
      name,
      direction: 'expense',
      ...(parentId ? { parentId } : {}),
    });
    if (!result.ok) throw new Error('synthetic overview category');
    return result.result.id;
  };
  const root = await category('Synthetic root');
  const child = await category('Synthetic child', root);
  const other = await category('Synthetic other');
  const post = async (categoryId: string, quantity: string, foreign = false) => {
    const request = {
      ...context,
      command: {
        direction: 'expense' as const,
        accountId: foreign ? OTHER_ASSET_ACCOUNT : ASSET_ACCOUNT,
        categoryId,
        amount: { assetId: foreign ? OTHER_ASSET : ASSET, quantity },
        effectiveDate: '2020-01-02',
      },
    };
    const ready = await transactions.preview(request);
    if (!ready.ok) throw new Error('synthetic overview preview');
    const saved = await transactions.commit({
      ...request,
      receipt: ready.result.receipt,
      idempotencyKey: randomUUID(),
    });
    if (!saved.ok) throw new Error('synthetic overview commit');
    return saved.result.journalEntryId;
  };
  try {
    await post(root, '0.01', true);
    await post(child, '0.01', true);
    const otherEntry = await post(other, '9007199254740993.01');
    const overview = () =>
      withTenantContext(runtime.db, context, (trx) =>
        readOverviewPeriod(trx, spaces, OWNER, SPACE, '2020-01'),
      ).then(resolveOverviewPeriod);
    const result = await overview();
    const reports = await withTenantContext(runtime.db, context, (trx) =>
      readAnalysis(trx, spaces, OWNER, SPACE, { from: '2020-01-01', to: '2020-01-31' }),
    ).then(resolveAnalysis);
    expect(result?.totals).toEqual(reports?.totals);
    // Each original category rounds its half-cent independently; regrouping cannot create a cent.
    expect(result?.categories.find((row) => row.id === root)?.expense).toBe('0');
    expect(result?.totals.expense).toBe('9007199254740993.01');
    const remainder = (await transactions.journal(OWNER, SPACE, {
      kind: 'expense',
      exclude_category_ids: root,
      uncategorized: false,
      limit: 1,
    }))!;
    expect(remainder.operations.map((row) => row.id)).toEqual([otherEntry]);
    expect(
      (
        await transactions.journal(OWNER, SPACE, {
          category_id: root,
          include_subcategories: true,
          limit: 50,
        })
      )?.operations,
    ).toHaveLength(2);
    expect(
      (await transactions.journal(OWNER, SPACE, { uncategorized: true, limit: 50 }))?.operations,
    ).toHaveLength(0);
    await expect(
      transactions.journal(OWNER, SPACE, {
        kind: 'expense',
        exclude_category_ids: other,
        uncategorized: false,
        limit: 1,
        ledger_version: remainder.ledger_version,
        selection_version: remainder.selection_version,
      }),
    ).rejects.toMatchObject({ code: 'precondition_failed' });
    const row = remainder.operations[0]!;
    const deletion = {
      ...context,
      command: { action: 'delete' as const, entryId: row.id, expectedRevisionId: row.revision_id },
    };
    const preview = await transactions.corrections.preview(deletion);
    if (!preview.ok) throw new Error('synthetic overview deletion');
    expect(
      (
        await transactions.corrections.commit({
          ...deletion,
          receipt: preview.result.receipt,
          idempotencyKey: randomUUID(),
        })
      ).ok,
    ).toBe(true);
    expect((await overview())?.totals.expense).toBe('0');
    expect(
      await withTenantContext(
        runtime.db,
        { actorId: OWNER, financialSpaceId: FOREIGN_SPACE },
        (trx) => readOverviewPeriod(trx, spaces, OWNER, FOREIGN_SPACE, '2020-01'),
      ),
    ).toBeUndefined();
  } finally {
    await withSuperuser(database.superuserUrl, (client) =>
      client.query('DELETE FROM market_observations'),
    );
  }
});

it('pages alphabetic category branches independently of UUID and preserves exact separator names', async () => {
  const { readEntryChoices } = await import('../../src/ledger/entry-choices.js');
  const { categories } = services();
  const ids = Array.from({ length: 7 }, () => randomUUID())
    .sort()
    .reverse();
  const names = [
    'Медицина',
    'Больница',
    'Больница',
    'Анализы',
    'Аптека',
    'Ипотека',
    'Мед › помощь',
  ];
  const parents = [null, ids[0], ids[0], ids[1], ids[0], null, null];
  await withSuperuser(database.superuserUrl, async (client) => {
    for (let index = 0; index < ids.length; index++)
      await client.query(
        "INSERT INTO public.categories(id,financial_space_id,name,direction,parent_id) VALUES($1,$2,$3,'expense',$4)",
        [ids[index], SPACE, names[index], parents[index]],
      );
  });
  // Identically named siblings keep their own descendants contiguous using the ID tie-breaker.
  const expected = [ids[5], ids[6], ids[0], ids[4], ids[2], ids[1], ids[3]];
  const filtered = await categories.list(OWNER, SPACE, { order: 'alphabetical', limit: 50 });
  expect(filtered?.categories.map((row) => row.id)).toEqual(expected);
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await withTenantContext(
      runtime.db,
      { actorId: OWNER, financialSpaceId: SPACE },
      (trx) =>
        readEntryChoices(trx, SPACE, { kind: 'expense', limit: 2, ...(cursor ? { cursor } : {}) }),
    );
    seen.push(...page.matches.map((row) => row.id));
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  expect(seen).toEqual(expected);
  const branch = await withTenantContext(
    runtime.db,
    { actorId: OWNER, financialSpaceId: SPACE },
    (trx) => readEntryChoices(trx, SPACE, { kind: 'expense', search: 'Медицина', limit: 50 }),
  );
  expect(branch.matches.map((row) => row.id)).toEqual(expected.slice(2));
  const exact = await withTenantContext(
    runtime.db,
    { actorId: OWNER, financialSpaceId: SPACE },
    (trx) => readEntryChoices(trx, SPACE, { kind: 'expense', search: 'Мед › помощь', limit: 50 }),
  );
  expect(exact.matches[0]).toMatchObject({ category_name: 'Мед › помощь', depth: 1 });
});

it('filters journal columns before paging and totals, with literal text and exact absolute amounts', async () => {
  const { categories, transactions } = services();
  const category = await categories.create({
    actorId: OWNER,
    financialSpaceId: SPACE,
    idempotencyKey: randomUUID(),
    name: 'Synthetic icons',
    direction: 'expense',
    icon: 'gift',
  });
  if (!category.ok) throw new Error('synthetic category');
  const person = randomUUID();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      'INSERT INTO public.household_people (id, financial_space_id, name, version) VALUES ($1,$2,$3,1)',
      [person, SPACE, 'Synthetic participant'],
    ),
  );
  for (const [quantity, merchant, comment, participantId] of [
    ['12.34', 'Synthetic 10% store', 'Selected note', person],
    ['12.34', 'Synthetic 10% store', 'Selected note', person],
    ['12.35', 'Synthetic 100 store', 'Other note', null],
  ] as const) {
    const request = {
      actorId: OWNER,
      financialSpaceId: SPACE,
      command: {
        direction: 'expense' as const,
        accountId: ASSET_ACCOUNT,
        categoryId: category.result.id,
        amount: { assetId: ASSET, quantity },
        effectiveDate: '2020-01-02',
        merchant,
        comment,
        participantId,
      },
    };
    const preview = await transactions.preview(request);
    if (!preview.ok) throw new Error('synthetic column preview');
    expect(
      (
        await transactions.commit({
          ...request,
          receipt: preview.result.receipt,
          idempotencyKey: randomUUID(),
        })
      ).ok,
    ).toBe(true);
  }
  const filters = {
    limit: 1,
    merchant: '10%',
    comment: 'selected',
    participant_id: person,
    asset_id: ASSET,
    amount_min: '12.34',
    amount_max: '12.34',
  };
  const first = (await transactions.journal(OWNER, SPACE, filters))!;
  expect(first.operations).toHaveLength(1);
  expect(first.operations[0]?.category).toMatchObject({ icon: 'gift' });
  expect(first.summary.find((s) => s.asset.id === ASSET)).toMatchObject({
    expense: '24.68',
    closing: '-37.03',
  });
  // Each new filter alone must bypass the unfiltered all-time summary fast path.
  for (const [restriction, expense, matchingChange] of [
    [{ merchant: '10%' }, '24.68', '-24.68'],
    [{ comment: 'selected' }, '24.68', '-24.68'],
    [{ participant_id: person }, '24.68', '-24.68'],
    [{ asset_id: ASSET, amount_min: '12.35' }, '12.35', '-12.35'],
    [{ asset_id: ASSET, amount_max: '12.34' }, '24.68', '-24.68'],
  ] as const) {
    const result = (await transactions.journal(OWNER, SPACE, { limit: 1, ...restriction }))!;
    expect(result.summary.find((row) => row.asset.id === ASSET)).toMatchObject({
      expense,
      matching_change: matchingChange,
      closing: '-37.03',
    });
  }
  expect(first.next_cursor).toBeTruthy();
  const continuation = {
    ...filters,
    cursor: first.next_cursor!,
    ledger_version: first.ledger_version,
    selection_version: first.selection_version,
  };
  const second = (await transactions.journal(OWNER, SPACE, continuation))!;
  expect(second.operations).toHaveLength(1);
  expect(second.operations[0]?.id).not.toBe(first.operations[0]?.id);
  expect(second.next_cursor).toBeNull();
  for (const changed of [
    { merchant: '100' },
    { comment: 'Other' },
    { participant_id: randomUUID() },
    { amount_min: '12' },
    { amount_max: '13' },
  ])
    await expect(
      transactions.journal(OWNER, SPACE, { ...continuation, ...changed }),
    ).rejects.toMatchObject({ code: 'precondition_failed' });
  // A participant does not imply account ownership and another participant cannot match.
  expect(
    (await transactions.journal(OWNER, SPACE, { ...filters, person_id: person }))?.operations,
  ).toEqual([]);
  expect(
    (await transactions.journal(OWNER, SPACE, { ...filters, participant_id: randomUUID() }))
      ?.operations,
  ).toEqual([]);
  for (const invalid of [
    { amount_min: '1' },
    { asset_id: ASSET, amount_min: '-1' },
    { asset_id: ASSET, amount_min: '12.345' },
    { asset_id: ASSET, amount_min: '20', amount_max: '10' },
  ])
    await expect(
      transactions.journal(OWNER, SPACE, { limit: 10, ...invalid }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
});

it('preserves installed category icons, explicit clears and tenant policies on restart', async () => {
  const examples = [
    ['expense_gifts', 'gift', 2],
    ['expense_gifts_gift_spending', 'food', 1],
    ['expense_food', null, 2],
    [null, null, 1],
  ] as const;
  const ids = examples.map(() => randomUUID());
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('BEGIN');
    for (const [index, [template, icon, version]] of examples.entries())
      await client.query(
        'INSERT INTO public.categories (id, financial_space_id, name, direction, template_code, icon, version) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [ids[index], SPACE, `Synthetic migration ${index}`, 'expense', template, icon, version],
      );
    await client.query('COMMIT');
  });
  const migration = createMigrationDatabase(database.migrationUrl, discardDatabaseErrors);
  try {
    const known = await loadMigrationCatalog(productionMigrationsDirectory());
    expect((await migrateToLatest(migration.db, known)).appliedVersions).toEqual([]);
  } finally {
    await migration.close();
  }
  await withSuperuser(database.superuserUrl, async (client) => {
    const rows = await client.query<{ id: string; icon: string | null; version: number }>(
      'SELECT id, icon, version FROM public.categories WHERE id = ANY($1::uuid[])',
      [ids],
    );
    expect(ids.map((id) => rows.rows.find((row) => row.id === id))).toEqual([
      { id: ids[0], icon: 'gift', version: 2 },
      { id: ids[1], icon: 'food', version: 1 },
      { id: ids[2], icon: null, version: 2 },
      { id: ids[3], icon: null, version: 1 },
    ]);
    const policy = await client.query(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.categories'::regclass",
    );
    expect(policy.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });
});

it('keeps report include/exclude allocations, comparison cells and source drilldowns in the same space', async () => {
  const { readAnalysis, resolveAnalysis } = await import('../../src/reporting/analysis.js');
  const { categories, transactions, transfers } = services();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const root = await createCategory(categories, 'expense', 'Synthetic reports root', randomUUID());
  const childResult = await categories.create({
    ...context,
    direction: 'expense',
    name: 'Synthetic reports child',
    parentId: root,
    idempotencyKey: randomUUID(),
  });
  if (!childResult.ok) throw new Error('synthetic report child');
  const child = childResult.result.id;
  const excluded = await createCategory(
    categories,
    'expense',
    'Synthetic reports excluded',
    randomUUID(),
  );
  const post = async (date: string, tags: string[], quantity = '10') => {
    const command = {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId: child,
      amount: { assetId: ASSET, quantity },
      effectiveDate: date,
      tags,
      items: [{ name: 'Synthetic excluded allocation', amount: '4', category_id: excluded }],
    };
    const preview = await transactions.preview({ ...context, command });
    if (!preview.ok) throw new Error('synthetic report preview');
    const saved = await transactions.commit({
      ...context,
      command,
      receipt: preview.result.receipt,
      idempotencyKey: randomUUID(),
    });
    if (!saved.ok) throw new Error('synthetic report commit');
    return saved.result.journalEntryId;
  };
  const first = await post('2020-01-05', ['Synthetic keep']);
  const second = await post('2020-01-06', ['Synthetic keep', 'Synthetic reject']);
  const third = await post('2020-01-07', [], '7');
  await post('2019-12-05', ['Synthetic keep']);
  const tagRows = (await transactions.tags(OWNER, SPACE, { limit: 50 }))!.tags;
  const keep = tagRows.find((tag) => tag.name === 'Synthetic keep')!.id;
  const reject = tagRows.find((tag) => tag.name === 'Synthetic reject')!.id;
  const scope = {
    asset_id: ASSET,
    from: '2020-01-01',
    to: '2020-01-31',
    account_ids: `${ASSET_ACCOUNT},${LIABILITY_ACCOUNT}`,
    exclude_account_ids: LIABILITY_ACCOUNT,
    category_ids: `${root},${excluded}`,
    exclude_category_ids: excluded,
    tag_ids: `${keep},${reject}`,
    exclude_tag_ids: reject,
  };
  const report = await withTenantContext(runtime.db, context, (trx) =>
    readAnalysis(trx, spaces, OWNER, SPACE, {
      ...scope,
      compare_from: '2019-12-01',
      compare_to: '2019-12-31',
    }),
  ).then(resolveAnalysis);
  expect(report).toMatchObject({
    totals: { income: '0', expense: '6', net: '-6' },
    category_months: [{ category_id: child, month: '2020-01', expense: '6' }],
    comparison: {
      totals: { expense: '6' },
      categories: [{ id: child, expense: '6' }],
      category_months: [{ category_id: child, month: '2019-12', expense: '6' }],
      months: [{ month: '2019-12', expense: '6' }],
      days: [{ date: '2019-12-05', expense: '6' }],
    },
  });
  const { readReportTagExpenses, resolveReportTagExpenses } =
    await import('../../src/reporting/tag-expenses.js');
  const tagsForScope = await withTenantContext(runtime.db, context, (trx) =>
    readReportTagExpenses(trx, spaces, OWNER, SPACE, scope),
  ).then(resolveReportTagExpenses);
  expect(tagsForScope?.tag_expenses).toEqual([
    { id: keep, name: 'Synthetic keep', expense: '6', incomplete: false },
  ]);
  const overlapping = await withTenantContext(runtime.db, context, (trx) =>
    readAnalysis(trx, spaces, OWNER, SPACE, {
      ...scope,
      exclude_tag_ids: undefined,
      tag_id: keep,
    }),
  ).then(resolveAnalysis);
  expect(overlapping?.totals.expense).toBe('12');
  const overlappingTags = await withTenantContext(runtime.db, context, (trx) =>
    readReportTagExpenses(trx, spaces, OWNER, SPACE, {
      ...scope,
      exclude_tag_ids: undefined,
      tag_id: keep,
    }),
  ).then(resolveReportTagExpenses);
  expect(overlappingTags?.tag_expenses).toHaveLength(2);
  expect(overlappingTags?.tag_expenses).toEqual(
    expect.arrayContaining([
      { id: keep, name: 'Synthetic keep', expense: '12', incomplete: false },
      { id: reject, name: 'Synthetic reject', expense: '6', incomplete: false },
    ]),
  );
  const tagDrilldown = await transactions.journal(OWNER, SPACE, {
    ...scope,
    exclude_tag_ids: undefined,
    tag_id: keep,
    report_tag_id: reject,
    report_flows: true,
    include_transfer_fees: true,
    kind: 'expense',
    limit: 50,
  });
  expect(tagDrilldown?.operations.map((row) => row.id)).toEqual([second]);
  const otherScope = { ...scope, report_flows: true, kind: 'expense' as const, limit: 50 };
  expect(
    (await transactions.journal(OWNER, SPACE, {
      ...otherScope,
      report_exact_category_ids: [child],
    }))!.operations.map((row) => row.id),
  ).toEqual([first]);
  expect(
    (await transactions.journal(OWNER, SPACE, {
      ...otherScope,
      report_exact_category_ids: [root],
    }))!.operations,
  ).toEqual([]);
  const { readSortedReportOperations } = await import('../../src/reporting/report-operations.js');
  const boundOther = await withTenantContext(runtime.db, context, (trx) =>
    readSortedReportOperations(
      trx,
      { spaces, assets: createAssetsService() },
      OWNER,
      SPACE,
      { ...scope, report_flows: true, include_transfer_fees: true, kind: 'expense', limit: 8 },
      { other: true, otherSnapshot: report!.grouping_snapshot },
    ),
  );
  expect(boundOther?.operations).toEqual([]);
  await expect(
    withTenantContext(runtime.db, context, (trx) =>
      readSortedReportOperations(
        trx,
        { spaces, assets: createAssetsService() },
        OWNER,
        SPACE,
        { ...scope, report_flows: true, include_transfer_fees: true, kind: 'expense', limit: 8 },
        { other: true, otherSnapshot: '0'.repeat(64) },
      ),
    ),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  const sorting = {
    ...scope,
    tag_ids: undefined,
    exclude_tag_ids: undefined,
    report_flows: true,
    include_transfer_fees: true,
    kind: 'expense' as const,
    order: 'asc' as const,
    limit: 1,
  };
  const sortedPage = await withTenantContext(runtime.db, context, (trx) =>
    readSortedReportOperations(
      trx,
      { spaces, assets: createAssetsService() },
      OWNER,
      SPACE,
      sorting,
      { valuationSnapshot: report!.valuation_snapshot },
    ),
  );
  expect(sortedPage?.operations.map((row) => row.id)).toEqual([third]);
  expect(sortedPage?.amounts).toEqual([{ id: third, amount: '3' }]);
  expect(sortedPage?.next_cursor).not.toBeNull();
  await expect(
    withTenantContext(runtime.db, context, (trx) =>
      readSortedReportOperations(
        trx,
        { spaces, assets: createAssetsService() },
        OWNER,
        SPACE,
        sorting,
        { valuationSnapshot: '0'.repeat(64) },
      ),
    ),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  const sortedNext = await withTenantContext(runtime.db, context, (trx) =>
    readSortedReportOperations(trx, { spaces, assets: createAssetsService() }, OWNER, SPACE, {
      ...sorting,
      cursor: sortedPage!.next_cursor!,
      ledger_version: sortedPage!.ledger_version,
      selection_version: sortedPage!.selection_version,
    }),
  );
  expect(sortedNext?.operations.map((row) => row.id)).toEqual([second]);
  await expect(
    withTenantContext(runtime.db, context, (trx) =>
      readSortedReportOperations(trx, { spaces, assets: createAssetsService() }, OWNER, SPACE, {
        ...sorting,
        order: 'desc',
        cursor: sortedPage!.next_cursor!,
        ledger_version: sortedPage!.ledger_version,
        selection_version: sortedPage!.selection_version,
      }),
    ),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  const journal = (await transactions.journal(OWNER, SPACE, {
    ...scope,
    report_flows: true,
    include_transfer_fees: true,
    kind: 'expense',
    limit: 1,
  }))!;
  expect(journal.operations.map((row) => row.id)).toEqual([first]);
  expect(journal.operations[0]!.legs[0]!.quantity).toBe('-10'); // Whole source, not selected allocation.
  await expect(
    transactions.journal(OWNER, SPACE, {
      ...scope,
      report_flows: true,
      include_transfer_fees: true,
      kind: 'expense',
      limit: 1,
      exclude_tag_ids: keep,
      ledger_version: journal.ledger_version,
      selection_version: journal.selection_version,
    }),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  expect(
    (await transactions.journal(OWNER, SPACE, {
      ...scope,
      category_id: excluded,
      report_flows: true,
      limit: 50,
    }))!.operations,
  ).toEqual([]);
  expect(
    (await transactions.journal(OWNER, SPACE, {
      ...scope,
      account_ids: FOREIGN_ACCOUNT,
      report_flows: true,
      limit: 50,
    }))!.operations,
  ).toEqual([]);
  expect(
    (await transactions.journal(OWNER, SPACE, {
      ...scope,
      category_ids: FOREIGN_CATEGORY,
      report_flows: true,
      limit: 50,
    }))!.operations,
  ).toEqual([]);
  const command = {
    sourceAccountId: ASSET_ACCOUNT,
    destinationAccountId: LIABILITY_ACCOUNT,
    sourceAmount: { assetId: ASSET, quantity: '10' },
    destinationAmount: { assetId: ASSET, quantity: '10' },
    effectiveDate: '2020-01-10',
    fee: { asset_id: ASSET, quantity: '1', category_id: child, included_in_source: false },
  };
  const preview = await transfers.preview({ ...context, command });
  if (!preview.ok) throw new Error('synthetic fee preview');
  const transfer = await transfers.commit({
    ...context,
    command,
    receipt: preview.result.receipt,
    idempotencyKey: randomUUID(),
  });
  if (!transfer.ok) throw new Error('synthetic fee commit');
  expect(await compareCategorySummary(child, command.effectiveDate)).toMatchObject({
    expense: '1',
    matching_change: '-1',
    change: '-1',
  });
  const feeScope = {
    from: '2020-01-10',
    to: '2020-01-10',
    category_ids: root,
    report_flows: true,
    include_transfer_fees: true,
    kind: 'expense' as const,
    limit: 50,
  };
  const feeTags = await withTenantContext(runtime.db, context, (trx) =>
    readReportTagExpenses(trx, spaces, OWNER, SPACE, {
      from: feeScope.from,
      to: feeScope.to,
      category_ids: root,
      account_ids: ASSET_ACCOUNT,
      asset_id: ASSET,
    }),
  ).then(resolveReportTagExpenses);
  expect(feeTags?.tag_expenses).toEqual([
    { id: null, name: null, expense: '1', incomplete: false },
  ]);
  expect(
    (await transactions.journal(OWNER, SPACE, {
      ...feeScope,
      account_ids: ASSET_ACCOUNT,
      report_untagged: true,
    }))!.operations.map((row) => row.id),
  ).toEqual([transfer.result.journalEntryId]);
  expect(
    (await transactions.journal(OWNER, SPACE, { ...feeScope, account_ids: LIABILITY_ACCOUNT }))!
      .operations,
  ).toEqual([]);
  expect(
    (await transactions.journal(OWNER, SPACE, {
      ...feeScope,
      account_ids: ASSET_ACCOUNT,
    }))!.operations.map((row) => row.id),
  ).toEqual([transfer.result.journalEntryId]);
  const manyTags = Array.from(
    { length: 52 },
    (_, index) => `Synthetic paged tag ${String(index).padStart(2, '0')}`,
  );
  for (let offset = 0; offset < manyTags.length; offset += 16)
    await post('2020-02-05', manyTags.slice(offset, offset + 16));
  await withSuperuser(database.superuserUrl, async (client) => {
    for (const index of [0, 1, 2, 3, 4, 5, 6, 16, 17, 18, 19, 20, 21, 22, 49])
      await client.query(
        'UPDATE tags SET name = $1, version = version + 1 WHERE financial_space_id = $2 AND name = $3',
        [manyTags[index] + ' ' + 'x'.repeat(60000), SPACE, manyTags[index]],
      );
    await client.query(
      'UPDATE tags SET name = $1, version = version + 1 WHERE financial_space_id = $2 AND name = $3',
      [manyTags[48] + ' ' + 'x'.repeat(2200), SPACE, manyTags[48]],
    );
  });
  const tagScope = { asset_id: ASSET, from: '2020-02-01', to: '2020-02-29' };
  const firstTags = await withTenantContext(runtime.db, context, (trx) =>
    readReportTagExpenses(trx, spaces, OWNER, SPACE, tagScope),
  ).then(resolveReportTagExpenses);
  expect(firstTags?.tag_expenses).toHaveLength(49);
  expect(Buffer.byteLength(JSON.stringify(firstTags))).toBeLessThan(900000);
  expect(firstTags?.tag_next_cursor).toBeTruthy();
  const nextTags = await withTenantContext(runtime.db, context, (trx) =>
    readReportTagExpenses(trx, spaces, OWNER, SPACE, {
      ...tagScope,
      tag_cursor: firstTags!.tag_next_cursor!,
      tag_snapshot: firstTags!.tag_snapshot,
    }),
  ).then(resolveReportTagExpenses);
  expect(nextTags?.tag_expenses).toHaveLength(3);
  expect(nextTags?.tag_next_cursor).toBeNull();
  expect(
    new Set([...firstTags!.tag_expenses, ...nextTags!.tag_expenses].map((row) => row.id)).size,
  ).toBe(52);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      'UPDATE tags SET name = $1, version = version + 1 WHERE financial_space_id = $2 AND id = $3',
      ['Synthetic renamed cursor', SPACE, firstTags!.tag_next_cursor],
    ),
  );
  await expect(
    withTenantContext(runtime.db, context, (trx) =>
      readReportTagExpenses(trx, spaces, OWNER, SPACE, {
        ...tagScope,
        tag_cursor: firstTags!.tag_next_cursor!,
        tag_snapshot: firstTags!.tag_snapshot,
      }),
    ).then(resolveReportTagExpenses),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  await expect(
    withTenantContext(runtime.db, context, (trx) =>
      readReportTagExpenses(trx, spaces, OWNER, SPACE, {
        ...tagScope,
        from: '2020-02-02',
        tag_cursor: firstTags!.tag_next_cursor!,
        tag_snapshot: firstTags!.tag_snapshot,
      }),
    ).then(resolveReportTagExpenses),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
});

it('rolls back every internal posting and side effect when an outer command crosses quota', async () => {
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic quota batch');
  configureSpacePlanPolicy(runtime.db, {
    apiVersion: 1,
    operationLimit: '1',
    trialCalendarMonths: 0,
    existingSpaceGraceCalendarMonths: 0,
  });
  await activateOperationQuota(runtime.db);
  const before = await producerCounts();
  const request = {
    actorId: OWNER,
    financialSpaceId: SPACE,
    command: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '1' },
      effectiveDate: '2020-01-01',
    },
  };
  await expect(
    withTenantContext(runtime.db, request, async (trx) => {
      await acquireLedgerWriteLock(trx, SPACE);
      for (let i = 0; i < 2; i++) {
        const ready = await transactions.previewInContext(trx, request);
        if (!ready.ok) throw new Error('synthetic quota preview');
        const result = await transactions.commitInContext(
          trx,
          { ...request, receipt: ready.result.receipt, idempotencyKey: randomUUID() },
          { mechanism: 'owner_session' },
        );
        expect(result.ok).toBe(true);
      }
    }),
  ).rejects.toMatchObject({
    message: 'operation_limit_reached',
    quota: { usage: '0', operation_limit: '1' },
  });
  expect(await producerCounts()).toEqual(before);
});

it('serializes concurrent last-slot commands and preserves replay after the limit is reached', async () => {
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic quota race');
  configureSpacePlanPolicy(runtime.db, {
    apiVersion: 1,
    operationLimit: '1',
    trialCalendarMonths: 0,
    existingSpaceGraceCalendarMonths: 0,
  });
  await activateOperationQuota(runtime.db);
  const request = {
    actorId: OWNER,
    financialSpaceId: SPACE,
    command: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '1' },
      effectiveDate: '2020-01-01',
    },
  };
  const attempts = await Promise.allSettled(
    [0, 1].map(async () =>
      withTenantContext(runtime.db, request, async (trx) => {
        await acquireLedgerWriteLock(trx, SPACE);
        const ready = await transactions.previewInContext(trx, request);
        if (!ready.ok) throw new Error('synthetic quota preview');
        const command = { ...request, receipt: ready.result.receipt, idempotencyKey: randomUUID() };
        const result = await transactions.commitInContext(trx, command, {
          mechanism: 'owner_session',
        });
        if (!result.ok) throw new Error('synthetic quota commit');
        return { command, result };
      }),
    ),
  );
  const success = attempts.filter((a) => a.status === 'fulfilled');
  expect(success).toHaveLength(1);
  expect(attempts.filter((a) => a.status === 'rejected').map((a): unknown => a.reason)).toEqual([
    expect.objectContaining({ message: 'operation_limit_reached' }),
  ]);
  const committed = success[0]!;
  expect(await transactions.commit(committed.value.command)).toEqual(committed.value.result);
  expect(
    await withTenantContext(runtime.db, request, (trx) => readOperationUsage(trx, SPACE)),
  ).toBe(1n);
});

it('checks quota again when a trial expires after the command writes', async () => {
  const { categories, transactions } = services();
  const categoryId = await createCategory(categories, 'expense', 'Synthetic expiring quota');
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const request = {
    ...context,
    command: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '1' },
      effectiveDate: '2020-01-01',
    },
  };
  for (let i = 0; i < 2; i++) {
    const preview = await transactions.preview(request);
    if (!preview.ok) throw new Error('synthetic quota seed preview');
    expect(
      (
        await transactions.commit({
          ...request,
          receipt: preview.result.receipt,
          idempotencyKey: randomUUID(),
        })
      ).ok,
    ).toBe(true);
  }
  configureSpacePlanPolicy(runtime.db, {
    apiVersion: 1,
    operationLimit: '1',
    trialCalendarMonths: 2,
    existingSpaceGraceCalendarMonths: 2,
  });
  await activateOperationQuota(runtime.db);
  await withTenantContext(runtime.db, context, (trx) => ensureSpacePlan(trx, SPACE));
  const before = await producerCounts();
  await expect(
    withTenantContext(runtime.db, context, async (trx) => {
      await acquireLedgerWriteLock(trx, SPACE);
      const ready = await transactions.previewInContext(trx, request);
      if (!ready.ok) throw new Error('synthetic quota expiry preview');
      const written = await transactions.commitInContext(
        trx,
        { ...request, receipt: ready.result.receipt, idempotencyKey: randomUUID() },
        { mechanism: 'owner_session' },
      );
      expect(written.ok).toBe(true);
      await withSuperuser(database.superuserUrl, (client) =>
        client.query(
          "UPDATE space_plans SET trial_started_at=clock_timestamp()-interval '2 months', trial_ends_at=clock_timestamp()-interval '1 second' WHERE financial_space_id=$1",
          [SPACE],
        ),
      );
    }),
  ).rejects.toMatchObject({ message: 'operation_limit_reached', quota: { usage: '2' } });
  expect(await producerCounts()).toEqual(before);
  expect(
    await withTenantContext(runtime.db, context, (trx) => readOperationUsage(trx, SPACE)),
  ).toBe(2n);
});

it('keeps quota deltas exact across create edit delete restore and internal chunks', async () => {
  const { categories, transactions } = services();
  const categoryId = await createCategory(
    categories,
    'expense',
    'Synthetic quota correction chain',
  );
  const context = { actorId: OWNER, financialSpaceId: SPACE };
  const request = {
    ...context,
    command: {
      direction: 'expense' as const,
      accountId: ASSET_ACCOUNT,
      categoryId,
      amount: { assetId: ASSET, quantity: '1' },
      effectiveDate: '2020-01-01',
    },
  };
  for (let i = 0; i < 2; i++) {
    const ready = await transactions.preview(request);
    if (!ready.ok) throw new Error('synthetic quota seed preview');
    expect(
      (
        await transactions.commit({
          ...request,
          receipt: ready.result.receipt,
          idempotencyKey: randomUUID(),
        })
      ).ok,
    ).toBe(true);
  }
  configureSpacePlanPolicy(runtime.db, {
    apiVersion: 1,
    operationLimit: '1',
    trialCalendarMonths: 0,
    existingSpaceGraceCalendarMonths: 0,
  });
  await activateOperationQuota(runtime.db);
  let restore: JournalCorrectionCommand;
  await withTenantContext(runtime.db, context, async (trx) => {
    await acquireLedgerWriteLock(trx, SPACE);
    const ready = await transactions.previewInContext(trx, request);
    if (!ready.ok) throw new Error('synthetic quota chain preview');
    const created = await transactions.commitInContext(
      trx,
      { ...request, receipt: ready.result.receipt, idempotencyKey: randomUUID() },
      { mechanism: 'owner_session' },
    );
    if (!created.ok) throw new Error('synthetic quota chain create');
    const entryId = created.result.journalEntryId;
    const correct = async (command: JournalCorrectionCommand) => {
      const preview = await transactions.corrections.previewInContext(trx, { ...context, command });
      if (!preview.ok) throw new Error('synthetic quota correction preview');
      const result = await transactions.corrections.commitInContext(
        trx,
        { ...context, command, receipt: preview.result.receipt, idempotencyKey: randomUUID() },
        { mechanism: 'owner_session' },
      );
      if (!result.ok) throw new Error('synthetic quota correction');
      return result.result.journalEntryRevisionId;
    };
    const edited = await correct({
      entryId,
      expectedRevisionId: created.result.journalEntryRevisionId,
      action: 'edit',
      transaction: { ...request.command, amount: { assetId: ASSET, quantity: '2' } },
    });
    const removed = await correct({ entryId, expectedRevisionId: edited, action: 'delete' });
    const restored = await correct({
      entryId,
      expectedRevisionId: removed,
      action: 'restore',
      restoreRevisionId: edited,
    });
    const deleted = await correct({ entryId, expectedRevisionId: restored, action: 'delete' });
    restore = {
      entryId,
      expectedRevisionId: deleted,
      action: 'restore',
      restoreRevisionId: edited,
    };
  });
  expect(
    await withTenantContext(runtime.db, context, (trx) => readOperationUsage(trx, SPACE)),
  ).toBe(2n);
  const before = await producerCounts();
  const ready = await transactions.corrections.preview({ ...context, command: restore! });
  if (!ready.ok) throw new Error('synthetic blocked restore preview');
  await expect(
    transactions.corrections.commit({
      ...context,
      command: restore!,
      receipt: ready.result.receipt,
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toMatchObject({ message: 'operation_limit_reached', quota: { usage: '2' } });
  expect(await producerCounts()).toEqual(before);
});
