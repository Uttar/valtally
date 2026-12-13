import { expect, it } from 'vitest';
import type { ReadCryptoReview200 } from '../../api/generated/valtally.js';
import {
  cryptoReviewStatus,
  cryptoReviewAccountIssues,
  cryptoReviewSettingsHref,
  sourceAssetLabel,
} from './review-presentation.js';

const row: ReadCryptoReview200['items'][number] = {
  id: 'synthetic',
  revision: 1,
  date: '2026-11-04',
  description: 'synthetic-reference',
  state: 'unreviewed',
  reason: null,
  fee_basis_required: false,
  components: [
    {
      id: 'principal',
      kind: 'income',
      asset_id: 'exchange:kucoin/asset:USDC',
      amount: '12.000001',
      mapped: false,
      account_id: null,
      account_name: null,
      destination_account_id: null,
      destination_account_name: null,
      next_matches_offset: null,
      matches: [],
    },
  ],
};
it('distinguishes excluded records from changed source revisions', () => {
  expect(cryptoReviewStatus({ ...row, state: 'skipped' })).toBe('excluded');
  expect(cryptoReviewStatus({ ...row, state: 'changed' })).toBe('attention');
  expect(cryptoReviewStatus(row)).toBe('mapping');
});
it('requires fee interpretation before a row can be ready for review', () => {
  expect(
    cryptoReviewStatus({
      ...row,
      components: [],
      reason: 'fee_basis_required',
      fee_basis_required: true,
    }),
  ).toBe('attention');
  expect(
    cryptoReviewStatus({
      ...row,
      components: row.components.map((c) => ({ ...c, mapped: true, account_id: 'account' })),
    }),
  ).toBe('ready');
});
it('names only the missing swap destination and distinguishes an unusable exact amount', () => {
  const accounts = [{ id: 'sold', asset_policy: { asset: { decimal_places: 6 } } }];
  const swap = {
    ...row,
    components: [
      {
        ...row.components[0]!,
        kind: 'swap' as const,
        account_id: 'sold',
        destination_asset_id: 'bought',
        destination_amount: '2',
      },
    ],
  };
  expect(cryptoReviewAccountIssues(swap, accounts, [])).toEqual({
    missing: ['bought'],
    unusable: [],
  });
  const precise = {
    ...row,
    components: [{ ...row.components[0]!, account_id: 'sold', amount: '0.0000001' }],
  };
  expect(cryptoReviewAccountIssues(precise, accounts, [])).toEqual({
    missing: [],
    unusable: ['exchange:kucoin/asset:USDC'],
  });
  expect(cryptoReviewStatus(precise)).toBe('attention');
});
it('does not demand account mappings for a zero source fee', () => {
  const source = {
    ...row,
    components: [],
    source_amounts: [{ kind: 'fee' as const, asset_id: 'zero-fee', amount: '0' }],
  };
  expect(cryptoReviewAccountIssues(source, [], [])).toEqual({ missing: [], unusable: [] });
});
it('addresses history controls for the same exact connection', () => {
  expect(cryptoReviewSettingsHref('synthetic/source', 'history')).toBe(
    '/settings/integrations?section=crypto&connection=synthetic%2Fsource&focus=history#crypto-history-synthetic%2Fsource',
  );
});
it('carries the exact source asset through mapping without interpreting URL delimiters', () => {
  const asset = 'exchange:test/asset:A&B#C';
  const url = new URL(
    cryptoReviewSettingsHref('source/one', 'mapping', asset),
    'https://example.test',
  );
  expect(url.searchParams.get('connection')).toBe('source/one');
  expect(url.searchParams.get('asset')).toBe(asset);
  expect(url.hash).toBe('#crypto-source-source%2Fone');
});
it('uses source metadata and readable exchange codes while retaining unknown exact identities', () => {
  expect(sourceAssetLabel('exchange:kucoin/asset:USDC', [])).toBe('USDC');
  expect(sourceAssetLabel('eip155:1/native', [{ id: 'eip155:1/native', symbol: 'ETH' }])).toBe(
    'ETH',
  );
  expect(sourceAssetLabel('eip155:1/erc20:synthetic', [])).toBe('eip155:1/erc20:synthetic');
  expect(sourceAssetLabel('exchange:test/asset:%invalid', [])).toBe('exchange:test/asset:%invalid');
});
