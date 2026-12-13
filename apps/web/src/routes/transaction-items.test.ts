import { describe, expect, it } from 'vitest';
import {
  itemDrafts,
  parseItemDrafts,
  itemMismatch,
  localizeItemDraft,
  itemAmountFromAtoms,
} from './transaction-items.js';
import { formatExactDecimal } from '../i18n/money.js';
describe('manual itemization inputs', () => {
  it('keeps optional fields absent and exact item totals authoritative', () => {
    const draft = itemDrafts([{ name: 'Synthetic milk', amount: '1.2' }], 'en');
    expect(parseItemDrafts(draft, 2)).toEqual([{ name: 'Synthetic milk', amount: '1.2' }]);
    expect(
      itemMismatch(
        { name: 'Synthetic weighed', amount: '1', quantity: '0.333333', unit_price: '3' },
        2,
      ),
    ).toBe(true);
    expect(
      itemMismatch(
        {
          name: 'Synthetic discounted',
          amount: '10',
          quantity: '2',
          unit_price: '6',
          discount: '2',
        },
        2,
      ),
    ).toBe(false);
  });
  it('formats zero and whole remainders without violating the canonical decimal formatter', () => {
    for (const [atoms, value] of [
      [0n, '0'],
      [2000n, '20'],
      [123n, '1.23'],
      [-1n, '-0.01'],
      [-25n, '-0.25'],
    ] as const) {
      expect(itemAmountFromAtoms(atoms, 2)).toBe(value);
      expect(() => formatExactDecimal(itemAmountFromAtoms(atoms, 2), 'en')).not.toThrow();
    }
  });
  it('preserves canonical values across locale switches and accepts new locale input', () => {
    const draft = itemDrafts(
      [{ name: 'Synthetic item', amount: '1.23', quantity: '0.5', unit_price: '2.46' }],
      'en',
    )[0]!;
    const localized = localizeItemDraft(draft, 'ru', 2);
    expect(localized.amount).toBe('1,23');
    expect(parseItemDrafts([localized], 2)).toEqual(parseItemDrafts([draft], 2));
    expect(parseItemDrafts([{ ...localized, amount: '2,34' }], 2)?.[0]?.amount).toBe('2.34');
  });
});

it('never promotes an invalid old-locale amount into a valid different amount on language change', () => {
  const d = { ...itemDrafts([{ name: 'Synthetic', amount: '1' }], 'fr')[0]!, amount: '1,234' };
  expect(parseItemDrafts([d], 2)).toBeUndefined();
  const converted = localizeItemDraft(d, 'en', 2);
  expect(converted.amount).toBe('1,234');
  expect(parseItemDrafts([converted], 2)).toBeUndefined();
});
