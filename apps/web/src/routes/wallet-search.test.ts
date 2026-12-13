import { describe, expect, it } from 'vitest';
import type {
  Account,
  ListServices200ItemsItem as Service,
  ListWallets200ItemsItem as Wallet,
  ListWalletReferences200ItemsItem as Reference,
} from '../api/generated/valtally.js';
import { searchWalletStructure } from './wallet-search.js';

const services: Service[] = [
  {
    id: 'service',
    name: 'Synthetic bank',
    provider: 'synthetic',
    kind: 'bank',
    archived: false,
    version: 1,
  },
];
const wallets: Wallet[] = ['Daily', 'Travel'].map((name, index) => ({
  id: `wallet-${index}`,
  name,
  service_id: 'service',
  kind: 'bank',
  archived: false,
  version: 1,
}));
const accounts = wallets.map((w, index) => ({
  id: `account-${index}`,
  name: `${w.name} funds`,
  wallet_id: w.id,
  asset_policy: { kind: 'single_asset', asset: { code: index ? 'USD' : 'EUR', network: null } },
})) as Account[];
const structure = { services, wallets, accounts, references: [] };

describe('wallet hierarchy search', () => {
  it('keeps ancestors while excluding sibling wallets for a wallet match', () => {
    const result = searchWalletStructure(structure, ' travel ', 'en');
    expect(result.services).toEqual(services);
    expect(result.wallets).toEqual([wallets[1]]);
    expect(result.accounts).toEqual([accounts[1]]);
  });
  it('finds currencies and account names under their parents', () => {
    expect(searchWalletStructure(structure, 'usd', 'en').accounts).toEqual([accounts[1]]);
    expect(searchWalletStructure(structure, 'daily funds', 'en').wallets).toEqual([wallets[0]]);
  });
  it('keeps a matching service and all its descendants', () => {
    expect(searchWalletStructure(structure, 'synthetic', 'en')).toEqual(structure);
    expect(searchWalletStructure(structure, '   ', 'en')).toEqual(structure);
  });
  it('preserves standalone and unassigned matches and excludes unrelated objects', () => {
    const detached = {
      ...structure,
      wallets: [{ ...wallets[0]!, service_id: null }],
      accounts: [{ ...accounts[1]!, wallet_id: null }],
    };
    expect(searchWalletStructure(detached, 'daily', 'en').wallets).toEqual(detached.wallets);
    expect(searchWalletStructure(detached, 'travel', 'en').accounts).toEqual(detached.accounts);
    expect(searchWalletStructure(structure, 'missing', 'en')).toEqual({
      services: [],
      wallets: [],
      accounts: [],
      references: [],
    });
  });
  it('shows a direct account under its service in either search direction', () => {
    const direct = {
      ...accounts[0]!,
      id: 'direct',
      name: 'Savings',
      wallet_id: null,
      service_id: services[0]!.id,
    };
    const tree = { ...structure, accounts: [...accounts, direct] };
    expect(searchWalletStructure(tree, 'savings', 'en')).toEqual({
      services,
      wallets: [],
      accounts: [direct],
      references: [],
    });
    expect(searchWalletStructure(tree, 'synthetic bank', 'en')).toEqual(tree);
  });
  it('finds a public reference by network while retaining only its parents', () => {
    const reference: Reference = {
      id: 'reference',
      wallet_id: wallets[1]!.id,
      name: 'Synthetic public address',
      network: 'synthetic-network',
      address: 'synthetic-address',
      last_four: null,
      kind: 'address',
      archived: false,
      version: 1,
    };
    const result = searchWalletStructure(
      { ...structure, references: [reference] },
      'synthetic-network',
      'en',
    );
    expect(result.references).toEqual([reference]);
    expect(result.wallets).toEqual([wallets[1]]);
    expect(result.services).toEqual(services);
    expect(result.accounts).toEqual([]);
  });
});
