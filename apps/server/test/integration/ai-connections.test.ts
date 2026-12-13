import { randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, afterEach, expect, it } from 'vitest';
import { createAccountsService } from '../../src/ledger/accounts.js';
import { createCategoriesService } from '../../src/ledger/categories.js';
import { createTransactionsService } from '../../src/ledger/transactions.js';
import { createMutationResults } from '../../src/commands/results.js';
import { createAuditWriter } from '../../src/audit/service.js';
import { createOutboxWriter } from '../../src/events/outbox.js';
import { createMcpTools } from '../../src/mcp/tools.js';
import { sql } from 'kysely';
import type { IdentityProvider, McpIdentity } from '../../identity-provider.js';
import { createAiConnections, type AiConnections } from '../../src/access/ai-connections.js';
import { createFederatedAccess } from '../../src/access/federation.js';
import { authenticateSession } from '../../src/access/sessions.js';
import { createSpacesService } from '../../src/access/spaces.js';
import { createAssetsService } from '../../src/assets/service.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { withTenantContext } from '../../src/tenancy.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

const issuer = 'https://identity.synthetic.invalid/realms/valtally';
const silent = { error() {} };
let database: TestDatabase;
let runtime: Database;
let grants: AiConnections;
let a: Awaited<ReturnType<typeof actor>>;
let b: Awaited<ReturnType<typeof actor>>;
async function actor() {
  const verified = {
    issuer,
    subject: randomUUID(),
    providerSessionId: randomUUID(),
    authenticatedAt: Math.floor(Date.now() / 1000),
  };
  const federation = createFederatedAccess(runtime.db, issuer);
  const login = await federation.signIn(verified);
  const session = await authenticateSession(runtime.db, login.credentials.sessionToken);
  const credentials = await federation.reauthenticate(
    { ...verified, confirmedAt: verified.authenticatedAt },
    session!.sessionId,
    login.user.id,
  );
  const fresh = await authenticateSession(runtime.db, credentials.sessionToken);
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const space = await spaces.create({
    userId: login.user.id,
    name: 'Synthetic MCP space',
    timezone: 'UTC',
    defaultLocale: 'en',
    baseAssetCode: 'EUR',
  });
  if (!space.ok || !fresh) throw new Error('synthetic fixture failed');
  const owner = {
    actorId: login.user.id,
    sessionId: fresh.sessionId,
    financialSpaceId: space.space.id,
    clientId: 'valtally-chatgpt',
    correlationId: randomUUID(),
  };
  const identity: McpIdentity = {
    issuer,
    subject: verified.subject,
    sessionId: verified.providerSessionId,
    clientId: owner.clientId,
    issuedAt: Math.ceil(Date.now() / 1000),
    expiresAt: Math.floor(Date.now() / 1000) + 300,
    scopes: ['valtally.read', 'valtally.write'],
  };
  return { owner, identity, assetId: space.space.baseAsset.id };
}
beforeEach(async () => {
  database = await createTestDatabase();
  const migration = createMigrationDatabase(database.migrationUrl, silent);
  try {
    await migrateToLatest(
      migration.db,
      await loadMigrationCatalog(productionMigrationsDirectory()),
    );
  } finally {
    await migration.close();
  }
  runtime = createRuntimeDatabase(database.runtimeUrl, silent);
  const provider = {
    issuer,
    mcp: { toolProfile: 'financial', clients: [{ id: 'valtally-chatgpt', name: 'ChatGPT' }] },
  } as unknown as IdentityProvider;
  grants = createAiConnections(
    runtime.db,
    createSpacesService({ db: runtime.db, assets: createAssetsService() }),
    provider,
  );
  a = await actor();
  b = await actor();
});
afterEach(async () => {
  await runtime.close();
  await database.drop();
});
async function connect(who = a, canWrite = false) {
  await grants.connect({ ...who.owner, canWrite, untilRevoked: true });
  // Synthetic verified principal must be issued in the first whole second AFTER the grant.
  who.identity = { ...who.identity, issuedAt: Math.ceil(Date.now() / 1000) };
}
it('keeps existing financial writes when account settings require fresh browser consent', async () => {
  await connect(a, true);
  const general = createAiConnections(
    runtime.db,
    createSpacesService({ db: runtime.db, assets: createAssetsService() }),
    {
      issuer,
      mcp: { clients: [{ id: 'valtally-chatgpt', name: 'ChatGPT' }] },
    } as unknown as IdentityProvider,
  );
  const rights = (connections = grants) =>
    connections.authorize(a.identity, true, (_trx, grant) => Promise.resolve(grant));
  expect((await rights(general)).accountSettingsWrite).toBe(false);
  const existing = await rights();
  expect(existing.canWrite).toBe(true);
  expect(existing.accountSettingsWrite).toBe(false);
  const upgraded = await grants.connect({
    ...a.owner,
    canWrite: true,
    accountSettingsWrite: true,
    untilRevoked: true,
  });
  expect(upgraded).not.toBe(existing.connectionId);
  a.identity = { ...a.identity, issuedAt: Math.ceil(Date.now() / 1000) };
  expect((await rights()).accountSettingsWrite).toBe(true);
  expect((await rights(general)).accountSettingsWrite).toBe(true);
  expect(
    (await grants.list(a.owner.actorId, a.owner.financialSpaceId))[0]?.account_settings_write,
  ).toBe(true);
});

it('isolates actor discovery, checks both scopes and grant rights, and denies foreign delegation', async () => {
  await connect();
  await connect(b, true);
  await expect(
    grants.connect({ ...a.owner, financialSpaceId: b.owner.financialSpaceId, canWrite: true }),
  ).rejects.toMatchObject({ code: 'not_found' });
  const own = await grants.authorize(a.identity, false, async (trx, principal) => ({
    principal,
    grants: await trx.selectFrom('ai_connections').select('actor_id').execute(),
  }));
  expect(own.principal.financialSpaceId).toBe(a.owner.financialSpaceId);
  expect(own.grants).toEqual([{ actor_id: a.owner.actorId }]);
  await expect(
    grants.authorize(a.identity, true, async () => Promise.resolve(true)),
  ).rejects.toMatchObject({
    code: 'insufficient_scope',
  });
  await expect(
    grants.authorize({ ...b.identity, scopes: ['valtally.read'] }, true, async () =>
      Promise.resolve(true),
    ),
  ).rejects.toMatchObject({ code: 'insufficient_scope' });
  await expect(
    grants.authorize({ ...b.identity, clientId: 'valtally' }, false, async () =>
      Promise.resolve(true),
    ),
  ).rejects.toMatchObject({ code: 'authentication_required' });
});
it('keeps finite consent idempotent until an explicit duration change and enforces token expiry independently', async () => {
  const list = () => grants.list(a.owner.actorId, a.owner.financialSpaceId);
  const command = { ...a.owner, canWrite: false };
  const finite = await grants.connect(command);
  const [original] = await list();
  expect(original?.expires_at).toBeInstanceOf(Date);
  expect(await grants.connect(command)).toBe(finite);
  expect(await list()).toEqual([original]);

  const ongoing = await grants.connect({ ...command, untilRevoked: true });
  expect(ongoing).not.toBe(finite);
  expect(await grants.connect({ ...command, untilRevoked: true })).toBe(ongoing);
  expect(await list()).toMatchObject([{ id: ongoing, expires_at: null }]);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE ai_connections SET created_at = now() - interval '60 days' WHERE id = $1",
      [ongoing],
    ),
  );
  await expect(
    grants.authorize(a.identity, false, (_trx, grant) => Promise.resolve(grant.connectionId)),
  ).resolves.toBe(ongoing);
  await expect(
    grants.authorize({ ...a.identity, expiresAt: Date.now() / 1000 - 1 }, false, () =>
      Promise.resolve(true),
    ),
  ).rejects.toMatchObject({ code: 'authentication_required' });

  const limited = await grants.connect(command);
  expect(limited).not.toBe(ongoing);
  expect((await list())[0]?.expires_at).toBeInstanceOf(Date);
});
it('denies old tokens after grant replacement and checks expiry and recent authentication', async () => {
  await connect();
  const old = { ...a.identity, issuedAt: Math.floor(Date.now() / 1000) - 1 };
  await expect(
    grants.authorize(old, false, async () => Promise.resolve(true)),
  ).rejects.toMatchObject({
    code: 'authentication_required',
  });
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE ai_connections SET expires_at = created_at + interval '1 millisecond', created_at = created_at - interval '1 day' WHERE actor_id = $1",
      [a.owner.actorId],
    ),
  );
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE ai_connections SET expires_at = now() - interval '1 second' WHERE actor_id = $1",
      [a.owner.actorId],
    ),
  );
  await expect(
    grants.authorize(a.identity, false, async () => Promise.resolve(true)),
  ).rejects.toMatchObject({
    code: 'authentication_required',
  });
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE sessions SET recent_identity_authenticated_at = now() - interval '1 hour' WHERE id = $1",
      [a.owner.sessionId],
    ),
  );
  const renewed = await grants.connect({ ...a.owner, canWrite: false, untilRevoked: true });
  expect(await grants.list(a.owner.actorId, a.owner.financialSpaceId)).toMatchObject([
    { id: renewed, expires_at: null },
  ]);
});
it('serializes revoke with actions and rejects later requests even with a live JWT', async () => {
  await connect(a, true);
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const action = grants.authorize(a.identity, true, async () => {
    entered();
    await hold;
    return 'committed';
  });
  await started;
  const revoke = grants.revoke(a.owner);
  release();
  expect(await action).toBe('committed');
  await revoke;
  await expect(
    grants.authorize(a.identity, false, async () => Promise.resolve(true)),
  ).rejects.toMatchObject({
    code: 'authentication_required',
  });
  expect(await grants.list(a.owner.actorId, a.owner.financialSpaceId)).toEqual([]);
});
it('keeps raw preview receipts private across actors and forbids changing a persisted command', async () => {
  await connect(a, true);
  await connect(b, true);
  const [grant] = await grants.list(a.owner.actorId, a.owner.financialSpaceId);
  const handle = randomUUID();
  await withTenantContext(runtime.db, a.owner, (trx) =>
    trx
      .insertInto('mcp_transaction_previews')
      .values({
        id: handle,
        financial_space_id: a.owner.financialSpaceId,
        connection_id: grant!.id,
        command_id: randomUUID(),
        command: '{}',
        receipt: 'synthetic-private-receipt',
        expires_at: new Date(Date.now() + 60000),
      })
      .execute(),
  );
  expect(
    await withTenantContext(runtime.db, b.owner, (trx) =>
      trx.selectFrom('mcp_transaction_previews').selectAll().execute(),
    ),
  ).toEqual([]);
  await expect(
    withTenantContext(runtime.db, a.owner, (trx) =>
      sql`UPDATE mcp_transaction_previews SET command = '{}'::jsonb WHERE id = ${handle}`.execute(
        trx,
      ),
    ),
  ).rejects.toMatchObject({ code: '42501' });
});

it('previews privately and replays a lost MCP commit result without duplicate Ledger effects', async () => {
  await connect(a, true);
  await connect(b, true);
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const common = {
    db: runtime.db,
    assets,
    spaces,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
  };
  const accounts = createAccountsService(common);
  const categories = createCategoriesService(common);
  const transactions = createTransactionsService({
    ...common,
    categories,
    masterKey: randomBytes(32),
  });
  const account = await accounts.create({
    ...a.owner,
    idempotencyKey: randomUUID(),
    name: 'Synthetic MCP account',
    accountType: 'generic',
    accountingRole: 'asset',
    assetPolicy: { kind: 'single_asset', asset: { id: a.assetId } },
  });
  const category = await categories.create({
    ...a.owner,
    idempotencyKey: randomUUID(),
    name: 'Synthetic MCP category',
    direction: 'expense',
  });
  if (!account.ok || !category.ok) throw new Error('synthetic ledger fixture failed');
  const call = createMcpTools({ connections: grants, spaces, accounts, categories, transactions });
  const preview = await call(a.identity, 'valtally_preview_transaction', {
    direction: 'expense',
    account_id: account.result.accountId,
    category_id: category.result.id,
    asset_id: a.assetId,
    quantity: '12.34',
    effective_date: '2020-01-01',
  });
  expect(preview.isError).not.toBe(true);
  const content = preview.content[0];
  if (content?.type !== 'text') throw new Error('synthetic preview result missing');
  const safe = JSON.parse(content.text) as { preview_handle: string };
  expect(safe).not.toHaveProperty('receipt');
  const privateRow = await withTenantContext(runtime.db, a.owner, (trx) =>
    trx
      .selectFrom('mcp_transaction_previews')
      .selectAll()
      .where('id', '=', safe.preview_handle)
      .executeTakeFirstOrThrow(),
  );
  expect(content.text).not.toContain(privateRow.receipt);
  const args = { preview_handle: safe.preview_handle, confirmed: true };
  expect((await call(b.identity, 'valtally_commit_transaction', args)).isError).toBe(true);
  expect(
    (await call(a.identity, 'valtally_commit_transaction', { ...args, confirmed: false })).isError,
  ).toBe(true);
  const committed = await call(a.identity, 'valtally_commit_transaction', args);
  expect(committed.isError).not.toBe(true);
  expect(await call(a.identity, 'valtally_commit_transaction', args)).toEqual(committed);
  const counts = await withSuperuser(database.superuserUrl, (client) =>
    client.query<{ entries: number; revisions: number; audits: number; events: number }>(
      `SELECT (SELECT count(*)::int FROM journal_entries WHERE financial_space_id = $1) entries,
     (SELECT count(*)::int FROM journal_entry_revisions WHERE financial_space_id = $1) revisions,
     (SELECT count(*)::int FROM audit_events WHERE financial_space_id = $1 AND authentication_mechanism = 'oauth_connection') audits,
     (SELECT count(*)::int FROM outbox_events WHERE financial_space_id = $1 AND event_type = 'journal_entry.created') events`,
      [a.owner.financialSpaceId],
    ),
  );
  expect(counts.rows).toEqual([{ entries: 1, revisions: 1, audits: 1, events: 1 }]);
  const balance = await call(a.identity, 'valtally_balances', {
    account_ids: [account.result.accountId],
  });
  expect(JSON.stringify(balance)).toContain('-12.34');
  // Completed handles remain replayable alongside any number of pending previews.
  await withSuperuser(database.superuserUrl, async (client) => {
    const seeded = await client.query(
      `INSERT INTO mcp_transaction_previews
      (id, financial_space_id, connection_id, command_id, command, receipt, expires_at, completed_at)
      SELECT gen_random_uuid(), financial_space_id, connection_id, gen_random_uuid(), command, receipt, expires_at, completed_at
      FROM mcp_transaction_previews, generate_series(1, 100) WHERE id=$1 AND completed_at IS NOT NULL`,
      [safe.preview_handle],
    );
    expect(seeded.rowCount).toBe(100);
  });
  const next = await call(a.identity, 'valtally_preview_transaction', {
    direction: 'expense',
    account_id: account.result.accountId,
    category_id: category.result.id,
    asset_id: a.assetId,
    quantity: '0.01',
    effective_date: '2020-01-02',
  });
  expect(next.isError).not.toBe(true);
  expect(await call(a.identity, 'valtally_commit_transaction', args)).toEqual(committed);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      `INSERT INTO mcp_transaction_previews
    (id, financial_space_id, connection_id, command_id, command, receipt, expires_at)
    SELECT gen_random_uuid(), financial_space_id, connection_id, gen_random_uuid(), command, receipt, expires_at
    FROM mcp_transaction_previews, generate_series(1, 99) WHERE completed_at IS NULL AND financial_space_id=$1`,
      [a.owner.financialSpaceId],
    ),
  );
  const overHundred = await call(a.identity, 'valtally_preview_transaction', {
    direction: 'expense',
    account_id: account.result.accountId,
    category_id: category.result.id,
    asset_id: a.assetId,
    quantity: '0.01',
    effective_date: '2020-01-02',
  });
  expect(overHundred.isError).not.toBe(true);
  expect(JSON.stringify(overHundred)).toContain('preview_handle');
});

it('bridges real API writes with immutable previews, OAuth audit, replay and complete rollback', async () => {
  const { buildServer } = await import('../../src/http/server.js');
  const { createMcpApiTools } = await import('../../src/mcp/api-tools.js');
  const { createLogger } = await import('../../src/logging.js');
  await connect(a, true);
  await connect(b, true);
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const common = {
    db: runtime.db,
    assets: createAssetsService(),
    spaces,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
  };
  const accounts = createAccountsService(common);
  const categories = createCategoriesService(common);
  const transactions = createTransactionsService({
    ...common,
    categories,
    masterKey: randomBytes(32),
  });
  const account = await accounts.create({
    ...a.owner,
    idempotencyKey: randomUUID(),
    name: 'Synthetic API account',
    accountType: 'generic',
    accountingRole: 'asset',
    assetPolicy: { kind: 'single_asset', asset: { id: a.assetId } },
  });
  const category = await categories.create({
    ...a.owner,
    idempotencyKey: randomUUID(),
    name: 'Synthetic API category',
    direction: 'expense',
  });
  if (!account.ok || !category.ok) throw new Error('synthetic fixture failed');
  const unavailable = <T extends object>(): T =>
    new Proxy({} as T, {
      get() {
        throw new Error('unexpected service');
      },
    });
  let importPage = 0;
  let changedImport = false;
  let committedReceipt = '';
  const importKey = randomUUID();
  const staged = {
    runInContext: async () => Promise.resolve({ ok: true }),
    promoteInContext: async (
      _trx: unknown,
      _actor: string,
      _space: string,
      operation: { kind: string; offset?: number; receipt?: string; key: string },
    ) => {
      expect(operation.key).toBe(importKey);
      if (operation.kind === 'commit') {
        committedReceipt = operation.receipt!;
        return Promise.resolve({ result_id: randomUUID(), entry_count: 101, replayed: false });
      }
      importPage++;
      return Promise.resolve({
        plan_version: '"v1"',
        plan_digest: changedImport ? 'changed' : 'same',
        resource_digest: 'same',
        candidate_count: 101,
        entry_count: 101,
        warning_count: 0,
        replay: false,
        offset: operation.offset!,
        next_offset: operation.offset === 0 ? 100 : null,
        consequences: [],
        receipt: `vlt_import_preview_1.page${importPage}.${'a'.repeat(43)}`,
        receipt_expires_at: new Date(Date.now() + importPage * 60000).toISOString(),
      });
    },
  } as unknown as import('../../src/ingestion/staging.js').ImportStagingService;
  const app = buildServer({
    db: runtime.db,
    spaces,
    accounts,
    categories,
    transactions,
    access: unavailable(),
    personalAccessTokens: unavailable(),
    imports: staged,
    openings: unavailable(),
    transfers: unavailable(),
    overview: unavailable(),
    preferences: unavailable(),
    knownMigrations: [],
    trustedProxies: [],
    logger: createLogger('fatal', { write() {} }),
    shell: {
      index: { body: Buffer.from('synthetic'), contentType: 'text/html', cacheControl: 'no-store' },
      asset: () => undefined,
    },
  });
  const api = createMcpApiTools(app, grants, transactions, 'https://synthetic.invalid');
  let failResponse = false;
  app.addHook('onSend', async (request, _reply, payload) => {
    if (failResponse && request.method === 'POST' && request.url.endsWith('/categories')) {
      failResponse = false;
      throw new Error('synthetic serialization failure after a domain write');
    }
    return payload;
  });
  const data = (result: import('@modelcontextprotocol/sdk/types.js').CallToolResult) => {
    expect(result.isError).not.toBe(true);
    const item = result.content[0];
    if (item?.type !== 'text') throw new Error('result missing');
    const envelope = JSON.parse(item.text) as { data: Record<string, string> };
    return envelope.data;
  };
  try {
    await app.ready();
    const catalog = api.tools();
    const description = catalog.find(
      (tool) => tool.name === 'valtally_getReportAnalysis',
    )!.description!;
    expect(description).toContain('today’s cached reference rates');
    expect(description).toContain('transfer');
    const invalid = await api.call(a.identity, 'valtally_createImportDraft', { body: {} });
    expect(invalid.isError).toBe(true);
    expect(JSON.stringify(invalid)).toContain('correct_input');
    expect(JSON.stringify(invalid)).toContain('required');
    expect(
      (
        await api.call(a.identity, 'valtally_listJournal', {
          query: { cursor: `2020-01-01:${randomUUID()}` },
        })
      ).isError,
    ).toBe(true);
    const preview = data(
      await api.call(a.identity, 'valtally_previewTransaction', {
        body: {
          direction: 'expense',
          account_id: account.result.accountId,
          category_id: category.result.id,
          amount: { asset_id: a.assetId, quantity: '12.34' },
          effective_date: '2020-01-01',
        },
      }),
    );
    expect(preview).not.toHaveProperty('receipt');
    const commit = { preview_handle: preview['preview_handle'], confirmed: true };
    expect((await api.call(b.identity, 'valtally_commitTransaction', commit)).isError).toBe(true);
    expect((await api.call(a.identity, 'valtally_commitTransfer', commit)).isError).toBe(true);
    expect(
      (await api.call(a.identity, 'valtally_commitTransaction', { ...commit, body: {} })).isError,
    ).toBe(true);
    const posted = data(await api.call(a.identity, 'valtally_commitTransaction', commit));
    expect(data(await api.call(a.identity, 'valtally_commitTransaction', commit))).toEqual(posted);
    const seeded = await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        `INSERT INTO mcp_api_previews
      (id, financial_space_id, connection_id, operation_id, request, receipt, next_offset, completed_at)
      SELECT gen_random_uuid(), financial_space_id, connection_id, operation_id, request, receipt, next_offset, NULL
      FROM mcp_api_previews, generate_series(1, 100) WHERE id=$1 AND completed_at IS NOT NULL`,
        [preview['preview_handle']],
      ),
    );
    expect(seeded.rowCount).toBe(100);

    const edit = {
      confirmed: true,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        entry_id: posted['journal_entry_id'],
        expected_revision_id: posted['journal_entry_revision_id'],
        transaction: {
          direction: 'expense',
          account_id: account.result.accountId,
          category_id: category.result.id,
          amount: { asset_id: a.assetId, quantity: '8' },
          effective_date: '2020-01-01',
        },
      },
    };
    const applyEdit = (args: unknown) =>
      api.call(a.identity, 'valtally_applyJournalTransactionEdit', args);
    expect((await api.call(b.identity, 'valtally_applyJournalTransactionEdit', edit)).isError).toBe(
      true,
    );
    const edited = data(await applyEdit(edit));
    expect(edited['journal_entry_id']).toBe(posted['journal_entry_id']);
    expect(edited['journal_entry_revision_id']).not.toBe(posted['journal_entry_revision_id']);
    expect(data(await applyEdit(edit))).toEqual(edited);
    expect(
      JSON.stringify(
        await applyEdit({
          ...edit,
          body: { ...edit.body, transaction: { ...edit.body.transaction, comment: 'Changed' } },
        }),
      ),
    ).toContain('idempotency_conflict');
    expect(
      JSON.stringify(await applyEdit({ ...edit, headers: { 'idempotency-key': randomUUID() } })),
    ).toContain('journal_revision_conflict');

    const correction = data(
      await api.call(a.identity, 'valtally_previewJournalCorrection', {
        body: {
          action: 'delete',
          entry_id: posted['journal_entry_id'],
          expected_revision_id: edited['journal_entry_revision_id'],
        },
      }),
    );
    data(
      await api.call(a.identity, 'valtally_commitJournalCorrection', {
        preview_handle: correction['preview_handle'],
        confirmed: true,
      }),
    );
    const importPreview = data(
      await api.call(a.identity, 'valtally_previewImportPromotion', {
        params: { draft_id: randomUUID() },
        body: {},
        headers: { 'if-match': '"v1"', 'idempotency-key': importKey },
      }),
    );
    const importHandle = importPreview['preview_handle'];
    expect(
      (
        await api.call(a.identity, 'valtally_commitImportPromotion', {
          preview_handle: importHandle,
          confirmed: true,
        })
      ).isError,
    ).toBe(true);
    changedImport = true;
    expect(
      (
        await api.call(a.identity, 'valtally_previewImportPromotion', {
          preview_handle: importHandle,
          offset: 100,
        })
      ).isError,
    ).toBe(true);
    changedImport = false;
    const last = data(
      await api.call(a.identity, 'valtally_previewImportPromotion', {
        preview_handle: importHandle,
        offset: 100,
      }),
    );
    expect(last).not.toHaveProperty('receipt');
    expect(last['receipt_expires_at']).not.toBe(importPreview['receipt_expires_at']);
    data(
      await api.call(a.identity, 'valtally_previewImportPromotion', {
        preview_handle: importHandle,
        offset: 100,
      }),
    );
    data(
      await api.call(a.identity, 'valtally_commitImportPromotion', {
        preview_handle: importHandle,
        confirmed: true,
      }),
    );
    expect(committedReceipt).toBe(`vlt_import_preview_1.page${importPage}.${'a'.repeat(43)}`);
    const counts = () =>
      withSuperuser(
        database.superuserUrl,
        async (client) =>
          (
            await client.query<{ categories: string; audits: string; events: string }>(
              'SELECT (SELECT count(*) FROM categories) categories, (SELECT count(*) FROM audit_events) audits, (SELECT count(*) FROM outbox_events) events',
            )
          ).rows[0],
      );
    const before = await counts();
    failResponse = true;
    expect(
      (
        await api.call(a.identity, 'valtally_createCategory', {
          confirmed: true,
          headers: { 'idempotency-key': randomUUID() },
          body: { name: 'Synthetic rollback', direction: 'expense' },
        })
      ).isError,
    ).toBe(true);
    expect(await counts()).toEqual(before);
    const audit = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ action: string }>(
        "SELECT action FROM audit_events WHERE financial_space_id=$1 AND authentication_mechanism='oauth_connection' ORDER BY action",
        [a.owner.financialSpaceId],
      ),
    );
    expect(audit.rows.map((row) => row['action'])).toEqual([
      'journal_entry.created',
      'journal_entry.deleted',
      'journal_entry.edited',
    ]);
    await expect(
      withTenantContext(runtime.db, b.owner, (trx) =>
        trx.selectFrom('mcp_api_previews').selectAll().execute(),
      ),
    ).resolves.toHaveLength(0);
  } finally {
    await app.close();
  }
});
