import { validateJournalDrafts, type JournalDraft } from './writer.js';
import { isEffectiveDate } from './effective-date.js';
import { randomBytes, randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createOpeningPreviewReceipt } from '../commands/opening-receipt.js';
import {
  createTransactionCommandDigest,
  createTransactionPreviewReceipt,
  createTransactionResourceDigest,
  verifyTransactionPreviewReceipt,
} from '../commands/transaction-receipt.js';
import { parseCanonicalQuantity, transactionPostingQuantities } from './opening-amount.js';

describe('expense and income command primitives', () => {
  it.each([
    ['expense', 'asset', -12_345n, 12_345n],
    ['expense', 'liability', -12_345n, 12_345n],
    ['income', 'asset', 12_345n, -12_345n],
    ['income', 'liability', 12_345n, -12_345n],
  ] as const)(
    'maps a positive %s on a %s account to exact balanced legs',
    (direction, _role, user, category) => {
      expect(transactionPostingQuantities(direction, 12_345n)).toEqual({ user, category });
      expect(user + category).toBe(0n);
    },
  );

  it('rejects zero, signed, exponent, excess-precision, and over-wide transaction quantities', () => {
    for (const quantity of ['0', '-1', '+1', '1e2', '0.001', '9'.repeat(79)]) {
      const parsed = parseCanonicalQuantity(quantity, 2);
      const accepted = parsed.ok && parsed.atoms > 0n;
      expect(accepted, `invalid positive quantity ${JSON.stringify(quantity)} was accepted`).toBe(
        false,
      );
    }
  });

  it('binds receipts to the transaction operation, command, category, account, asset, and versions', () => {
    const masterKey = randomBytes(32);
    const actorId = randomUUID();
    const financialSpaceId = randomUUID();
    const accountId = randomUUID();
    const categoryId = randomUUID();
    const assetId = randomUUID();
    const commandDigest = createTransactionCommandDigest({
      direction: 'expense',
      accountId,
      categoryId,
      assetId,
      quantity: '12.34',
      effectiveDate: '2026-09-06',
    });
    const baseCommand = {
      direction: 'expense' as const,
      accountId,
      categoryId,
      assetId,
      quantity: '12.34',
      effectiveDate: '2026-09-06',
    };
    const merchantDigest = createTransactionCommandDigest({
      ...baseCommand,
      merchant: 'Synthetic shop',
    });
    expect(merchantDigest).not.toBe(commandDigest);
    expect(
      createTransactionCommandDigest({ ...baseCommand, merchant: 'Other synthetic shop' }),
    ).not.toBe(merchantDigest);
    expect(createTransactionCommandDigest({ ...baseCommand, merchant: null })).not.toBe(
      commandDigest,
    );
    const resourceDigest = createTransactionResourceDigest({
      accountAccountingRole: 'asset',
      accountAssetPolicy: 'single_asset',
      accountAssetId: assetId,
      categoryDirection: 'expense',
      assetId,
      assetCode: 'EUR',
      assetKind: 'fiat',
      assetDecimalPlaces: 2,
      assetNetwork: null,
      assetContractAddress: null,
    });
    const expected = {
      actorId,
      financialSpaceId,
      commandDigest,
      resourceDigest,
      accountVersion: 2,
      categoryVersion: 3,
      ledgerVersion: '7',
    };
    const expiresAt = new Date('2026-09-06T10:05:00.000Z');
    const now = new Date('2026-09-06T10:00:00.000Z');
    const receipt = createTransactionPreviewReceipt(masterKey, { ...expected, expiresAt });
    const openingReceipt = createOpeningPreviewReceipt(masterKey, {
      actorId,
      financialSpaceId,
      accountId,
      commandDigest,
      resourceDigest,
      accountVersion: 2,
      ledgerVersion: '7',
      expiresAt,
    });

    expect(verifyTransactionPreviewReceipt(masterKey, receipt, expected, now)).toEqual({
      kind: 'valid',
    });
    expect(
      verifyTransactionPreviewReceipt(
        masterKey,
        receipt,
        { ...expected, commandDigest: '0'.repeat(64) },
        now,
      ),
    ).toEqual({ kind: 'invalid' });
    expect(
      verifyTransactionPreviewReceipt(
        masterKey,
        receipt,
        { ...expected, resourceDigest: '0'.repeat(64) },
        now,
      ),
    ).toEqual({ kind: 'stale' });
    expect(
      verifyTransactionPreviewReceipt(masterKey, receipt, { ...expected, categoryVersion: 4 }, now),
    ).toEqual({ kind: 'stale' });
    expect(verifyTransactionPreviewReceipt(masterKey, receipt, expected, expiresAt)).toEqual({
      kind: 'expired',
    });
    expect(verifyTransactionPreviewReceipt(masterKey, openingReceipt, expected, now)).toEqual({
      kind: 'invalid',
    });
  });
});

describe('itemized transaction arithmetic and preview binding', () => {
  it('allocates exact items and the remainder once, including zero-price items', async () => {
    const { allocateItems } = await import('./transaction-items.js');
    const a = '10000000-0000-4000-8000-000000000001';
    const b = '20000000-0000-4000-8000-000000000002';
    expect(
      allocateItems(
        [
          { name: 'Synthetic food', amount: '0.1' },
          { name: 'Synthetic soap', amount: '0.2', category_id: b },
          { name: 'Synthetic gift', amount: '0' },
        ],
        100n,
        2,
        a,
      ),
    ).toEqual({
      remainder: 70n,
      allocations: [
        [a, 80n],
        [b, 20n],
      ],
    });
    expect(allocateItems([], 100n, 2, a)).toEqual({ remainder: 100n, allocations: [[a, 100n]] });
    expect(
      allocateItems([{ name: 'Synthetic full split', amount: '1', category_id: b }], 100n, 2, a),
    ).toEqual({ remainder: 0n, allocations: [[b, 100n]] });
    expect(
      allocateItems(
        [{ name: 'Synthetic large', amount: '9007199254740993.01' }],
        900719925474099302n,
        2,
        a,
      )?.remainder,
    ).toBe(1n);
  });
  it('rejects excess totals, imprecise or invalid data without rounding', async () => {
    const { allocateItems } = await import('./transaction-items.js');
    for (const item of [
      { name: 'Synthetic', amount: '1.01' },
      { name: 'Synthetic', amount: '0.001' },
      { name: 'Synthetic', amount: '-1' },
      { name: '', amount: '1' },
      { name: 'Synthetic', amount: '1', quantity: '0' },
      { name: 'Synthetic', amount: '1', quantity: '0.1234567' },
      { name: 'Synthetic', amount: '1', unit_price: '0.001' },
      { name: 'Synthetic\u0000', amount: '1' },
    ])
      expect(allocateItems([item], 100n, 2, 'a')).toBeUndefined();
    expect(
      allocateItems(
        Array.from({ length: 201 }, () => ({ name: 'Synthetic', amount: '0' })),
        100n,
        2,
        'a',
      ),
    ).toBeUndefined();
  });
  it('binds item order, details and explicit clearing into the financial command digest', () => {
    const command = {
      direction: 'expense' as const,
      accountId: randomUUID(),
      categoryId: randomUUID(),
      assetId: randomUUID(),
      quantity: '10',
      effectiveDate: '2020-01-01',
    };
    const items = [
      { name: 'Synthetic A', amount: '1' },
      { name: 'Synthetic B', amount: '2' },
    ];
    const digest = createTransactionCommandDigest({ ...command, items });
    for (const changed of [
      [],
      [...items].reverse(),
      [{ ...items[0]!, amount: '2' }, items[1]!],
      [{ ...items[0]!, category_id: randomUUID() }, items[1]!],
      [{ ...items[0]!, quantity: '2' }, items[1]!],
    ])
      expect(createTransactionCommandDigest({ ...command, items: changed })).not.toBe(digest);
    expect(createTransactionCommandDigest(command)).not.toBe(
      createTransactionCommandDigest({ ...command, items: [] }),
    );
  });
});

describe('shared Ledger draft invariants', () => {
  function draft(): JournalDraft {
    return {
      entry: {
        id: 'entry',
        financial_space_id: 'space',
        origin: 'manual',
        entry_kind: 'expense',
        opening_account_id: null,
        current_revision_id: 'revision',
      },
      revision: {
        id: 'revision',
        financial_space_id: 'space',
        journal_entry_id: 'entry',
        revision_number: 1,
        operation: 'create',
        state: 'posted',
        entry_kind: 'expense',
        effective_date: '2024-02-29',
        timezone: 'UTC',
        actor_id: 'actor',
        correlation_id: 'correlation',
        committed_at: new Date('2024-03-01Z'),
        ledger_version: '1',
      },
      postings: ['-9007199254740993', '9007199254740993'].map((quantity, index) => ({
        financial_space_id: 'space',
        journal_entry_id: 'entry',
        revision_id: 'revision',
        posting_index: index,
        account_id: `account-${index}`,
        asset_id: 'asset',
        quantity,
        reconciliation_line_id: index === 0 ? 'line' : null,
      })),
    };
  }
  it('accepts exact balanced amounts beyond Number precision and valid leap dates', () => {
    expect(() => validateJournalDrafts('space', [draft()])).not.toThrow();
  });
  it('rejects cross-asset cancellation, cross-space legs, zero, decimal and unbalanced atoms', () => {
    for (const change of [
      { asset_id: 'other' },
      { financial_space_id: 'other' },
      { quantity: '0' },
      { quantity: '1.0' },
      { quantity: '9007199254740992' },
      { revision_id: 'other' },
    ]) {
      const value = draft();
      const postings = [{ ...value.postings[0]!, ...change }, value.postings[1]!];
      expect(() => validateJournalDrafts('space', [{ ...value, postings }])).toThrow(
        'invalid_journal_draft',
      );
    }
  });
  it('requires a predecessor for corrections and no postings for a deletion', () => {
    const value = draft();
    const revision = {
      ...value.revision,
      operation: 'delete' as const,
      state: 'deleted' as const,
      revision_number: 2,
      previous_revision_id: 'previous',
    };
    expect(() => validateJournalDrafts('space', [{ revision, postings: [] }])).not.toThrow();
    expect(() =>
      validateJournalDrafts('space', [{ revision, postings: value.postings }]),
    ).toThrow();
    expect(() =>
      validateJournalDrafts('space', [
        { revision: { ...revision, previous_revision_id: null }, postings: [] },
      ]),
    ).toThrow();
  });
  it('rejects duplicate identities in a batch before persistence', () => {
    expect(() => validateJournalDrafts('space', [draft(), draft()])).toThrow();
  });
  it.each(['2025-02-29', '2024-02-30', '2025-04-31', '0000-01-01', '2025-13-01', 'not-a-date'])(
    'rejects normalized or malformed date %s',
    (effective_date) => {
      const value = draft();
      expect(isEffectiveDate(effective_date)).toBe(false);
      expect(() =>
        validateJournalDrafts('space', [
          { ...value, revision: { ...value.revision, effective_date } },
        ]),
      ).toThrow();
    },
  );
});
