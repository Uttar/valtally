import { expect, it } from 'vitest';
import { validateCandidate } from './ingestion/candidate.js';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

const fixture = (await import(
  new URL('../../../tools/demo/generate.js', import.meta.url).href
)) as {
  generateDemo(): {
    entries: { effective_date: string; operation: string }[];
    summary: {
      months: number;
      salaryPayments: number;
      negativeAssetBalances: number;
      monthly: { income: string; expense: string }[];
    };
  };
  money(value: bigint): string;
};

it('generates a deterministic five-year personal ledger with exact balances', () => {
  const demo = fixture.generateDemo();
  expect(demo.entries).toHaveLength(25000);
  expect(demo).toEqual(fixture.generateDemo());
  expect(demo.entries[0]?.effective_date).toBe('2021-09-14');
  expect(demo.entries.at(-1)?.effective_date).toBe('2026-09-13');
  expect(new Set(demo.entries.map((e: { operation: string }) => e.operation))).toEqual(
    new Set(['income', 'expense', 'same_asset_transfer', 'fx_transfer']),
  );
  expect(demo.summary.months).toBe(60);
  expect(demo.summary.salaryPayments).toBe(60);
  expect(demo.summary.negativeAssetBalances).toBe(0);
  for (const month of demo.summary.monthly) {
    expect(BigInt(month.income)).toBeGreaterThanOrEqual(400000n);
    expect(BigInt(month.income)).toBeLessThan(650000n);
    expect(BigInt(month.expense)).toBeGreaterThan(200000n);
    expect(BigInt(month.expense)).toBeLessThan(500000n);
  }
});

it('every generated row satisfies the actual normalized import contract', () => {
  const invalid = fixture.generateDemo().entries.flatMap((entry, i) =>
    validateCandidate({
      ...entry,
      file_handle: 'f1',
      file_sha256: '1'.repeat(64),
      record: i + 1,
    }).ok
      ? []
      : [i],
  );
  expect(invalid.slice(0, 10)).toEqual([]);
});

it('formats atomic money without floating point or noncanonical decimals', () => {
  expect(fixture.money(123n)).toBe('1.23');
  expect(fixture.money(100n)).toBe('1');
  expect(fixture.money(-10n)).toBe('-0.1');
  expect(fixture.money(0n)).toBe('0');
});

it('refuses nonlocal and credential-bearing demo targets before issuing requests', async () => {
  const seed = (await import(new URL('../../../tools/demo/seed.js', import.meta.url).href)) as {
    validateOrigin(value: string): string;
  };
  for (const origin of [
    'https://example.com',
    'http://localhost:8080',
    'http://127.0.0.1/path',
    'http://user:pass@127.0.0.1',
  ]) {
    expect(() => seed.validateOrigin(origin)).toThrow();
  }
  expect(seed.validateOrigin('http://127.0.0.1:12345')).toBe('http://127.0.0.1:12345');
});

it('removes ambient deployment overrides before applying private demo settings', async () => {
  const deploy = (await import(new URL('../../../tools/demo/deploy.js', import.meta.url).href)) as {
    deploymentEnvironment(
      parent: Record<string, string>,
      configuration: Record<string, string>,
    ): Record<string, string>;
    outsideCheckout(root: string, state: string): boolean;
  };
  expect(
    deploy.deploymentEnvironment(
      {
        PATH: '/usr/bin',
        VALTALLY_IMAGE: 'unrelated',
        VALTALLY_HTTP_PUBLISH: '0.0.0.0:8080',
        VALTALLY_APP_MASTER_KEY: 'unrelated',
        COMPOSE_FILE: 'unrelated.yaml',
        DOCKER_HOST: 'tcp://example.invalid',
      },
      { VALTALLY_IMAGE: 'sha256:synthetic', VALTALLY_HTTP_PUBLISH: '127.0.0.1:0' },
    ),
  ).toEqual({
    PATH: '/usr/bin',
    VALTALLY_IMAGE: 'sha256:synthetic',
    VALTALLY_HTTP_PUBLISH: '127.0.0.1:0',
  });
  expect(deploy.outsideCheckout('/repo', '/repo/..private-demo')).toBe(false);
  expect(deploy.outsideCheckout('/repo', '/private/demo')).toBe(true);
});

it('mounts a self-contained demo seed directory after repository relocation', async () => {
  const { demoDirectory } = (await import(
    new URL('../../../tools/demo/deploy.js', import.meta.url).href
  )) as { demoDirectory: string };
  for (const name of ['seed.js', 'generate.js', 'client.js', 'services.js'])
    expect((await stat(join(demoDirectory, name))).isFile()).toBe(true);
});

it('uses ten real catalog providers with compatible hosted wallets', async () => {
  const { serviceCatalog } = await import('./ledger/service-catalog.js');
  const { demoServices } = (await import(
    new URL('../../../tools/demo/services.js', import.meta.url).href
  )) as {
    demoServices: { provider: string; walletKind: string }[];
  };
  expect(demoServices).toHaveLength(10);
  expect(new Set(demoServices.map((s) => s.provider)).size).toBe(10);
  for (const service of demoServices) {
    expect(serviceCatalog.find((p) => p.code === service.provider)).toBeDefined();
    expect(['bank', 'custodial', 'other']).toContain(service.walletKind);
  }
});
