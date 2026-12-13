import { expect, it } from 'vitest';
import type { AssetIdentity } from '../../assets/service.js';
import { bankTargetMatches } from './history.js';
const unit: AssetIdentity = {
  id: '00000000-0000-4000-8000-000000000001',
  code: 'TOKEN',
  kind: 'crypto',
  decimalPlaces: 8,
  displayPrecision: 2,
  network: 'synthetic',
  contractAddress: null,
  displayName: 'Euro',
  shortDesignation: 'EUR',
  presentationVersion: 1,
};
it('rejects crypto and wrong-currency fiat regardless of display labels', () => {
  for (const changed of [
    { code: 'ETH', network: 'ethereum' },
    { network: null },
    { contractAddress: 'synthetic-contract' },
    { code: 'VTU-other' },
    { kind: 'fiat' as const, code: 'USD', network: null },
  ]) {
    const asset = { ...unit, ...changed };
    expect(bankTargetMatches(asset, 'EUR')).toBe(false);
  }
});
it('keeps canonical fiat matching exact without requiring new consent', () => {
  const eur = { ...unit, kind: 'fiat' as const, code: 'EUR', network: null, decimalPlaces: 2 };
  expect(bankTargetMatches(eur, 'EUR')).toBe(true);
  expect(bankTargetMatches(eur, 'USD')).toBe(false);
});
