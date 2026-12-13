import * as ledgerUsage from '../../src/ledger/usage.js';
import { readBankConnectionCount } from '../../src/ingestion/banking/usage.js';
import { withTenantContext } from '../../src/tenancy.js';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFederatedAccess } from '../../src/access/federation.js';
import { authenticateSession, revokeSession } from '../../src/access/sessions.js';
import { createOperatorMonitoring } from '../../src/access/operator-monitoring.js';
import { createSpacesService } from '../../src/access/spaces.js';
import { createAssetsService } from '../../src/assets/service.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
import type { IdentityProvider, VerifiedIdentity } from '../../identity-provider.js';
import type { DirectoryUser } from '../../operator-directory.js';
import { sql } from 'kysely';
import { createOperatorAccess } from '../../src/access/operator-access.js';
import { createPluginAccessService, pluginAvailability } from '../../src/access/plugin-access.js';
import { optionalPlugin } from '../fixtures/optional-plugin.js';
import { startBankSyncWorker } from '../../src/ingestion/banking/worker.js';
import { startCryptoSyncWorker } from '../../src/ingestion/crypto/worker.js';
import { startScheduleWorker } from '../../src/plugins/calendar/worker.js';

const issuer = 'https://identity.synthetic.invalid/realms/valtally';
const silent = { error() {} };
let database: TestDatabase;
let runtime: Database;
let identities: DirectoryUser[];
let operator: Awaited<ReturnType<typeof authenticateSession>>;
let provider: IdentityProvider;
let monitoring: ReturnType<typeof createOperatorMonitoring>;
const query = {
  get search() {
    return identities[1]?.subject ?? identities[0]!.subject;
  },
  offset: 0,
  cohort: 'customers' as const,
  status: 'all' as const,
};
async function account(recent = false) {
  const identity: VerifiedIdentity = {
    issuer,
    subject: randomUUID(),
    providerSessionId: randomUUID(),
    authenticatedAt: Math.floor(Date.now() / 1000),
  };
  const federation = createFederatedAccess(runtime.db, issuer);
  const admitted = await federation.signIn(identity);
  const credentials = recent
    ? await federation.reauthenticate(
        { ...identity, confirmedAt: Math.floor(Date.now() / 1000) },
        (await authenticateSession(runtime.db, admitted.credentials.sessionToken))!.sessionId,
        admitted.user.id,
      )
    : admitted.credentials;
  identities.push({
    subject: identity.subject,
    email: 'synthetic@example.invalid',
    name: 'Synthetic',
    registered_at: new Date().toISOString(),
    email_verified: true,
    enabled: true,
    internal: recent,
  });
  return {
    identity,
    user: admitted.user,
    session: (await authenticateSession(runtime.db, credentials.sessionToken))!,
  };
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
  identities = [];
  const op = await account(true);
  operator = op.session;
  provider = {
    apiVersion: 1,
    issuer,
    publicOrigin: 'https://app.synthetic.invalid',
    accountUrl: issuer + '/account',
    logoutUrl: issuer + '/logout',
    begin: vi.fn(),
    complete: vi.fn(),
    verifyLogout: vi.fn(),
    operatorDirectory: {
      authorize: vi.fn(async (subject) => Promise.resolve(subject === op.identity.subject)),
      users: vi.fn(async () => Promise.resolve(identities)),
      find: vi.fn(
        (
          key: Parameters<
            NonNullable<NonNullable<IdentityProvider['operatorDirectory']>['find']>
          >[0],
        ) =>
          Promise.resolve(
            identities.find((user) =>
              'subject' in key ? user.subject === key.subject : user.email === key.email,
            ) ?? null,
          ),
      ),
    },
  };
  monitoring = createOperatorMonitoring(runtime.db, provider);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await runtime.close();
  await database.drop();
});

it('combines independent complimentary and paid Pro with versioned plugin restrictions', async () => {
  const customer = await account();
  const other = await account();
  const access = createPluginAccessService(runtime.db, 'price_synthetic');
  const management = createOperatorAccess(monitoring, access, [optionalPlugin]);
  expect((await access.read(customer.user.id)).pro).toBe(false);
  await management.setPolicy(
    operator,
    'synthetic-paid',
    { requires_pro: true, restricted: true },
    0,
  );
  await management.setPro(operator, customer.user.id, true, 0);
  expect(
    pluginAvailability('synthetic-paid', await access.read(customer.user.id)).access_reason,
  ).toBe('restricted');
  await management.setGrant(operator, customer.user.id, 'synthetic-paid', true, 0);
  expect(pluginAvailability('synthetic-paid', await access.read(customer.user.id)).available).toBe(
    true,
  );
  expect(pluginAvailability('synthetic-paid', await access.read(other.user.id)).available).toBe(
    false,
  );
  await expect(management.setPro(operator, customer.user.id, false, 0)).rejects.toThrow();
  await management.setPro(operator, customer.user.id, false, 1);
  expect(
    pluginAvailability('synthetic-paid', await access.read(customer.user.id)).access_reason,
  ).toBe('pro_required');
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "INSERT INTO account_billing(user_id,price_id,status,paid_until) VALUES($1,'price_synthetic','active',clock_timestamp()+interval '1 day')",
      [customer.user.id],
    ),
  );
  expect((await access.read(customer.user.id)).paid_pro).toBe(true);
  await management.setPro(operator, customer.user.id, true, 2);
  await management.setPro(operator, customer.user.id, false, 3);
  expect((await access.read(customer.user.id)).pro).toBe(true);
  await management.setGrant(operator, customer.user.id, 'synthetic-paid', false, 1);
  expect(pluginAvailability('synthetic-paid', await access.read(customer.user.id)).available).toBe(
    false,
  );
  // Changing the current catalog does not revoke an already-paid legacy period.
  expect(
    (await createPluginAccessService(runtime.db, 'price_other').read(customer.user.id)).pro,
  ).toBe(true);
  expect((await createPluginAccessService(runtime.db).read(customer.user.id)).paid_pro).toBe(false);
  const audit = await withSuperuser(database.superuserUrl, (client) =>
    client.query<{ action: string; version: number }>(
      "SELECT action,version FROM operator_access_audit WHERE action='pro.changed' ORDER BY version",
    ),
  );
  expect(audit.rows.map((row) => row.version)).toEqual([1, 2, 3, 4]);
});

it('suspends restricted background plugins before enumerating financial spaces', async () => {
  await account();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "INSERT INTO plugin_access_policies(plugin_id,requires_pro,restricted) VALUES ('enable-banking',false,true),('crypto',false,true),('calendar',false,true)",
    ),
  );
  const access = createPluginAccessService(runtime.db);
  const read = access.read;
  let completed = 0;
  vi.spyOn(access, 'read').mockImplementation(async (actor) => {
    const result = await read(actor);
    completed++;
    return result;
  });
  const listForActor = vi.fn(() => Promise.resolve({ spaces: [], nextCursor: null }));
  const owners = { spaces: { listForActor }, pluginAccess: access };
  const stops = [
    startBankSyncWorker(
      runtime.db,
      owners as unknown as Parameters<typeof startBankSyncWorker>[1],
      () => Promise.resolve(true),
      access,
    ),
    startCryptoSyncWorker(
      runtime.db,
      owners as unknown as Parameters<typeof startCryptoSyncWorker>[1],
      () => Promise.resolve(true),
      access,
    ),
    startScheduleWorker(
      runtime.db,
      owners as unknown as Parameters<typeof startScheduleWorker>[1],
      () => Promise.resolve(true),
    ),
  ];
  try {
    await vi.waitFor(() => expect(completed).toBeGreaterThanOrEqual(6));
  } finally {
    await Promise.all(stops.map((stop) => stop()));
  }
  expect(listForActor).not.toHaveBeenCalled();
});

it('refuses unauthorized operator writes and rolls back failed access audit', async () => {
  const customer = await account();
  const management = createOperatorAccess(monitoring, createPluginAccessService(runtime.db), [
    optionalPlugin,
  ]);
  await expect(management.setPro(undefined, customer.user.id, true, 0)).rejects.toThrow(
    'authentication_required',
  );
  await expect(management.setPro(customer.session, customer.user.id, true, 0)).rejects.toThrow(
    'insufficient_scope',
  );
  const operatorAuthorization = vi.mocked(provider.operatorDirectory!.authorize);
  operatorAuthorization.mockResolvedValueOnce(false);
  await expect(management.setPro(operator, customer.user.id, true, 0)).rejects.toThrow(
    'insufficient_scope',
  );
  operatorAuthorization.mockResolvedValueOnce(true);
  await expect(
    management.setPro(customer.session, customer.user.id, true, 0),
  ).resolves.toBeDefined();
  await expect(management.setPro(operator, randomUUID(), true, 0)).rejects.toThrow('not_found');
  await withSuperuser(database.superuserUrl, (client) =>
    client.query('REVOKE INSERT ON operator_access_audit FROM valtally_runtime'),
  );
  try {
    await expect(management.setPro(operator, customer.user.id, false, 1)).rejects.toThrow();
  } finally {
    await withSuperuser(database.superuserUrl, (client) =>
      client.query('GRANT INSERT ON operator_access_audit TO valtally_runtime'),
    );
  }
  expect((await createPluginAccessService(runtime.db).read(customer.user.id)).pro_grant).toEqual({
    enabled: true,
    version: 1,
    expires_at: null,
  });
  const results = await Promise.allSettled([
    management.setPro(operator, customer.user.id, true, 1),
    management.setPro(operator, customer.user.id, false, 1),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
});

it('keeps grants actor-isolated and removes them through account erasure without creating billing', async () => {
  const customer = await account(true);
  const other = await account();
  const access = createPluginAccessService(runtime.db);
  const management = createOperatorAccess(monitoring, access, [optionalPlugin]);
  await management.setPro(operator, customer.user.id, true, 0);
  await management.setGrant(operator, customer.user.id, 'synthetic-paid', true, 0);
  expect(await runtime.db.selectFrom('account_pro_grants').selectAll().execute()).toEqual([]);
  expect(
    await withTenantContext(runtime.db, { actorId: other.user.id }, (trx) =>
      trx.selectFrom('account_plugin_grants').selectAll().execute(),
    ),
  ).toEqual([]);
  await expect(
    withTenantContext(runtime.db, { actorId: other.user.id }, (trx) =>
      trx
        .insertInto('account_pro_grants')
        .values({ user_id: customer.user.id, enabled: true })
        .execute(),
    ),
  ).rejects.toThrow();
  const erased = await withTenantContext(runtime.db, { actorId: customer.user.id }, (trx) =>
    sql<{
      result: string;
    }>`select public.valtally_delete_account(${customer.user.id}::uuid,${customer.session.sessionId}::uuid,false) as result`.execute(
      trx,
    ),
  );
  expect(erased.rows[0]?.result).toBe('pending');
  const retained = await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      'SELECT (SELECT count(*) FROM account_pro_grants WHERE user_id=$1)::int AS pro, (SELECT count(*) FROM account_plugin_grants WHERE user_id=$1)::int AS grants, (SELECT count(*) FROM account_billing WHERE user_id=$1)::int AS billing',
      [customer.user.id],
    ),
  );
  expect(retained.rows[0]).toEqual({ pro: 0, grants: 0, billing: 0 });
  await expect(management.setPro(operator, customer.user.id, true, 0)).rejects.toThrow('not_found');
  await expect(access.read(customer.user.id)).rejects.toThrow('account_closed');
});

it('joins by stable identity and distinguishes unadmitted users from admitted empty accounts', async () => {
  const customer = await account();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  expect(
    (
      await spaces.create({
        userId: customer.user.id,
        name: 'Synthetic',
        timezone: 'UTC',
        defaultLocale: 'en',
        baseAssetCode: 'EUR',
      })
    ).ok,
  ).toBe(true);
  identities[1] = { ...identities[1]!, email: 'changed@example.invalid' };
  identities.push({
    subject: randomUUID(),
    email: 'pending@example.invalid',
    name: null,
    registered_at: null,
    email_verified: false,
    enabled: true,
    internal: false,
  });
  await monitoring.refreshStatistics(operator);
  const result = await monitoring.search(operator, query);
  expect(result.summary).toMatchObject({
    registered: 3,
    admitted: 2,
    verified: 2,
    unknown_registration: 1,
  });
  const row = result.users.find((u) => u.user_id === customer.user.id)!;
  expect(row.email).toBe('changed@example.invalid');
  expect(row.has_space_membership).toBe(true);
  expect(row.last_app_login_at).not.toBeNull();
  expect(row.last_authenticated_request_at).not.toBeNull();
  expect(
    (await monitoring.search(operator, { ...query, search: 'pending@example.invalid' })).users[0],
  ).toMatchObject({
    user_id: null,
    first_app_entry_at: null,
    last_app_login_at: null,
    has_space_membership: false,
    usage: null,
  });
  const audit = await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "SELECT operator_user_id, returned_count FROM operator_read_audit WHERE action='directory.read'",
    ),
  );
  expect(audit.rows).toEqual(
    Array.from({ length: 2 }, () => ({ operator_user_id: operator!.userId, returned_count: 1 })),
  );
  await expect(
    runtime.db.selectFrom('operator_read_audit').selectAll().execute(),
  ).rejects.toThrow();
  expect(await runtime.db.selectFrom('financial_space_members').select('id').execute()).toEqual([]);
});
it('rejects anonymous, local owner and non-operator but allows an operator without recent OTP', async () => {
  await expect(monitoring.search(undefined, query)).rejects.toThrow('authentication_required');
  await expect(
    monitoring.search({ ...operator!, identityIssuer: 'https://local.synthetic.invalid' }, query),
  ).rejects.toThrow('insufficient_scope');
  const ordinary = await account();
  await expect(monitoring.search(ordinary.session, query)).rejects.toThrow('insufficient_scope');
  vi.mocked(provider.operatorDirectory!.authorize).mockResolvedValue(true);
  expect((await monitoring.access(ordinary.session)).access_expires_at).not.toBeNull();
  await expect(monitoring.search(ordinary.session, query)).resolves.toBeDefined();
  expect(provider.operatorDirectory!.find).toHaveBeenCalled();
  expect(provider.operatorDirectory!.users).not.toHaveBeenCalled();
});
it('rechecks session revocation and role after waiting on the provider snapshot', async () => {
  vi.mocked(provider.operatorDirectory!.find!).mockImplementation(async () => {
    await revokeSession(runtime.db, operator!.sessionId);
    return identities[1] ?? identities[0]!;
  });
  await expect(monitoring.search(operator, query)).rejects.toThrow('authentication_required');
  const audit = await withSuperuser(database.superuserUrl, (client) =>
    client.query<{ n: number }>('SELECT count(*)::int AS n FROM operator_read_audit'),
  );
  expect(audit.rows[0]?.n).toBe(0);
});
it('refuses changed operator roles and audit write failures', async () => {
  vi.mocked(provider.operatorDirectory!.authorize)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  await expect(monitoring.search(operator, query)).rejects.toThrow('insufficient_scope');
  vi.mocked(provider.operatorDirectory!.authorize).mockResolvedValue(true);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query('REVOKE INSERT ON operator_read_audit FROM valtally_runtime'),
  );
  try {
    await expect(monitoring.search(operator, query)).rejects.toThrow();
  } finally {
    await withSuperuser(database.superuserUrl, (client) =>
      client.query('GRANT INSERT ON operator_read_audit TO valtally_runtime'),
    );
  }
});
it('does not turn sensitive reauthentication into a new app sign-in', async () => {
  const first = await monitoring.search(operator, {
    ...query,
    cohort: 'all',
    search: identities[0]!.subject,
  });
  const old = first.users.find((u) => u.user_id === operator!.userId)!.last_app_login_at;
  const identity = identities[0]!;
  const federated = createFederatedAccess(runtime.db, issuer);
  const renewed = await federated.reauthenticate(
    {
      issuer,
      subject: identity.subject,
      providerSessionId: randomUUID(),
      authenticatedAt: Math.floor(Date.now() / 1000),
      confirmedAt: Math.floor(Date.now() / 1000),
    },
    operator!.sessionId,
    operator!.userId,
  );
  operator = await authenticateSession(runtime.db, renewed.sessionToken);
  const second = await monitoring.search(operator, {
    ...query,
    cohort: 'all',
    search: identities[0]!.subject,
  });
  expect(second.users.find((u) => u.user_id === operator!.userId)!.last_app_login_at).toBe(old);
});

it('allows stale confirmation but refuses absolute session expiry reached during the provider read', async () => {
  vi.mocked(provider.operatorDirectory!.find!).mockImplementationOnce(async () => {
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "UPDATE sessions SET recent_identity_authenticated_at = clock_timestamp() - interval '16 minutes' WHERE id = $1",
        [operator!.sessionId],
      ),
    );
    return identities[1] ?? identities[0]!;
  });
  await expect(monitoring.search(operator, query)).resolves.toBeDefined();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      'UPDATE sessions SET recent_identity_authenticated_at = clock_timestamp() WHERE id = $1',
      [operator!.sessionId],
    ),
  );
  vi.mocked(provider.operatorDirectory!.find!).mockImplementationOnce(async () => {
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        "UPDATE sessions SET absolute_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
        [operator!.sessionId],
      ),
    );
    return identities[1] ?? identities[0]!;
  });
  await expect(monitoring.search(operator, query)).rejects.toThrow('authentication_required');
});

it('counts active member spaces and separates financial services, effective modules and actor-owned connections', async () => {
  const customer = await account();
  const other = await account();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const makeSpace = async (userId: string) => {
    const result = await spaces.create({
      userId,
      name: 'Synthetic',
      timezone: 'UTC',
      defaultLocale: 'en',
      baseAssetCode: 'EUR',
    });
    if (!result.ok) throw new Error('space fixture');
    return result.space;
  };
  const own = await makeSpace(customer.user.id);
  const foreign = await makeSpace(other.user.id);
  monitoring = createOperatorMonitoring(runtime.db, provider, [
    { id: 'default-on', defaultEnabled: true },
    { id: 'default-unchanged', defaultEnabled: true },
    { id: 'optional', defaultEnabled: false },
  ]);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      'INSERT INTO financial_space_members(financial_space_id,user_id) VALUES ($1,$2)',
      [own.id, other.user.id],
    );
    await client.query(
      `INSERT INTO user_plugins(user_id,plugin_id,enabled) VALUES ($1,'default-on',false),($1,'optional',true),($1,'uninstalled',true),($2,'optional',false)`,
      [customer.user.id, other.user.id],
    );
    for (const space of [own, foreign]) {
      await client.query(
        `INSERT INTO accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id,archived_at)
        VALUES ($1,$3,'Synthetic active','generic','asset','single_asset',$4,NULL),($2,$3,'Synthetic archived','generic','asset','single_asset',$4,now())`,
        [randomUUID(), randomUUID(), space.id, space.baseAsset.id],
      );
      await client.query(
        `INSERT INTO financial_services(id,financial_space_id,name,provider,kind,archived)
        VALUES ($1,$3,'Synthetic active','synthetic','bank',false),($2,$3,'Synthetic archived','synthetic','bank',true)`,
        [randomUUID(), randomUUID(), space.id],
      );
    }
    for (const actor of [customer.user.id, other.user.id]) {
      const credential = randomUUID();
      await client.query(
        `INSERT INTO bank_provider_credentials(id,financial_space_id,owner_user_id,provider,ownership,name,secret_envelope)
        VALUES ($1,$2,$3,'simplefin','byo','Synthetic',repeat('x',40))`,
        [credential, own.id, actor],
      );
      for (const status of ['connected', 'disconnected']) {
        await client.query(
          `INSERT INTO bank_connections(id,financial_space_id,owner_user_id,credential_id,institution_name,institution_country,status,session_envelope,valid_until)
          VALUES ($1,$2,$3,$4,'Synthetic','FR',$5,'synthetic',now()-interval '1 day')`,
          [randomUUID(), own.id, actor, credential, status],
        );
      }
    }
  });
  const read = async () =>
    (await monitoring.search(operator, query)).users.find(
      (user) => user.user_id === customer.user.id,
    )!.usage;
  expect(await read()).toEqual({
    active_spaces: 1,
    operations: 0,
    accounts: 1,
    financial_services: 1,
    owned_spaces: 1,
    owned_operations: 0,
    owned_accounts: 1,
    owned_financial_services: 1,
    enabled_modules: 2,
    bank_connections: 2,
  });
  const invited = (
    await monitoring.search(operator, { ...query, search: other.user.id })
  ).users.find((user) => user.user_id === other.user.id)!;
  expect(invited.usage).toMatchObject({
    active_spaces: 2,
    accounts: 2,
    financial_services: 2,
    owned_spaces: 1,
    owned_accounts: 1,
    owned_financial_services: 1,
  });
  const snapshot = (await monitoring.refreshStatistics(operator)).statistics;
  expect(snapshot.counts).toMatchObject({
    registered: 3,
    admitted: 3,
    active_spaces: 2,
    accounts: 2,
    financial_services: 2,
    bank_connections: 4,
  });
  const enumerations = vi.mocked(provider.operatorDirectory!.users).mock.calls.length;
  expect((await monitoring.statistics(operator)).statistics).toEqual(snapshot);
  expect(vi.mocked(provider.operatorDirectory!.users).mock.calls.length).toBe(enumerations);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query('REVOKE INSERT ON operator_read_audit FROM valtally_runtime'),
  );
  try {
    await expect(monitoring.refreshStatistics(operator)).rejects.toThrow();
  } finally {
    await withSuperuser(database.superuserUrl, (client) =>
      client.query('GRANT INSERT ON operator_read_audit TO valtally_runtime'),
    );
  }
  expect((await monitoring.statistics(operator)).statistics).toEqual(snapshot);
  // Shared-space RLS still denies another member's connector records.
  expect(
    await withTenantContext(
      runtime.db,
      { actorId: customer.user.id, financialSpaceId: own.id },
      (trx) => readBankConnectionCount(trx, own.id, other.user.id),
    ),
  ).toBe('0');
  await withSuperuser(database.superuserUrl, (client) =>
    client.query('INSERT INTO financial_space_members(financial_space_id,user_id) VALUES ($1,$2)', [
      foreign.id,
      customer.user.id,
    ]),
  );
  expect(await read()).toMatchObject({
    active_spaces: 2,
    accounts: 2,
    financial_services: 2,
    bank_connections: 2,
    owned_spaces: 1,
    owned_accounts: 1,
    owned_financial_services: 1,
  });
  await withSuperuser(database.superuserUrl, (client) =>
    client.query('UPDATE financial_spaces SET archived_at=now() WHERE id=$1', [foreign.id]),
  );
  expect(await read()).toMatchObject({ active_spaces: 1, accounts: 1, financial_services: 1 });
  expect(await runtime.db.selectFrom('bank_connections').select('id').execute()).toEqual([]);
});

it('refuses usage and audit release when a discovered membership is removed during counting', async () => {
  const customer = await account();
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const created = await spaces.create({
    userId: customer.user.id,
    name: 'Synthetic',
    timezone: 'UTC',
    defaultLocale: 'en',
    baseAssetCode: 'EUR',
  });
  if (!created.ok) throw new Error('space fixture');
  const other = await account();
  const shared = await spaces.create({
    userId: other.user.id,
    name: 'Synthetic shared space',
    timezone: 'UTC',
    defaultLocale: 'en',
    baseAssetCode: 'EUR',
  });
  if (!shared.ok) throw new Error('shared space fixture');
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "INSERT INTO financial_space_members (financial_space_id, user_id, role) VALUES ($1, $2, 'editor')",
      [shared.space.id, customer.user.id],
    ),
  );
  const original = ledgerUsage.readLedgerUsage;
  let removed = false;
  vi.spyOn(ledgerUsage, 'readLedgerUsage').mockImplementation(async (trx, spaceId) => {
    const counts = await original(trx, spaceId);
    if (spaceId !== created.space.id || removed) return counts;
    removed = true;
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(
        'DELETE FROM financial_space_members WHERE financial_space_id=$1 AND user_id=$2',
        [shared.space.id, customer.user.id],
      ),
    );
    return counts;
  });
  await expect(monitoring.search(operator, query)).rejects.toThrow('operator_usage_unavailable');
  expect(removed).toBe(true);
  const audit = await withSuperuser(database.superuserUrl, (client) =>
    client.query<{ n: number }>('SELECT count(*)::int AS n FROM operator_read_audit'),
  );
  expect(audit.rows[0]?.n).toBe(0);
});
