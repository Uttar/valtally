import { randomUUID } from 'node:crypto';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type Selectable,
} from 'kysely';
import { expect, it, vi } from 'vitest';
import type { DatabaseSchema } from '../../src/database.js';
import type { IntegrationDefinition, ResolvedIntegration } from '../../integration-settings.js';
import { createAccountDeletion } from '../../src/access/account-deletion.js';
import type { BillingService } from '../../src/access/billing.js';
import { createInvitations } from '../../src/access/invitations.js';
import { createIntegrationVault } from '../../src/access/integration-vault.js';
import { createIntegrationSettings } from '../../src/access/integration-settings.js';
import { createIntegrationAdministration } from '../../src/access/integration-administration.js';
import { registerCryptoIntegrations } from '../../src/plugins/crypto/integration-settings.js';
import type { CryptoAsset } from '../../src/ingestion/crypto/model.js';

const masterKey = Buffer.alloc(32, 71);
const definition: IntegrationDefinition = {
  id: 'synthetic',
  name: { en: 'Synthetic', ru: 'Синтетический', fr: 'Synthétique' },
  fields: [
    { key: 'api_key', label: { en: 'Key', ru: 'Ключ', fr: 'Clé' }, secret: true, required: true },
    {
      key: 'plan',
      label: { en: 'Plan', ru: 'Тариф' },
      secret: false,
      required: true,
      options: ['demo', 'pro'],
    },
  ],
  environment: () => Promise.resolve({ api_key: 'synthetic-environment-secret', plan: 'demo' }),
  validate: async () => {},
};
async function fixture(deletion = false) {
  let inTransaction = false;
  let saved: Selectable<DatabaseSchema['server_integrations']> | undefined;
  let authorized = true,
    recent = true;
  const queries: CompiledQuery[] = [];
  const driver = new DummyDriver(),
    connection = await driver.acquireConnection();
  connection.executeQuery = <R>(query: CompiledQuery) => {
    queries.push(query);
    if (deletion) {
      if (
        query.sql.includes('from "space_billing"') ||
        query.sql.includes('from "payer_billing_history"')
      )
        return Promise.resolve({ rows: [] });
      if (query.sql.includes('from "account_billing"'))
        return Promise.resolve({
          rows: [
            { customer_id: 'cus_synthetic', checkout_id: null, checkout_attempt: null },
          ] as R[],
        });
      if (query.sql.startsWith('update "account_billing"')) return Promise.resolve({ rows: [] });
      if (query.sql.includes('pg_advisory_xact_lock')) return Promise.resolve({ rows: [] });
      if (query.sql.includes('valtally_delete_account'))
        return Promise.resolve({ rows: [{ outcome: 'deleted' }] as R[] });
    }
    if (query.sql.includes('valtally_lock_live_actor'))
      return Promise.resolve({ rows: [{ live: authorized }] as R[] });
    if (query.sql.includes('set_config')) return Promise.resolve({ rows: [] });
    if (query.sql.includes('from "server_integrations"'))
      return Promise.resolve({ rows: (saved ? [saved] : []) as R[] });
    if (query.sql.includes('from "sessions"'))
      return Promise.resolve({
        rows: (authorized
          ? [{ id: randomUUID(), recent, access_expires_at: new Date(Date.now() + 3600000) }]
          : []) as R[],
      });
    if (query.sql.includes('from "users"'))
      return Promise.resolve({ rows: [{ identity_subject: 'synthetic-subject' }] as R[] });
    if (query.sql.startsWith('SET LOCAL')) return Promise.resolve({ rows: [] });
    return Promise.reject(new Error('Unexpected SQL in read-only smoke fixture'));
  };
  driver.beginTransaction = () => {
    inTransaction = true;

    return Promise.resolve();
  };
  driver.commitTransaction = () => {
    inTransaction = false;

    return Promise.resolve();
  };
  driver.rollbackTransaction = () => {
    inTransaction = false;

    return Promise.resolve();
  };
  let acquisitions = 0;
  driver.acquireConnection = () => {
    acquisitions++;
    return Promise.resolve(connection);
  };
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (value) => new PostgresIntrospector(value),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const settings = createIntegrationSettings(db, masterKey),
    resolve = settings.registry.register(definition);
  return {
    db,
    settings,
    resolve,
    queries,
    acquisitions: () => acquisitions,
    inTransaction: () => inTransaction,
    deny: () => {
      authorized = false;
    },
    expire: () => {
      recent = false;
    },
    save: (value: typeof saved) => {
      saved = value;
    },
  };
}
it('authenticates ciphertext against the integration and revision and rejects tampering', () => {
  const vault = createIntegrationVault(masterKey),
    values = { api_key: 'synthetic-private-key' };
  const encrypted = vault.seal('coingecko', 1, values);
  expect(encrypted).not.toContain(values.api_key);
  expect(vault.open('coingecko', 1, encrypted)).toEqual(values);
  for (const [id, version, envelope] of [
    ['helius', 1, encrypted],
    ['coingecko', 2, encrypted],
    ['coingecko', 1, encrypted + 'A'],
  ] as const)
    expect(() => vault.open(id, version, envelope)).toThrow('integration_secret_unavailable');
});
it('returns only secret presence, resolves new revisions and preserves omitted credentials', async () => {
  const f = await fixture();
  try {
    expect(JSON.stringify(await f.settings.list(f.db))).not.toContain(
      'synthetic-environment-secret',
    );
    const initial = await f.resolve();
    expect(initial).toMatchObject({ mode: 'environment', version: 0 });
    const encrypted = createIntegrationVault(masterKey).seal('synthetic', 1, {
      api_key: 'synthetic-stored-secret',
      plan: 'pro',
    });
    f.save({
      integration_id: 'synthetic',
      version: 1,
      mode: 'configured',
      ciphertext: encrypted,
      updated_at: new Date(),
    });
    expect((await f.resolve()).values?.['api_key']).toBe('synthetic-stored-secret');
    const metadata = await f.settings.list(f.db);
    expect(JSON.stringify(metadata)).not.toContain('synthetic-stored-secret');
    expect(metadata.integrations[0]?.fields[0]).toMatchObject({
      secret: true,
      label: { en: 'Key', ru: 'Ключ', fr: 'Clé' },
      value: null,
      configured: true,
    });
    const prepared = await f.settings.prepare(
      f.db,
      'synthetic',
      { mode: 'configured', values: { plan: 'demo' } },
      1,
    );
    expect(prepared.values).toEqual({ api_key: 'synthetic-stored-secret', plan: 'demo' });
    await expect(
      f.settings.prepare(f.db, 'synthetic', { mode: 'configured', values: {} }, 0),
    ).rejects.toMatchObject({ code: 'precondition_failed' });
    for (const values of [{ api_key: '' }, { arbitrary_env: 'refused' }, { plan: 'unknown' }])
      await expect(
        f.settings.prepare(f.db, 'synthetic', { mode: 'configured', values }, 1),
      ).rejects.toMatchObject({ code: 'validation_failed' });
    f.save({
      integration_id: 'synthetic',
      version: 2,
      mode: 'disabled',
      ciphertext: null,
      updated_at: new Date(),
    });
    expect(await f.resolve()).toEqual({ mode: 'disabled', version: 2, values: null });
    f.save({
      integration_id: 'synthetic',
      version: 3,
      mode: 'environment',
      ciphertext: null,
      updated_at: new Date(),
    });
    expect(await f.resolve()).toMatchObject({
      mode: 'environment',
      version: 3,
      values: initial.values,
    });
  } finally {
    await f.db.destroy();
  }
});
it('requires local instance ownership, a live session and recent authentication', async () => {
  const f = await fixture(),
    session = { userId: randomUUID(), sessionId: randomUUID(), csrfTokenHash: 'synthetic' };
  const admin = createIntegrationAdministration(f.db, undefined, f.settings);
  try {
    await expect(admin.list(undefined)).rejects.toMatchObject({ code: 'authentication_required' });
    await expect(
      admin.list({ ...session, identityIssuer: 'https://foreign.invalid' }),
    ).rejects.toMatchObject({ code: 'insufficient_scope' });
    await admin.list(session);
    const query = f.queries.find((value) => value.sql.includes('from "sessions"'))!;
    expect(query.sql).toContain('for share of "sessions"');
    expect(query.sql).toContain('"users"."is_owner" =');
    expect(query.sql).toContain('"sessions"."identity_issuer" is null');
    expect(query.sql).toContain('"sessions"."revoked_at" is null');
    expect(query.sql).toContain('"users"."deleted_at" is null');
    expect(query.parameters).toContain(session.userId);
    f.expire();
    await expect(
      admin.write(session, 'synthetic', { mode: 'disabled', values: {} }, 0),
    ).rejects.toBeInstanceOf(Error);
    expect(f.queries.some((value) => value.sql.startsWith('insert'))).toBe(false);
    f.deny();
    expect(await admin.available(session)).toBe(false);
    await expect(admin.list(session)).rejects.toMatchObject({ code: 'insufficient_scope' });
  } finally {
    await f.db.destroy();
  }
});
it('rechecks hosted operator authority and never substitutes local owner authority', async () => {
  const f = await fixture();
  const authorize = vi.fn(() => Promise.resolve(true));
  const provider = {
    issuer: 'https://identity.synthetic.invalid',
    operatorDirectory: { authorize },
  } as unknown as import('../../identity-provider.js').IdentityProvider;
  const session = {
    userId: randomUUID(),
    sessionId: randomUUID(),
    csrfTokenHash: 'synthetic',
    identityIssuer: provider.issuer,
  };
  const admin = createIntegrationAdministration(f.db, provider, f.settings);
  try {
    await admin.list(session);
    const transaction = f.queries.findIndex((query) => query.sql.startsWith('SET LOCAL'));
    const actorLock = f.queries.findIndex(
      (query, index) => index > transaction && query.sql.includes('valtally_lock_live_actor'),
    );
    const sessionLock = f.queries.findIndex(
      (query, index) => index > transaction && query.sql.includes('from "sessions"'),
    );
    expect(actorLock).toBeGreaterThan(transaction);
    expect(sessionLock).toBeGreaterThan(actorLock);
    const unavailable = new Error('synthetic directory outage');
    authorize.mockRejectedValueOnce(unavailable);
    await expect(admin.available(session)).rejects.toBe(unavailable);
    authorize.mockResolvedValue(false);
    await expect(admin.list(session)).rejects.toMatchObject({ code: 'insufficient_scope' });
    expect(authorize).toHaveBeenCalledTimes(3);
    await expect(
      admin.list({ ...session, identityIssuer: undefined } as unknown as typeof session),
    ).rejects.toMatchObject({ code: 'insufficient_scope' });
  } finally {
    await f.db.destroy();
  }
});
it('uses the latest CoinGecko key and stops calls when the integration is disabled', async () => {
  let current: ResolvedIntegration = {
    version: 1,
    mode: 'configured',
    values: { api_key: 'synthetic-first', plan: 'demo' },
  };
  const headers: string[] = [];
  const crypto = registerCryptoIntegrations(
    { register: () => () => Promise.resolve(current) },
    {
      fetch: (_url, init) => {
        headers.push(new Headers(init?.headers).get('x-cg-demo-api-key')!);
        return Promise.resolve(new Response('{"bitcoin":{"usd":1,"last_updated_at":1700000000}}'));
      },
    },
  );
  const asset: CryptoAsset = {
    id: 'synthetic:btc',
    chain: 'synthetic',
    contract_address: null,
    symbol: 'BTC',
    name: null,
    decimals: null,
    coingecko_id: 'bitcoin',
    logo_url: null,
  };
  await crypto.marketData().currentPrices([asset]);
  current = {
    version: 2,
    mode: 'configured',
    values: { api_key: 'synthetic-second', plan: 'demo' },
  };
  await crypto.marketData().currentPrices([asset]);
  expect(headers).toEqual(['synthetic-first', 'synthetic-second']);
  current = { version: 3, mode: 'disabled', values: null };
  await expect(crypto.marketData().currentPrices([asset])).rejects.toThrow();
  expect(headers).toHaveLength(2);
});

it('reads settings on the admitted transaction without acquiring a second pool connection', async () => {
  const f = await fixture();
  try {
    await f.db.transaction().execute(async (trx) => {
      const before = f.acquisitions();
      expect((await f.resolve(trx)).values?.['plan']).toBe('demo');
      expect(f.acquisitions()).toBe(before);
    });
  } finally {
    await f.db.destroy();
  }
});
it('keeps administration recoverable when an environment secret file is unavailable', async () => {
  const f = await fixture();
  try {
    f.settings.registry.register({
      ...definition,
      id: 'broken',
      environment: () => {
        return Promise.reject(new Error('private path'));
      },
    });
    const metadata = await f.settings.list(f.db);
    expect(metadata.integrations.find((item) => item.id === 'broken')?.configured).toBe(false);
    expect(JSON.stringify(metadata)).not.toContain('private path');
    const values = { api_key: 'replacement', plan: 'pro' };
    expect(
      (await f.settings.prepare(f.db, 'broken', { mode: 'configured', values }, 0)).values,
    ).toEqual(values);
    await expect(
      f.settings.prepare(f.db, 'broken', { mode: 'configured', values: {} }, 0),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  } finally {
    await f.db.destroy();
  }
});
it('does not admit or persist invitations when SMTP is unavailable', async () => {
  const f = await fixture();
  const sendSpaceInvitation = vi.fn();
  const provider = {
    sendSpaceInvitation,
    spaceInvitationAvailable: () => Promise.resolve(false),
  } as unknown as import('../../identity-provider.js').IdentityProvider;
  const invitations = createInvitations(f.db, provider);
  try {
    await expect(
      invitations.invite(randomUUID(), randomUUID(), randomUUID(), 'recipient@example.invalid'),
    ).rejects.toMatchObject({ code: 'invitation_unavailable' });
    await expect(
      invitations.resend(randomUUID(), randomUUID(), randomUUID()),
    ).rejects.toMatchObject({ code: 'invitation_unavailable' });
    expect(f.queries).toEqual([]);
    expect(sendSpaceInvitation).not.toHaveBeenCalled();
  } finally {
    await f.db.destroy();
  }
});

it('prepares account-deletion billing before taking the actor transaction', async () => {
  const f = await fixture(true);
  const assertAccountDeletion = vi.fn(() => {
    expect(f.inTransaction()).toBe(true);

    return Promise.resolve();
  });
  const accountDeletion = vi.fn(() => {
    expect(f.inTransaction()).toBe(false);
    return Promise.resolve({ assertAccountDeletion, deleteCustomer: async () => {} });
  });
  const billing = { supportsAccountDeletion: true, accountDeletion } as unknown as BillingService;
  try {
    const service = createAccountDeletion(f.db, undefined, billing);
    await expect(
      service.erase({ userId: randomUUID(), sessionId: randomUUID(), csrfTokenHash: 'synthetic' }),
    ).resolves.toEqual({ status: 'deleted' });
    expect(accountDeletion).toHaveBeenCalledOnce();
    expect(assertAccountDeletion).toHaveBeenCalledWith('cus_synthetic', null, null);
  } finally {
    await f.db.destroy();
  }
});
