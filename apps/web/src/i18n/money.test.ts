import {
  Children,
  createElement,
  isValidElement,
  type ComponentProps,
  type FocusEvent,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { describe, expect, it } from 'vitest';

import {
  formatExactRate,
  formatExactDecimal,
  formatExactMoney,
  parseExactMoneyInput,
  parseExactMoneyExpression,
  ungroupExactMoneyInput,
  MoneyField,
} from './money.js';
import { formatBankHistoryAmount } from '../plugins/enable-banking/history.js';

const NBSP = '\u00a0';

describe('money editing display', () => {
  it.each([
    ['en', '100,000', '100000'],
    ['ru', '100 000', '100000'],
    ['ru', `100${NBSP}000`, '100000'],
    ['fr', '100\u202f000', '100000'],
    ['fr', `100${NBSP}000`, '100000'],
    ['fr', '100 000', '100000'],
  ])('allows appending a digit after refocusing %s %s', (locale, shown, editable) => {
    const prepared = ungroupExactMoneyInput(shown, locale, 2, true);
    expect(prepared).toBe(editable);
    expect(parseExactMoneyExpression(`${prepared}0`, locale, 2)).toBe('1000000');
  });

  it.each([
    ['en', '-9,007,199,254,740,993.1200', '-9007199254740993.1200'],
    ['ru', '-9\u00a0007\u00a0199\u00a0254\u00a0740\u00a0993,1200', '-9007199254740993,1200'],
    ['fr', '-9\u202f007\u202f199\u202f254\u202f740\u202f993,1200', '-9007199254740993,1200'],
    ['ru', '100 000.1200', '100000.1200'],
    ['fr', '100\u202f000.1200', '100000.1200'],
    ['en', '000,001.2000', '000001.2000'],
  ])('preserves every digit and the decimal separator in %s %s', (locale, shown, editable) => {
    expect(ungroupExactMoneyInput(shown, locale, 4, true)).toBe(editable);
  });

  it.each([
    ['en', '100,0000'],
    ['ru', '100 0000'],
    ['fr', '100\u202f0000'],
    ['en', '1,00,000'],
    ['ru', '1 00 000'],
    ['fr', '1\u202f00\u202f000'],
    ['en', '1,000.001'],
    ['ru', '1 000,001'],
    ['fr', '1\u202f000,001'],
    ['en', '1,000 + 2,000'],
    ['ru', '1 000 + 2 000'],
    ['fr', '1\u202f000 + 2\u202f000'],
    ['ru', '1 000 +'],
    ['en', '(1,000)'],
    ['fr', '+1\u202f000'],
    ['en', '1 000'],
    ['en', ''],
  ])('keeps an invalid amount or expression verbatim in %s: %s', (locale, draft) => {
    expect(ungroupExactMoneyInput(draft, locale, 2, true)).toBe(draft);
  });

  it('keeps strict decimal-field parsing separate from expression keyboard-dot support', () => {
    expect(ungroupExactMoneyInput('100\u202f000.12', 'fr', 2)).toBe('100\u202f000.12');
    expect(ungroupExactMoneyInput('100\u202f000,12', 'fr', 2)).toBe('100000,12');
  });

  function renderField(onChange: (value: string) => void) {
    let input!: ComponentProps<'input'>;
    function Probe() {
      const field = MoneyField({
        name: 'entry-amount',
        label: 'Amount',
        value: '100,000',
        decimalPlaces: 2,
        allowExpressions: true,
        onChange,
      });
      if (!isValidElement<{ children: ReactNode }>(field)) throw new Error('missing field');
      const element = Children.toArray(field.props.children).find(
        (child) => isValidElement(child) && child.type === 'input',
      );
      if (!isValidElement<ComponentProps<'input'>>(element)) throw new Error('missing input');
      input = element.props;
      return field;
    }
    const html = renderToStaticMarkup(
      createElement(IntlProvider, { locale: 'en' }, createElement(Probe)),
    );
    return { input, html };
  }

  it('requests autocomplete off while preserving the field name and accessible label', () => {
    const { input, html } = renderField(() => undefined);
    expect(input.autoComplete).toBe('off');
    expect(input.name).toBe('entry-amount');
    expect(html).toContain(`for="${input.id}"`);
    expect(html).toContain('>Amount</label>');
  });

  it('does not emit a parent draft change merely because an amount receives focus', () => {
    const changes: string[] = [];
    const { input } = renderField((value) => changes.push(value));
    expect(input.onFocus).toBeTypeOf('function');
    input.onFocus!({
      currentTarget: {
        selectionStart: 4,
        selectionEnd: 7,
        selectionDirection: 'backward',
      },
    } as unknown as FocusEvent<HTMLInputElement>);
    expect(changes).toEqual([]);
  });
});

describe('operation amount expressions', () => {
  it.each([
    ['ru', '1 150,11-251,12', 2, '898.99'],
    ['ru', `1${NBSP}150,11 - 251.12`, 2, '898.99'],
    ['ru', '898.99', 2, '898.99'],
    ['ru', '1\u202f150.11-251.12', 2, '898.99'],
    ['en', '1,150.11 - 251.12', 2, '898.99'],
    ['en', '0.1+0.2', 2, '0.3'],
    ['en', '2 + 3 * 4', 2, '14'],
    ['en', '(2 + 3) * 4', 2, '20'],
    ['en', '-(2-5) + +1', 2, '4'],
    ['en', '10/4', 2, '2.5'],
    ['en', '1/3*3', 2, '1'],
    ['en', '1/8*2', 2, '0.25'],
    ['en', '0.001*1000', 0, '1'],
    ['en', '9007199254740993.01 + 0.02', 2, '9007199254740993.03'],
    ['en', '1-2', 2, '-1'],
    ['en', '1-1', 2, '0'],
    ['ru', '1+', 2, undefined],
    ['ru', '1/0', 2, undefined],
    ['ru', '1/3', 2, undefined],
    ['en', '1/8', 2, undefined],
    ['ru', '898.999', 2, undefined],
    ['ru', '1,2.3', 2, undefined],
    ['ru', '1 15,01+2', 2, undefined],
    ['en', '(1+2', 2, undefined],
    ['en', '1+2)', 2, undefined],
    ['en', '2(3)', 2, undefined],
    ['en', '1e2', 2, undefined],
    ['en', '2**3', 2, undefined],
    ['en', 'Math.random()', 2, undefined],
    ['en', '1'.repeat(79), 0, undefined],
    ['en', `${'9'.repeat(78)}+1`, 0, undefined],
    ['en', '1+'.repeat(130) + '1', 2, undefined],
    ['en', '', 2, undefined],
    ['en', '1', 31, undefined],
  ])('evaluates %s %s exactly at precision %s', (locale, input, places, expected) => {
    expect(parseExactMoneyExpression(input, locale, places)).toBe(expected);
  });
});

it.each(['en', 'ru', 'fr'])(
  'renders zero bank debits and credits without a negative zero in %s',
  (locale) => {
    expect(formatBankHistoryAmount('0', 'expense', locale)).toBe('0');
    expect(formatBankHistoryAmount('0', 'income', locale)).toBe('0');
  },
);

it('preserves exact bank history signs and rejects malformed amounts', () => {
  expect(formatBankHistoryAmount('9007199254740993.123456789', 'expense', 'ru')).toBe(
    '-9\u00a0007\u00a0199\u00a0254\u00a0740\u00a0993,123456789',
  );
  expect(formatBankHistoryAmount('0.01', 'income', 'en')).toBe('0.01');
  expect(() => formatBankHistoryAmount('invalid', 'expense', 'en')).toThrow(
    'invalid exact decimal',
  );
});

describe('exact localized money', () => {
  it.each([
    ['en', '1,234.50', 2, '1234.5'],
    ['fr', '1\u202f234,56', 2, '1234.56'],
    ['fr', '14.5', 2, undefined],
    ['fr', '1,2.3', 2, undefined],
    ['ru', `1${NBSP}234,50`, 2, '1234.5'],
    ['ru', '001,20', 2, '1.2'],
    ['ru', '-0,00', 2, '0'],
    ['ru', '14.5', 2, undefined],
    ['en', '1,23.45', 2, undefined],
    ['ru', '14,500', 2, undefined],
  ])('parses %s input without accepting ambiguous notation', (locale, input, places, expected) => {
    expect(parseExactMoneyInput(input, locale, places)).toBe(expected);
  });

  it.each([
    ['en', '-1234567.8', `-RUB${NBSP}1,234,567.80`],
    ['ru', '-1234567.8', `-1${NBSP}234${NBSP}567,80${NBSP}RUB`],
  ])('formats canonical money in %s without losing exact digits', (locale, quantity, expected) => {
    expect(formatExactMoney(quantity, { code: 'RUB', decimalPlaces: 2 }, locale)).toBe(expected);
  });
});

it('preserves every source decimal digit while changing locale before asset mapping', () => {
  expect(formatExactDecimal('9007199254740993.123456789', 'ru')).toBe(
    '9\u00a0007\u00a0199\u00a0254\u00a0740\u00a0993,123456789',
  );
  expect(parseExactMoneyInput(formatExactDecimal('-12.34', 'ru'), 'ru', 2)).toBe('-12.34');
});

it('uses an explicit display label without interpreting it as a currency or changing exact precision', () => {
  const asset = { code: 'VTU000001', decimalPlaces: 8, displayLabel: ' ₽ ' };
  expect(formatExactMoney('9007199254740993.12345678', asset, 'en')).toBe(
    ' ₽ \u00a09,007,199,254,740,993.12345678',
  );
  expect(formatExactMoney('1.2', { ...asset, displayLabel: 'USD' }, 'ru')).toBe(
    '1,20000000\u00a0USD',
  );
});

it('formats exact provider rates with fractional trailing zeros in both locales', () => {
  expect(formatExactRate('50000.00', 'en')).toBe('50,000');
  expect(formatExactRate('1.2300', 'ru')).toBe('1,23');
  expect(formatExactRate('9007199254740993.1234567890123456789000', 'en')).toBe(
    '9,007,199,254,740,993.1234567890123456789',
  );
});

it('displays a 79-digit fee-inclusive debit exactly while input keeps the 78-digit posting limit', () => {
  const principal = '9'.repeat(78);
  const total = (BigInt(principal) * 2n).toString();
  const asset = { code: 'EUR', decimalPlaces: 0 };
  expect(formatExactMoney(total, asset, 'en').replace(/[^0-9]/g, '')).toBe(total);
  expect(formatExactMoney(total, asset, 'ru').replace(/[^0-9]/g, '')).toBe(total);
  expect(parseExactMoneyInput(total, 'en', 0)).toBeUndefined();
  expect(parseExactMoneyInput(principal, 'en', 0)).toBe(principal);
  expect(() => formatExactMoney('1'.repeat(111), asset, 'en')).toThrow();
});

it('formats explicit positive journal signs without changing canonical input quantities', () => {
  expect(
    formatExactMoney('1234.56', { code: 'EUR', decimalPlaces: 2 }, 'en', 'exceptZero'),
  ).toContain('+');
  expect(formatExactMoney('-12', { code: 'EUR', decimalPlaces: 2 }, 'en', 'exceptZero')).toContain(
    '-',
  );
  expect(
    formatExactMoney('0', { code: 'EUR', decimalPlaces: 2 }, 'en', 'exceptZero'),
  ).not.toContain('+');
});

it('round-trips French money beyond floating-point precision', () => {
  const amount = '9007199254740993.12';
  const shown = formatExactDecimal(amount, 'fr');
  expect(shown).toBe('9\u202f007\u202f199\u202f254\u202f740\u202f993,12');
  expect(parseExactMoneyInput(shown, 'fr', 2)).toBe(amount);
});
