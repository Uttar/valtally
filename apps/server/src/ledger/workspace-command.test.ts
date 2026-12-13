import { metadataFields } from './tags.js';
import { describe, expect, it } from 'vitest';
import { createTransactionCommandDigest } from '../commands/transaction-receipt.js';
import { createTransferCommandDigest } from '../commands/transfer-receipt.js';

describe('workspace metadata confirmation', () => {
  it('binds comments and tags to transaction and transfer confirmations', () => {
    const transaction = {
      direction: 'expense' as const,
      accountId: 'a',
      categoryId: 'c',
      assetId: 'u',
      quantity: '1.00',
      effectiveDate: '2025-01-02',
    };
    const transfer = {
      sourceAccountId: 'a',
      destinationAccountId: 'b',
      sourceAssetId: 'u',
      sourceQuantity: '1.00',
      destinationAssetId: 'v',
      destinationQuantity: '2.00',
      effectiveDate: '2025-01-02',
    };
    for (const digest of [
      (metadata: {
        merchant?: string | null;
        comment?: string;
        tags?: string[];
        tagIds?: string[];
      }) => createTransactionCommandDigest({ ...transaction, ...metadata }),
      (metadata: {
        merchant?: string | null;
        comment?: string;
        tags?: string[];
        tagIds?: string[];
      }) => createTransferCommandDigest({ ...transfer, ...metadata }),
    ]) {
      expect(digest({ merchant: 'Synthetic shop' })).not.toBe(digest({}));
      expect(digest({ merchant: null })).not.toBe(digest({}));
      expect(digest({ comment: 'Synthetic note' })).not.toBe(digest({}));
      expect(digest({ tags: ['Synthetic tag'] })).not.toBe(digest({}));
      expect(digest({ tagIds: ['a'] })).not.toBe(digest({}));
      expect(digest({ tagIds: ['a'] })).not.toBe(digest({ tagIds: ['b'] }));
      expect(digest({ tagIds: ['a'] })).not.toBe(digest({ tags: ['a'] }));
      expect(digest({ comment: 'Changed' })).not.toBe(digest({ comment: 'Synthetic note' }));
    }
  });
});

it('rejects malformed or unbounded manual metadata before preview', () => {
  expect(metadataFields({ comment: 'Synthetic note', tags: ['Synthetic tag'] })).toEqual([]);
  expect(metadataFields({ merchant: 'Synthetic shop' })).toEqual([]);
  expect(metadataFields({ merchant: null })).toEqual([]);
  expect(metadataFields({ merchant: 'x'.repeat(2001) })).toEqual(['merchant']);
  expect(metadataFields({ merchant: 'x\u0000y' })).toEqual(['merchant']);
  expect(metadataFields({ comment: 'x'.repeat(2001) })).toEqual(['comment']);
  expect(metadataFields({ comment: 'x\u0000y' })).toEqual(['comment']);
  expect(metadataFields({ tags: ['repeat', 'repeat'] })).toEqual(['tags']);
  expect(metadataFields({ tags: Array.from({ length: 17 }, (_, index) => String(index)) })).toEqual(
    ['tags'],
  );
  expect(metadataFields({ tags: [' '] })).toEqual(['tags']);
});

it('bounds existing tag identities and the combined selection without normalizing names', () => {
  const id = '10000000-0000-0000-0000-000000000001';
  expect(metadataFields({ tags: [' exact, name '], tagIds: [id] })).toEqual([]);
  expect(metadataFields({ tagIds: ['invalid'] })).toEqual(['tag_ids']);
  expect(metadataFields({ tagIds: [id, id] })).toEqual(['tag_ids']);
  expect(
    metadataFields({ tags: Array.from({ length: 16 }, (_, index) => String(index)), tagIds: [id] }),
  ).toEqual(['tags']);
});
