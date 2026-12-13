import { readCapitalHistory } from '../../src/ledger/capital-history.js';
import { readLedgerUsage } from '../../src/ledger/usage.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import type { Kysely } from 'kysely';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpacesService } from '../../src/access/spaces.js';
import { createAssetsService } from '../../src/assets/service.js';
import { createAuditWriter } from '../../src/audit/service.js';
import { createMutationResults, sha256 } from '../../src/commands/results.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
  type DatabaseSchema,
} from '../../src/database.js';
import { createOutboxWriter, type OutboxWriter } from '../../src/events/outbox.js';
import { createAccountsService } from '../../src/ledger/accounts.js';
import { setAccountOrganization } from '../../src/ledger/account-organization.js';
import {
  createAccountOpeningsService,
  type AccountOpeningsService,
} from '../../src/ledger/openings.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { withTenantContext } from '../../src/tenancy.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

const discardDatabaseErrors = { error() {} };
const OWNER = '10000000-0000-4000-8000-000000000001';
const SPACE = '20000000-0000-4000-8000-000000000002';
const ASSET = '30000000-0000-4000-8000-000000000003';
const OTHER_ASSET = '40000000-0000-4000-8000-000000000004';
const ACCOUNT = '50000000-0000-4000-8000-000000000005';
const LIABILITY_ACCOUNT = '60000000-0000-4000-8000-000000000006';
const RACE_ACCOUNT = '70000000-0000-4000-8000-000000000007';
const DEFERRED_ACCOUNT = '80000000-0000-4000-8000-000000000008';

let database: TestDatabase;
let runtime: Database;
let masterKey: Buffer;

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

async function seed(): Promise<void> {
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO public.users (id, username, password_hash, is_owner)
         VALUES ($1, 'synthetic-owner', '$argon2id$synthetic', true)`,
        [OWNER],
      );
      await client.query(
        `INSERT INTO public.assets
           (id, financial_space_id, code, kind, decimal_places, display_precision)
         VALUES
           ($1, $3, 'EUR', 'fiat', 2, 2),
           ($2, $3, 'USD', 'fiat', 2, 2)`,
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
           ($1, $5, 'Synthetic asset', 'bank', 'asset', 'single_asset', $6),
           ($2, $5, 'Synthetic liability', 'generic', 'liability', 'single_asset', $6),
           ($3, $5, 'Synthetic race', 'bank', 'asset', 'single_asset', $6),
           ($4, $5, 'Synthetic deferred', 'bank', 'asset', 'single_asset', $6)`,
        [ACCOUNT, LIABILITY_ACCOUNT, RACE_ACCOUNT, DEFERRED_ACCOUNT, SPACE, ASSET],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  });
}

function services(outbox: OutboxWriter = createOutboxWriter()): {
  readonly openings: AccountOpeningsService;
  readonly db: Kysely<DatabaseSchema>;
} {
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const mutations = createMutationResults();
  const audit = createAuditWriter();
  return {
    db: runtime.db,
    openings: createAccountOpeningsService({
      db: runtime.db,
      spaces,
      assets,
      mutations,
      audit,
      outbox,
      masterKey,
    }),
  };
}

async function producerCounts(): Promise<Record<string, string>> {
  return withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<Record<string, string>>(
      `SELECT
         (SELECT count(*)::text FROM public.accounts WHERE visibility = 'system') AS system_accounts,
         (SELECT count(*)::text FROM public.ledger_versions) AS ledger_versions,
         (SELECT count(*)::text FROM public.journal_entries) AS journal_entries,
         (SELECT count(*)::text FROM public.journal_entry_revisions) AS revisions,
         (SELECT count(*)::text FROM public.postings) AS postings,
         (SELECT count(*)::text FROM public.mutation_results WHERE operation_id = 'createOpening') AS results,
         (SELECT count(*)::text FROM public.audit_events WHERE action = 'journal_entry.created') AS audits,
         (SELECT count(*)::text FROM public.outbox_events WHERE event_type = 'journal_entry.created') AS events`,
    );
    return result.rows[0] ?? {};
  });
}

async function waitForOpeningEntryLatch(
  observer: pg.Client,
  blockerPid: number,
  openingSettled: () => boolean,
): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const result = await observer.query<{ waiting: boolean }>(
      `SELECT EXISTS (
         SELECT 1
           FROM pg_locks AS waiting
           JOIN pg_locks AS blocker
             ON blocker.locktype = waiting.locktype
            AND blocker.database IS NOT DISTINCT FROM waiting.database
            AND blocker.classid IS NOT DISTINCT FROM waiting.classid
            AND blocker.objid IS NOT DISTINCT FROM waiting.objid
            AND blocker.objsubid IS NOT DISTINCT FROM waiting.objsubid
          WHERE blocker.pid = $1
            AND blocker.locktype = 'advisory'
            AND blocker.granted
            AND NOT waiting.granted
       ) AS waiting`,
      [blockerPid],
    );
    if (result.rows[0]?.waiting === true) return;
    if (openingSettled()) {
      throw new Error('opening completed before reaching the journal-entry latch');
    }
    await delay(10);
  }
  throw new Error('timed out waiting for opening to reach the journal-entry latch');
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
  masterKey.fill(0);
  await runtime.close();
  await database.drop();
});

describe('opening ledger migration and service', () => {
  it.each([ACCOUNT, LIABILITY_ACCOUNT])(
    'revises, clears and restores the opening on %s without duplicating it',
    async (accountId) => {
      const { openings } = services();
      const request = { actorId: OWNER, financialSpaceId: SPACE, accountId };
      let entryId: string | undefined;
      let revisionId: string | undefined;
      for (const quantity of ['100', '-12.34', '0', '45.67']) {
        const preview = await openings.preview({
          ...request,
          command: {
            amount: { assetId: ASSET, quantity },
            effectiveDate: today(),
            ...(revisionId ? { expectedRevisionId: revisionId } : {}),
          },
        });
        if (!preview.ok || !preview.result.receipt)
          throw new Error('synthetic opening unavailable');
        expect(preview.result.projectedBalance.naturalQuantity).toBe(quantity);
        const command = {
          ...request,
          command: preview.result.command,
          receipt: preview.result.receipt,
          idempotencyKey: `revise-${quantity}`,
        };
        const result = await openings.commit(command);
        if (!result.ok) throw new Error('synthetic opening commit unavailable');
        entryId ??= result.result.journalEntryId;
        expect(result.result.journalEntryId).toBe(entryId);
        if (revisionId) expect(result.result.journalEntryRevisionId).not.toBe(revisionId);
        revisionId = result.result.journalEntryRevisionId;
        const balance = await openings.getBalance(OWNER, SPACE, accountId);
        expect(balance?.naturalQuantity).toBe(quantity);
        expect(balance?.opening).toEqual({ revisionId, quantity, effectiveDate: today() });
        expect(await openings.commit(command)).toEqual(result);
        expect(
          await openings.preview({
            ...request,
            command: {
              ...preview.result.command,
              expectedRevisionId: randomUUID(),
            },
          }),
        ).toEqual({ ok: false, failure: { kind: 'preview_receipt_stale' } });
      }
      const counts = await producerCounts();
      expect(counts['journal_entries']).toBe('1');
      expect(counts['revisions']).toBe('4');
    },
  );

  it('rolls back an opening and organization change together if a downstream step fails', async () => {
    const { openings, db } = services();
    const assets = createAssetsService();
    const spaces = createSpacesService({ db, assets });
    const preview = await openings.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      accountId: ACCOUNT,
      command: { amount: { assetId: ASSET, quantity: '100' }, effectiveDate: today() },
    });
    if (!preview.ok || !preview.result.receipt) throw new Error('synthetic opening unavailable');
    const command = {
      actorId: OWNER,
      financialSpaceId: SPACE,
      id: ACCOUNT,
      expectedVersion: 1,
      idempotencyKey: 'atomic-account-save',
      name: 'Synthetic account',
      groupName: null,
      favorite: false,
      opening: { command: preview.result.command, receipt: preview.result.receipt },
    };
    await expect(
      withTenantContext(db, { actorId: OWNER, financialSpaceId: SPACE }, async (trx) => {
        await setAccountOrganization(
          trx,
          spaces,
          command,
          { mechanism: 'owner_session' },
          openings,
        );
        throw new Error('synthetic downstream failure');
      }),
    ).rejects.toThrow('synthetic downstream failure');
    expect((await openings.getBalance(OWNER, SPACE, ACCOUNT))?.opening).toBeNull();
    await withTenantContext(db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
      setAccountOrganization(trx, spaces, command, { mechanism: 'owner_session' }, openings),
    );
    expect((await openings.getBalance(OWNER, SPACE, ACCOUNT))?.naturalQuantity).toBe('100');
    await withTenantContext(db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
      setAccountOrganization(trx, spaces, command, { mechanism: 'owner_session' }, openings),
    );
    expect((await producerCounts())['revisions']).toBe('1');
  });

  it('reads empty and populated capital history with one shared calendar grouping expression', async () => {
    const read = () =>
      withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
        readCapitalHistory(trx, SPACE, '2026-04-01', '2026-04-03'),
      );
    expect((await read()).points).toEqual([]);
    const { openings } = services();
    for (const [accountId, effectiveDate, quantity] of [
      [ACCOUNT, '2026-03-01', '100'],
      [RACE_ACCOUNT, '2026-04-02', '-5'],
    ] as const) {
      const preview = await openings.preview({
        actorId: OWNER,
        financialSpaceId: SPACE,
        accountId,
        command: { amount: { assetId: ASSET, quantity }, effectiveDate },
      });
      if (!preview.ok || !preview.result.receipt) throw new Error('Synthetic opening unavailable');
      expect(
        (
          await openings.commit({
            actorId: OWNER,
            financialSpaceId: SPACE,
            accountId,
            idempotencyKey: `capital-history-${accountId}`,
            command: preview.result.command,
            receipt: preview.result.receipt,
          })
        ).ok,
      ).toBe(true);
    }
    const history = await read();
    expect(
      history.points.map((point) => ({
        date: point.date,
        atoms: point.positions.reduce((n, p) => n + p.atoms, 0n),
      })),
    ).toEqual([
      { date: '2026-04-01', atoms: 10000n },
      { date: '2026-04-02', atoms: 9500n },
      { date: '2026-04-03', atoms: 9500n },
    ]);
  });

  it('fails a binding update closed while an actual opening owns the space lock', async () => {
    const { openings } = services();
    const preview = await openings.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      accountId: ACCOUNT,
      command: { amount: { assetId: ASSET, quantity: '12.34' }, effectiveDate: today() },
    });
    if (!preview.ok || preview.result.receipt === null) {
      throw new Error('opening preview did not produce a commit capability');
    }

    const latch = new pg.Client({ connectionString: database.superuserUrl });
    await latch.connect();
    let latchTransactionOpen = false;
    let openingSettled = false;
    let pendingOpening: Promise<Awaited<ReturnType<AccountOpeningsService['commit']>>> | undefined;
    try {
      await latch.query(`
        CREATE FUNCTION public.valtally_test_hold_opening_entry() RETURNS trigger
          LANGUAGE plpgsql
          AS $test$
          BEGIN
            PERFORM pg_advisory_xact_lock(
              hashtextextended('valtally/test/opening-entry-latch/v1', 0)
            );
            RETURN NEW;
          END
          $test$;
        CREATE TRIGGER valtally_test_hold_opening_entry
          BEFORE INSERT ON public.journal_entries
          FOR EACH ROW EXECUTE FUNCTION public.valtally_test_hold_opening_entry();
      `);
      await latch.query('BEGIN');
      latchTransactionOpen = true;
      const backend = await latch.query<{ pid: number }>('SELECT pg_backend_pid()::integer AS pid');
      const blockerPid = backend.rows[0]?.pid;
      if (blockerPid === undefined) throw new Error('journal-entry latch backend is unavailable');
      await latch.query(
        `SELECT pg_advisory_xact_lock(
           hashtextextended('valtally/test/opening-entry-latch/v1', 0)
         )`,
      );

      pendingOpening = openings
        .commit({
          actorId: OWNER,
          financialSpaceId: SPACE,
          accountId: ACCOUNT,
          idempotencyKey: 'opening-metadata-lock-graph',
          command: preview.result.command,
          receipt: preview.result.receipt,
        })
        .finally(() => {
          openingSettled = true;
        });
      await waitForOpeningEntryLatch(latch, blockerPid, () => openingSettled);

      const metadataUpdate = await withSuperuser(database.superuserUrl, async (client) => {
        await client.query("SET statement_timeout = '1s'");
        try {
          await client.query('UPDATE public.accounts SET asset_id = $1 WHERE id = $2', [
            OTHER_ASSET,
            ACCOUNT,
          ]);
          return { ok: true } as const;
        } catch (error) {
          const failure = error as { readonly code?: string; readonly message?: string };
          return {
            ok: false,
            code: failure.code,
            message: failure.message ?? 'database update failed without a message',
          } as const;
        }
      });
      expect(metadataUpdate).toEqual({
        ok: false,
        code: '57014',
        message: 'canceling statement due to statement timeout',
      });

      await latch.query('COMMIT');
      latchTransactionOpen = false;
      const committed = await pendingOpening;
      expect(committed).toMatchObject({ ok: true, result: { ledgerVersion: '1' } });
      const balance = await openings.getBalance(OWNER, SPACE, ACCOUNT);
      expect(balance).toMatchObject({
        asset: { id: ASSET },
        quantity: '12.34',
        naturalQuantity: '12.34',
      });
    } finally {
      if (latchTransactionOpen) await latch.query('ROLLBACK');
      await pendingOpening?.catch(() => undefined);
      await latch.end();
    }
  });

  it('enforces space ownership, user/system visibility, deferred balance, and immutability', async () => {
    const { openings, db } = services();

    const preReference = await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        "SELECT set_config('valtally.space_id',$1,false),set_config('valtally.actor_id',$2,false)",
        [SPACE, OWNER],
      );
      await client.query(
        `UPDATE public.accounts
            SET account_type = 'generic', accounting_role = 'liability', asset_id = $1
          WHERE id = $2`,
        [OTHER_ASSET, RACE_ACCOUNT],
      );
      const changed = await client.query<{
        account_type: string;
        accounting_role: string;
        asset_id: string;
      }>(
        `SELECT account_type, accounting_role, asset_id
           FROM public.accounts
          WHERE id = $1`,
        [RACE_ACCOUNT],
      );
      await client.query(
        `UPDATE public.accounts
            SET account_type = 'bank', accounting_role = 'asset', asset_id = $1
          WHERE id = $2`,
        [ASSET, RACE_ACCOUNT],
      );
      return changed.rows[0];
    });
    expect(preReference).toEqual({
      account_type: 'generic',
      accounting_role: 'liability',
      asset_id: OTHER_ASSET,
    });

    const preview = await openings.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      accountId: ACCOUNT,
      command: { amount: { assetId: ASSET, quantity: '12.34' }, effectiveDate: today() },
    });
    if (!preview.ok || preview.result.receipt === null) {
      throw new Error('opening preview did not produce a commit capability');
    }
    const receipt = preview.result.receipt;
    const committed = await openings.commit({
      actorId: OWNER,
      financialSpaceId: SPACE,
      accountId: ACCOUNT,
      idempotencyKey: 'opening-schema-commit',
      command: preview.result.command,
      receipt,
    });
    expect(committed.ok).toBe(true);

    const state = await withSuperuser(database.superuserUrl, async (client) => {
      const relations = await client.query<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity
           FROM pg_class
          WHERE oid = ANY(ARRAY[
            'public.ledger_versions'::regclass,
            'public.journal_entries'::regclass,
            'public.journal_entry_revisions'::regclass,
            'public.postings'::regclass
          ])
          ORDER BY relname`,
      );
      const system = await client.query<{ id: string }>(
        `SELECT id FROM public.accounts WHERE financial_space_id = $1 AND visibility = 'system'`,
        [SPACE],
      );
      const revision = await client.query<{ id: string }>(
        `SELECT id FROM public.journal_entry_revisions WHERE financial_space_id = $1`,
        [SPACE],
      );
      const posting = await client.query<{ id: string }>(
        `SELECT id FROM public.postings WHERE financial_space_id = $1 ORDER BY posting_index LIMIT 1`,
        [SPACE],
      );
      return {
        relations: relations.rows,
        systemAccountId: system.rows[0]?.id ?? '',
        revisionId: revision.rows[0]?.id ?? '',
        postingId: posting.rows[0]?.id ?? '',
      };
    });
    expect(state.relations).toEqual([
      { relname: 'journal_entries', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'journal_entry_revisions', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'ledger_versions', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'postings', relrowsecurity: true, relforcerowsecurity: true },
    ]);

    const runtimeRows = await withTenantContext(
      db,
      { actorId: OWNER, financialSpaceId: SPACE },
      async (trx) => ({
        versions: await trx.selectFrom('ledger_versions').select('id').execute(),
        entries: await trx.selectFrom('journal_entries').select('id').execute(),
        revisions: await trx.selectFrom('journal_entry_revisions').select('id').execute(),
        postings: await trx.selectFrom('postings').select('id').execute(),
      }),
    );
    expect(Object.values(runtimeRows).map((rows) => rows.length)).toEqual([1, 1, 1, 2]);

    const assets = createAssetsService();
    const spaces = createSpacesService({ db, assets });
    const accounts = createAccountsService({
      db,
      spaces,
      assets,
      mutations: createMutationResults(),
      audit: createAuditWriter(),
      outbox: createOutboxWriter(),
    });
    const page = await accounts.listForActor(OWNER, SPACE, { limit: 10 });
    const hidden = await accounts.readForActor(OWNER, SPACE, state.systemAccountId);
    expect(page?.accounts.map(({ id }) => id).sort()).toEqual(
      [ACCOUNT, LIABILITY_ACCOUNT, RACE_ACCOUNT, DEFERRED_ACCOUNT].sort(),
    );
    expect(hidden).toBeUndefined();

    await expect(
      withSuperuser(database.superuserUrl, async (client) => {
        await client.query(
          'UPDATE public.journal_entry_revisions SET state = state WHERE id = $1',
          [state.revisionId],
        );
      }),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      withSuperuser(database.superuserUrl, async (client) => {
        await client.query('DELETE FROM public.postings WHERE id = $1', [state.postingId]);
      }),
    ).rejects.toMatchObject({ code: '23514' });

    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('UPDATE public.assets SET display_precision = 1 WHERE id = $1', [ASSET]);
    });

    await expect(
      withSuperuser(database.superuserUrl, async (client) => {
        await client.query('UPDATE public.assets SET decimal_places = 3 WHERE id = $1', [ASSET]);
      }),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'referenced asset accounting identity is immutable',
    });

    const referencedAccountChanges = [
      `UPDATE public.accounts
          SET account_type = 'generic', accounting_role = 'liability'
        WHERE id = $1`,
      `UPDATE public.accounts SET asset_policy = 'multi_asset' WHERE id = $1`,
      `UPDATE public.accounts SET asset_id = '${OTHER_ASSET}'::uuid WHERE id = $1`,
    ];
    for (const statement of referencedAccountChanges) {
      await expect(
        withSuperuser(database.superuserUrl, async (client) => {
          await client.query(statement, [ACCOUNT]);
        }),
      ).rejects.toMatchObject({
        code: '23514',
        message: 'referenced account accounting structure is immutable',
      });
    }

    // Balance alone cannot protect committed history: even a balanced new pair
    // must be rejected by the statement-level snapshot ownership guard.
    await expect(
      withSuperuser(database.superuserUrl, (client) =>
        client.query(
          `INSERT INTO public.postings
             (financial_space_id,journal_entry_id,revision_id,posting_index,account_id,asset_id,quantity)
           SELECT p.financial_space_id,p.journal_entry_id,p.revision_id,extra.ordinal,
                  p.account_id,p.asset_id,extra.quantity
             FROM public.postings p CROSS JOIN (VALUES (2,1),(3,-1)) extra(ordinal,quantity)
            WHERE p.id=$1`,
          [state.postingId],
        ),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'revision snapshots cannot be extended after commit',
    });

    for (const mode of [
      'unbalanced',
      'late_append',
      'late_prepend',
      'initial_kind',
      'initial_opening',
    ]) {
      await expect(
        withSuperuser(database.superuserUrl, async (client) => {
          const journalEntryId = randomUUID();
          const revisionId = randomUUID();
          const correlationId = randomUUID();
          await client.query('BEGIN');
          try {
            await client.query(
              `INSERT INTO public.mutation_results
                 (id, financial_space_id, actor_id, operation_id, idempotency_key_hash,
                  request_digest, result_resource_type, result_resource_id)
               VALUES ($1, $2, $3, 'createOpening', $4, $5, 'journal_entry', $6)`,
              [correlationId, SPACE, OWNER, '1'.repeat(64), '2'.repeat(64), journalEntryId],
            );
            await client.query(
              `INSERT INTO public.journal_entries
                 (id, financial_space_id, origin, entry_kind, opening_account_id, current_revision_id)
               VALUES ($1, $2, 'manual', $5, $3, $4)`,
              [
                journalEntryId,
                SPACE,
                mode === 'initial_kind' ? null : DEFERRED_ACCOUNT,
                revisionId,
                mode === 'initial_kind' ? 'expense' : 'opening',
              ],
            );
            await client.query(
              `INSERT INTO public.journal_entry_revisions
                 (id, financial_space_id, journal_entry_id, revision_number, operation, state,
                  effective_date, timezone, actor_id, correlation_id, committed_at, ledger_version, entry_kind, opening_account_id)
               VALUES ($1, $2, $3, 1, 'create', 'posted', $4, 'UTC', $5, $6, now(), 2, 'opening', $7)`,
              [
                revisionId,
                SPACE,
                journalEntryId,
                today(),
                OWNER,
                correlationId,
                mode === 'initial_opening' ? ACCOUNT : DEFERRED_ACCOUNT,
              ],
            );
            await client.query(
              `INSERT INTO public.postings
                 (financial_space_id, journal_entry_id, revision_id, posting_index,
                  account_id, asset_id, quantity, reconciliation_line_id)
               VALUES ($1, $2, $3, $7, $4, $5, 100, $6),
                      ($1, $2, $3, $8, $4, $5, $9, NULL)`,
              [
                SPACE,
                journalEntryId,
                revisionId,
                DEFERRED_ACCOUNT,
                ASSET,
                randomUUID(),
                mode === 'late_prepend' ? 1 : 0,
                mode === 'late_prepend' ? 2 : 1,
                mode === 'unbalanced' ? -99 : -100,
              ],
            );
            await client.query('SET CONSTRAINTS ALL IMMEDIATE');
            if (mode === 'late_append' || mode === 'late_prepend') {
              await client.query(
                `INSERT INTO public.postings
                   (financial_space_id, journal_entry_id, revision_id, posting_index,
                    account_id, asset_id, quantity)
                 VALUES ($1, $2, $3, $6, $4, $5, 1)`,
                [
                  SPACE,
                  journalEntryId,
                  revisionId,
                  DEFERRED_ACCOUNT,
                  ASSET,
                  mode === 'late_prepend' ? 0 : 2,
                ],
              );
            }
            await client.query('COMMIT');
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          }
        }),
      ).rejects.toMatchObject({
        code: '23514',
        message: mode.startsWith('initial_')
          ? 'initial revision must match stable journal identity'
          : 'a posting batch must balance in every revision and asset',
      });
    }

    await expect(
      withSuperuser(database.superuserUrl, async (client) => {
        await client.query(
          `INSERT INTO public.postings
             (financial_space_id, journal_entry_id, revision_id, posting_index,
              account_id, asset_id, quantity, reconciliation_line_id)
           SELECT financial_space_id, journal_entry_id, id, 9,
                  $1, $2, 1, NULL
             FROM public.journal_entry_revisions
            WHERE id = $3`,
          [ACCOUNT, OTHER_ASSET, state.revisionId],
        );
      }),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('previews zero and reads an exact zero balance without any producer effect', async () => {
    const { openings } = services();
    const before = await producerCounts();

    const preview = await openings.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      accountId: LIABILITY_ACCOUNT,
      command: { amount: { assetId: ASSET, quantity: '0' }, effectiveDate: today() },
    });
    if (!preview.ok) {
      throw new Error('zero opening preview was refused');
    }
    const { receipt, ...safePreview } = preview.result;
    expect(safePreview).toMatchObject({
      command: { amount: { assetId: ASSET, quantity: '0' } },
      account: { id: LIABILITY_ACCOUNT, accountingRole: 'liability' },
      ledgerQuantity: '0',
      consequences: [],
      projectedBalance: { quantity: '0', naturalQuantity: '0' },
      commitRequired: false,
      receiptExpiresAt: null,
    });
    expect(receipt === null).toBe(true);

    const balance = await openings.getBalance(OWNER, SPACE, LIABILITY_ACCOUNT);
    expect(balance).toMatchObject({
      accountId: LIABILITY_ACCOUNT,
      asset: { id: ASSET, decimalPlaces: 2 },
      accountingRole: 'liability',
      quantity: '0',
      naturalQuantity: '0',
      presentation: 'amount_owed',
      postingSignConvention: 'debit_positive',
      ledgerVersion: '0',
    });
    expect(await producerCounts()).toEqual(before);
  });

  it('treats an authenticated preview as stale after resource semantics change', async () => {
    const { openings } = services();
    const before = await producerCounts();
    const preview = await openings.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      accountId: ACCOUNT,
      command: { amount: { assetId: ASSET, quantity: '12.34' }, effectiveDate: today() },
    });
    if (!preview.ok || preview.result.receipt === null) {
      throw new Error('opening preview did not produce a commit capability');
    }

    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('UPDATE public.assets SET decimal_places = 3 WHERE id = $1', [ASSET]);
    });
    const committed = await openings.commit({
      actorId: OWNER,
      financialSpaceId: SPACE,
      accountId: ACCOUNT,
      idempotencyKey: 'opening-stale-resource-semantics',
      command: preview.result.command,
      receipt: preview.result.receipt,
    });

    expect(committed).toEqual({ ok: false, failure: { kind: 'preview_receipt_stale' } });
    expect(await producerCounts()).toEqual(before);
  });

  it('commits once, replays before receipt checks, serializes an opening race, and updates balances', async () => {
    const { openings } = services();
    const preview = await openings.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      accountId: ACCOUNT,
      command: { amount: { assetId: ASSET, quantity: '12.34' }, effectiveDate: today() },
    });
    if (!preview.ok || preview.result.receipt === null) {
      throw new Error('opening preview did not produce a commit capability');
    }
    const receipt = preview.result.receipt;
    const request = {
      actorId: OWNER,
      financialSpaceId: SPACE,
      accountId: ACCOUNT,
      idempotencyKey: 'opening-commit-replay',
      command: preview.result.command,
      receipt,
    };
    const first = await openings.commit(request);
    expect(
      (
        await withTenantContext(runtime.db, { actorId: OWNER, financialSpaceId: SPACE }, (trx) =>
          readLedgerUsage(trx, SPACE),
        )
      ).operations,
    ).toBe('0');
    const invalidReceipt = `${receipt.slice(0, -1)}${receipt.endsWith('A') ? 'B' : 'A'}`;
    const replay = await openings.commit({ ...request, receipt: invalidReceipt });
    const changed = await openings.commit({
      ...request,
      command: {
        ...request.command,
        amount: { ...request.command.amount, quantity: '12.35' },
      },
    });
    expect(first).toEqual(replay);
    expect(first).toMatchObject({ ok: true, result: { ledgerVersion: '1' } });
    expect(changed).toEqual({ ok: false, failure: { kind: 'idempotency_conflict' } });

    const balance = await openings.getBalance(OWNER, SPACE, ACCOUNT);
    expect(balance).toMatchObject({
      quantity: '12.34',
      naturalQuantity: '12.34',
      ledgerVersion: '1',
    });

    const racePreviews = await Promise.all(
      ['race-a', 'race-b'].map(() =>
        openings.preview({
          actorId: OWNER,
          financialSpaceId: SPACE,
          accountId: RACE_ACCOUNT,
          command: { amount: { assetId: ASSET, quantity: '5' }, effectiveDate: today() },
        }),
      ),
    );
    const raceRequests = racePreviews.map((candidate, index) => {
      if (!candidate.ok || candidate.result.receipt === null) {
        throw new Error('race preview did not produce a commit capability');
      }
      return {
        actorId: OWNER,
        financialSpaceId: SPACE,
        accountId: RACE_ACCOUNT,
        idempotencyKey: `opening-race-${String(index)}`,
        command: candidate.result.command,
        receipt: candidate.result.receipt,
      };
    });
    const raced = await Promise.all(raceRequests.map((candidate) => openings.commit(candidate)));
    const raceLabels = raced.map((outcome) => (outcome.ok ? 'ok' : outcome.failure.kind)).sort();
    expect(raceLabels).toEqual(['ok', 'opening_exists']);

    const records = await withSuperuser(database.superuserUrl, async (client) => {
      const result = await client.query<{
        system_accounts: string;
        openings: string;
        revisions: string;
        postings: string;
        ledger_version: string;
        operation_id: string;
        result_resource_type: string;
        action: string;
        target_type: string;
        event_type: string;
        resource_type: string;
        payload: Record<string, unknown>;
      }>(
        `SELECT
           (SELECT count(*)::text FROM public.accounts WHERE visibility = 'system') AS system_accounts,
           (SELECT count(*)::text FROM public.journal_entries) AS openings,
           (SELECT count(*)::text FROM public.journal_entry_revisions) AS revisions,
           (SELECT count(*)::text FROM public.postings) AS postings,
           (SELECT version::text FROM public.ledger_versions WHERE financial_space_id = $1) AS ledger_version,
           r.operation_id, r.result_resource_type, a.action, a.target_type,
           o.event_type, o.resource_type, o.payload
          FROM public.mutation_results r
          JOIN public.audit_events a
            ON a.financial_space_id = r.financial_space_id
           AND a.correlation_id = r.id
          JOIN public.outbox_events o
            ON o.financial_space_id = r.financial_space_id
           AND o.correlation_id = r.id
         WHERE r.financial_space_id = $1 AND r.idempotency_key_hash = $2`,
        [SPACE, sha256('opening-commit-replay')],
      );
      return result.rows[0];
    });
    expect(records).toMatchObject({
      system_accounts: '1',
      openings: '2',
      revisions: '2',
      postings: '4',
      ledger_version: '2',
      operation_id: 'createOpening',
      result_resource_type: 'journal_entry',
      action: 'journal_entry.created',
      target_type: 'journal_entry',
      event_type: 'journal_entry.created',
      resource_type: 'journal_entry',
      payload: { state: 'posted', version: 1 },
    });
    const persistedReceipt = JSON.stringify(records).includes(receipt);
    expect(persistedReceipt).toBe(false);
  });

  it('rolls back the ledger, result, audit, sequence, and outbox when the producer fails', async () => {
    const refusingOutbox: OutboxWriter = {
      append() {
        return Promise.reject(new Error('synthetic outbox refusal'));
      },
    };
    const { openings } = services(refusingOutbox);
    const preview = await openings.preview({
      actorId: OWNER,
      financialSpaceId: SPACE,
      accountId: ACCOUNT,
      command: { amount: { assetId: ASSET, quantity: '-1' }, effectiveDate: today() },
    });
    if (!preview.ok || preview.result.receipt === null) {
      throw new Error('rollback preview did not produce a commit capability');
    }
    const before = await producerCounts();

    await expect(
      openings.commit({
        actorId: OWNER,
        financialSpaceId: SPACE,
        accountId: ACCOUNT,
        idempotencyKey: 'opening-rollback',
        command: preview.result.command,
        receipt: preview.result.receipt,
      }),
    ).rejects.toThrow('synthetic outbox refusal');

    expect(await producerCounts()).toEqual(before);
    const balance = await openings.getBalance(OWNER, SPACE, ACCOUNT);
    expect(balance?.quantity).toBe('0');
  });
});
