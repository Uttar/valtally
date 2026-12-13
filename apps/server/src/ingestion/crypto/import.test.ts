import { expect, it } from 'vitest';
import { cryptoImportTransfer } from './import.js';
import type { CryptoTransaction } from './model.js';
const transaction: CryptoTransaction = {
  id: 'synthetic',
  source_id: 'synthetic',
  chain: 'exchange:kucoin',
  hash: null,
  block_number: null,
  block_hash: null,
  occurred_at: '2026-10-01T00:00:00.000Z',
  status: 'confirmed',
  kind: 'transfer',
  transfers: [
    {
      asset_id: 'synthetic',
      amount: '1.000000000000000001',
      from: null,
      to: null,
      direction: 'in',
    },
  ],
  trades: [],
  rewards: [],
  fees: [],
};
it('allows only confirmed simple positive transfers without nonzero fees', () => {
  expect(cryptoImportTransfer(transaction)?.amount).toBe('1.000000000000000001');
  expect(cryptoImportTransfer({ ...transaction, status: 'pending' })).toBeNull();
  expect(
    cryptoImportTransfer({
      ...transaction,
      transfers: [...transaction.transfers, ...transaction.transfers],
    }),
  ).toBeNull();
  expect(
    cryptoImportTransfer({
      ...transaction,
      fees: [{ asset_id: 'synthetic', amount: '0.000000000000000001', kind: 'withdrawal' }],
    }),
  ).toBeNull();
});
