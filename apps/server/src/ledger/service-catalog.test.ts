import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { catalogProvider, serviceCatalog, foldProviderSearch } from './service-catalog.js';

it('ships the complete provider seed with stable codes and verified local PNG assets', async () => {
  expect(serviceCatalog).toHaveLength(3298);
  const codes = serviceCatalog.map((p) => p.code);
  expect(new Set(codes).size).toBe(serviceCatalog.length);
  expect(codes).toEqual([...codes].sort());
  expect(catalogProvider('kucoin')?.name).toBe('KuCoin');
  expect(catalogProvider('revolut')?.name).toBe('Revolut');
  for (const code of [
    'coca',
    'simple-app',
    'brighty',
    'deel',
    'cifra-rb',
    'altyn-broker',
    'osom',
    'zen-com',
  ]) {
    expect(catalogProvider(code)?.name).toBeTruthy();
  }
  expect(serviceCatalog.filter((provider) => provider.code.startsWith('eb-'))).toHaveLength(2290);
  for (const [code, alias] of [
    ['alfa-bank-belarus', 'Альфа-Банк Беларусь'],
    ['alfa-bank-russia', 'Альфа-Банк Россия'],
    ['eurasian-bank-kazakhstan', 'Евразийский банк'],
    ['sg', 'Société Générale'],
  ] as const) {
    expect(catalogProvider(code)?.aliases).toContain(alias);
  }
  for (const [label, code] of [
    ['COCA', 'coca'],
    ['yandex', 'yandex-bank'],
    ['Wise', 'wise'],
    ['Simple $', 'simple-app'],
    ['Revolut', 'revolut'],
    ['Альфа-Банк Беларусь', 'alfa-bank-belarus'],
    ['Тинькофф', 't-bank'],
    ['Freedom', 'freedom24'],
    ['N26', 'n26'],
    ['Альфа-Банк Россия', 'alfa-bank-russia'],
    ['Brighty', 'brighty'],
    ['Deel $', 'deel'],
    ['Cifra RB', 'cifra-rb'],
    ['KuCoin', 'kucoin'],
    ['Сбер', 'sber'],
    ['Altyn Broker', 'altyn-broker'],
    ['Regiobank', 'regiobank'],
    ['КИТ Финанс', 'kit-finance-broker'],
    ['Евразийский банк', 'eurasian-bank-kazakhstan'],
    ['Совкомбанк', 'sovcombank'],
    ['OSOM', 'osom'],
    ['Zen', 'zen-com'],
    ['Société Générale', 'sg'],
  ] as const) {
    const provider = catalogProvider(code);
    expect(provider, label).toBeDefined();
    expect(provider!.icon_url, label).toMatch(/^\/assets\/service-icons\/[a-f0-9]{64}\.png$/);
    expect(foldProviderSearch([provider!.name, ...provider!.aliases].join(' ')), label).toContain(
      foldProviderSearch(label),
    );
  }
  const manifest = JSON.parse(
    await readFile(
      new URL('../../../../docs/reference/service-icons.json', import.meta.url),
      'utf8',
    ),
  ) as { source_sha256: string; icons: Record<string, { sha256: string | null; status: string }> };
  const seed = await readFile(
    new URL('../../../../docs/reference/financial-services-seed.md', import.meta.url),
  );
  expect(createHash('sha256').update(seed).digest('hex')).toBe(manifest.source_sha256);
  const supplementalIcons = JSON.parse(
    await readFile(
      new URL('../../../../docs/reference/service-icons-supplemental.json', import.meta.url),
      'utf8',
    ),
  ) as { icons: Record<string, { source_url: string; sha256: string }> };
  expect(Object.keys(supplementalIcons.icons).length).toBeGreaterThan(1500);
  expect(supplementalIcons.icons['eb-de01581']).toBeDefined();
  expect(supplementalIcons.icons['coca']).toBeDefined();
  expect(catalogProvider('eb-de05888')?.icon_url).toBeNull();
  expect(supplementalIcons.icons['eb-de05888']).toBeUndefined();
  const icons = new Set<string>();
  for (const provider of serviceCatalog) {
    expect(provider.code).toMatch(/^[a-z0-9][a-z0-9._-]{0,63}$/);
    expect(['bank', 'exchange', 'fintech', 'other']).toContain(provider.kind);
    if (provider.code.startsWith('eb-')) {
      expect(provider.kind).toBe('bank');
      expect(provider.domain).toBe('');
      expect(provider.website).toBe('');
      const source = supplementalIcons.icons[provider.code];
      expect(provider.icon_url).toBe(
        source ? '/assets/service-icons/' + source.sha256 + '.png' : null,
      );
      if (source) {
        expect(source.source_url).toMatch(/^https:\/\/enablebanking\.com\/(brands|img)\//);
        icons.add(provider.icon_url!);
      }
      continue;
    }
    if (
      [
        'coca',
        'simple-app',
        'brighty',
        'deel',
        'cifra-rb',
        'altyn-broker',
        'osom',
        'zen-com',
      ].includes(provider.code)
    ) {
      const source = supplementalIcons.icons[provider.code];
      expect(provider.icon_url).toBe(
        source ? '/assets/service-icons/' + source.sha256 + '.png' : null,
      );
      if (source) {
        expect(source.source_url).toContain(`domain=${provider.domain}&sz=128`);
        icons.add(provider.icon_url!);
      }
      expect(
        provider.website === '' ||
          (new URL(provider.website).protocol === 'https:' &&
            new URL(provider.website).hostname.replace(/^www\./, '') === provider.domain),
      ).toBe(true);
      continue;
    }
    const source = manifest.icons[provider.domain];
    expect(source).toBeDefined();
    expect(provider.icon_url).toBe(
      source?.sha256 ? '/assets/service-icons/' + source.sha256 + '.png' : null,
    );
    if (provider.icon_url) icons.add(provider.icon_url);
  }
  expect(icons.size).toBeGreaterThan(500);
  for (const icon of icons) {
    expect(icon).toMatch(/^\/assets\/service-icons\/[a-f0-9]{64}\.png$/);
    const bytes = await readFile(
      fileURLToPath(new URL(`../../../web/public${icon}`, import.meta.url)),
    );
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(bytes.length).toBeLessThanOrEqual(262144);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      icon.split('/').at(-1)?.slice(0, -4),
    );
  }
  expect(foldProviderSearch('Crédit Agricole')).toBe('credit agricole');
});
