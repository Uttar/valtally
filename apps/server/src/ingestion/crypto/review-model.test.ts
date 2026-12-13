import { expect, it } from 'vitest';
import {
  cryptoReviewPlan,
  cryptoReviewSourceAmounts,
  cryptoAssetMatches,
  addCryptoAmounts,
} from './review-model.js';
import type { CryptoTransaction } from './model.js';

const transfer: CryptoTransaction = {
  id: 'eip155:1:synthetic',
  source_id: 'synthetic',
  chain: 'eip155:1',
  hash: 'synthetic',
  block_number: null,
  block_hash: null,
  occurred_at: '2026-10-01T00:00:00Z',
  status: 'confirmed',
  kind: 'transfer',
  trades: [],
  rewards: [],
  transfers: [
    { asset_id: 'token', amount: '1.000000000000000001', direction: 'out', from: null, to: null },
  ],
  fees: [{ asset_id: 'native', amount: '0.000000000000000003', kind: 'network' }],
};
it('keeps a token principal and native gas as exact separate components', () => {
  const plan = cryptoReviewPlan(transfer, 'debank', null);
  expect(plan.reason).toBeNull();
  expect(plan.components.map((c) => [c.kind, c.asset_id, c.amount])).toEqual([
    ['expense', 'token', '1.000000000000000001'],
    ['fee', 'native', '0.000000000000000003'],
  ]);
});
it('uses a swap once even when DeBank also describes its transfer legs', () => {
  const tx: CryptoTransaction = {
    ...transfer,
    kind: 'trade',
    transfers: [
      ...transfer.transfers,
      { asset_id: 'other', amount: '2', direction: 'in', from: null, to: null },
    ],
    trades: [
      {
        sold: { ...transfer.transfers[0]! },
        bought: { asset_id: 'other', amount: '2' },
        venue: null,
      },
    ],
  };
  const plan = cryptoReviewPlan(tx, 'debank', null);
  expect(plan.components).toHaveLength(2);
  expect(plan.components[0]).toMatchObject({
    kind: 'swap',
    destination_asset_id: 'other',
    destination_amount: '2',
  });
  expect(cryptoReviewSourceAmounts({ ...tx, status: 'pending' }, 'debank', null)).toEqual([
    { kind: 'expense', asset_id: 'token', amount: '1.000000000000000001' },
    { kind: 'income', asset_id: 'other', amount: '2' },
    { kind: 'fee', asset_id: 'native', amount: '0.000000000000000003' },
  ]);
  expect(
    cryptoReviewSourceAmounts(
      { ...tx, transfers: [...tx.transfers, ...tx.transfers] },
      'debank',
      null,
    ),
  ).toEqual([]);
  expect(
    cryptoReviewPlan({ ...tx, transfers: [...tx.transfers, ...tx.transfers] }, 'debank', null)
      .reason,
  ).toBe('unsupported_shape');
});
it('requires an explicit KuCoin fee basis and shows the exact debit before posting', () => {
  const tx = {
    ...transfer,
    fees: [{ asset_id: 'token', amount: '0.000000000000000001', kind: 'withdrawal' as const }],
  };
  expect(cryptoReviewPlan(tx, 'ccxt', 'kucoin').reason).toBe('fee_basis_required');
  expect(cryptoReviewPlan(tx, 'ccxt', 'kucoin', 'included').components[0]!.amount).toBe('1');
  expect(cryptoReviewPlan(tx, 'ccxt', 'kucoin', 'separate').components[0]!.amount).toBe(
    '1.000000000000000001',
  );
});
it('shows original principal and actual fee without choosing a fee basis or preparing postings', () => {
  const tx = {
    ...transfer,
    fees: [{ asset_id: 'token', amount: '0.000000000000000001', kind: 'withdrawal' as const }],
  };
  expect(cryptoReviewSourceAmounts(tx, 'ccxt', 'kucoin')).toEqual([
    { kind: 'expense', asset_id: 'token', amount: '1.000000000000000001' },
    { kind: 'fee', asset_id: 'token', amount: '0.000000000000000001' },
  ]);
  expect(cryptoReviewPlan(tx, 'ccxt', 'kucoin').components).toEqual([]);
  cryptoReviewPlan(tx, 'ccxt', 'kucoin', 'included');
  expect(tx.transfers[0]!.amount).toBe('1.000000000000000001');
});
it('does not present truncated or invalid source movements as a complete amount', () => {
  expect(
    cryptoReviewSourceAmounts(
      { ...transfer, fees: Array(9).fill(transfer.fees[0]!) },
      'ccxt',
      'kucoin',
    ),
  ).toEqual([]);
  expect(
    cryptoReviewSourceAmounts(
      {
        ...transfer,
        transfers: [...transfer.transfers, ...transfer.transfers],
      },
      'ccxt',
      'kucoin',
    ),
  ).toEqual([]);
  expect(
    cryptoReviewSourceAmounts(
      { ...transfer, fees: [{ ...transfer.fees[0]!, amount: '-1' }] },
      'ccxt',
      'kucoin',
    ),
  ).toEqual([]);
});
it('does not post pending records, extra movements or estimated Kraken trade fees', () => {
  expect(cryptoReviewPlan({ ...transfer, status: 'pending' }, 'debank', null).reason).toBe(
    'not_confirmed',
  );
  expect(
    cryptoReviewPlan(
      { ...transfer, transfers: [...transfer.transfers, ...transfer.transfers] },
      'debank',
      null,
    ).reason,
  ).toBe('unsupported_shape');
  const trade: CryptoTransaction = {
    ...transfer,
    kind: 'trade',
    transfers: [],
    trades: [
      {
        sold: { asset_id: 'a', amount: '1' },
        bought: { asset_id: 'b', amount: '2' },
        venue: 'kraken',
      },
    ],
  };
  expect(cryptoReviewPlan(trade, 'ccxt', 'kraken').reason).toBe('fee_evidence_required');
  expect(cryptoReviewSourceAmounts(trade, 'ccxt', 'kraken')).toEqual([]);
});

it('rejects native and token mappings on a different network or asset', () => {
  const source = {
    id: 'eip155:1/native',
    chain: 'eip155:1',
    symbol: 'ETH',
    contract_address: null,
    name: null,
    decimals: 18,
    coingecko_id: null,
    logo_url: null,
  };
  const target = {
    id: 'synthetic',
    code: 'ETH',
    kind: 'crypto' as const,
    network: 'ethereum',
    contractAddress: null,
    decimalPlaces: 18,
    displayPrecision: 18,
  };
  expect(cryptoAssetMatches(source, target)).toBe(true);
  expect(cryptoAssetMatches({ ...source, symbol: null }, target)).toBe(true);
  expect(cryptoAssetMatches({ ...source, symbol: null }, { ...target, code: 'BTC' })).toBe(false);
  expect(cryptoAssetMatches({ ...source, symbol: null }, { ...target, network: 'base' })).toBe(
    false,
  );
  expect(
    cryptoAssetMatches(
      { ...source, id: 'eip155:56/native', chain: 'eip155:56', symbol: null },
      { ...target, network: 'bsc', code: 'BNB' },
    ),
  ).toBe(true);
  expect(cryptoAssetMatches(source, { ...target, code: 'BTC', network: 'bitcoin' })).toBe(false);
  const contract = '0x' + 'a'.repeat(40);
  expect(
    cryptoAssetMatches(
      { ...source, contract_address: contract },
      { ...target, contractAddress: contract },
    ),
  ).toBe(true);
  expect(
    cryptoAssetMatches(
      { ...source, contract_address: contract },
      { ...target, contractAddress: contract, network: 'base' },
    ),
  ).toBe(false);
  expect(
    cryptoAssetMatches(
      { ...source, id: 'eip155:59144/native', chain: 'eip155:59144' },
      { ...target, network: 'eip155-59144' },
    ),
  ).toBe(true);
});
it('restores gross income for an included deposit fee without losing precision', () => {
  const tx = {
    ...transfer,
    transfers: [{ ...transfer.transfers[0]!, direction: 'in' as const }],
    fees: [{ asset_id: 'token', amount: '0.000000000000000001', kind: 'other' as const }],
  };
  expect(
    cryptoReviewPlan(tx, 'ccxt', 'kraken', 'included').components.map((c) => c.amount),
  ).toEqual(['1.000000000000000002', '0.000000000000000001']);
  expect(addCryptoAmounts('-1.000000000000000001', '0.000000000000000001')).toBe('-1');
});
