import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createBillingService } from '../../src/access/billing.js';
import type { BillingProvider } from '../../billing-provider.js';
import { createInvitations } from '../../src/access/invitations.js';
import { createAccountDeletion } from '../../src/access/account-deletion.js';
import { createFederatedAccess } from '../../src/access/federation.js';
import {
  issueSession,
  authenticateSession,
  type AuthenticatedSession,
} from '../../src/access/sessions.js';
import { createSpacesService } from '../../src/access/spaces.js';
import { createAssetsService } from '../../src/assets/service.js';
import { createAuditWriter } from '../../src/audit/service.js';
import { createOutboxWriter } from '../../src/events/outbox.js';
import { createMutationResults } from '../../src/commands/results.js';
import { createAccountOpeningsService } from '../../src/ledger/openings.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { saveProperty } from '../../src/property/objects.js';
import { withTenantContext } from '../../src/tenancy.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
import type { IdentityProvider } from '../../identity-provider.js';
const silent = { error() {} };
let database: TestDatabase;
let runtime: Database;
let actor: AuthenticatedSession;
let sessionToken: string;
let owner: string;
let other: string;
let space: string;
let asset: string;
let account: string;
let masterKey: Buffer;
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
  owner = randomUUID();
  other = randomUUID();
  space = randomUUID();
  asset = randomUUID();
  account = randomUUID();
  masterKey = randomBytes(32);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('BEGIN');
    await client.query(
      "INSERT INTO users(id,username,password_hash,is_owner) VALUES($1,'synthetic-owner','$argon2id$synthetic',true),($2,'synthetic-member','$argon2id$synthetic',false)",
      [owner, other],
    );
    await client.query(
      "INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'EUR','fiat',2,2)",
      [asset, space],
    );
    await client.query(
      "INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale) VALUES($1,'Synthetic personal space',$2,'UTC','en')",
      [space, asset],
    );
    await client.query(
      "INSERT INTO financial_space_members(financial_space_id,user_id,role) VALUES($1,$2,'owner')",
      [space, owner],
    );
    await client.query(
      "INSERT INTO accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id) VALUES($1,$2,'Synthetic asset','generic','asset','single_asset',$3)",
      [account, space, asset],
    );
    await client.query('COMMIT');
  });
  const credentials = await issueSession(runtime.db, owner);
  sessionToken = credentials.sessionToken;
  actor = (await authenticateSession(runtime.db, sessionToken))!;
});
afterEach(async () => {
  masterKey.fill(0);
  await runtime.close();
  await database.drop();
});
async function opening() {
  const assets = createAssetsService();
  const openings = createAccountOpeningsService({
    db: runtime.db,
    spaces: createSpacesService({ db: runtime.db, assets }),
    assets,
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
    masterKey,
  });
  const command = { amount: { assetId: asset, quantity: '12.34' }, effectiveDate: '2026-10-03' };
  const preview = await openings.preview({
    actorId: owner,
    financialSpaceId: space,
    accountId: account,
    command,
  });
  if (!preview.ok || !preview.result.receipt) throw new Error('synthetic opening refused');
  expect(
    (
      await openings.commit({
        actorId: owner,
        financialSpaceId: space,
        accountId: account,
        command: preview.result.command,
        receipt: preview.result.receipt,
        idempotencyKey: 'synthetic-deletion-opening',
      })
    ).ok,
  ).toBe(true);
}
it('keeps ordinary Ledger deletion forbidden, but atomically erases a sole-owned tenant with posted history', async () => {
  await opening();
  await withTenantContext(runtime.db, { actorId: owner, financialSpaceId: space }, (trx) =>
    saveProperty(
      trx,
      createSpacesService({ db: runtime.db, assets: createAssetsService() }),
      {
        actorId: owner,
        financialSpaceId: space,
        id: randomUUID(),
        expectedVersion: 0,
        idempotencyKey: 'erased-object',
      },
      {
        name: 'House',
        category: 'real_estate',
        icon: 'house',
        asset_id: asset,
        effective_date: '2020-01-01',
        quantity: '250',
      },
      { mechanism: 'owner_session' },
    ),
  );
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "WITH installed AS (INSERT INTO user_plugins(user_id,plugin_id,enabled) VALUES($1,'synthetic-plugin',true) RETURNING user_id,plugin_id,version,enabled) INSERT INTO user_plugin_events(user_id,plugin_id,version,enabled) SELECT user_id,plugin_id,version,enabled FROM installed",
      [owner],
    ),
  );
  await withSuperuser(database.superuserUrl, async (client) => {
    await expect(
      client.query('DELETE FROM postings WHERE financial_space_id=$1', [space]),
    ).rejects.toMatchObject({ code: '23514' });
  });
  const deletion = createAccountDeletion(runtime.db);
  expect(await deletion.erase(actor)).toEqual({ status: 'deleted' });
  expect(await authenticateSession(runtime.db, sessionToken)).toBeUndefined();
  await withSuperuser(database.superuserUrl, async (client) => {
    for (const table of [
      'financial_spaces',
      'assets',
      'accounts',
      'journal_entries',
      'journal_entry_revisions',
      'postings',
      'property_objects',
      'property_owners',
      'property_valuations',
      'audit_events',
      'outbox_events',
      'mutation_results',
    ]) {
      const column = table === 'financial_spaces' ? 'id' : 'financial_space_id';
      expect(
        (
          await client.query<{ total: string }>(
            `SELECT count(*)::text AS total FROM ${table} WHERE ${column}=$1`,
            [space],
          )
        ).rows[0]?.total,
      ).toBe('0');
    }
    expect(
      (
        await client.query('SELECT username,password_hash,deleted_at FROM users WHERE id=$1', [
          owner,
        ])
      ).rows[0],
    ).toMatchObject({ password_hash: null, deleted_at: expect.any(Date) as unknown });
    expect(
      (await client.query('SELECT action FROM identity_audit_events WHERE user_id=$1', [owner]))
        .rows,
    ).toEqual([{ action: 'account.deleted' }]);
    expect(
      (
        await client.query<{ allowed: boolean }>(
          "SELECT has_table_privilege('valtally_runtime','financial_spaces','DELETE') AS allowed",
        )
      ).rows[0]?.allowed,
    ).toBe(false);
  });
});
it('blocks shared owners until a confirmed transfer and preserves postings when a departed editor deletes their account', async () => {
  await opening();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "INSERT INTO financial_space_members(financial_space_id,user_id,role) VALUES($1,$2,'editor')",
      [space, other],
    ),
  );
  const deletion = createAccountDeletion(runtime.db);
  await expect(deletion.erase(actor)).rejects.toMatchObject({
    code: 'account_deletion_transfer_required',
  });
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE sessions SET recent_password_authenticated_at=now()-interval '1 hour' WHERE id=$1",
      [actor.sessionId],
    ),
  );
  expect(await deletion.transfer(actor, space, other)).toEqual({ status: 'transferred' });
  await expect(deletion.erase(actor)).rejects.toMatchObject({
    code: 'recent_authentication_required',
  });
  await withSuperuser(database.superuserUrl, (client) =>
    client.query('UPDATE sessions SET recent_password_authenticated_at=now() WHERE id=$1', [
      actor.sessionId,
    ]),
  );
  expect(await deletion.erase(actor)).toEqual({ status: 'deleted' });
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query<{ total: string }>(
          'SELECT count(*)::text AS total FROM postings WHERE financial_space_id=$1',
          [space],
        )
      ).rows[0]?.total,
    ).toBe('2');
    expect(
      (
        await client.query(
          'SELECT role,departed_at FROM financial_space_members WHERE financial_space_id=$1 AND user_id=$2',
          [space, owner],
        )
      ).rows[0],
    ).toMatchObject({ role: 'editor', departed_at: expect.any(Date) as unknown });
    expect(
      (
        await client.query<{ role: string }>(
          'SELECT role FROM financial_space_members WHERE financial_space_id=$1 AND user_id=$2',
          [space, other],
        )
      ).rows[0]?.role,
    ).toBe('owner');
  });
  await withTenantContext(runtime.db, { actorId: owner, financialSpaceId: space }, async (trx) => {
    expect(
      await trx
        .selectFrom('financial_space_members')
        .select('user_id')
        .where('user_id', '=', owner)
        .execute(),
    ).toEqual([]);
  });
});
it('account-erasure-worker-tenant-isolation', async () => {
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE sessions SET recent_password_authenticated_at=now()-interval '1 hour' WHERE id=$1",
      [actor.sessionId],
    ),
  );
  await expect(createAccountDeletion(runtime.db).erase(actor)).rejects.toMatchObject({
    code: 'recent_authentication_required',
  });
  const issuer = 'https://identity.synthetic.invalid/realm';
  const identity = {
    issuer,
    subject: 'synthetic-subject',
    providerSessionId: randomUUID(),
    authenticatedAt: Math.floor(Date.now() / 1000),
    confirmedAt: Math.floor(Date.now() / 1000),
  };
  const federated = createFederatedAccess(runtime.db, issuer);
  const signed = await federated.signIn(identity);
  const hosted = (await authenticateSession(runtime.db, signed.credentials.sessionToken))!;
  const remove = vi
    .fn<NonNullable<IdentityProvider['deleteAccount']>>()
    .mockRejectedValueOnce(new Error('synthetic-unavailable'))
    .mockResolvedValue(undefined);
  const deletion = createAccountDeletion(runtime.db, {
    issuer,
    deleteAccount: remove,
  } as unknown as IdentityProvider);
  await expect(deletion.erase(hosted)).rejects.toMatchObject({
    code: 'recent_authentication_required',
  });
  const confirmed = await federated.reauthenticate(identity, hosted.sessionId, signed.user.id);
  const reauthenticated = (await authenticateSession(runtime.db, confirmed.sessionToken))!;
  expect(await deletion.erase(reauthenticated)).toEqual({ status: 'pending' });
  await expect(federated.signIn(identity)).rejects.toThrow('identity_session_revoked');
  await deletion.completePending();
  await deletion.completePending();
  expect(remove).toHaveBeenCalledTimes(2);
  await withTenantContext(runtime.db, { actorId: owner }, async (trx) => {
    expect(
      await trx
        .selectFrom('account_deletion_jobs')
        .select('user_id')
        .where('user_id', '=', signed.user.id)
        .execute(),
    ).toEqual([]);
  });
  expect(await authenticateSession(runtime.db, sessionToken)).toBeDefined();
  await withTenantContext(runtime.db, { actorId: signed.user.id }, async (trx) => {
    const job = await trx
      .selectFrom('account_deletion_jobs')
      .selectAll()
      .where('user_id', '=', signed.user.id)
      .executeTakeFirstOrThrow();
    expect(job).toMatchObject({
      issuer: null,
      subject: null,
      completed_at: expect.any(Date) as unknown,
    });
  });
});

it('blocks uncertain provisioning, open checkout and provider-active billing before any erasure', async () => {
  const read = vi.fn<BillingProvider['read']>().mockResolvedValue({
    subscriptionId: 'sub_synthetic',
    status: 'active',
    paidUntil: null,
    cancelAtPeriodEnd: false,
  });
  const checkoutState = vi
    .fn<BillingProvider['checkoutState']>()
    .mockResolvedValue({ status: 'open', url: null });
  const remove = vi
    .fn<NonNullable<BillingProvider['deleteCustomer']>>()
    .mockResolvedValue(undefined);
  const billing = createBillingService(runtime.db, {
    apiVersion: 1,
    price: { id: 'price_synthetic', amount: '50', currency: 'EUR', interval: 'year' },
    read,
    checkoutState,
    deleteCustomer: remove,
  } as unknown as BillingProvider);
  const deletion = createAccountDeletion(runtime.db, undefined, billing);
  await withSuperuser(database.superuserUrl, (client) =>
    client.query("INSERT INTO account_billing(user_id,price_id) VALUES($1,'price_synthetic')", [
      owner,
    ]),
  );
  await expect(deletion.erase(actor)).rejects.toMatchObject({
    code: 'account_deletion_billing_active',
  });
  expect(read).not.toHaveBeenCalled();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query("UPDATE account_billing SET customer_id='cus_synthetic' WHERE user_id=$1", [
      owner,
    ]),
  );
  await expect(deletion.erase(actor)).rejects.toMatchObject({
    code: 'account_deletion_billing_active',
  });
  read.mockResolvedValue({
    subscriptionId: null,
    status: 'none',
    paidUntil: null,
    cancelAtPeriodEnd: false,
  });
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE account_billing SET checkout_attempt=gen_random_uuid(),checkout_started_at=now(),checkout_id='cs_test_synthetic' WHERE user_id=$1",
      [owner],
    ),
  );
  await expect(deletion.erase(actor)).rejects.toMatchObject({
    code: 'account_deletion_billing_active',
  });
  expect(await authenticateSession(runtime.db, sessionToken)).toBeDefined();
  expect(remove).not.toHaveBeenCalled();
  checkoutState.mockResolvedValue({ status: 'expired', url: null });
  expect(await deletion.erase(actor)).toEqual({ status: 'pending' });
  await deletion.completePending();
  expect(remove).toHaveBeenCalledWith('cus_synthetic');
});
it('refuses delayed token issuance after shared membership departure, without granting mutable user columns', async () => {
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "INSERT INTO financial_space_members(financial_space_id,user_id,role) VALUES($1,$2,'editor')",
      [space, other],
    ),
  );
  const deletion = createAccountDeletion(runtime.db);
  await deletion.transfer(actor, space, other);
  await deletion.erase(actor);
  await expect(
    withTenantContext(runtime.db, { actorId: owner, financialSpaceId: space }, (trx) =>
      trx
        .insertInto('personal_access_tokens')
        .values({
          financial_space_id: space,
          created_by: owner,
          public_prefix: 'syntheticprefix1',
          token_digest: randomBytes(32),
          scopes: ['accounts:read'],
        })
        .execute(),
    ),
  ).rejects.toMatchObject({ code: '23514' });
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query<{ allowed: boolean }>(
          "SELECT has_column_privilege('valtally_runtime','users','deleted_at','UPDATE') AS allowed",
        )
      ).rows[0]?.allowed,
    ).toBe(false);
  });
});

it('rechecks ownership after a concurrent transfer releases the actor lock', async () => {
  await opening();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "INSERT INTO financial_space_members(financial_space_id,user_id,role) VALUES($1,$2,'editor')",
      [space, other],
    ),
  );
  const credentials = await issueSession(runtime.db, other);
  const editor = (await authenticateSession(runtime.db, credentials.sessionToken))!;
  const deletion = createAccountDeletion(runtime.db);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('BEGIN');
    let pending: Promise<unknown> | undefined;
    try {
      // Match transfer's actor-before-space ordering instead of constructing an
      // artificial space -> actor cycle against account erasure.
      await client.query('SELECT id FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [
        [owner, other],
      ]);
      await client.query('SELECT id FROM financial_spaces WHERE id=$1 FOR UPDATE', [space]);
      const pid = (await client.query<{ id: number }>('SELECT pg_backend_pid() AS id')).rows[0]?.id;
      const result = deletion.erase(editor).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      pending = result;
      const deadline = Date.now() + 10_000;
      let waiting = false;
      while (Date.now() < deadline) {
        await client.query('SELECT pg_stat_clear_snapshot()');
        const blocked = await client.query<{ waiting: boolean }>(
          "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)) AND query LIKE '%valtally_lock_live_actor%') AS waiting",
          [pid],
        );
        if (blocked.rows[0]?.waiting) {
          waiting = true;
          break;
        }
      }
      expect(waiting).toBe(true);
      await client.query(
        "SELECT set_config('valtally.actor_id',$1,true),set_config('valtally.space_id',$2,true)",
        [owner, space],
      );
      expect(
        (
          await client.query<{ outcome: string }>(
            'SELECT valtally_transfer_space_owner($1,$2,$3,$4) AS outcome',
            [owner, actor.sessionId, space, other],
          )
        ).rows[0]?.outcome,
      ).toBe('transferred');
      await client.query('COMMIT');
      expect(await result).toMatchObject({ error: { code: 'account_deletion_transfer_required' } });
      expect(
        (
          await client.query<{ total: string }>(
            'SELECT count(*)::text AS total FROM postings WHERE financial_space_id=$1',
            [space],
          )
        ).rows[0]?.total,
      ).toBe('2');
      expect(
        (
          await client.query<{ role: string }>(
            'SELECT role FROM financial_space_members WHERE financial_space_id=$1 AND user_id=$2',
            [space, other],
          )
        ).rows[0]?.role,
      ).toBe('owner');
    } finally {
      await client.query('ROLLBACK');
      await pending;
    }
  });
});

it('clears retained bank and crypto secrets after access was revoked, without erasing the shared ledger', async () => {
  await opening();
  const bank = randomUUID(),
    crypto = randomUUID();
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      "INSERT INTO financial_space_members(financial_space_id,user_id,role) VALUES($1,$2,'editor')",
      [space, other],
    );
    await client.query(
      "INSERT INTO bank_provider_credentials(id,financial_space_id,owner_user_id,provider,ownership,name,secret_envelope) VALUES($1,$2,$3,'simplefin','byo','Synthetic bank',repeat('x',40))",
      [bank, space, owner],
    );
    await client.query(
      "INSERT INTO crypto_connections(financial_space_id,id,owner_user_id,provider,name,kind,chain,exchange,account_identity,secret_envelope,next_sync_at,snapshot) VALUES($1,$2,$3,'ccxt','Synthetic exchange','exchange','exchange:synthetic','synthetic','synthetic-account',repeat('x',40),now(),'{}')",
      [space, crypto, owner],
    );
  });
  const deletion = createAccountDeletion(runtime.db);
  await deletion.transfer(actor, space, other);
  const otherCredentials = await issueSession(runtime.db, other);
  const newOwner = (await authenticateSession(runtime.db, otherCredentials.sessionToken))!;
  const invitations = createInvitations(runtime.db, undefined);
  const grant = (await invitations.list(other, space)).members.find(
    (member) => member.user_id === owner,
  )!.access_id;
  await invitations.revokeMember(other, newOwner.sessionId, space, owner, grant);
  const before = await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query<{ secret_envelope: string | null }>(
          'SELECT secret_envelope FROM bank_provider_credentials WHERE id=$1',
          [bank],
        )
      ).rows[0]!.secret_envelope,
    ).not.toBeNull();
    expect(
      (
        await client.query<{ secret_envelope: string | null }>(
          'SELECT secret_envelope FROM crypto_connections WHERE id=$1',
          [crypto],
        )
      ).rows[0]!.secret_envelope,
    ).not.toBeNull();
    const membership = await client.query<{ id: string; departed_at: Date | null }>(
      'SELECT id,departed_at FROM financial_space_members WHERE financial_space_id=$1 AND user_id=$2',
      [space, owner],
    );
    const revisions = await client.query(
      'SELECT * FROM journal_entry_revisions WHERE financial_space_id=$1 ORDER BY id',
      [space],
    );
    const postings = await client.query(
      'SELECT * FROM postings WHERE financial_space_id=$1 ORDER BY id',
      [space],
    );
    return { membership: membership.rows[0], revisions: revisions.rows, postings: postings.rows };
  });
  // The service enters only actor context: departed membership discovery cannot
  // depend on a space selected by the browser or a previous pooled transaction.
  expect(await deletion.erase(actor)).toEqual({ status: 'deleted' });
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query(
          'SELECT secret_envelope,revoked_at IS NOT NULL AS revoked FROM bank_provider_credentials WHERE id=$1',
          [bank],
        )
      ).rows,
    ).toEqual([{ secret_envelope: null, revoked: true }]);
    expect(
      (
        await client.query(
          'SELECT secret_envelope,revoked_at IS NOT NULL AS revoked,next_sync_at,snapshot FROM crypto_connections WHERE id=$1',
          [crypto],
        )
      ).rows,
    ).toEqual([{ secret_envelope: null, revoked: true, next_sync_at: null, snapshot: null }]);
    expect(
      (
        await client.query(
          'SELECT id,departed_at FROM financial_space_members WHERE financial_space_id=$1 AND user_id=$2',
          [space, owner],
        )
      ).rows[0],
    ).toEqual(before.membership);
    expect(
      (
        await client.query<Record<string, unknown>>(
          'SELECT * FROM journal_entry_revisions WHERE financial_space_id=$1 ORDER BY id',
          [space],
        )
      ).rows,
    ).toEqual(before.revisions);
    expect(
      (
        await client.query('SELECT * FROM postings WHERE financial_space_id=$1 ORDER BY id', [
          space,
        ])
      ).rows,
    ).toEqual(before.postings);
    expect(
      (await client.query('SELECT id FROM financial_spaces WHERE id=$1', [space])).rows,
    ).toEqual([{ id: space }]);
  });
});
