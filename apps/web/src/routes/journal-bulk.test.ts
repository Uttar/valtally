import { expect, it } from 'vitest';
import { bulkCorrection } from './journal-bulk.js';
import type { ListJournalHistory200RevisionsItem } from '../api/generated/valtally.js';
const revision: ListJournalHistory200RevisionsItem = {
  id: 'entry',
  revision_id: 'revision',
  revision_number: 2,
  previous_revision_id: 'previous',
  action: 'edit',
  state: 'posted',
  kind: 'expense',
  effective_date: '2026-01-02',
  committed_at: '2026-01-02T12:00:00Z',
  category_name: 'Old',
  category_id: 'old',
  comment: 'Synthetic purchase',
  tags: [{ id: 'tag', name: 'Synthetic' }],
  participant: { id: 'person', name: 'Synthetic' },
  custom_fields: [
    {
      field_id: 'field',
      field_name: 'Synthetic field',
      option_id: 'option',
      option_name: 'Synthetic option',
    },
  ],
  legs: [
    {
      account_id: 'account',
      account_name: 'Synthetic account',
      quantity: '-9007199254740993.12',
      asset: {
        id: 'eur',
        code: 'EUR',
        kind: 'fiat',
        decimal_places: 2,
        display_precision: 2,
        network: null,
        contract_address: null,
      },
    },
  ],
};
it('changes one property and preserves exact finance and metadata through the existing correction contract', () => {
  const command = bulkCorrection(revision, { categoryId: 'new' });
  expect(command).toMatchObject({
    entry_id: 'entry',
    expected_revision_id: 'revision',
    action: 'edit',
    transaction: {
      category_id: 'new',
      amount: { quantity: '9007199254740993.12' },
      comment: 'Synthetic purchase',
      tag_ids: ['tag'],
      participant_id: 'person',
      custom_fields: [{ field_id: 'field', option_id: 'option' }],
    },
  });
  expect('transaction' in command && command.transaction).not.toHaveProperty('items');
  expect(bulkCorrection(revision, { comment: '' })).toMatchObject({
    transaction: { category_id: 'old', comment: '' },
  });
});
it('does not reinterpret transfers, openings or deleted revisions as expense edits', () => {
  expect(() => bulkCorrection({ ...revision, kind: 'transfer' }, { comment: 'x' })).toThrow();
  expect(() => bulkCorrection({ ...revision, kind: 'opening' }, { categoryId: 'x' })).toThrow();
  expect(() => bulkCorrection({ ...revision, state: 'deleted' }, { categoryId: 'x' })).toThrow();
});

it('adds and removes tags by identity, explicitly clears participants and preserves money and itemization', () => {
  const command = bulkCorrection(revision, {
    addTagIds: ['new', 'new'],
    removeTagIds: ['tag'],
    participantId: null,
  });
  expect(command).toMatchObject({
    transaction: {
      tag_ids: ['new'],
      participant_id: null,
      amount: { quantity: '9007199254740993.12' },
      effective_date: revision.effective_date,
      custom_fields: [{ field_id: 'field', option_id: 'option' }],
    },
  });
  expect(command.transaction).not.toHaveProperty('items');
  expect(command.transaction).not.toHaveProperty('merchant');
  expect(bulkCorrection(revision, { addTagIds: ['tag'], participantId: 'other' })).toMatchObject({
    transaction: { tag_ids: ['tag'], participant_id: 'other' },
  });
  expect(() =>
    bulkCorrection(revision, { addTagIds: Array.from({ length: 16 }, (_, i) => `new-${i}`) }),
  ).toThrow('bulk_tag_limit');
  expect(
    bulkCorrection(revision, {
      addTagIds: Array.from({ length: 16 }, (_, i) => `new-${i}`),
      removeTagIds: ['tag'],
    }).transaction.tag_ids,
  ).toHaveLength(16);
});

it('applies both opted-in fields and preserves untouched values, including an explicit empty comment', () => {
  expect(bulkCorrection(revision, { categoryId: 'new', comment: '' })).toMatchObject({
    transaction: {
      category_id: 'new',
      comment: '',
      amount: { quantity: '9007199254740993.12' },
      effective_date: '2026-01-02',
    },
  });
  expect(bulkCorrection(revision, {})).toMatchObject({
    transaction: { category_id: 'old', comment: 'Synthetic purchase' },
  });
});
