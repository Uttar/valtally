import { bankSyncDateFrom } from './worker.js';
import { describe, expect, it } from 'vitest';
import { bankBalanceDifference } from './workflow.js';
import { merchantKey, bankCategoryLookup } from './category-suggestions.js';

it('keeps ambiguity, inactive categories and income separate across a page', () => {
  const lookup = bankCategoryLookup(
    [
      { id: 'a', name: 'Taxi', direction: 'expense' },
      { id: 'b', name: 'Travel', direction: 'expense' },
      { id: 'c', name: 'Refund', direction: 'income' },
    ],
    ['a', 'b', 'a', 'c', 'archived'].map((category_id) => ({
      category_id,
      entry_kind: category_id === 'c' || category_id === 'archived' ? 'income' : 'expense',
      comment: 'Uber',
    })),
  );
  expect(lookup('UBER', 'expense')).toBeNull();
  expect(lookup('Uber *Trip', 'income')).toEqual({ category_id: 'c', source: 'history' });
});
const categories = [
  { id: 'taxi', name: 'Такси', direction: 'expense' },
  { id: 'work', name: 'Work', direction: 'expense' },
  { id: 'food', name: 'Restaurants', direction: 'expense' },
];
describe('deterministic bank review defaults', () => {
  it('distinguishes Uber rides from food and preserves personal choices over dictionary defaults', () => {
    expect(merchantKey(' UBER *TRIP 123 ')).toBe('uber');
    const suggest = bankCategoryLookup(categories, []);
    expect(suggest('UBER *TRIP 456', 'expense')).toEqual({
      category_id: 'taxi',
      source: 'dictionary',
    });
    expect(suggest('Uber Eats', 'expense')).toEqual({
      category_id: 'food',
      source: 'dictionary',
    });
    expect(
      bankCategoryLookup(categories, [
        { comment: 'Uber *trip 123', entry_kind: 'expense', category_id: 'work' },
      ])('UBER *TRIP 456', 'expense'),
    ).toEqual({ category_id: 'work', source: 'history' });
  });
  it('does not guess for ambiguity, missing categories, partial words, or wrong direction', () => {
    expect(
      bankCategoryLookup(categories, [
        { comment: 'Uber', entry_kind: 'expense', category_id: 'work' },
        { comment: 'Uber', entry_kind: 'expense', category_id: 'taxi' },
      ])('Uber', 'expense'),
    ).toBeNull();
    expect(bankCategoryLookup([], [])('Uber', 'expense')).toBeNull();
    expect(bankCategoryLookup(categories, [])('Uber', 'income')).toBeNull();
    expect(bankCategoryLookup(categories, [])('Uberville', 'expense')).toBeNull();
    expect(
      bankCategoryLookup([...categories, { id: 'other', name: 'Taxi', direction: 'expense' }], [])(
        'Uber',
        'expense',
      ),
    ).toBeNull();
  });
});
it('compares large and negative bank balances across scales without rounding or floating point', () => {
  expect(bankBalanceDifference('9007199254740993123', 3, 900719925474099312n, 2)).toEqual({
    matches: false,
    difference: '0.003',
  });
  expect(bankBalanceDifference('-1230', 3, -123n, 2)).toEqual({ matches: true, difference: '0' });
  expect(bankBalanceDifference('-123', 2, 100n, 2)).toEqual({
    matches: false,
    difference: '-2.23',
  });
});

it('recovers a limited catch-up after an earlier successful sync without repeating its oversized window', () => {
  const oldSuccess = new Date('2020-01-20T12:00:00Z');
  expect(bankSyncDateFrom(oldSuccess, '2026-09-19')).toBe('2026-09-19');
  expect(bankSyncDateFrom(null, '2026-09-19')).toBe('2026-09-19');
  expect(bankSyncDateFrom(new Date('2026-09-26T12:00:00Z'), null)).toBe('2026-09-19');
  expect(bankSyncDateFrom(null, null)).toBeNull();
});

it('keeps bank seller names separate from remittance text and chooses the directional counterparty', async () => {
  const { normalizeBankTransaction } = await import('./enable-banking.js');
  const base = {
    transaction_amount: { amount: '1', currency: 'EUR' },
    status: 'BOOK',
    booking_date: '2020-01-01',
    credit_debit_indicator: 'DBIT',
    remittance_information: ['Synthetic note'],
  };
  expect(normalizeBankTransaction(base)).not.toHaveProperty('merchant');
  expect(
    normalizeBankTransaction({
      ...base,
      creditor: { name: 'Synthetic shop' },
      debtor: { name: 'Synthetic sender' },
    }),
  ).toMatchObject({ merchant: 'Synthetic shop', description: 'Synthetic note' });
  expect(
    normalizeBankTransaction({
      ...base,
      credit_debit_indicator: 'CRDT',
      debtor: { name: 'Synthetic sender' },
    }),
  ).toMatchObject({ merchant: 'Synthetic sender' });
  expect(() =>
    normalizeBankTransaction({ ...base, creditor: { name: 'x'.repeat(2001) } }),
  ).toThrow();
});
