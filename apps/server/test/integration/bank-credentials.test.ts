import { createTransactionsService } from '../../src/ledger/transactions.js';
import { createBankWorkflowService } from '../../src/ingestion/banking/workflow.js';
import { startBankSyncWorker } from '../../src/ingestion/banking/worker.js';
import {
  createBankHistoryService,
  type BankHistoryService,
} from '../../src/ingestion/banking/history.js';
import { createAccountsService } from '../../src/ledger/accounts.js';
import { createCategoriesService } from '../../src/ledger/categories.js';
import { createMutationResults } from '../../src/commands/results.js';
import { createAuditWriter } from '../../src/audit/service.js';
import { createOutboxWriter } from '../../src/events/outbox.js';
import {
  createBankConnectionsService,
  type BankConnectionsService,
} from '../../src/ingestion/banking/connections.js';
import { createEnableBankingProvider } from '../../src/ingestion/banking/enable-banking.js';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createBankCredentialsService,
  type BankCredentialsService,
} from '../../src/ingestion/banking/credentials.js';
import { createBankSecretVault } from '../../src/ingestion/banking/secrets.js';
import { createAccessService, type AccessService } from '../../src/access/service.js';
import { createAssetsService } from '../../src/assets/service.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { createSpacesService, type SpacesService } from '../../src/access/spaces.js';
import { withTenantContext } from '../../src/tenancy.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
const discardDatabaseErrors = { error() {} };
const PASSWORD = 'synthetic-owner-passphrase';
let database: TestDatabase;
let runtime: Database;
let access: AccessService;
let bank: BankCredentialsService;
const masterKey = randomBytes(32);
let spaces: SpacesService;
let workspace: string;
let actorId: string;
let sessionId: string;
let spaceId: string;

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
  runtime = createRuntimeDatabase(database.runtimeUrl, discardDatabaseErrors);
  workspace = await mkdtemp(join(tmpdir(), 'valtally-pat-'));
  access = createAccessService({
    db: runtime.db,
    setupSecretPath: join(workspace, 'setup-secret'),
  });
  spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  bank = createBankCredentialsService(runtime.db, masterKey);
  const owner = await access.bootstrapOwner({
    username: 'owner',
    password: PASSWORD,
    loopback: true,
  });
  if (!owner.ok) throw new Error('owner fixture failed');
  actorId = owner.user.id;
  const session = await access.authenticate(owner.credentials.sessionToken);
  if (session === undefined) throw new Error('session fixture failed');
  sessionId = session.sessionId;
  const created = await spaces.create({
    userId: actorId,
    name: 'Synthetic space',
    timezone: 'UTC',
    defaultLocale: 'en',
    baseAssetCode: 'RUB',
  });
  if (!created.ok) throw new Error('space fixture failed');
  spaceId = created.space.id;
});

afterEach(async () => {
  await runtime.close();
  await rm(workspace, { recursive: true, force: true });
  await database.drop();
});

const input = {
  name: 'Synthetic SimpleFIN',
  provider: 'simplefin' as const,
  setup_token: Buffer.from('https://synthetic.invalid/claim').toString('base64'),
};
const owner = () => ({
  actorId,
  sessionId,
  financialSpaceId: spaceId,
  idempotencyKey: randomUUID(),
});
describe('bank credential persistence and ownership', () => {
  it('stores encrypted material and commits redacted replay, audit and outbox atomically', async () => {
    const command = owner();
    const [first, concurrent] = await Promise.all([
      bank.create({ ...command, financialSpaceId: command.financialSpaceId.toUpperCase() }, input),
      bank.create(command, input),
    ]);
    expect(concurrent).toEqual(first);
    const restarted = createBankCredentialsService(runtime.db, masterKey);
    expect(await restarted.create(command, input)).toEqual(first);
    expect((await restarted.list(command)).items).toEqual([first]);
    expect(JSON.stringify(first).includes(input.setup_token)).toBe(false);
    const stored = await withTenantContext(runtime.db, command, (trx) =>
      trx
        .selectFrom('bank_provider_credentials')
        .select('secret_envelope')
        .where('financial_space_id', '=', spaceId)
        .where('id', '=', first.id)
        .executeTakeFirstOrThrow(),
    );
    expect(stored.secret_envelope!.includes(input.setup_token)).toBe(false);
    expect(
      createBankSecretVault(masterKey).open(
        { ...command, id: first.id, provider: input.provider },
        stored.secret_envelope!,
      ) === input.setup_token,
    ).toBe(true);
    await expect(bank.create(command, { ...input, name: 'Changed' })).rejects.toThrow(
      'idempotency_conflict',
    );
    const counts = await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "SELECT (SELECT count(*)::int FROM bank_provider_credentials) AS credentials, (SELECT count(*)::int FROM mutation_results WHERE operation_id='createBankProviderCredential') AS results, (SELECT count(*)::int FROM audit_events WHERE action='bank_provider_credential.created') AS audits, (SELECT count(*)::int FROM outbox_events WHERE event_type='bank_provider_credential.created') AS events",
      ),
    );
    expect(counts.rows[0]).toEqual({ credentials: 1, results: 1, audits: 1, events: 1 });
  });
  it('hides secrets from a second member in the same space and from another space', async () => {
    const command = owner();
    await bank.create(command, input);
    const stranger = randomUUID();
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        'INSERT INTO users (id, username, password_hash, is_owner) VALUES ($1, $2, $3, false)',
        [stranger, 'synthetic-second', '$argon2id$synthetic-hash'],
      );
      await client.query(
        'INSERT INTO financial_space_members (financial_space_id,user_id) VALUES ($1,$2)',
        [spaceId, stranger],
      );
    });
    expect((await bank.list({ ...command, actorId: stranger })).items).toEqual([]);
    const direct = await withTenantContext(runtime.db, { ...command, actorId: stranger }, (trx) =>
      trx.selectFrom('bank_provider_credentials').selectAll().execute(),
    );
    expect(direct).toEqual([]);
    await expect(bank.create({ ...command, actorId: stranger }, input)).rejects.toThrow(
      'authentication_required',
    );
    await expect(bank.list({ ...command, financialSpaceId: randomUUID() })).rejects.toThrow(
      'not_found',
    );
    const foreign = await withTenantContext(
      runtime.db,
      { ...command, financialSpaceId: randomUUID() },
      (trx) => trx.selectFrom('bank_provider_credentials').selectAll().execute(),
    );
    expect(foreign).toEqual([]);
  });
  it('rolls back domain and result if an outbox write fails', async () => {
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "CREATE FUNCTION public.reject_bank_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='bank_provider_credential.created' THEN RAISE EXCEPTION 'synthetic refusal'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_bank_event BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION public.reject_bank_event()",
      ),
    );
    await expect(bank.create(owner(), input)).rejects.toThrow();
    const counts = await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "SELECT (SELECT count(*)::int FROM bank_provider_credentials) AS credentials, (SELECT count(*)::int FROM mutation_results WHERE operation_id='createBankProviderCredential') AS results, (SELECT count(*)::int FROM audit_events WHERE action='bank_provider_credential.created') AS audits",
      ),
    );
    expect(counts.rows[0]).toEqual({ credentials: 0, results: 0, audits: 0 });
  });
  it('introduces FORCE RLS on all provider-owned tables', async () => {
    const result = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ relname: string; protected: boolean }>(
        "SELECT relname, relrowsecurity AND relforcerowsecurity AS protected FROM pg_class WHERE relname IN ('bank_provider_credentials','bank_connections','bank_account_links') ORDER BY relname",
      ),
    );
    expect(result.rows).toHaveLength(3);
    expect(result.rows.every((row) => row.protected)).toBe(true);
  });
});

describe('Enable Banking connection lifecycle', () => {
  it('binds callbacks to the owner session, replays once and preserves exact bank observations after restart', async () => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const applicationId = randomUUID();
    const config = await bank.create(owner(), {
      name: 'Synthetic Enable Banking',
      provider: 'enable_banking',
      application_id: applicationId,
      private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    });
    const sourceId = randomUUID();
    const customSourceId = randomUUID();
    let state = '';
    let exchanges = 0;
    let fetches = 0;
    let historyFailure = true;
    let historyChanged = false;
    const provider = createEnableBankingProvider(async (url, options) => {
      const path = new URL(url instanceof Request ? url.url : url.toString()).pathname;
      const reply = (value: unknown) =>
        new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
      if (path === '/aspsps')
        return Promise.resolve(
          reply({
            aspsps: [
              {
                name: 'Synthetic Bank',
                country: 'FI',
                psu_types: ['personal'],
                maximum_consent_validity: 86400,
              },
            ],
          }),
        );
      if (path === '/auth') {
        const body = JSON.parse(options?.body as string) as { state: string };
        state = body.state;
        return Promise.resolve(
          reply({ url: 'https://auth.enablebanking.com/ais/start?synthetic=1' }),
        );
      }
      if (path === '/sessions') {
        exchanges++;
        return Promise.resolve(
          reply({
            session_id: randomUUID(),
            access: { valid_until: new Date(Date.now() + 86400000).toISOString() },
            aspsp: { name: 'Synthetic Bank', country: 'FI' },
            psu_type: 'personal',
            accounts: [
              {
                uid: sourceId,
                identification_hash: 'synthetic-open',
                name: 'Synthetic account',
                currency: 'EUR',
              },
              {
                identification_hash: 'synthetic-closed',
                name: 'Closed synthetic account',
                currency: 'EUR',
              },
            ],
          }),
        );
      }
      if (
        path === `/accounts/${sourceId}/transactions` ||
        path === `/accounts/${customSourceId}/transactions`
      ) {
        const query = new URL(url instanceof Request ? url.url : url.toString()).searchParams;
        expect(query.get('date_from')).toBe('2020-01-01');
        const transaction = (i: number) => ({
          ...(i > 1 ? { entry_reference: 'synthetic-' + String(i) } : {}),
          transaction_amount: {
            currency: 'EUR',
            amount: historyChanged && i === 3 ? '2.34' : '1.23',
          },
          credit_debit_indicator: 'DBIT',
          status: 'BOOK',
          booking_date: '2020-01-02',
          remittance_information: ['Synthetic purchase'],
        });
        if (query.has('continuation_key')) {
          if (historyFailure)
            return Promise.resolve(
              new Response(JSON.stringify({ error: 'ASPSP_TIMEOUT' }), { status: 503 }),
            );
          return Promise.resolve(
            reply({
              transactions: [
                {
                  ...transaction(99),
                  credit_debit_indicator: 'CRDT',
                  transaction_amount: { currency: 'EUR', amount: '9007199254740993.01' },
                },
              ],
              continuation_key: null,
            }),
          );
        }
        return Promise.resolve(
          reply({
            transactions: [
              ...Array.from({ length: 51 }, (_, i) => transaction(i)),
              { ...transaction(52), status: 'PDNG', booking_date: null },
            ],
            continuation_key: 'synthetic-page-2',
          }),
        );
      }
      if (path === `/accounts/${sourceId}/balances`) {
        fetches++;
        return Promise.resolve(
          reply({
            balances: [
              {
                balance_type: 'XPCD',
                balance_amount: { currency: 'EUR', amount: '9007199254740993.0100' },
                reference_date: '2026-09-20',
              },
            ],
          }),
        );
      }
      return Promise.reject(new Error('unexpected synthetic endpoint'));
    });
    const service = createBankConnectionsService(runtime.db, masterKey, provider);
    const current = owner();
    const command = {
      credentialId: config.id,
      country: 'FI',
      bank: 'Synthetic Bank',
      origin: 'http://127.0.0.1:55123',
      key: randomUUID(),
    };
    const first = await service.start(current, command);
    expect(await service.start(current, command)).toEqual(first);
    const callback = { state, code: 'synthetic-code', origin: command.origin };
    await expect(
      service.complete({ ...current, sessionId: randomUUID() }, callback),
    ).rejects.toThrow('bank_authorization_invalid');
    await expect(
      service.complete(current, { ...callback, state: state.slice(0, -1) + '!' }),
    ).rejects.toThrow('bank_authorization_invalid');
    await expect(
      service.complete(current, { ...callback, origin: 'https://another.invalid' }),
    ).rejects.toThrow('bank_authorization_invalid');
    expect(exchanges).toBe(0);
    const completed = await service.complete(current, callback);
    const restarted = createBankConnectionsService(runtime.db, masterKey, provider);
    expect(await restarted.complete(current, callback)).toEqual(completed);
    expect(exchanges).toBe(1);
    const accounts = (await restarted.accounts(current, completed.connection_id)).accounts;
    expect(accounts).toHaveLength(2);
    const available = accounts.find((a) => a.available)!;
    const unavailable = accounts.find((a) => !a.available)!;
    await expect(
      restarted.refresh(current, completed.connection_id, unavailable.id, randomUUID()),
    ).rejects.toThrow('bank_provider_unsupported');
    const key = randomUUID();
    await restarted.refresh(current, completed.connection_id, available.id, key);
    await restarted.refresh(current, completed.connection_id, available.id, key);
    expect(fetches).toBe(1);
    const read = (await service.accounts(current, completed.connection_id)).accounts.find(
      (a) => a.available,
    )!;
    expect(read.balances[0]).toMatchObject({
      quantity: '9007199254740993.01',
      currency: 'EUR',
      type: 'XPCD',
      reference_date: '2026-09-20',
    });
    const counts = await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        'SELECT (SELECT count(*)::int FROM bank_connections) AS connections, (SELECT count(*)::int FROM postings) AS postings',
      ),
    );
    expect(counts.rows[0]).toEqual({ connections: 1, postings: 0 });
    const assets = createAssetsService(),
      audit = createAuditWriter(),
      mutations = createMutationResults();
    const ledgerAccounts = createAccountsService({
      db: runtime.db,
      assets,
      spaces,
      audit,
      mutations,
      outbox: createOutboxWriter(),
    });
    const categories = createCategoriesService({ db: runtime.db, spaces, audit, mutations });
    async function newAccount(name: string, legacy = false, selectedSpace = spaceId) {
      const created = await ledgerAccounts.create({
        actorId,
        financialSpaceId: selectedSpace,
        idempotencyKey: randomUUID(),
        name,
        accountType: 'bank',
        accountingRole: 'asset',
        assetPolicy: {
          kind: 'single_asset',
          asset: {
            code: legacy ? 'VTU000001' : 'EUR',
            kind: legacy ? 'crypto' : 'fiat',
            decimalPlaces: legacy ? 8 : 2,
            displayPrecision: 2,
            network: legacy ? 'disposable-test' : null,
            contractAddress: null,
          },
        },
      });
      if (!created.ok) throw new Error('synthetic account creation failed');
      return created.result.accountId;
    }
    const target = await newAccount('Synthetic mapped bank'),
      other = await newAccount('Synthetic transfer counterpart');
    const category = await categories.create({
      actorId,
      financialSpaceId: spaceId,
      idempotencyKey: randomUUID(),
      name: 'Synthetic expense',
      direction: 'expense',
    });
    if (!category.ok) throw new Error('synthetic category failed');
    const workflow = createBankWorkflowService(runtime.db, ledgerAccounts);
    expect(
      (await workflow.list(current)).items.find((row) => row.id === available.id),
    ).toMatchObject({ account_id: null, sync_interval_hours: 24, version: 1 });
    const settingsEffects = async () =>
      (
        await withSuperuser(database.superuserUrl, (client) =>
          client.query<{ results: number; audits: number; events: number }>(
            `SELECT
        (SELECT count(*)::int FROM mutation_results WHERE operation_id='setBankAccountSettings') AS results,
        (SELECT count(*)::int FROM audit_events WHERE action='bank_connection.configured') AS audits,
        (SELECT count(*)::int FROM outbox_events e JOIN mutation_results r ON r.financial_space_id=e.financial_space_id AND r.id=e.correlation_id
          WHERE r.operation_id='setBankAccountSettings' AND e.event_type='bank_connection.updated' AND e.resource_id=r.result_resource_id) AS events`,
          ),
        )
      ).rows[0];
    const settings = { account_id: target, sync_interval_hours: 24, expected_version: 1 };
    expect(await workflow.configure(current, available.id, settings)).toEqual({ version: 2 });
    expect(await workflow.configure(current, available.id, settings)).toEqual({ version: 2 });
    expect(await settingsEffects()).toEqual({ results: 1, audits: 1, events: 1 });
    await expect(
      workflow.configure(current, available.id, { ...settings, sync_interval_hours: 6 }),
    ).rejects.toThrow('idempotency_conflict');
    await expect(
      workflow.configure(current, available.id, {
        ...settings,
        account_id: other,
        expected_version: 2,
      }),
    ).rejects.toThrow('idempotency_conflict');
    await expect(
      workflow.configure({ ...current, financialSpaceId: randomUUID() }, available.id, settings),
    ).rejects.toThrow('not_found');
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "CREATE FUNCTION public.reject_bank_settings_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='bank_connection.updated' THEN RAISE EXCEPTION 'synthetic settings failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_bank_settings_event BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION public.reject_bank_settings_event()",
      ),
    );
    await expect(
      workflow.configure(current, available.id, {
        ...settings,
        sync_interval_hours: null,
        expected_version: 2,
      }),
    ).rejects.toThrow();
    expect(
      (await workflow.list(current)).items.find((row) => row.id === available.id),
    ).toMatchObject({ version: 2, sync_interval_hours: 24 });
    expect(await settingsEffects()).toEqual({ results: 1, audits: 1, events: 1 });
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        'DROP TRIGGER reject_bank_settings_event ON outbox_events; DROP FUNCTION public.reject_bank_settings_event()',
      ),
    );
    expect(
      await workflow.configure(current, available.id, {
        ...settings,
        sync_interval_hours: null,
        expected_version: 2,
      }),
    ).toEqual({ version: 3 });
    expect(await settingsEffects()).toEqual({ results: 2, audits: 2, events: 2 });
    expect(
      (await workflow.list(current)).items.find((row) => row.id === available.id),
    ).toMatchObject({
      account_id: target,
      sync_interval_hours: null,
      version: 3,
      next_sync_at: null,
      pending_count: '0',
    });
    const deps = { accounts: ledgerAccounts, categories, spaces, assets };
    const history = createBankHistoryService(runtime.db, masterKey, deps, provider);
    const creationKey = randomUUID();
    const run = await history.create(current, creationKey, available.id, '2020-01-01');
    expect(await history.create(current, creationKey, available.id, '2020-01-01')).toEqual(run);
    const pageKey = randomUUID();
    await history.fetchPage(current, pageKey, run.id, 0);
    expect(
      (await workflow.list(current)).items.find((row) => row.id === available.id),
    ).toMatchObject({ pending_count: '0', history_incomplete: true });
    await history.fetchPage(current, pageKey, run.id, 0);
    expect(await history.read(current, run.id, 0, target)).toMatchObject({
      state: 'loading',
      page: 1,
      row_count: 52,
      earliest_date: '2020-01-02',
    });
    await expect(history.fetchPage(current, randomUUID(), run.id, 1)).rejects.toThrow(
      'bank_provider_unavailable',
    );
    expect((await history.read(current, run.id, 0, target)).state).toBe('error');
    historyFailure = false;
    const resumed = createBankHistoryService(runtime.db, masterKey, deps, provider);
    await resumed.fetchPage(current, randomUUID(), run.id, 1);
    const firstPage = await resumed.read(current, run.id, 0, target);
    expect(firstPage).toMatchObject({
      state: 'ready',
      row_count: 53,
      earliest_date: '2020-01-02',
      latest_date: '2020-01-02',
    });
    expect(firstPage.rows).toHaveLength(50);
    expect((await resumed.list(current, available.id))[0]).toMatchObject({
      id: run.id,
      pending_count: '52',
    });
    expect(firstPage.rows[0]?.id).not.toBe(firstPage.rows[1]?.id);
    expect(firstPage.rows.slice(0, 2).every((r) => r.fallback_identity)).toBe(true);
    expect((await resumed.read(current, run.id, 50, target)).rows).toHaveLength(3);
    await expect(
      resumed.read({ ...current, actorId: randomUUID() }, run.id, 0, target),
    ).rejects.toThrow('not_found');
    const selectedTags = [randomUUID(), randomUUID()];
    await withSuperuser(database.superuserUrl, (client) =>
      client.query('INSERT INTO tags(id,financial_space_id,name) VALUES ($1,$3,$4),($2,$3,$5)', [
        selectedTags[0],
        selectedTags[1],
        spaceId,
        'Synthetic bank tag one',
        'Synthetic bank tag two',
      ]),
    );
    const approval = {
      account_id: target,
      ledger_version: firstPage.ledger_version,
      reviewed: true as const,
      opening: 'unchanged' as const,
      decisions: [
        ...firstPage.rows.slice(0, 2).map((row) => ({
          row_id: row.id,
          kind: 'expense' as const,
          category_id: category.result.id,
          tag_ids: selectedTags,
          tags: ['Synthetic new bank tag'],
        })),
        { row_id: firstPage.rows[2]!.id, kind: 'skip' as const },
        {
          row_id: firstPage.rows[3]!.id,
          kind: 'transfer' as const,
          destination_id: other,
          destination_quantity: '1.23',
          tag_ids: selectedTags,
          tags: ['Synthetic new bank tag'],
        },
      ],
    };
    const applyKey = randomUUID();
    await withSuperuser(database.superuserUrl, (client) =>
      client.query('UPDATE tags SET archived_at=now() WHERE id=$1', [selectedTags[0]]),
    );
    await expect(resumed.apply(current, randomUUID(), run.id, approval)).rejects.toThrow(
      'validation_failed',
    );
    await expect(
      resumed.apply(current, randomUUID(), run.id, {
        ...approval,
        decisions: [
          {
            row_id: firstPage.rows[0]!.id,
            kind: 'expense',
            category_id: category.result.id,
            tag_ids: selectedTags.map((id) => id.toUpperCase()),
          },
        ],
      }),
    ).rejects.toThrow('validation_failed');
    await withSuperuser(database.superuserUrl, (client) =>
      client.query('UPDATE tags SET archived_at=NULL WHERE id=$1', [selectedTags[0]]),
    );
    await expect(
      resumed.apply(current, randomUUID(), run.id, {
        ...approval,
        decisions: [
          {
            row_id: firstPage.rows[0]!.id,
            kind: 'expense',
            category_id: category.result.id,
            tag_ids: [randomUUID()],
          },
        ],
      }),
    ).rejects.toThrow('validation_failed');
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        `CREATE FUNCTION public.fail_bank_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$; CREATE TRIGGER fail_bank_link BEFORE INSERT ON bank_history_links FOR EACH ROW EXECUTE FUNCTION public.fail_bank_link()`,
      ),
    );
    await expect(resumed.apply(current, applyKey, run.id, approval)).rejects.toThrow();
    expect(
      (
        await withSuperuser(database.superuserUrl, (client) =>
          client.query<{ n: number }>('SELECT count(*)::int AS n FROM postings'),
        )
      ).rows[0]!.n,
    ).toBe(0);
    expect(
      (
        await withSuperuser(database.superuserUrl, (client) =>
          client.query('SELECT id FROM tags WHERE name=$1', ['Synthetic new bank tag']),
        )
      ).rows,
    ).toHaveLength(0);
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        'DROP TRIGGER fail_bank_link ON bank_history_links; DROP FUNCTION public.fail_bank_link()',
      ),
    );
    await resumed.apply(current, applyKey, run.id, approval);
    await resumed.apply(current, applyKey, run.id, approval);
    const tagRows = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ tag_id: string }>(
        'SELECT tag_id FROM journal_revision_tags WHERE financial_space_id=$1 ORDER BY tag_id',
        [spaceId],
      ),
    );
    const newTags = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ id: string }>('SELECT id FROM tags WHERE financial_space_id=$1 AND name=$2', [
        spaceId,
        'Synthetic new bank tag',
      ]),
    );
    expect(newTags.rows).toHaveLength(1);
    const expectedTags = [...selectedTags, newTags.rows[0]!.id];
    expect(tagRows.rows.map((row) => row.tag_id)).toEqual(
      [...expectedTags, ...expectedTags, ...expectedTags].sort(),
    );
    const persisted = await resumed.read(current, run.id, 0, target);
    expect(persisted.rows.slice(0, 4).map((r) => r.decision)).toEqual([
      'imported',
      'imported',
      'skipped',
      'imported',
    ]);
    expect(persisted.rows[4]?.overlap).toBe(true);
    expect(
      (
        await withSuperuser(database.superuserUrl, (client) =>
          client.query<{ n: number }>('SELECT count(*)::int AS n FROM postings'),
        )
      ).rows[0]!.n,
    ).toBe(6);
    // Explicit cross-source provenance: identical values remain distinct until reviewed.
    const candidates = persisted.rows[4]!.matches;
    expect(candidates).toHaveLength(3);
    const match = candidates.find((candidate) => candidate.kind === 'expense')!;
    const linkedRow = firstPage.rows[4]!;
    const linkApproval = {
      ...approval,
      ledger_version: persisted.ledger_version,
      decisions: [
        {
          row_id: linkedRow.id,
          kind: 'link' as const,
          journal_entry_id: match.journal_entry_id,
          revision_id: match.revision_id,
        },
      ],
    };
    const linkState = async () =>
      (
        await withSuperuser(database.superuserUrl, (client) =>
          client.query<{
            postings: number;
            revisions: number;
            imports: number;
            links: number;
            results: number;
            audits: number;
            events: number;
          }>(`SELECT
      (SELECT count(*)::int FROM postings) AS postings,
      (SELECT count(*)::int FROM journal_entry_revisions) AS revisions,
      (SELECT count(*)::int FROM import_results) AS imports,
      (SELECT count(*)::int FROM bank_history_links) AS links,
      (SELECT count(*)::int FROM mutation_results WHERE operation_id='applyBankHistory') AS results,
      (SELECT count(*)::int FROM audit_events a JOIN mutation_results m ON a.correlation_id=m.id AND a.financial_space_id=m.financial_space_id WHERE m.operation_id='applyBankHistory') AS audits,
      (SELECT count(*)::int FROM outbox_events e JOIN mutation_results m ON e.correlation_id=m.id AND e.financial_space_id=m.financial_space_id WHERE m.operation_id='applyBankHistory') AS events`),
        )
      ).rows[0]!;
    const beforeLink = await linkState();
    const linkKey = randomUUID();
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "CREATE FUNCTION public.fail_bank_link_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='bank_connection.updated' THEN RAISE EXCEPTION 'synthetic link rollback'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_bank_link_event BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION public.fail_bank_link_event()",
      ),
    );
    await expect(resumed.apply(current, linkKey, run.id, linkApproval)).rejects.toThrow();
    expect(await linkState()).toEqual(beforeLink);
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        'DROP TRIGGER fail_bank_link_event ON outbox_events; DROP FUNCTION public.fail_bank_link_event()',
      ),
    );
    expect(await resumed.apply(current, linkKey, run.id, linkApproval)).toEqual({ id: run.id });
    const afterLink = await linkState();
    expect(afterLink).toEqual({
      ...beforeLink,
      links: beforeLink.links + 1,
      results: beforeLink.results + 1,
      audits: beforeLink.audits + 1,
      events: beforeLink.events + 1,
    });
    expect(await resumed.apply(current, linkKey, run.id, linkApproval)).toEqual({ id: run.id });
    expect(await linkState()).toEqual(afterLink);
    for (const key of [linkKey, randomUUID()]) {
      await expect(
        resumed.apply(current, key, run.id, {
          ...linkApproval,
          decisions: [{ row_id: linkedRow.id, kind: 'skip' }],
        }),
      ).rejects.toThrow('idempotency_conflict');
    }
    await expect(
      resumed.apply(current, randomUUID(), run.id, {
        ...linkApproval,
        decisions: [{ ...linkApproval.decisions[0]!, row_id: firstPage.rows[2]!.id }],
      }),
    ).rejects.toThrow('idempotency_conflict');
    const freshHistory = createBankHistoryService(runtime.db, masterKey, deps, provider);
    const linked = await freshHistory.read(current, run.id, 0, target);
    expect(linked.ledger_version).toBe(persisted.ledger_version);
    expect(linked.rows[4]).toMatchObject({
      decision: 'imported',
      linked: true,
      journal_entry_id: match.journal_entry_id,
      revision_id: match.revision_id,
    });
    const remaining = await freshHistory.read(current, run.id, 0, target, true);
    expect(remaining.row_count).toBe(47);
    expect(
      remaining.rows.some(
        (row) => row.id === firstPage.rows[5]!.id && row.decision === 'unreviewed',
      ),
    ).toBe(true);
    expect(await linkState()).toEqual(afterLink);
    const pending = (await resumed.read(current, run.id, 50, target)).rows.find(
      (r) => r.status === 'PDNG',
    )!;
    await expect(
      resumed.apply(current, randomUUID(), run.id, {
        ...approval,
        ledger_version: persisted.ledger_version,
        decisions: [{ row_id: pending.id, kind: 'skip' }],
      }),
    ).rejects.toThrow('validation_failed');
    await expect(
      resumed.apply(current, randomUUID(), run.id, {
        ...linkApproval,
        decisions: [{ ...linkApproval.decisions[0]!, row_id: pending.id }],
      }),
    ).rejects.toThrow('validation_failed');
    const custom = await newAccount('Synthetic imported Euro', true);
    const customSource = await withTenantContext(runtime.db, current, async (trx) => {
      const source = await trx
        .selectFrom('bank_account_links')
        .selectAll()
        .where('id', '=', available.id)
        .executeTakeFirstOrThrow();
      return trx
        .insertInto('bank_account_links')
        .values({
          ...source,
          id: randomUUID(),
          source_id: customSourceId,
          identification_hash: randomUUID(),
          account_id: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    });
    const customRun = await resumed.create(current, randomUUID(), customSource.id, '2020-01-01');
    await resumed.fetchPage(current, randomUUID(), customRun.id, 0);
    await resumed.fetchPage(current, randomUUID(), customRun.id, 1);
    const customPage = await resumed.read(current, customRun.id, 0);
    const customApproval = {
      ...approval,
      account_id: custom,
      ledger_version: customPage.ledger_version,
      decisions: [
        {
          row_id: customPage.rows[0]!.id,
          kind: 'expense' as const,
          category_id: category.result.id,
        },
      ],
    };
    await expect(
      resumed.apply(current, randomUUID(), customRun.id, customApproval),
    ).rejects.toThrow('validation_failed');
    historyChanged = true;
    const repeat = await resumed.create(current, randomUUID(), available.id, '2020-01-01');
    await resumed.fetchPage(current, randomUUID(), repeat.id, 0);
    await resumed.fetchPage(current, randomUUID(), repeat.id, 1);
    expect(
      (await resumed.read(current, repeat.id, 0, target)).rows.slice(0, 4).map((r) => r.decision),
    ).toEqual(['imported', 'imported', 'skipped', 'changed']);
    const rls = await withTenantContext(
      runtime.db,
      { actorId: randomUUID(), financialSpaceId: spaceId },
      (trx) => trx.selectFrom('bank_history_rows').select('id').execute(),
    );
    expect(rls).toEqual([]);
    const replacement = await bank.create(owner(), {
      name: 'Replacement synthetic configuration',
      provider: 'enable_banking',
      application_id: applicationId,
      private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    });
    await service.start(current, { ...command, credentialId: replacement.id, key: randomUUID() });
    const reconnected = await service.complete(current, {
      state,
      code: 'synthetic-code-2',
      origin: command.origin,
    });
    const reconnectedSource = (
      await service.accounts(current, reconnected.connection_id)
    ).accounts.find((a) => a.available)!;
    const replayRun = await resumed.create(
      current,
      randomUUID(),
      reconnectedSource.id,
      '2020-01-01',
    );
    await resumed.fetchPage(current, randomUUID(), replayRun.id, 0);
    await resumed.fetchPage(current, randomUUID(), replayRun.id, 1);
    expect(
      (await resumed.read(current, replayRun.id, 0, target)).rows
        .slice(0, 4)
        .map((r) => r.decision),
    ).toEqual(['imported', 'imported', 'skipped', 'changed']);
    expect(
      (
        await withSuperuser(database.superuserUrl, (client) =>
          client.query<{ n: number }>('SELECT count(*)::int AS n FROM postings'),
        )
      ).rows[0]!.n,
    ).toBe(6);
    const transactions = createTransactionsService({
      db: runtime.db,
      spaces,
      assets,
      categories,
      mutations,
      audit,
      outbox: createOutboxWriter(),
      masterKey,
    });
    const targetAccount = await withTenantContext(runtime.db, current, (trx) =>
      ledgerAccounts.readInContext(trx, actorId, spaceId, target),
    );
    if (!targetAccount) throw new Error('missing synthetic account');
    const correction = {
      ...current,
      command: {
        entryId: match.journal_entry_id,
        expectedRevisionId: match.revision_id,
        action: 'edit' as const,
        transfer: {
          sourceAccountId: target,
          destinationAccountId: other,
          sourceAmount: { assetId: targetAccount.assetPolicy.asset.id, quantity: '1.23' },
          destinationAmount: { assetId: targetAccount.assetPolicy.asset.id, quantity: '1.23' },
          effectiveDate: '2020-01-02',
          comment: 'Synthetic corrected transfer',
        },
      },
    };
    const preview = await transactions.corrections.preview(correction);
    if (!preview.ok) throw new Error('synthetic correction preview');
    const corrected = await transactions.corrections.commit({
      ...correction,
      receipt: preview.result.receipt,
      idempotencyKey: randomUUID(),
    });
    if (!corrected.ok) throw new Error('synthetic correction commit');
    const refreshed = await resumed.read(current, run.id, 0, target);
    expect(
      refreshed.rows[6]!.matches.find(
        (candidate) => candidate.journal_entry_id === match.journal_entry_id,
      ),
    ).toMatchObject({ kind: 'transfer', revision_id: corrected.result.journalEntryRevisionId });
    const staleLink = {
      ...linkApproval,
      decisions: [{ ...linkApproval.decisions[0]!, row_id: firstPage.rows[6]!.id }],
    };
    await expect(resumed.apply(current, randomUUID(), run.id, staleLink)).rejects.toThrow(
      'idempotency_conflict',
    );
    const beforeStale = await linkState();
    await expect(
      resumed.apply(current, randomUUID(), run.id, {
        ...staleLink,
        ledger_version: refreshed.ledger_version,
      }),
    ).rejects.toThrow('validation_failed');
    expect(await linkState()).toEqual(beforeStale);
    expect(
      refreshed.rows[6]!.matches.some((candidate) => candidate.revision_id === match.revision_id),
    ).toBe(false);
    // The saved historical association remains exact after a later correction.
    expect(refreshed.rows[4]!.revision_id).toBe(match.revision_id);

    const foreignActorId = randomUUID();
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "INSERT INTO users(id,username,password_hash,is_owner) VALUES($1,'synthetic-space-owner','$argon2id$synthetic',false)",
        [foreignActorId],
      ),
    );
    const foreignSpace = await spaces.create({
      userId: foreignActorId,
      name: 'Synthetic isolated space',
      timezone: 'UTC',
      defaultLocale: 'en',
      baseAssetCode: 'EUR',
    });
    if (!foreignSpace.ok) throw new Error('synthetic foreign space');
    const foreignId = foreignSpace.space.id;
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "INSERT INTO financial_space_members(financial_space_id,user_id,role) VALUES($1,$2,'editor')",
        [foreignId, actorId],
      ),
    );
    const foreignAccountId = await newAccount('Synthetic foreign account', false, foreignId);
    const foreignAccount = await withTenantContext(
      runtime.db,
      { actorId, financialSpaceId: foreignId },
      (trx) => ledgerAccounts.readInContext(trx, actorId, foreignId, foreignAccountId),
    );
    const foreignCategory = await categories.create({
      actorId,
      financialSpaceId: foreignId,
      idempotencyKey: randomUUID(),
      name: 'Synthetic foreign category',
      direction: 'expense',
    });
    if (!foreignAccount || !foreignCategory.ok) throw new Error('synthetic foreign setup');
    const foreignRequest = {
      actorId,
      financialSpaceId: foreignId,
      command: {
        direction: 'expense' as const,
        accountId: foreignAccountId,
        categoryId: foreignCategory.result.id,
        amount: { assetId: foreignAccount.assetPolicy.asset.id, quantity: '1.23' },
        effectiveDate: '2020-01-02',
      },
    };
    const foreignPreview = await transactions.preview(foreignRequest);
    if (!foreignPreview.ok) throw new Error('synthetic foreign preview');
    const foreignEntry = await transactions.commit({
      ...foreignRequest,
      receipt: foreignPreview.result.receipt,
      idempotencyKey: randomUUID(),
    });
    if (!foreignEntry.ok) throw new Error('synthetic foreign commit');
    const beforeForeign = await linkState();
    await expect(
      resumed.apply(current, randomUUID(), run.id, {
        ...staleLink,
        ledger_version: refreshed.ledger_version,
        decisions: [
          {
            row_id: firstPage.rows[6]!.id,
            kind: 'link',
            journal_entry_id: foreignEntry.result.journalEntryId,
            revision_id: foreignEntry.result.journalEntryRevisionId,
          },
        ],
      }),
    ).rejects.toThrow('validation_failed');
    expect(await linkState()).toEqual(beforeForeign);
    expect(
      (await resumed.read(current, run.id, 0, target)).rows[6]!.matches.some(
        (candidate) => candidate.journal_entry_id === foreignEntry.result.journalEntryId,
      ),
    ).toBe(false);

    // Candidate pagination exposes all equal-valued purchases, not only LIMIT 1.
    const unreviewed = refreshed.rows.filter((row) => row.decision === 'unreviewed').slice(10, 20);
    await resumed.apply(current, randomUUID(), run.id, {
      ...approval,
      ledger_version: refreshed.ledger_version,
      decisions: unreviewed.map((row) => ({
        row_id: row.id,
        kind: 'expense',
        category_id: category.result.id,
      })),
    });
    const many = await resumed.read(current, run.id, 0, target);
    const firstMatches = many.rows[6]!;
    expect(firstMatches.matches).toHaveLength(10);
    expect(firstMatches.next_matches_offset).toBe(10);
    const nextMatches = (
      await resumed.read(current, run.id, 0, target, false, {
        rowId: firstMatches.id,
        offset: firstMatches.next_matches_offset!,
      })
    ).rows[6]!;
    expect(nextMatches.matches).toHaveLength(3);
    expect(nextMatches.next_matches_offset).toBeNull();
    expect(
      new Set(
        [...firstMatches.matches, ...nextMatches.matches].map(
          (candidate) => candidate.journal_entry_id,
        ),
      ).size,
    ).toBe(13);
  });
});

it('revokes a local credential once, erases the secret and retains its identity and creation replay', async () => {
  const command = owner();
  const created = await bank.create(command, input);
  await expect(
    bank.revoke({ ...command, financialSpaceId: randomUUID() }, created.id),
  ).rejects.toThrow('not_found');
  await Promise.all([bank.revoke(command, created.id), bank.revoke(command, created.id)]);
  const replay = await bank.create(command, input);
  expect(replay.id).toBe(created.id);
  expect(replay.revoked_at).toBeInstanceOf(Date);
  const stored = await withTenantContext(runtime.db, command, (trx) =>
    trx
      .selectFrom('bank_provider_credentials')
      .select(['secret_envelope', 'revoked_at'])
      .where('financial_space_id', '=', spaceId)
      .where('id', '=', created.id)
      .executeTakeFirstOrThrow(),
  );
  expect(stored.secret_envelope).toBeNull();
  expect(stored.revoked_at).toEqual(replay.revoked_at);
  await expect(
    createBankConnectionsService(runtime.db, masterKey).banks(command, created.id, 'FR'),
  ).rejects.toThrow('not_found');
  const counts = await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "SELECT (SELECT count(*)::int FROM mutation_results WHERE operation_id='revokeBankProviderCredential' AND result_resource_id=$2) AS results, (SELECT count(*)::int FROM audit_events WHERE action='bank_provider_credential.revoked') AS audits, (SELECT count(*)::int FROM outbox_events WHERE event_type='bank_provider_credential.revoked' AND payload=$1::jsonb) AS events",
      [JSON.stringify({ state: 'revoked', version: 1 }), created.id],
    ),
  );
  expect(counts.rows[0]).toEqual({ results: 1, audits: 1, events: 1 });
});

it('rolls back secret erasure if the revocation outbox cannot commit', async () => {
  const command = owner();
  const created = await bank.create(command, input);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "CREATE FUNCTION public.reject_revoke_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='bank_provider_credential.revoked' THEN RAISE EXCEPTION 'synthetic refusal'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_revoke_event BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION public.reject_revoke_event()",
    ),
  );
  await expect(bank.revoke(command, created.id)).rejects.toThrow();
  const stored = await withTenantContext(runtime.db, command, (trx) =>
    trx
      .selectFrom('bank_provider_credentials')
      .select(['secret_envelope', 'revoked_at'])
      .where('id', '=', created.id)
      .executeTakeFirstOrThrow(),
  );
  expect(stored.revoked_at).toBeNull();
  expect(typeof stored.secret_envelope).toBe('string');
  const result = await withSuperuser(database.superuserUrl, (client) =>
    client.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM mutation_results WHERE operation_id='revokeBankProviderCredential'",
    ),
  );
  expect(result.rows[0]?.count).toBe('0');
});

it('holds the credential read lock through provider I/O and fences later calls after revocation', async () => {
  const command = owner();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const created = await bank.create(command, {
    name: 'Synthetic key',
    provider: 'enable_banking',
    application_id: randomUUID(),
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  const provider = createEnableBankingProvider(async () => {
    calls++;
    entered.resolve();
    await release.promise;
    return new Response(JSON.stringify({ aspsps: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  const service = createBankConnectionsService(runtime.db, masterKey, provider);
  const reading = service.banks(command, created.id, 'FR');
  try {
    await entered.promise;
    // NOWAIT is deterministic: provider I/O must still own its shared row lock.
    await expect(
      withTenantContext(runtime.db, command, (trx) =>
        trx
          .selectFrom('bank_provider_credentials')
          .select('id')
          .where('id', '=', created.id)
          .forUpdate()
          .noWait()
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '55P03' });
  } finally {
    release.resolve();
    await reading;
  }
  await bank.revoke(command, created.id);
  await expect(service.banks(command, created.id, 'FR')).rejects.toThrow('not_found');
  expect(calls).toBe(1);
});

it.each(['local', 'federated'] as const)(
  'bank-sync-worker-tenant-isolation: %s leases only the due enabled source and waits for shutdown',
  async (identity) => {
    if (identity === 'federated')
      await withSuperuser(database.superuserUrl, (client) =>
        client.query(
          'UPDATE users SET is_owner=false, password_hash=NULL, identity_issuer=$2, identity_subject=$3 WHERE id=$1',
          [actorId, 'https://synthetic.invalid', 'synthetic-bank-worker'],
        ),
      );
    const credential = await bank.create(owner(), input);
    const assets = createAssetsService();
    const accounts = createAccountsService({
      db: runtime.db,
      assets,
      spaces,
      audit: createAuditWriter(),
      mutations: createMutationResults(),
      outbox: createOutboxWriter(),
    });
    const account = await accounts.create({
      actorId,
      financialSpaceId: spaceId,
      idempotencyKey: randomUUID(),
      name: 'Synthetic scheduled account',
      accountType: 'bank',
      accountingRole: 'asset',
      assetPolicy: {
        kind: 'single_asset',
        asset: {
          code: 'EUR',
          kind: 'fiat',
          decimalPlaces: 2,
          displayPrecision: 2,
          network: null,
          contractAddress: null,
        },
      },
    });
    if (!account.ok) throw new Error('synthetic account fixture failed');
    const connectionId = randomUUID();
    const linkId = randomUUID();
    const foreignActorId = randomUUID();
    const foreignCredentialId = randomUUID();
    const foreignConnectionId = randomUUID();
    const foreignLinkId = randomUUID();
    const foreignDueAt = new Date(Date.now() - 60_000);
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        'INSERT INTO users (id, username, password_hash, is_owner) VALUES ($1, $2, $3, false)',
        [foreignActorId, 'synthetic-foreign-worker', '$argon2id$synthetic-hash'],
      );
      await client.query(
        'INSERT INTO financial_space_members (financial_space_id, user_id) VALUES ($1, $2)',
        [spaceId, foreignActorId],
      );
      await client.query(
        `INSERT INTO public.bank_provider_credentials
        (id, financial_space_id, owner_user_id, provider, name, secret_envelope)
       SELECT $1, financial_space_id, $2, provider, 'Synthetic foreign source', secret_envelope
       FROM public.bank_provider_credentials WHERE id = $3`,
        [foreignCredentialId, foreignActorId, credential.id],
      );
      await client.query(
        `INSERT INTO public.bank_connections
        (id, financial_space_id, owner_user_id, credential_id, institution_name,
         institution_country, status, session_envelope, valid_until)
       VALUES ($1, $2, $3, $4, 'Synthetic Bank', 'FI', 'connected', 'synthetic-envelope', now() + interval '1 day')`,
        [connectionId, spaceId, actorId, credential.id],
      );
      await client.query(
        `INSERT INTO public.bank_account_links
        (id, financial_space_id, owner_user_id, connection_id, source_id,
         account_id, name, available, currency, identification_hash,
         sync_interval_hours, next_sync_at)
       VALUES ($1, $2, $3, $4, 'synthetic-source', $5, 'Synthetic source', true,
               'EUR', 'synthetic-identity', 24, now() - interval '1 minute')`,
        [linkId, spaceId, actorId, connectionId, account.result.accountId],
      );
      await client.query(
        `INSERT INTO public.bank_connections
        (id, financial_space_id, owner_user_id, credential_id, institution_name,
         institution_country, status, session_envelope, valid_until)
       VALUES ($1, $2, $3, $4, 'Synthetic foreign bank', 'FI', 'connected',
               'synthetic-envelope', now() + interval '1 day')`,
        [foreignConnectionId, spaceId, foreignActorId, foreignCredentialId],
      );
      await client.query(
        `INSERT INTO public.bank_account_links
        (id, financial_space_id, owner_user_id, connection_id, source_id,
         account_id, name, available, currency, identification_hash,
         sync_interval_hours, next_sync_at)
       VALUES ($1, $2, $3, $4, 'synthetic-foreign-source', $5,
               'Synthetic foreign source', true, 'EUR', 'synthetic-foreign-identity',
               24, $6)`,
        [
          foreignLinkId,
          spaceId,
          foreignActorId,
          foreignConnectionId,
          account.result.accountId,
          foreignDueAt,
        ],
      );
    });

    const { createPluginPreferencesService } =
      await import('../../src/access/plugin-preferences.js');
    await createPluginPreferencesService(runtime.db).write(
      foreignActorId,
      'enable-banking',
      false,
      0,
    );

    const release = Promise.withResolvers<void>();
    let refreshes = 0;
    let historyStarted = false;
    const context = { actorId, financialSpaceId: spaceId };
    const historyId = randomUUID();
    const stop = startBankSyncWorker(
      runtime.db,
      {
        spaces,
        bankHistory: {
          create: async (
            seen: typeof context,
            _key: string,
            link: string,
            _from: string | null,
            mechanism: string,
          ) => {
            expect(seen).toEqual(context);
            expect(link).toBe(linkId);
            expect(mechanism).toBe('scheduled');
            historyStarted = true;
            await release.promise;
            return { id: historyId };
          },
          read: (seen: typeof context) => {
            expect(seen).toEqual(context);
            return Promise.resolve({ state: 'ready', page: 0 });
          },
        } as unknown as BankHistoryService,
        bankConnections: {
          refresh: (
            seen: typeof context,
            connection: string,
            link: string,
            _key: string,
            mechanism: string,
          ) => {
            expect(seen).toEqual(context);
            expect([connection, link]).toEqual([connectionId, linkId]);
            expect(mechanism).toBe('scheduled');
            refreshes += 1;
            return Promise.resolve();
          },
        } as unknown as BankConnectionsService,
      },
      () => Promise.resolve(true),
    );
    let stopping: Promise<void> | undefined;
    let stopped = false;
    try {
      await vi.waitFor(
        () => {
          expect(refreshes).toBe(1);
          expect(historyStarted).toBe(true);
        },
        { timeout: 5000 },
      );
      const claimed = await withTenantContext(runtime.db, context, (trx) =>
        trx
          .selectFrom('bank_account_links')
          .select(['next_sync_at', 'sync_failed'])
          .where('id', '=', linkId)
          .executeTakeFirstOrThrow(),
      );
      expect(claimed.next_sync_at!.getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
      expect(claimed.sync_failed).toBe(false);
      const foreign = await withSuperuser(database.superuserUrl, (client) =>
        client.query(
          'SELECT next_sync_at, last_synced_at, sync_failed FROM public.bank_account_links WHERE id = $1',
          [foreignLinkId],
        ),
      );
      expect(foreign.rows[0]).toEqual({
        next_sync_at: foreignDueAt,
        last_synced_at: null,
        sync_failed: false,
      });
      expect(
        await withTenantContext(
          runtime.db,
          { actorId: randomUUID(), financialSpaceId: spaceId },
          (trx) =>
            trx.selectFrom('bank_account_links').select('id').where('id', '=', linkId).execute(),
        ),
      ).toEqual([]);
      stopping = stop().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      expect(stopped).toBe(false);
    } finally {
      release.resolve();
      await (stopping ?? stop());
    }
    const completed = await withTenantContext(runtime.db, context, (trx) =>
      trx
        .selectFrom('bank_account_links')
        .select(['last_synced_at', 'sync_failed'])
        .where('id', '=', linkId)
        .executeTakeFirstOrThrow(),
    );
    expect(completed.last_synced_at).toBeInstanceOf(Date);
    expect(completed.sync_failed).toBe(false);
    expect(refreshes).toBe(1);
    expect(stopped).toBe(true);
    const foreignAfter = await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        'SELECT next_sync_at, last_synced_at, sync_failed FROM public.bank_account_links WHERE id = $1',
        [foreignLinkId],
      ),
    );
    expect(foreignAfter.rows[0]).toEqual({
      next_sync_at: foreignDueAt,
      last_synced_at: null,
      sync_failed: false,
    });
  },
);
