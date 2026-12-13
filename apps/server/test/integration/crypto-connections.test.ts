import {
  createCryptoReviewService,
  type CryptoReviewApproval,
} from '../../src/ingestion/crypto/review.js';
import { bindDelegation, withDelegation } from '../../src/access/delegation.js';
import type { FastifyRequest } from 'fastify';
import { createCryptoSenderCache } from '../../src/ingestion/crypto/sender-cache.js';
import { createCryptoImportService } from '../../src/ingestion/crypto/import.js';
import { createAccountsService } from '../../src/ledger/accounts.js';
import { createCategoriesService } from '../../src/ledger/categories.js';
import { createMutationResults } from '../../src/commands/results.js';
import { createAuditWriter } from '../../src/audit/service.js';
import { createOutboxWriter } from '../../src/events/outbox.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  createCryptoConnectionsService,
  type CryptoConnectionsService,
} from '../../src/ingestion/crypto/connections.js';
import type {
  CryptoAsset,
  CryptoHistoryPage,
  CryptoTransaction,
} from '../../src/ingestion/crypto/model.js';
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
let crypto: CryptoConnectionsService;
const masterKey = randomBytes(32);
let spaces: SpacesService;
let workspace: string;
let actorId: string;
let sessionId: string;
let spaceId: string;
const provider = {
  id: 'debank',
  capabilities: {
    balances: true,
    history: true,
    positions: true,
    rewards: true,
    historical_balances: false,
  },
  snapshot: vi.fn(() =>
    Promise.resolve({
      observed_at: new Date().toISOString(),
      assets: [],
      balances: [],
      positions: [],
      prices: [],
      total_usd: '1.000000000000000001',
      warnings: [],
    }),
  ),
  history: vi.fn<(wallet?: unknown, request?: unknown) => Promise<CryptoHistoryPage>>(() =>
    Promise.resolve({
      transactions: [],
      assets: [],
      next_cursor: null,
      complete: true,
      warnings: [],
    }),
  ),
};
beforeEach(async () => {
  provider.history.mockReset();
  provider.history.mockResolvedValue({
    transactions: [],
    assets: [],
    next_cursor: null,
    complete: true,
    warnings: [],
  });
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
  crypto = createCryptoConnectionsService(runtime.db, masterKey, () => provider);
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
  provider: 'debank' as const,
  name: 'Synthetic wallet',
  address: '0x' + 'a'.repeat(40),
  kind: 'blockchain' as const,
  chain: 'eip155:1',
  exchange: null,
  credentials: { access_key: 'synthetic-debank-key' },
};
const owner = () => ({
  actorId,
  financialSpaceId: spaceId,
  sessionId,
  idempotencyKey: randomUUID(),
});
it('atomically saves, replays, isolates and revokes encrypted crypto connections', async () => {
  const context = owner();
  const created = await crypto.create(context, input);
  expect(created).not.toHaveProperty('secret_envelope');
  expect(await crypto.create(context, input)).toEqual(created);
  await expect(
    crypto.create(context, { ...input, address: '0x' + 'b'.repeat(40) }),
  ).rejects.toMatchObject({ code: 'idempotency_conflict' });
  const rows = await withTenantContext(runtime.db, context, (trx) =>
    trx.selectFrom('crypto_connections').selectAll().execute(),
  );
  expect(rows).toHaveLength(1);
  const envelope = rows[0]!.secret_envelope!;
  expect(envelope).not.toContain(input.credentials.access_key);
  const vault = createBankSecretVault(masterKey, 'crypto');
  expect(
    JSON.parse(vault.open({ ...context, id: created.id, provider: 'debank' }, envelope)),
  ).toEqual(input.credentials);
  expect(() =>
    vault.open({ ...context, id: randomUUID(), provider: 'debank' }, envelope),
  ).toThrow();
  expect(
    await withTenantContext(runtime.db, { ...context, actorId: randomUUID() }, (trx) =>
      trx.selectFrom('crypto_connections').selectAll().execute(),
    ),
  ).toEqual([]);
  expect(
    await withTenantContext(runtime.db, { ...context, financialSpaceId: randomUUID() }, (trx) =>
      trx.selectFrom('crypto_connections').selectAll().execute(),
    ),
  ).toEqual([]);
  await expect(crypto.portfolio({ ...context, actorId: randomUUID() })).rejects.toMatchObject({
    code: 'not_found',
  });
  await crypto.sync(context, created.id, { mode: 'initial' });
  const result = await crypto.portfolio(context);
  expect(result.connections[0]!.snapshot!.total_usd).toBe('1.000000000000000001');
  await expect(
    crypto.revoke({ ...context, actorId: randomUUID() }, created.id),
  ).rejects.toMatchObject({ code: 'not_found' });
  await withTenantContext(runtime.db, context, async (trx) => {
    const ownership = {
      financial_space_id: spaceId,
      owner_user_id: actorId,
      connection_id: created.id,
    };
    await trx
      .insertInto('crypto_assets')
      .values({ ...ownership, asset_id: 'synthetic', observation: '{}' })
      .execute();
    await trx
      .insertInto('crypto_prices')
      .values({
        ...ownership,
        asset_id: 'synthetic',
        observed_at: new Date(),
        provider: 'synthetic',
        observation: '{}',
      })
      .execute();
    await trx
      .insertInto('crypto_history')
      .values({
        ...ownership,
        transaction_id: 'synthetic',
        revision: 1,
        changed: false,
        observation: '{}',
      })
      .execute();
  });
  await crypto.revoke(context, created.id);
  await crypto.revoke(context, created.id);
  expect((await crypto.portfolio(context)).connections).toEqual([]);
  expect((await crypto.list(context)).items).toEqual([]);
  await expect(crypto.create(context, input)).rejects.toMatchObject({ code: 'not_found' });
  const replacement = await crypto.create(owner(), input);
  expect(replacement.id).not.toBe(created.id);
  await crypto.revoke(context, replacement.id);
  await expect(crypto.sync(context, created.id, { mode: 'incremental' })).rejects.toMatchObject({
    code: 'not_found',
  });
  const evidence = await withTenantContext(runtime.db, context, async (trx) => ({
    row: await trx
      .selectFrom('crypto_connections')
      .selectAll()
      .where('id', '=', created.id)
      .executeTakeFirstOrThrow(),
    audit: await withSuperuser(
      database.superuserUrl,
      async (client) =>
        (
          await client.query<{ action: string }>(
            'SELECT action FROM audit_events WHERE financial_space_id=$1 AND target_id=$2',
            [spaceId, created.id],
          )
        ).rows,
    ),
    outbox: await withSuperuser(
      database.superuserUrl,
      async (client) =>
        (
          await client.query<{ event_type: string }>(
            'SELECT event_type FROM outbox_events WHERE financial_space_id=$1 AND resource_id=$2',
            [spaceId, created.id],
          )
        ).rows,
    ),
    results: await trx
      .selectFrom('mutation_results')
      .select('operation_id')
      .where('result_resource_id', '=', created.id)
      .execute(),
  }));
  expect(evidence.row).toMatchObject({
    secret_envelope: null,
    snapshot: null,
    synced_at: null,
    next_sync_at: null,
    sync_state: {},
    lease_id: null,
    lease_until: null,
    last_error: null,
    name: 'Deleted connection',
    address: null,
    exchange: null,
    chain: '',
    account_identity: '',
  });
  for (const table of ['crypto_prices', 'crypto_history', 'crypto_assets'] as const) {
    expect(
      await withTenantContext(runtime.db, context, (trx) =>
        trx.selectFrom(table).selectAll().where('connection_id', '=', created.id).execute(),
      ),
    ).toEqual([]);
  }
  expect(evidence.row.revoked_at).toBeInstanceOf(Date);
  expect(evidence.audit).toHaveLength(2);
  expect(evidence.outbox).toHaveLength(2);
  expect(evidence.results).toHaveLength(2);
});
it('rolls back domain, idempotency result and audit if the outbox insert fails', async () => {
  const context = owner();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "CREATE FUNCTION public.reject_crypto_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='crypto_connection.created' THEN RAISE EXCEPTION 'synthetic refusal'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_crypto_event BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION public.reject_crypto_event()",
    ),
  );
  await expect(crypto.create(context, input)).rejects.toThrow();
  expect((await crypto.list(context)).items).toEqual([]);
  const counts = await withTenantContext(runtime.db, context, async (trx) => ({
    audit: await withSuperuser(
      database.superuserUrl,
      async (client) =>
        (
          await client.query<{ id: string }>(
            "SELECT id FROM audit_events WHERE financial_space_id=$1 AND action='crypto_connection.created'",
            [spaceId],
          )
        ).rows,
    ),
    results: await trx
      .selectFrom('mutation_results')
      .select('id')
      .where('operation_id', '=', 'createCryptoConnection')
      .execute(),
  }));
  expect(counts).toEqual({ audit: [], results: [] });
});
it('saves and erases keys without recent authentication', async () => {
  const context = owner();
  const created = await crypto.create(context, input);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE sessions SET recent_password_authenticated_at = now() - interval '1 day' WHERE id = $1",
      [sessionId],
    ),
  );
  await expect(
    crypto.create(
      { ...context, idempotencyKey: randomUUID() },
      { ...input, address: '0x' + 'b'.repeat(40) },
    ),
  ).resolves.toMatchObject({ name: input.name });
  await expect(crypto.revoke(context, created.id)).resolves.toBeUndefined();
});

const event = (status: CryptoTransaction['status'] = 'confirmed'): CryptoTransaction => ({
  id: 'eip155:1:synthetic:0',
  source_id: 'synthetic',
  chain: 'eip155:1',
  hash: 'synthetic',
  block_number: '1',
  block_hash: status === 'reversed' ? 'changed' : 'original',
  occurred_at: '2026-10-01T00:00:00.000Z',
  status,
  kind: 'unknown',
  transfers: [],
  trades: [],
  rewards: [],
  fees: [],
});
it('replays history idempotently and records changed or reversed observations as immutable revisions', async () => {
  const context = owner();
  const connection = await crypto.create(context, input);
  provider.history.mockResolvedValue({
    transactions: [event()],
    assets: [],
    next_cursor: null,
    complete: true,
    warnings: [],
  });
  expect(await crypto.sync(context, connection.id, { mode: 'initial' })).toMatchObject({
    status: 'complete',
    inserted: 1,
    revised: 0,
  });
  expect(await crypto.sync(context, connection.id, { mode: 'incremental' })).toMatchObject({
    inserted: 0,
    revised: 0,
  });
  provider.history.mockResolvedValue({
    transactions: [event('reversed')],
    assets: [],
    next_cursor: null,
    complete: true,
    warnings: [],
  });
  expect(await crypto.sync(context, connection.id, { mode: 'incremental' })).toMatchObject({
    inserted: 0,
    revised: 1,
  });
  expect((await crypto.transactions(context, connection.id)).items).toMatchObject([
    { revision: 2, changed: true, transaction: { status: 'reversed' } },
  ]);
  const revisions = await withTenantContext(runtime.db, context, (trx) =>
    trx.selectFrom('crypto_history').select('revision').execute(),
  );
  expect(revisions).toHaveLength(2);
  expect(
    await withTenantContext(runtime.db, { ...context, actorId: randomUUID() }, (trx) =>
      trx.selectFrom('crypto_history').selectAll().execute(),
    ),
  ).toEqual([]);
});
it('keeps successful page cursor after provider failure and resumes without losing prior history', async () => {
  const context = owner();
  const connection = await crypto.create(context, input);
  provider.history
    .mockResolvedValueOnce({
      transactions: [event()],
      assets: [],
      next_cursor: 'page2',
      complete: false,
      warnings: [],
    })
    .mockRejectedValueOnce(new Error('synthetic outage'));
  const failed = await crypto.sync(context, connection.id, { mode: 'initial' });
  expect(failed).toMatchObject({
    status: 'failed',
    pages: 1,
    inserted: 1,
    checkpoint: { cursor: 'page2', pending: true, watermark: null, initial_full_complete: false },
  });
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE crypto_connections SET sync_state = sync_state - 'retry_after' WHERE id=$1",
      [connection.id],
    ),
  );
  provider.history.mockResolvedValueOnce({
    transactions: [event()],
    assets: [],
    next_cursor: null,
    complete: true,
    warnings: [],
  });
  const completed = await crypto.sync(context, connection.id, { mode: 'incremental' });
  expect(provider.history.mock.calls.at(-1)?.[1]).toMatchObject({ cursor: 'page2' });
  expect(completed).toMatchObject({
    status: 'complete',
    inserted: 0,
    checkpoint: { pending: false, initial_full_complete: true },
  });
});
it('returns bounded continuation and excludes duplicate active wallets', async () => {
  const context = owner();
  const connection = await crypto.create(context, input);
  await expect(
    crypto.create({ ...context, idempotencyKey: randomUUID() }, input),
  ).rejects.toMatchObject({ code: 'crypto_connection_exists' });
  let page = 0;
  provider.history.mockImplementation(() =>
    Promise.resolve({
      transactions: [],
      assets: [],
      next_cursor: `page${++page}`,
      complete: false,
      warnings: [],
    }),
  );
  expect(await crypto.sync(context, connection.id, { mode: 'initial' })).toMatchObject({
    status: 'partial',
    needs_continue: true,
    pages: 3,
    checkpoint: { cursor: 'page3', watermark: null },
  });
});
it('fences concurrent sync and revocation during an upstream request', async () => {
  const context = owner();
  const connection = await crypto.create(context, input);
  let release!: (value: CryptoHistoryPage) => void;
  let started!: () => void;
  const inFlight = new Promise<void>((resolve) => {
    started = resolve;
  });
  provider.history.mockImplementationOnce(async () => {
    started();
    return new Promise<CryptoHistoryPage>((resolve) => {
      release = resolve;
    });
  });
  const first = crypto.sync(context, connection.id, { mode: 'initial' });
  await inFlight;
  expect(await crypto.sync(context, connection.id, { mode: 'incremental' })).toMatchObject({
    status: 'busy',
  });
  const revoke = crypto.revoke(context, connection.id);
  const rejection = expect(first).rejects.toMatchObject({ code: 'not_found' });
  await vi.waitFor(async () => {
    const waiting = await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%crypto_connections%' AND query LIKE '%for update%'",
      ),
    );
    expect(waiting.rows.length).toBeGreaterThan(0);
  });
  release({ transactions: [event()], assets: [], next_cursor: null, complete: true, warnings: [] });
  await revoke;
  await rejection;
  expect(
    await withTenantContext(runtime.db, context, (trx) =>
      trx.selectFrom('crypto_history').selectAll().execute(),
    ),
  ).toEqual([]);
});

it('crypto-sync-worker-tenant-isolation', async () => {
  const context = owner();
  const first = await crypto.create(context, input);
  expect(await crypto.syncDue(context, () => Promise.resolve(true))).toEqual([]); // Saving credentials alone never schedules paid requests.
  await crypto.sync(context, first.id, { mode: 'initial' });
  const foreignActorId = randomUUID();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "INSERT INTO users(id,username,password_hash,is_owner) VALUES($1,'synthetic-space-owner','$argon2id$synthetic',false)",
      [foreignActorId],
    ),
  );
  const other = await spaces.create({
    userId: foreignActorId,
    name: 'Synthetic second space',
    timezone: 'UTC',
    defaultLocale: 'en',
    baseAssetCode: 'RUB',
  });
  if (!other.ok) throw new Error('space fixture failed');
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "INSERT INTO financial_space_members(financial_space_id,user_id,role) VALUES($1,$2,'editor')",
      [other.space.id, actorId],
    ),
  );
  const secondOwner = {
    ...context,
    financialSpaceId: other.space.id,
    idempotencyKey: randomUUID(),
  };
  const second = await crypto.create(secondOwner, input);
  await crypto.sync(secondOwner, second.id, { mode: 'initial' });
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE crypto_connections SET next_sync_at=now()-interval '1 day',synced_at=now()-interval '1 day'",
    ),
  );
  provider.snapshot.mockClear();
  expect(await crypto.syncDue(context, () => Promise.resolve(false))).toEqual([]);
  const refreshed = await crypto.syncDue(context, () => Promise.resolve(true));
  expect(refreshed.map((row) => row.id)).toEqual([first.id]);
  expect(provider.snapshot).toHaveBeenCalledTimes(1);
  expect(
    await withTenantContext(runtime.db, context, (trx) =>
      trx.selectFrom('crypto_connections').select('id').where('id', '=', second.id).execute(),
    ),
  ).toEqual([]);
  await expect(
    crypto.syncDue({ ...context, actorId: randomUUID() }, () => Promise.resolve(true)),
  ).rejects.toMatchObject({
    code: 'not_found',
  });
});

it('replays exchange creation regardless of credential JSON property order', async () => {
  const context = owner();
  const exchange = {
    ...input,
    provider: 'ccxt' as const,
    kind: 'exchange' as const,
    chain: 'exchange:kraken',
    exchange: 'kraken',
    address: null,
    credentials: { api_key: 'synthetic-key', secret: 'synthetic-secret' },
  };
  const created = await crypto.create(context, exchange);
  expect(
    await crypto.create(context, {
      ...exchange,
      credentials: {
        secret: 'synthetic-secret',
        api_key: 'synthetic-key',
      },
    }),
  ).toEqual(created);
});

it.each(['coingecko', 'system-market'])(
  'prefers %s prices without erasing unresolved provider prices or copying shared history',
  async (marketId) => {
    const context = owner();
    const observed_at = new Date().toISOString();
    const assets: CryptoAsset[] = ['known', 'unresolved'].map((id) => ({
      id,
      chain: 'eip155:1',
      contract_address: null,
      symbol: id,
      name: id,
      decimals: 18,
      coingecko_id: null,
      logo_url: null,
    }));
    const point = (asset_id: string, source: string, price: string) => ({
      asset_id,
      quote_currency: 'USD' as const,
      price,
      observed_at,
      provider: source,
      market_cap: null,
      volume_24h: null,
    });
    const service = createCryptoConnectionsService(
      runtime.db,
      masterKey,
      () => ({
        ...provider,
        snapshot: () =>
          Promise.resolve({
            observed_at,
            assets,
            balances: [],
            positions: [],
            total_usd: '3',
            warnings: [],
            prices: [point('known', 'debank', '1'), point('unresolved', 'debank', '2')],
          }),
      }),
      {
        id: marketId,
        resolveAssets: (input) => Promise.resolve(input),
        currentPrices: () => Promise.resolve([point('known', 'coingecko', '1.000000000000000001')]),
        historicalPrices: () =>
          Promise.resolve([point('known', 'coingecko', '1.000000000000000001')]),
      },
    );
    const connection = await service.create(context, input);
    expect((await service.sync(context, connection.id, { mode: 'initial' })).status).toBe(
      'complete',
    );
    const snapshot = (await service.portfolio(context)).connections[0]!.snapshot!;
    expect(snapshot.prices).toEqual([
      point('known', 'coingecko', '1.000000000000000001'),
      point('unresolved', 'debank', '2'),
    ]);
    expect(snapshot.total_usd).toBe('3'); // Inclusive source net remains separate from unit prices.
    const result = await service.priceHistory(
      context,
      connection.id,
      'known',
      new Date(Date.now() - 86400000).toISOString(),
      new Date().toISOString(),
    );
    expect(result.items).toEqual([point('known', 'coingecko', '1.000000000000000001')]);
    if (marketId === 'system-market')
      await withSuperuser(database.superuserUrl, async (client) => {
        const rows = await client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM crypto_prices WHERE connection_id=$1 AND provider='coingecko'",
          [connection.id],
        );
        expect(rows.rows).toEqual([{ count: '0' }]);
      });
    await service.revoke(context, connection.id);
    await expect(
      service.priceHistory(
        context,
        connection.id,
        'known',
        new Date(Date.now() - 86400000).toISOString(),
        new Date().toISOString(),
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  },
);

async function cryptoDelegation(context: ReturnType<typeof owner>) {
  const aiConnection = await withTenantContext(runtime.db, context, (trx) =>
    trx
      .insertInto('ai_connections')
      .values({
        financial_space_id: spaceId,
        actor_id: actorId,
        client_id: 'valtally-chatgpt',
        issuer: 'https://synthetic.invalid',
        can_write: true,
      })
      .returning('id')
      .executeTakeFirstOrThrow(),
  );
  const delegated = <T>(run: () => Promise<T>, canWrite = true): Promise<T> =>
    withTenantContext(runtime.db, context, (trx) =>
      withDelegation(
        {
          trx,
          principal: {
            actorId,
            financialSpaceId: spaceId,
            connectionId: aiConnection.id,
            clientId: 'valtally-chatgpt',
            canWrite,
          },
          operationId: 'syntheticCrypto',
          method: 'POST',
          url: '/synthetic-crypto',
        },
        async () => {
          bindDelegation({
            method: 'POST',
            url: '/synthetic-crypto',
            headers: {},
            routeOptions: { schema: { operationId: 'syntheticCrypto' } },
          } as FastifyRequest);
          return run();
        },
      ),
    );
  return { aiConnection, delegated };
}

async function connectionAudit(id: string, action: 'configured' | 'reviewed') {
  return withSuperuser(
    database.superuserUrl,
    async (client) =>
      (
        await client.query(
          `SELECT actor_id, authentication_mechanism, authentication_ai_connection_id,
              authentication_personal_access_token_id
         FROM audit_events
        WHERE financial_space_id=$1 AND target_id=$2 AND target_type='crypto_connection' AND action=$3`,
          [spaceId, id, 'crypto_connection.' + action],
        )
      ).rows as unknown[],
  );
}

it.each(['browser', 'oauth'] as const)(
  'imports reviewed KuCoin deposits through Ledger once across replay and reconnection (%s)',
  async (authority) => {
    const context = owner();
    const assets = createAssetsService();
    const common = {
      db: runtime.db,
      assets,
      spaces,
      mutations: createMutationResults(),
      audit: createAuditWriter(),
      outbox: createOutboxWriter(),
    };
    const accounts = createAccountsService(common),
      categories = createCategoriesService(common);
    const account = await accounts.create({
      ...context,
      name: 'Synthetic crypto account',
      accountType: 'generic',
      accountingRole: 'asset',
      assetPolicy: {
        kind: 'single_asset',
        asset: {
          code: 'SYN',
          kind: 'crypto',
          decimalPlaces: 18,
          displayPrecision: 18,
          network: 'synthetic',
          contractAddress: null,
        },
      },
    });
    const category = await categories.create({
      ...context,
      idempotencyKey: randomUUID(),
      name: 'Synthetic income',
      direction: 'income',
    });
    if (!account.ok || !category.ok) throw new Error('synthetic crypto import fixture failed');
    const accountView = await accounts.readForActor(actorId, spaceId, account.result.accountId);
    if (!accountView) throw new Error('synthetic account missing');
    const exchange = {
      ...input,
      provider: 'ccxt' as const,
      kind: 'exchange' as const,
      chain: 'exchange:kucoin',
      exchange: 'kucoin',
      address: null,
      credentials: { api_key: 'synthetic-key', secret: 'synthetic-secret' },
    };
    const connection = await crypto.create(owner(), exchange);
    const tx: CryptoTransaction = {
      ...event(),
      id: 'exchange:kucoin:deposits:synthetic',
      source_id: 'synthetic',
      chain: 'exchange:kucoin',
      kind: 'transfer',
      transfers: [
        {
          asset_id: 'exchange:kucoin/asset:SYN',
          amount: '1.000000000000000001',
          direction: 'in',
          from: null,
          to: null,
        },
      ],
    };
    const seed = async (id: string) =>
      withTenantContext(runtime.db, context, async (trx) => {
        const ownership = {
          financial_space_id: spaceId,
          owner_user_id: actorId,
          connection_id: id,
        };
        await trx
          .insertInto('crypto_assets')
          .values({
            ...ownership,
            asset_id: 'exchange:kucoin/asset:SYN',
            observation: JSON.stringify({
              id: 'exchange:kucoin/asset:SYN',
              chain: 'exchange:kucoin',
              contract_address: null,
              symbol: 'SYN',
              name: 'Synthetic',
              decimals: 18,
              coingecko_id: null,
              logo_url: null,
            }),
          })
          .execute();
        await trx
          .insertInto('crypto_history')
          .values({
            ...ownership,
            transaction_id: tx.id,
            revision: 1,
            observation: JSON.stringify(tx),
            changed: false,
          })
          .execute();
      });
    await seed(connection.id);
    const importer = createCryptoImportService(runtime.db, masterKey, {
      accounts,
      categories,
      assets,
      spaces,
    });
    const { aiConnection, delegated } = await cryptoDelegation(context);
    const dataOwner = authority === 'oauth' ? { actorId, financialSpaceId: spaceId } : context;
    const run = <T>(action: () => Promise<T>): Promise<T> =>
      authority === 'oauth' ? delegated(action) : action();
    const review = createCryptoReviewService(runtime.db, masterKey, {
      accounts,
      categories,
      assets,
      spaces,
    });
    const current = await run(() => review.settings(dataOwner, connection.id));
    const interval = current.sync_interval_hours === 12 ? 24 : 12;
    const config = { expected_version: current.version, sync_interval_hours: interval };
    if (authority === 'oauth') {
      await expect(
        delegated(() => review.configure(dataOwner, connection.id, config), false),
      ).rejects.toThrow();
    }
    const changed = await run(() => review.configure(dataOwner, connection.id, config));
    expect(await connectionAudit(connection.id, 'configured')).toEqual([
      {
        actor_id: actorId,
        authentication_mechanism: authority === 'oauth' ? 'oauth_connection' : 'owner_session',
        authentication_ai_connection_id: authority === 'oauth' ? aiConnection.id : null,
        authentication_personal_access_token_id: null,
      },
    ]);
    expect(await review.settings(context, connection.id)).toMatchObject({
      version: changed.version,
      sync_interval_hours: interval,
    });
    const preview = await run(() => importer.preview(dataOwner, connection.id, tx.id));
    const approval = {
      transaction_id: tx.id,
      revision: 1,
      ledger_version: preview.ledger_version,
      kind: 'income' as const,
      account_id: accountView.id,
      asset_id: accountView.assetPolicy.asset.id,
      category_id: category.result.id,
      effective_date: preview.effective_date,
      reviewed: true,
      mapping_confirmed: true,
    };
    await expect(
      importer.apply(owner(), connection.id, { ...approval, reviewed: false }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(
      importer.apply(owner(), connection.id, { ...approval, revision: 2 }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(
      importer.apply({ ...owner(), actorId: randomUUID() }, connection.id, approval),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      importer.preview({ actorId, financialSpaceId: spaceId }, connection.id, tx.id),
    ).rejects.toMatchObject({ code: 'authentication_required' });
    if (authority === 'oauth') {
      expect(
        await delegated(() => importer.preview(dataOwner, connection.id, tx.id), false),
      ).toEqual(preview);
      await expect(
        delegated(
          () =>
            importer.apply({ ...dataOwner, idempotencyKey: randomUUID() }, connection.id, approval),
          false,
        ),
      ).rejects.toMatchObject({ code: 'authentication_required' });
    }
    const command = { ...dataOwner, idempotencyKey: randomUUID() };
    const imported = await run(() => importer.apply(command, connection.id, approval));
    const audit = await withSuperuser(
      database.superuserUrl,
      async (client) =>
        (
          await client.query<{
            authentication_mechanism: string;
            authentication_ai_connection_id: string | null;
          }>(
            'SELECT authentication_mechanism, authentication_ai_connection_id FROM audit_events WHERE financial_space_id=$1 AND target_id=$2',
            [spaceId, imported.journal_entry_id],
          )
        ).rows[0],
    );
    expect(audit).toEqual({
      authentication_mechanism: authority === 'oauth' ? 'oauth_connection' : 'owner_session',
      authentication_ai_connection_id: authority === 'oauth' ? aiConnection.id : null,
    });
    expect(await run(() => importer.apply(command, connection.id, approval))).toEqual(imported);
    await expect(importer.apply(owner(), connection.id, approval)).rejects.toMatchObject({
      code: 'idempotency_conflict',
    });
    expect((await importer.preview(context, connection.id, tx.id)).imported_journal_entry_id).toBe(
      imported.journal_entry_id,
    );
    await crypto.revoke(context, connection.id);
    const replacement = await crypto.create(owner(), exchange);
    await seed(replacement.id);
    expect((await importer.preview(context, replacement.id, tx.id)).imported_journal_entry_id).toBe(
      imported.journal_entry_id,
    );
    await expect(importer.apply(owner(), replacement.id, approval)).rejects.toMatchObject({
      code: 'idempotency_conflict',
    });
    expect(
      await withTenantContext(runtime.db, context, (trx) =>
        trx.selectFrom('import_source_links').select('journal_entry_id').execute(),
      ),
    ).toMatchObject([{ journal_entry_id: imported.journal_entry_id }]);
  },
);

it('retains redaction and rejects writes on a revoked connection after actor erasure', async () => {
  const context = owner();
  const connection = await crypto.create(context, input);
  await crypto.revoke(context, connection.id);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('UPDATE users SET deleted_at=now(),password_hash=NULL WHERE id=$1', [
      actorId,
    ]);
    await expect(
      client.query('UPDATE crypto_connections SET name=$2 WHERE id=$1', [connection.id, 'changed']),
    ).rejects.toMatchObject({ code: '23514', message: 'actor is closed' });
    expect(
      (
        await client.query('SELECT name,address,snapshot FROM crypto_connections WHERE id=$1', [
          connection.id,
        ])
      ).rows,
    ).toEqual([{ name: 'Deleted connection', address: null, snapshot: null }]);
    expect(
      (
        await client.query(
          "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='public.crypto_connections'::regclass",
        )
      ).rows,
    ).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
  });
});

it('resumes fixed date ranges without replacing default history coverage or watermark', async () => {
  const context = owner(),
    connection = await crypto.create(context, input);
  const normal = await crypto.sync(context, connection.id, { mode: 'initial' });
  const watermark = normal.checkpoint.watermark,
    initialComplete = normal.checkpoint.initial_full_complete;
  let page = 0;
  provider.history.mockImplementation(() =>
    Promise.resolve({
      transactions: [],
      assets: [],
      next_cursor: `range-${++page}`,
      complete: false,
      warnings: ['history_coverage_limited'],
    }),
  );
  const range = {
    mode: 'rescan' as const,
    history_from: '2024-01-01T00:00:00.000Z',
    history_to: '2024-01-31T23:59:59.999Z',
  };
  const pending = await crypto.sync(context, connection.id, range);
  expect(pending.checkpoint).toMatchObject({
    range: true,
    since: range.history_from,
    until: range.history_to,
    watermark,
    initial_full_complete: initialComplete,
    range_coverage_limited: true,
    coverage_limited: false,
    pending: true,
  });
  provider.history.mockResolvedValue({
    transactions: [],
    assets: [],
    next_cursor: null,
    complete: true,
    warnings: [],
  });
  const complete = await crypto.sync(context, connection.id, range);
  expect(provider.history.mock.calls.at(-1)?.[1]).toMatchObject({
    cursor: 'range-3',
    since: range.history_from,
    until: range.history_to,
  });
  expect(complete.checkpoint).toMatchObject({
    pending: false,
    watermark,
    initial_full_complete: initialComplete,
  });
  await crypto.sync(context, connection.id, { mode: 'rescan' });
  expect(provider.history.mock.calls.at(-1)?.[1]).toMatchObject({ cursor: null, since: null });
});
it('protects a pending regular history cursor when a date range is requested', async () => {
  const context = owner(),
    connection = await crypto.create(context, input);
  let page = 0;
  provider.history.mockImplementation(() =>
    Promise.resolve({
      transactions: [],
      assets: [],
      next_cursor: `default-${++page}`,
      complete: false,
      warnings: [],
    }),
  );
  await crypto.sync(context, connection.id, { mode: 'initial' });
  await expect(
    crypto.sync(context, connection.id, {
      mode: 'rescan',
      history_from: '2024-01-01T00:00:00Z',
      history_to: '2024-02-01T00:00:00Z',
    }),
  ).rejects.toMatchObject({ code: 'crypto_history_pending' });
  expect((await crypto.portfolio(context)).connections[0]?.checkpoint.cursor).toBe('default-3');
});

it('caches sender enrichment per owned source revision and purges it with connection history', async () => {
  const context = owner(),
    connection = await crypto.create(context, {
      ...input,
      provider: 'ccxt',
      kind: 'exchange',
      address: null,
      exchange: 'kucoin',
      chain: 'exchange:kucoin',
      credentials: { api_key: 'synthetic-key', secret: 'synthetic-secret' },
    });
  const observation = { ...event(), chain: 'exchange:kucoin' };
  provider.history.mockResolvedValue({
    transactions: [observation],
    assets: [],
    next_cursor: null,
    complete: true,
    warnings: [],
  });
  await crypto.sync(context, connection.id, { mode: 'initial' });
  const resolve = vi
    .fn()
    .mockResolvedValue({ status: 'resolved', sender: 'synthetic-wallet', network: 'tron' });
  const cache = createCryptoSenderCache(runtime.db, resolve);
  await Promise.all([
    cache.lookup(context, connection.id, observation.id),
    cache.lookup(context, connection.id, observation.id),
  ]);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect((await crypto.transactions(context, connection.id)).items[0]?.sender_lookup).toMatchObject(
    { sender: 'synthetic-wallet' },
  );
  await expect(
    cache.lookup({ ...context, actorId: randomUUID() }, connection.id, observation.id),
  ).rejects.toMatchObject({ code: 'authentication_required' });
  provider.history.mockResolvedValue({
    transactions: [{ ...observation, memo: 'synthetic-revision' }],
    assets: [],
    next_cursor: null,
    complete: true,
    warnings: [],
  });
  await crypto.sync(context, connection.id, { mode: 'incremental' });
  expect((await crypto.transactions(context, connection.id)).items[0]?.sender_lookup).toBeNull();
  await cache.lookup(context, connection.id, observation.id);
  expect(resolve).toHaveBeenCalledTimes(2);
  expect((await crypto.transactions(context, connection.id)).items[0]?.revision).toBe(2);
  await crypto.revoke(context, connection.id);
  expect(
    await withTenantContext(runtime.db, context, (trx) =>
      trx.selectFrom('crypto_sender_lookups').selectAll().execute(),
    ),
  ).toEqual([]);
  await expect(cache.lookup(context, connection.id, observation.id)).rejects.toMatchObject({
    code: 'not_found',
  });
});

it('pages owned portfolio connections and snapshot collections without changing legacy browser reads', async () => {
  const context = owner();
  const connections = [];
  for (const character of ['a', 'b', 'c'])
    connections.push(
      await crypto.create(owner(), {
        ...input,
        address: '0x' + character.repeat(40),
      }),
    );
  const id = connections[0]!.id;
  const snapshot = {
    observed_at: '2026-10-01T00:00:00.000Z',
    assets: [],
    positions: [],
    prices: [],
    balances: Array.from({ length: 105 }, (_, index) => ({
      asset_id: String(index),
      total: '0.000000000000000001',
      available: null,
      locked: null,
      observed_at: '2026-10-01T00:00:00.000Z',
    })),
    total_usd: null,
    warnings: [],
  };
  await withTenantContext(runtime.db, context, (trx) =>
    trx
      .updateTable('crypto_connections')
      .set({ snapshot: JSON.stringify(snapshot) })
      .where('id', '=', id)
      .execute(),
  );
  const summary = await crypto.portfolio(context, { view: 'summary', limit: 2 });
  expect(summary.connections).toHaveLength(2);
  expect(summary.next_cursor).toBeTruthy();
  expect(
    (await crypto.portfolio(context, { view: 'summary', limit: 2, cursor: summary.next_cursor! }))
      .connections,
  ).toHaveLength(1);
  expect(
    summary.connections.every((row) => !row.snapshot || row.snapshot.balances.length === 0),
  ).toBe(true);
  const first = await crypto.portfolio(context, {
    view: 'balances',
    connection_id: id,
    limit: 100,
  });
  const second = await crypto.portfolio(context, {
    view: 'balances',
    connection_id: id,
    limit: 100,
    offset: first.page!.next_offset!,
    version: first.page!.version,
  });
  expect([
    ...first.connections[0]!.snapshot!.balances,
    ...second.connections[0]!.snapshot!.balances,
  ]).toEqual(snapshot.balances);
  expect(second.page!.next_offset).toBeNull();
  expect(
    (await crypto.portfolio(context)).connections.find((row) => row.connection.id === id)!.snapshot!
      .balances,
  ).toEqual(snapshot.balances);
  await expect(
    crypto.portfolio(context, { view: 'balances', connection_id: randomUUID() }),
  ).rejects.toMatchObject({ code: 'not_found' });
  await withTenantContext(runtime.db, context, (trx) =>
    trx
      .updateTable('crypto_connections')
      .set({ snapshot: JSON.stringify({ ...snapshot, total_usd: '1' }) })
      .where('id', '=', id)
      .execute(),
  );
  await expect(
    crypto.portfolio(context, {
      view: 'balances',
      connection_id: id,
      offset: 100,
      version: first.page!.version,
    }),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
});

async function reviewFixture() {
  const assets = createAssetsService();
  const common = {
    db: runtime.db,
    assets,
    spaces,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
  };
  const accounts = createAccountsService(common),
    categories = createCategoriesService(common);
  const accountIds: string[] = [];
  for (const code of ['SYN', 'OTHER']) {
    const r = await accounts.create({
      ...owner(),
      name: 'Synthetic ' + code,
      accountType: 'generic',
      accountingRole: 'asset',
      assetPolicy: {
        kind: 'single_asset',
        asset: {
          code,
          kind: 'crypto',
          decimalPlaces: 18,
          displayPrecision: 18,
          network: 'synthetic',
          contractAddress: null,
        },
      },
    });
    if (!r.ok) throw new Error('synthetic fixture failed');
    accountIds.push(r.result.accountId);
  }
  const category = await categories.create({
    ...owner(),
    name: 'Synthetic fees',
    direction: 'expense',
  });
  if (!category.ok) throw new Error('synthetic fixture failed');
  const service = createCryptoReviewService(runtime.db, masterKey, {
    accounts,
    categories,
    assets,
    spaces,
  });
  const exchange = {
    ...input,
    provider: 'ccxt' as const,
    kind: 'exchange' as const,
    chain: 'exchange:kraken',
    exchange: 'kraken',
    address: null,
    credentials: { api_key: 'synthetic-review-key', secret: 'synthetic-review-secret' },
  };
  const connection = await crypto.create(owner(), exchange);
  const assetIds = ['exchange:kraken/asset:SYN', 'exchange:kraken/asset:OTHER'];
  const tx: CryptoTransaction = {
    ...event(),
    id: 'exchange:kraken:synthetic-swap',
    chain: 'exchange:kraken',
    kind: 'trade',
    fee_evidence: 'ledger',
    trades: [
      {
        sold: { asset_id: assetIds[0]!, amount: '1' },
        bought: { asset_id: assetIds[1]!, amount: '2' },
        venue: 'kraken',
      },
    ],
    fees: [{ asset_id: assetIds[0]!, amount: '0.000000000000000001', kind: 'trading' }],
  };
  async function seed(id = connection.id, transaction = tx, revision = 1) {
    await withTenantContext(runtime.db, owner(), async (trx) => {
      const ownership = { financial_space_id: spaceId, owner_user_id: actorId, connection_id: id };
      for (const [i, asset_id] of assetIds.entries())
        await trx
          .insertInto('crypto_assets')
          .values({
            ...ownership,
            asset_id,
            observation: JSON.stringify({
              id: asset_id,
              chain: 'exchange:kraken',
              contract_address: null,
              symbol: i ? 'OTHER' : 'SYN',
              name: null,
              decimals: 18,
              coingecko_id: null,
              logo_url: null,
            }),
          })
          .onConflict((o) =>
            o.columns(['financial_space_id', 'connection_id', 'asset_id']).doNothing(),
          )
          .execute();
      await trx
        .insertInto('crypto_history')
        .values({
          ...ownership,
          transaction_id: transaction.id,
          revision,
          observation: JSON.stringify(transaction),
          changed: revision > 1,
        })
        .execute();
    });
  }
  await seed();
  for (const [i, assetId] of assetIds.entries()) {
    const settings = await service.settings(owner(), connection.id);
    await service.configure(owner(), connection.id, {
      expected_version: settings.version,
      mapping_confirmed: true,
      binding: { source_asset_id: assetId, account_id: accountIds[i]! },
    });
  }
  const preview = await service.read(owner(), connection.id);
  const approval: CryptoReviewApproval = {
    ledger_version: preview.ledger_version,
    settings_version: preview.settings_version,
    timezone: preview.timezone,
    reviewed: true,
    decisions: [
      { transaction_id: tx.id, revision: 1, kind: 'import', fee_category_id: category.result.id },
    ],
  };
  return {
    service,
    connection,
    tx,
    seed,
    approval,
    accountIds,
    assetIds,
    exchange,
    feeCategory: category.result.id,
  };
}
it('attributes a delegated swap to the OAuth connection exactly once across replay', async () => {
  const f = await reviewFixture();
  const { aiConnection, delegated } = await cryptoDelegation(owner());
  const command = { actorId, financialSpaceId: spaceId, idempotencyKey: randomUUID() };
  const apply = () => f.service.apply(command, f.connection.id, f.approval);
  await expect(delegated(apply, false)).rejects.toThrow();
  expect(await connectionAudit(f.connection.id, 'reviewed')).toEqual([]);
  expect(await delegated(apply)).toEqual({ id: f.connection.id });
  expect(await delegated(apply)).toEqual({ id: f.connection.id });
  expect(await connectionAudit(f.connection.id, 'reviewed')).toEqual([
    {
      actor_id: actorId,
      authentication_mechanism: 'oauth_connection',
      authentication_ai_connection_id: aiConnection.id,
      authentication_personal_access_token_id: null,
    },
  ]);
});

it('confirms an exact swap and fee atomically, rejects stale/cross-owner inputs and replays once', async () => {
  const f = await reviewFixture(),
    context = owner();
  await expect(
    f.service.apply({ ...context, actorId: randomUUID() }, f.connection.id, f.approval),
  ).rejects.toMatchObject({ code: 'not_found' });
  await expect(
    f.service.apply(owner(), f.connection.id, { ...f.approval, timezone: 'Europe/Paris' }),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  await expect(
    f.service.apply(owner(), f.connection.id, {
      ...f.approval,
      decisions: [{ ...f.approval.decisions[0]!, fee_category_id: randomUUID() }],
    }),
  ).rejects.toMatchObject({ code: 'validation_failed' });
  f.approval.decisions[0]!.tags = ['Synthetic new crypto tag'];
  await expect(
    f.service.apply(owner(), f.connection.id, {
      ...f.approval,
      decisions: [
        { ...f.approval.decisions[0]!, tags: Array.from({ length: 17 }, (_, i) => `tag ${i}`) },
      ],
    }),
  ).rejects.toMatchObject({ code: 'validation_failed' });
  const entries = () =>
    withTenantContext(runtime.db, context, (trx) =>
      trx.selectFrom('journal_entries').select('id').execute(),
    );
  expect(await entries()).toHaveLength(0);
  await f.service.apply(context, f.connection.id, f.approval);
  expect(await f.service.apply(context, f.connection.id, f.approval)).toEqual({
    id: f.connection.id,
  });
  expect(await entries()).toHaveLength(2);
  const tags = await withTenantContext(runtime.db, context, (trx) =>
    trx
      .selectFrom('tags')
      .select(['id', 'name'])
      .where('name', '=', 'Synthetic new crypto tag')
      .execute(),
  );
  expect(tags).toHaveLength(1);
  const tagged = await withTenantContext(runtime.db, context, (trx) =>
    trx
      .selectFrom('journal_revision_tags')
      .select('revision_id')
      .where('tag_id', '=', tags[0]!.id)
      .execute(),
  );
  expect(tagged).toHaveLength(2);

  const postings = await withTenantContext(runtime.db, context, (trx) =>
    trx
      .selectFrom('postings')
      .select(['account_id', 'quantity'])
      .where('account_id', 'in', f.accountIds)
      .execute(),
  );
  expect(
    postings
      .filter((p) => p.account_id === f.accountIds[0])
      .map((p) => p.quantity)
      .sort(),
  ).toEqual(['-1', '-1000000000000000000']);
  expect(postings.find((p) => p.account_id === f.accountIds[1])?.quantity).toBe(
    '2000000000000000000',
  );
  await expect(f.service.apply(owner(), f.connection.id, f.approval)).rejects.toMatchObject({
    code: 'precondition_failed',
  });
  await f.seed(f.connection.id, { ...f.tx, fees: [{ ...f.tx.fees[0]!, amount: '0.1' }] }, 2);
  expect((await f.service.read(owner(), f.connection.id)).items[0]?.state).toBe('changed');
});
it('retains review provenance through explicit key replacement and reconnect, while deleting cached mappings', async () => {
  const f = await reviewFixture();
  await f.service.apply(owner(), f.connection.id, f.approval);
  const replacement = {
    ...f.exchange,
    credentials: { api_key: 'synthetic-replaced-key', secret: 'synthetic-replaced-secret' },
    replace_connection_id: f.connection.id,
    same_account_confirmed: true,
  };
  const context = owner();
  expect((await crypto.create(context, replacement)).id).toBe(f.connection.id);
  expect((await crypto.create(context, replacement)).id).toBe(f.connection.id);
  expect((await f.service.read(owner(), f.connection.id)).items[0]?.state).toBe('imported');
  await expect(
    crypto.create(owner(), { ...f.exchange, credentials: replacement.credentials }),
  ).rejects.toMatchObject({ code: 'crypto_connection_exists' });
  await crypto.revoke(owner(), f.connection.id);
  expect(
    await withTenantContext(runtime.db, owner(), (trx) =>
      trx.selectFrom('crypto_account_bindings').selectAll().execute(),
    ),
  ).toEqual([]);
  const reconnected = await crypto.create(owner(), {
    ...f.exchange,
    credentials: replacement.credentials,
  });
  await f.seed(reconnected.id);
  expect((await f.service.read(owner(), reconnected.id)).items[0]?.state).toBe('imported');
});
it('links an existing swap and creates its new fee without duplicating the principal', async () => {
  const f = await reviewFixture();
  await f.service.apply(owner(), f.connection.id, f.approval);
  const tx = { ...f.tx, id: 'exchange:kraken:synthetic-counterpart' };
  await f.seed(f.connection.id, tx);
  const preview = await f.service.read(owner(), f.connection.id, { transaction_id: tx.id });
  const principal = preview.items[0]!.components[0]!.matches[0]!;
  const body: CryptoReviewApproval = {
    ...f.approval,
    ledger_version: preview.ledger_version,
    decisions: [
      {
        transaction_id: tx.id,
        revision: 1,
        kind: 'link',
        fee_category_id: f.feeCategory,
        links: [
          {
            component_id: 'principal',
            journal_entry_id: principal.journal_entry_id,
            revision_id: principal.revision_id,
          },
        ],
      },
    ],
  };
  await f.service.apply(owner(), f.connection.id, body);
  const entries = await withTenantContext(runtime.db, owner(), (trx) =>
    trx.selectFrom('journal_entries').select('id').execute(),
  );
  expect(entries).toHaveLength(3);
  expect(
    (await f.service.read(owner(), f.connection.id, { transaction_id: tx.id })).items[0]?.state,
  ).toBe('linked');
});
it('uses a configured six-hour schedule instead of the old fixed daily freshness cutoff', async () => {
  const f = await reviewFixture();
  await crypto.sync(owner(), f.connection.id, { mode: 'initial' });
  const settings = await f.service.settings(owner(), f.connection.id);
  await f.service.configure(owner(), f.connection.id, {
    expected_version: settings.version,
    sync_interval_hours: 6,
  });
  await withTenantContext(runtime.db, owner(), (trx) =>
    trx
      .updateTable('crypto_connections')
      .set({
        synced_at: new Date(Date.now() - 8 * 3600000),
        next_sync_at: new Date(Date.now() - 3600000),
      })
      .where('id', '=', f.connection.id)
      .execute(),
  );
  const before = provider.snapshot.mock.calls.length;
  await crypto.sync(owner(), f.connection.id, { mode: 'incremental', refresh_if_stale: true });
  expect(provider.snapshot.mock.calls.length).toBe(before + 1);
});

it('does not automatically refresh manual connections, including stale or absent snapshots', async () => {
  const f = await reviewFixture();
  const settings = await f.service.settings(owner(), f.connection.id);
  await f.service.configure(owner(), f.connection.id, {
    expected_version: settings.version,
    sync_interval_hours: null,
  });
  const snapshots = provider.snapshot.mock.calls.length;
  const history = provider.history.mock.calls.length;
  await crypto.sync(owner(), f.connection.id, { mode: 'incremental', refresh_if_stale: true });
  expect(provider.snapshot.mock.calls.length).toBe(snapshots);
  expect(provider.history.mock.calls.length).toBe(history);
  await crypto.sync(owner(), f.connection.id, { mode: 'initial' });
  expect(provider.snapshot.mock.calls.length).toBe(snapshots + 1);
  await withTenantContext(runtime.db, owner(), (trx) =>
    trx
      .updateTable('crypto_connections')
      .set({ synced_at: new Date(Date.now() - 25 * 3600000) })
      .where('id', '=', f.connection.id)
      .execute(),
  );
  const afterExplicitHistory = provider.history.mock.calls.length;
  await crypto.sync(owner(), f.connection.id, { mode: 'incremental', refresh_if_stale: true });
  expect(provider.snapshot.mock.calls.length).toBe(snapshots + 1);
  expect(provider.history.mock.calls.length).toBe(afterExplicitHistory);
  await crypto.sync(owner(), f.connection.id, { mode: 'incremental' });
  expect(provider.snapshot.mock.calls.length).toBe(snapshots + 2);
});
it('pages exact component matches beyond ten and can link a later candidate', async () => {
  const f = await reviewFixture();
  const transactions = Array.from({ length: 12 }, (_, i) => ({
    ...f.tx,
    id: 'exchange:kraken:matching-swap-' + i,
    fees: [],
  }));
  for (const transaction of transactions) await f.seed(f.connection.id, transaction);
  await f.service.apply(owner(), f.connection.id, {
    ...f.approval,
    decisions: transactions.map((tx) => ({ transaction_id: tx.id, revision: 1, kind: 'import' })),
  });
  const preview = await f.service.read(owner(), f.connection.id, { transaction_id: f.tx.id });
  const first = preview.items[0]!.components[0]!;
  expect(first.matches).toHaveLength(10);
  expect(first.next_matches_offset).toBe(10);
  const continuation = await f.service.read(owner(), f.connection.id, {
    transaction_id: f.tx.id,
    match_component_id: first.id,
    matches_offset: String(first.next_matches_offset),
  });
  const second = continuation.items[0]!.components[0]!;
  expect(second.matches).toHaveLength(2);
  expect(second.next_matches_offset).toBeNull();
  expect(new Set([...first.matches, ...second.matches].map((m) => m.journal_entry_id)).size).toBe(
    12,
  );
  await expect(
    f.service.read(owner(), f.connection.id, { matches_offset: '10' }),
  ).rejects.toMatchObject({ code: 'validation_failed' });
  const target = second.matches[1]!;
  await f.service.apply(owner(), f.connection.id, {
    ...f.approval,
    ledger_version: continuation.ledger_version,
    decisions: [
      {
        transaction_id: f.tx.id,
        revision: 1,
        kind: 'link',
        fee_category_id: f.feeCategory,
        links: [
          {
            component_id: first.id,
            journal_entry_id: target.journal_entry_id,
            revision_id: target.revision_id,
          },
        ],
      },
    ],
  });
  expect(
    await withTenantContext(runtime.db, owner(), (trx) =>
      trx.selectFrom('journal_entries').select('id').execute(),
    ),
  ).toHaveLength(13);
});
