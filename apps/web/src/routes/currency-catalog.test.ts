import { describe, expect, it } from 'vitest';
import { accountCurrencyChoices } from './currency-catalog.js';
import { currencyName } from '../i18n/currency-name.js';

const eur = {
  code: 'EUR',
  kind: 'fiat' as const,
  decimal_places: 2,
  display_precision: 2,
  network: null,
  contract_address: null,
};
const eth = {
  code: 'ETH',
  kind: 'crypto' as const,
  decimal_places: 18,
  display_precision: 18,
  network: 'ethereum',
  contract_address: null,
};

describe('account currency selection', () => {
  it('ranks active-account currencies by count, ignores archives and counts each account once', () => {
    const assets = [
      { ...eur, id: 'eur' },
      { ...eur, id: 'usd', code: 'USD' },
      { ...eth, id: 'eth' },
      { ...eur, id: 'aud', code: 'AUD' },
    ];
    const account = (id: string, assetId: string, archived = false) => ({
      id,
      archived,
      asset_policy: {
        kind: 'single_asset' as const,
        asset: assets.find((asset) => asset.id === assetId)!,
      },
    });
    const choices = accountCurrencyChoices(
      assets,
      [eur, eth, { ...eur, code: 'JPY' }],
      [
        account('usd-1', 'usd'),
        account('eur-1', 'eur'),
        account('eth-1', 'eth'),
        account('usd-2', 'usd'),
        account('usd-3', 'usd'),
        account('eur-1', 'eur'),
        account('aud-1', 'aud', true),
        account('aud-2', 'aud', true),
        account('aud-3', 'aud', true),
        account('aud-4', 'aud', true),
      ],
    );
    expect(choices.map((choice) => choice.code)).toEqual(['USD', 'ETH', 'EUR', 'AUD', 'JPY']);
  });
  it('offers unused currencies as complete inline definitions', () => {
    const choices = accountCurrencyChoices([], [eur, eth]);
    expect(choices.map((c) => c.asset)).toEqual([eth, eur]);
    expect(choices.map((c) => c.value)).toEqual(['currency:ETH', 'currency:EUR']);
  });
  it('reuses existing identities even when their precision or network differs from the catalog', () => {
    const choices = accountCurrencyChoices(
      [
        {
          ...eur,
          id: 'existing-eur',
          decimal_places: 4,
          display_precision: 3,
          display_name: 'My unit',
        },
        { ...eth, id: 'existing-eth', network: null },
        { ...eur, id: 'legacy', code: 'SOURCEEUR' },
      ],
      [eur, eth],
    );
    expect(choices.map((c) => c.asset)).toEqual([
      { id: 'existing-eth' },
      { id: 'existing-eur' },
      { id: 'legacy' },
    ]);
    expect(choices.find((c) => c.code === 'EUR')?.name).toBe('My unit');
  });
  it('localizes catalog names without interpreting custom identities', () => {
    expect(currencyName('USD', 'fiat', 'en')).toBe('US Dollar');
    expect(currencyName('USD', 'fiat', 'ru')).toBe('доллар США');
    expect(currencyName('BTC', 'crypto', 'ru')).toBe('BTC');
    expect(currencyName('SOURCEEUR', 'fiat', 'ru')).toBe('SOURCEEUR');
  });
});
