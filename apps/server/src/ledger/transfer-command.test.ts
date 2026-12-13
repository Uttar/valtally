import { randomBytes, randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  createTransferCommandDigest,
  createTransferPreviewReceipt,
  createTransferResourceDigest,
  verifyTransferPreviewReceipt,
} from '../commands/transfer-receipt.js';

import { exactExecutionRatio, transferPostingQuantities } from './transfers.js';

describe('transfer command primitives', () => {
  it('builds the exact two-leg and independently balanced four-leg topologies', () => {
    expect(transferPostingQuantities(1234n, 1234n, true)).toEqual([
      { leg: 'source', quantity: -1234n },
      { leg: 'destination', quantity: 1234n },
    ]);
    expect(transferPostingQuantities(1234n, 567n, false)).toEqual([
      { leg: 'source', quantity: -1234n },
      { leg: 'source_trading', quantity: 1234n },
      { leg: 'destination_trading', quantity: -567n },
      { leg: 'destination', quantity: 567n },
    ]);
  });

  it.each([9800n, 10000n])(
    'balances same-asset principal %s and an explicit fee separately',
    (principal) => {
      const postings = transferPostingQuantities(principal, principal, true, 200n);
      expect(postings).toEqual([
        { leg: 'source', quantity: -principal },
        { leg: 'destination', quantity: principal },
        { leg: 'fee_source', quantity: -200n },
        { leg: 'fee_category', quantity: 200n },
      ]);
      expect(postings.reduce((total, posting) => total + posting.quantity, 0n)).toBe(0n);
      expect(
        postings
          .filter(({ leg }) => leg === 'source' || leg === 'fee_source')
          .reduce((total, posting) => total + posting.quantity, 0n),
      ).toBe(-principal - 200n);
    },
  );

  it('reduces the exact destination-units-per-source-unit ratio across decimal scales', () => {
    expect(exactExecutionRatio(1234n, 2, 567890n, 4)).toEqual({
      numerator: 56789n,
      denominator: 12340n,
    });
    expect(exactExecutionRatio(25n, 0, 10n, 3)).toEqual({ numerator: 1n, denominator: 2500n });
  });

  it('supports maximum NUMERIC(78,0) atoms without fixed-width multiplication overflow', () => {
    const maximum = BigInt('9'.repeat(78));
    const ratio = exactExecutionRatio(maximum, 30, maximum - 1n, 0);
    expect(ratio.numerator * maximum).toBe(ratio.denominator * (maximum - 1n) * 10n ** 30n);
    expect(gcd(ratio.numerator, ratio.denominator)).toBe(1n);
  });

  it('binds a receipt to both accounts, both asset semantics, both amounts and ledger version', () => {
    const masterKey = randomBytes(32);
    const actorId = randomUUID();
    const financialSpaceId = randomUUID();
    const sourceAccountId = randomUUID();
    const destinationAccountId = randomUUID();
    const sourceAssetId = randomUUID();
    const destinationAssetId = randomUUID();
    const commandDigest = createTransferCommandDigest({
      sourceAccountId,
      destinationAccountId,
      sourceAssetId,
      sourceQuantity: '12.34',
      destinationAssetId,
      destinationQuantity: '56.789',
      effectiveDate: '2026-09-06',
    });
    const resourceDigest = createTransferResourceDigest({
      sourceAccountRole: 'asset',
      sourceAccountVersion: 2,
      sourceAssetId,
      sourceAssetCode: 'EUR',
      sourceAssetKind: 'fiat',
      sourceAssetDecimalPlaces: 2,
      sourceAssetNetwork: null,
      sourceAssetContractAddress: null,
      destinationAccountRole: 'liability',
      destinationAccountVersion: 3,
      destinationAssetId,
      destinationAssetCode: 'USD',
      destinationAssetKind: 'fiat',
      destinationAssetDecimalPlaces: 3,
      destinationAssetNetwork: null,
      destinationAssetContractAddress: null,
    });
    const expected = {
      actorId,
      financialSpaceId,
      commandDigest,
      resourceDigest,
      ledgerVersion: '7',
    };
    const expiresAt = new Date('2026-09-06T10:05:00.000Z');
    const receipt = createTransferPreviewReceipt(masterKey, { ...expected, expiresAt });

    expect(
      verifyTransferPreviewReceipt(
        masterKey,
        receipt,
        expected,
        new Date('2026-09-06T10:00:00.000Z'),
      ),
    ).toEqual({ kind: 'valid' });
    expect(
      verifyTransferPreviewReceipt(
        masterKey,
        receipt,
        { ...expected, resourceDigest: '0'.repeat(64) },
        new Date('2026-09-06T10:00:00.000Z'),
      ),
    ).toEqual({ kind: 'stale' });
  });
});

function gcd(left: bigint, right: bigint): bigint {
  while (right !== 0n) [left, right] = [right, left % right];
  return left;
}

it('keeps the legacy digest bytes when fee is omitted and binds every explicit fee field', async () => {
  const { createHash } = await import('node:crypto');
  const command = {
    sourceAccountId: 'source',
    destinationAccountId: 'destination',
    sourceAssetId: 'eur',
    sourceQuantity: '100',
    destinationAssetId: 'usd',
    destinationQuantity: '92',
    effectiveDate: '2020-01-01',
  };
  expect(createTransferCommandDigest(command)).toBe(
    createHash('sha256')
      .update(JSON.stringify([1, 'source', 'destination', 'eur', '100', 'usd', '92', '2020-01-01']))
      .digest('hex'),
  );
  const fee = { asset_id: 'eur', category_id: 'expense', quantity: '2', included_in_source: true };
  const values = [
    undefined,
    null,
    fee,
    { ...fee, quantity: '3' },
    { ...fee, asset_id: 'usd' },
    { ...fee, category_id: 'other' },
    { ...fee, included_in_source: false },
  ];
  expect(
    new Set(
      values.map((value) =>
        createTransferCommandDigest({ ...command, ...(value === undefined ? {} : { fee: value }) }),
      ),
    ).size,
  ).toBe(values.length);
});
