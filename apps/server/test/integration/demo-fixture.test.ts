import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
import { startTestServer } from './helpers/server.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createMigrationDatabase } from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { refreshSetupAuthority } from '../../src/access/setup-authority.js';

const demo = (await import(new URL('../../../../tools/demo/seed.js', import.meta.url).href)) as {
  seedDemo(config: {
    origin: string;
    username: string;
    password: string;
    setupSecret: string;
  }): Promise<{
    current_operations: number;
    accounts: number;
    space_id: string;
    services: number;
    wallets: number;
    from: string;
    to: string;
  }>;
};

const updater = (await import(
  new URL('../../../../tools/demo/update-services.js', import.meta.url).href
)) as {
  updateDemoServices(config: {
    origin: string;
    username: string;
    password: string;
    space_id: string;
  }): Promise<{ operations: number; services: number }>;
};
type Resource = {
  id: string;
  version: number;
  name: string;
  provider: string;
  kind: string;
  archived: boolean;
};
const client = (await import(
  new URL('../../../../tools/demo/client.js', import.meta.url).href
)) as {
  createDemoClient(origin: string): (
    path: string,
    body?: unknown,
  ) => Promise<{
    data: {
      id: string;
      account_id: string;
      items: Resource[];
      accounts: {
        id: string;
        name: string;
        account_type: string;
        accounting_role: string;
        asset_policy: {
          asset: {
            id: string;
            code: string;
            kind: string;
            decimal_places: number;
            display_precision: number;
            network: string | null;
            contract_address: string | null;
          };
        };
      }[];
    };
  }>;
};

async function withDemoServer(
  action: (config: Parameters<typeof demo.seedDemo>[0], database: TestDatabase) => Promise<void>,
) {
  const database = await createTestDatabase();
  try {
    const migration = createMigrationDatabase(database.migrationUrl, { error() {} });
    try {
      await migrateToLatest(
        migration.db,
        await loadMigrationCatalog(productionMigrationsDirectory()),
      );
    } finally {
      await migration.close();
    }
    const fixture = await startTestServer({ database });
    try {
      await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);
      const origin = await fixture.server.listen({ host: '127.0.0.1', port: 0 });
      const config = {
        origin,
        username: 'demo-alex',
        password: randomBytes(24).toString('hex'),
        setupSecret: (await readFile(fixture.setupSecretPath, 'utf8')).trim(),
      };
      await action(config, database);
    } finally {
      await fixture.close();
    }
  } finally {
    await database.drop();
  }
}

it('seeds a fresh demo and repeats catalog updates without changing finances', async () => {
  await withDemoServer(async (config, database) => {
    const { origin } = config;
    const result = await demo.seedDemo(config);
    expect(result.current_operations).toBe(25000);
    expect(result.accounts).toBe(7);
    expect(result.from).toBe('2021-09-14');
    expect(result.to).toBe('2026-09-13');
    expect(result.services).toBe(10);
    expect(result.wallets).toBe(12);
    await withSuperuser(database.superuserUrl, async (connection) => {
      const imports = await connection.query<{ files: number; entries: number }>(
        `SELECT jsonb_array_length(file_manifest) AS files, entry_count AS entries
         FROM public.import_results WHERE financial_space_id = $1 ORDER BY files`,
        [result.space_id],
      );
      expect(imports.rows.map((row) => row.files)).toEqual([2, 4, 5]);
      expect(imports.rows.reduce((total, row) => total + row.entries, 0)).toBe(25006);
    });
    const request = client.createDemoClient(origin);
    await request('/auth/session');
    await request('/auth/session', { username: config.username, password: config.password });
    const servicePath = `/spaces/${result.space_id}/services`;
    const originalServices = (await request(`${servicePath}?limit=200`)).data.items;
    expect(originalServices).toHaveLength(10);
    for (const [provider, name, legacy] of [
      ['bnp-paribas', 'Example Community Bank', 'fictional-bank'],
      ['wise', 'Example Travel Wallet', 'fictional-travel'],
    ]) {
      const row = originalServices.find((r) => r.provider === provider)!;
      await request(`${servicePath}/${row.id}/configuration`, {
        expected_version: row.version,
        name,
        provider: legacy,
        kind: row.kind,
        archived: false,
      });
    }
    const updateConfig = { ...config, space_id: result.space_id };
    const first = await updater.updateDemoServices(updateConfig);
    expect(first.operations).toBe(25000);
    expect(first.services).toBe(10);
    const restored = (await request(`${servicePath}?limit=200`)).data.items;
    expect(restored.map((r) => r.id)).toEqual(originalServices.map((r) => r.id));
    expect(restored.map((r) => r.provider)).toEqual(originalServices.map((r) => r.provider));
    expect(await updater.updateDemoServices(updateConfig)).toEqual(first);
    expect((await request(`${servicePath}?limit=200`)).data.items).toEqual(restored);
    await expect(demo.seedDemo(config)).rejects.toThrow('not an empty uninitialized instance');
  });
}, 240000);

it('upgrades original two-service six-wallet topology and preserves edited references', async () => {
  await withDemoServer(async (config) => {
    const request = client.createDemoClient(config.origin);
    await request('/auth/session');
    await request('/setup/owner', {
      username: config.username,
      password: config.password,
      setup_secret: config.setupSecret,
    });
    // The original fixture had exactly two services and six wallets.
    const legacySpace = (
      await request('/spaces', {
        name: 'Alex Morgan — fictional demo',
        timezone: 'Europe/Paris',
        default_locale: 'en',
        base_asset: { code: 'EUR' },
      })
    ).data.id;
    const legacyBase = `/spaces/${legacySpace}`;
    async function legacyStructure(kind: string, body: object) {
      const id = randomUUID();
      await request(`${legacyBase}/${kind}/${id}/configuration`, {
        expected_version: 0,
        archived: false,
        ...body,
      });
      return id;
    }
    const bank = await legacyStructure('services', {
      name: 'Example Community Bank',
      provider: 'fictional-bank',
      kind: 'bank',
    });
    const fintech = await legacyStructure('services', {
      name: 'Example Travel Wallet',
      provider: 'fictional-travel',
      kind: 'fintech',
    });
    const walletIds = [];
    for (const [name, kind, service_id] of [
      ['Daily banking', 'bank', bank],
      ['Travel wallet', 'custodial', fintech],
      ['Personal cash', 'cash', null],
      ['Offline bitcoin wallet', 'self_custody', null],
      ['Credit card wallet', 'bank', bank],
      ['Previous bank wallet', 'bank', bank],
    ])
      walletIds.push(await legacyStructure('wallets', { name, kind, service_id }));
    const walletByAccount: Record<string, number> = {
      'Everyday account': 0,
      'Emergency savings': 1,
      'Travel dollars': 1,
      'Pocket cash': 2,
      'Bitcoin savings': 3,
      'Credit card': 4,
      'Previous bank': 5,
    };
    const originalAccounts = [
      ['Everyday account', 'EUR', 'asset'],
      ['Emergency savings', 'EUR', 'asset'],
      ['Travel dollars', 'USD', 'asset'],
      ['Pocket cash', 'EUR', 'asset'],
      ['Bitcoin savings', 'BTC', 'asset'],
      ['Credit card', 'EUR', 'liability'],
      ['Previous bank', 'EUR', 'asset'],
    ].map(([name, code, role]) => ({
      name,
      account_type: 'generic',
      accounting_role: role,
      asset_policy: {
        asset: {
          code,
          kind: code === 'BTC' ? 'crypto' : 'fiat',
          decimal_places: code === 'BTC' ? 8 : 2,
          display_precision: code === 'BTC' ? 8 : 2,
          network: code === 'BTC' ? 'bitcoin' : null,
          contract_address: null,
        },
      },
    }));
    for (const account of originalAccounts) {
      const created = (
        await request(`${legacyBase}/accounts`, {
          name: account.name,
          account_type: account.account_type,
          accounting_role: account.accounting_role,
          asset_policy: {
            kind: 'single_asset',
            asset: {
              code: account.asset_policy.asset.code,
              kind: account.asset_policy.asset.kind,
              decimal_places: account.asset_policy.asset.decimal_places,
              display_precision: account.asset_policy.asset.display_precision,
              network: account.asset_policy.asset.network,
              contract_address: account.asset_policy.asset.contract_address,
            },
          },
        })
      ).data.account_id;
      await request(`${legacyBase}/accounts/${created}/wallet`, {
        expected_version: 1,
        wallet_id: walletIds[walletByAccount[account.name!]!],
      });
      if (account.name === 'Previous bank')
        await request(`${legacyBase}/accounts/${created}/archive`, {
          expected_version: 2,
          archived: true,
        });
    }
    const card = await legacyStructure('wallet-references', {
      name: 'Demo debit card',
      wallet_id: walletIds[0],
      kind: 'card',
      network: null,
      address: null,
      last_four: '1111',
    });
    const address = await legacyStructure('wallet-references', {
      name: 'Fictional address reference',
      wallet_id: walletIds[3],
      kind: 'address',
      network: 'bitcoin',
      address: 'synthetic-tester-edited-address',
      last_four: null,
    });
    const retainedReferences = (await request(`${legacyBase}/wallet-references?limit=200`)).data
      .items;
    expect(retainedReferences.map((r) => r.id).sort()).toEqual([card, address].sort());
    const migrated = await updater.updateDemoServices({ ...config, space_id: legacySpace });
    expect(migrated.services).toBe(10);
    const migratedServices = (await request(`${legacyBase}/services?limit=200`)).data.items;
    const migratedWallets = (await request(`${legacyBase}/wallets?limit=200`)).data.items;
    expect(migratedServices).toHaveLength(10);
    expect(migratedWallets).toHaveLength(12);
    expect(migratedServices.map((r) => r.id)).toEqual(expect.arrayContaining([bank, fintech]));
    expect(migratedWallets.map((r) => r.id)).toEqual(expect.arrayContaining(walletIds));
    expect((await request(`${legacyBase}/wallet-references?limit=200`)).data.items).toEqual(
      retainedReferences,
    );
    expect(await updater.updateDemoServices({ ...config, space_id: legacySpace })).toEqual(
      migrated,
    );
    expect((await request(`${legacyBase}/wallets?limit=200`)).data.items).toEqual(migratedWallets);
  });
}, 30000);
