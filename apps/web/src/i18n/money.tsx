import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { defineMessages, useIntl } from 'react-intl';

import styles from '../styles/form.module.css';

const MAX_INPUT_LENGTH = 110;
const MAX_ATOMIC_DIGITS = 78;
const MAX_EXPRESSION_LENGTH = 256;
const CANONICAL_QUANTITY = /^(?:0|-?(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9]))$/;
const NUMBER_PARTS = new Set<Intl.NumberFormatPartTypes>([
  'integer',
  'group',
  'decimal',
  'fraction',
]);

const messages = defineMessages({
  formulaKeyboard: {
    defaultMessage: 'Formula',
    description:
      'Toggle the full keyboard to enter an arithmetic expression in a phone amount field.',
  },
  invalidExpression: {
    defaultMessage:
      'Enter a valid expression using +, -, *, / and parentheses. Its result must be exact with up to {places, plural, one {# decimal place} other {# decimal places}}; division by zero is not allowed.',
    description:
      'Validation for calculator expressions in an operation amount field; results are never rounded.',
  },
  invalid: {
    defaultMessage:
      'Enter an exact amount with up to {places, plural, one {# decimal place} other {# decimal places}} using your locale’s separators.',
    description: 'Validation message for a locale-aware exact money field.',
  },
});

interface ExactMoneyAsset {
  readonly displayLabel?: string | null | undefined;
  readonly code: string;
  readonly decimalPlaces: number;
}

interface LocaleNumberShape {
  readonly decimal: string;
  readonly digits: ReadonlyMap<string, string>;
  readonly group: string;
  readonly minus: string;
  readonly localizedDigits: ReadonlyMap<string, string>;
  readonly currencyFormats: Map<string, Intl.NumberFormat>;
  readonly primaryGroupSize: number;
  readonly secondaryGroupSize: number;
}

// One active locale bounds the cache; keys depend only on formatting options, never amounts.
let activeNumberShape: { locale: string; shape: LocaleNumberShape } | undefined;
function localeNumberShape(locale: string): LocaleNumberShape {
  if (activeNumberShape?.locale === locale) return activeNumberShape.shape;
  const digitFormatter = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 0,
    useGrouping: false,
  });
  const digits = new Map<string, string>();
  for (let digit = 0; digit <= 9; digit += 1) {
    digits.set(digitFormatter.format(digit), String(digit));
  }

  // This fixed probe discovers CLDR punctuation and grouping. No financial quantity is
  // converted to a JavaScript number.
  const parts = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    minimumFractionDigits: 1,
    useGrouping: true,
  }).formatToParts(-1234567890123.4);
  const groups = parts
    .filter((part) => part.type === 'integer')
    .map((part) => [...part.value].length);
  const primaryGroupSize = groups.at(-1) ?? 3;
  const shape: LocaleNumberShape = {
    localizedDigits: new Map([...digits].map(([digit, ascii]) => [ascii, digit])),
    currencyFormats: new Map(),
    decimal: parts.find((part) => part.type === 'decimal')?.value ?? '.',
    digits,
    group: parts.find((part) => part.type === 'group')?.value ?? ',',
    minus: parts.find((part) => part.type === 'minusSign')?.value ?? '-',
    primaryGroupSize,
    secondaryGroupSize: groups.at(-2) ?? primaryGroupSize,
  };
  activeNumberShape = { locale, shape };
  return shape;
}

function asciiDigits(value: string, digits: ReadonlyMap<string, string>): string | undefined {
  let result = '';
  for (const digit of value) {
    const ascii = digits.get(digit);
    if (ascii === undefined) return undefined;
    result += ascii;
  }
  return result;
}

function ungroupInteger(value: string, shape: LocaleNumberShape): string | undefined {
  const groups = value.split(shape.group);
  const normalized = groups.map((group) => asciiDigits(group, shape.digits));
  if (normalized.some((group) => group === undefined || group.length === 0)) return undefined;
  const values = normalized as string[];
  if (values.length === 1) return values[0];
  if (values.at(-1)?.length !== shape.primaryGroupSize) return undefined;
  if (values[0]!.length > shape.secondaryGroupSize) return undefined;
  if (values.slice(1, -1).some((group) => group.length !== shape.secondaryGroupSize)) {
    return undefined;
  }
  return values.join('');
}

function validPrecision(decimalPlaces: number): boolean {
  return Number.isInteger(decimalPlaces) && decimalPlaces >= 0 && decimalPlaces <= 30;
}

function localizedExpressionOperand(input: string, shape: LocaleNumberShape): string {
  let localized = input;
  // A keyboard dot is decimal punctuation only when it cannot be a group separator.
  if (shape.decimal === ',' && shape.group !== '.') localized = localized.replace(/\./g, ',');
  if (/^[\s\u00a0\u202f]$/u.test(shape.group)) {
    localized = localized.replace(/[ \u00a0\u202f]/g, shape.group);
  }
  return localized;
}

export function parseExactMoneyInput(
  input: string,
  locale: string,
  decimalPlaces: number,
): string | undefined {
  if (!validPrecision(decimalPlaces) || input.length === 0 || input.length > MAX_INPUT_LENGTH) {
    return undefined;
  }
  const shape = localeNumberShape(locale);
  const negative = input.startsWith(shape.minus);
  const unsigned = negative ? input.slice(shape.minus.length) : input;
  const sections = unsigned.split(shape.decimal);
  if (sections.length > 2) return undefined;

  const integer = ungroupInteger(sections[0] ?? '', shape);
  const fraction = sections.length === 1 ? '' : asciiDigits(sections[1] ?? '', shape.digits);
  if (integer === undefined || fraction === undefined) return undefined;
  if (sections.length === 2 && fraction.length === 0) return undefined;
  if (fraction.length > decimalPlaces) return undefined;

  const canonicalInteger = integer.replace(/^0+(?=[0-9])/, '');
  const atoms = `${canonicalInteger}${fraction.padEnd(decimalPlaces, '0')}`.replace(/^0+/, '');
  if (atoms.length > MAX_ATOMIC_DIGITS) return undefined;
  const canonicalFraction = fraction.replace(/0+$/, '');
  const zero = /^0+$/.test(canonicalInteger) && canonicalFraction.length === 0;
  if (zero) return '0';
  return `${negative ? '-' : ''}${canonicalInteger}${
    canonicalFraction.length === 0 ? '' : `.${canonicalFraction}`
  }`;
}

/** Remove display grouping only from a complete, valid plain amount, never an expression. */
export function ungroupExactMoneyInput(
  input: string,
  locale: string,
  decimalPlaces: number,
  allowExpressions = false,
): string {
  const shape = localeNumberShape(locale);
  const localized = allowExpressions ? localizedExpressionOperand(input, shape) : input;
  if (parseExactMoneyInput(localized, locale, decimalPlaces) === undefined) return input;
  if (allowExpressions && /^[\s\u00a0\u202f]$/u.test(shape.group)) {
    return input.replace(/[ \u00a0\u202f]/g, '');
  }
  return input.split(shape.group).join('');
}

function ungroupedSelectionOffset(source: string, edited: string, offset: number): number {
  let position = 0;
  for (let index = 0; index < offset; index += 1) {
    if (source[index] === edited[position]) position += 1;
  }
  return position;
}

/** Bounded arithmetic grammar; rational BigInts preserve even intermediate divisions. */
export function parseExactMoneyExpression(
  input: string,
  locale: string,
  decimalPlaces: number,
): string | undefined {
  if (!validPrecision(decimalPlaces) || input.length > MAX_EXPRESSION_LENGTH) return undefined;
  const shape = localeNumberShape(locale);
  const tokens = input
    .split(/([+\-*/()])/u)
    .map((token) => token.trim())
    .filter(Boolean);
  let cursor = 0;
  type Fraction = { numerator: bigint; denominator: bigint };

  function primary(): Fraction | undefined {
    const token = tokens[cursor++];
    if (token === '+' || token === '-') {
      const value = primary();
      return (
        value && {
          numerator: token === '-' ? -value.numerator : value.numerator,
          denominator: value.denominator,
        }
      );
    }
    if (token === '(') {
      const value = sum();
      return tokens[cursor++] === ')' ? value : undefined;
    }
    if (!token) return undefined;
    const localized = localizedExpressionOperand(token, shape);
    const places = localized.split(shape.decimal)[1]?.length ?? 0;
    const canonical = parseExactMoneyInput(localized, locale, places);
    if (canonical === undefined) return undefined;
    const [integer = '0', fraction = ''] = canonical.split('.');
    return {
      numerator: BigInt(integer + fraction),
      denominator: 10n ** BigInt(fraction.length),
    };
  }

  function product(): Fraction | undefined {
    let left = primary();
    while (left && (tokens[cursor] === '*' || tokens[cursor] === '/')) {
      const operator = tokens[cursor++];
      const right = primary();
      if (!right || (operator === '/' && right.numerator === 0n)) return undefined;
      left =
        operator === '*'
          ? {
              numerator: left.numerator * right.numerator,
              denominator: left.denominator * right.denominator,
            }
          : {
              numerator: left.numerator * right.denominator,
              denominator: left.denominator * right.numerator,
            };
    }
    return left;
  }

  function sum(): Fraction | undefined {
    let left = product();
    while (left && (tokens[cursor] === '+' || tokens[cursor] === '-')) {
      const operator = tokens[cursor++];
      const right = product();
      if (!right) return undefined;
      left = {
        numerator:
          left.numerator * right.denominator +
          (operator === '+' ? 1n : -1n) * right.numerator * left.denominator,
        denominator: left.denominator * right.denominator,
      };
    }
    return left;
  }

  const result = sum();
  if (!result || cursor !== tokens.length) return undefined;
  const scaled = result.numerator * 10n ** BigInt(decimalPlaces);
  if (scaled % result.denominator !== 0n) return undefined;
  const atoms = scaled / result.denominator;
  const unsigned = (atoms < 0n ? -atoms : atoms).toString();
  if (unsigned.length > MAX_ATOMIC_DIGITS) return undefined;
  if (atoms === 0n) return '0';
  const digits = unsigned.padStart(decimalPlaces + 1, '0');
  const integer = decimalPlaces === 0 ? digits : digits.slice(0, -decimalPlaces);
  const fraction = decimalPlaces === 0 ? '' : digits.slice(-decimalPlaces).replace(/0+$/, '');
  return `${atoms < 0n ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`;
}

function groupedInteger(integer: string, shape: LocaleNumberShape): string {
  const groups: string[] = [];
  let end = integer.length;
  let size = shape.primaryGroupSize;
  while (end > 0) {
    const start = Math.max(0, end - size);
    groups.unshift(integer.slice(start, end));
    end = start;
    size = shape.secondaryGroupSize;
  }
  return groups.join(shape.group);
}

function localizedDigits(value: string, shape: LocaleNumberShape): string {
  return [...value].map((digit) => shape.localizedDigits.get(digit) ?? digit).join('');
}

function formattedNumber(
  quantity: string,
  decimalPlaces: number,
  shape: LocaleNumberShape,
): string {
  const unsigned = quantity.startsWith('-') ? quantity.slice(1) : quantity;
  const [integer = '', fraction = ''] = unsigned.split('.');
  const grouped = localizedDigits(groupedInteger(integer, shape), shape);
  if (decimalPlaces === 0) return grouped;
  return `${grouped}${shape.decimal}${localizedDigits(fraction.padEnd(decimalPlaces, '0'), shape)}`;
}

/** Exact source decimal display before a source currency label has an asset mapping. */
export function formatExactDecimal(quantity: string, locale: string): string {
  if (quantity.length > 110 || !CANONICAL_QUANTITY.test(quantity))
    throw new Error('invalid exact decimal');
  const shape = localeNumberShape(locale);
  return `${quantity.startsWith('-') ? shape.minus : ''}${formattedNumber(quantity, quantity.split('.')[1]?.length ?? 0, shape)}`;
}

/** Reference providers retain trailing fractional zeros; normalize without rounding. */
export function formatExactRate(rate: string, locale: string): string {
  const canonical = rate.includes('.') ? rate.replace(/0+$/, '').replace(/\.$/, '') : rate;
  return formatExactDecimal(canonical, locale);
}

export function formatExactMoney(
  quantity: string,
  asset: ExactMoneyAsset,
  locale: string,
  signDisplay: 'auto' | 'exceptZero' = 'auto',
): string {
  if (
    !validPrecision(asset.decimalPlaces) ||
    !/^[A-Z][A-Z0-9]{2,11}$/.test(asset.code) ||
    quantity.length > MAX_INPUT_LENGTH ||
    !CANONICAL_QUANTITY.test(quantity)
  ) {
    throw new Error('invalid exact money value');
  }
  const unsigned = quantity.startsWith('-') ? quantity.slice(1) : quantity;
  const [, fraction = ''] = unsigned.split('.');
  if (fraction.length > asset.decimalPlaces) throw new Error('invalid exact money value');
  // Aggregate balances and fee-inclusive debits may exceed one stored posting's 78 digits.
  // Input parsing retains that storage limit; display follows the bounded API decimal.

  const negative = quantity.startsWith('-');
  const shape = localeNumberShape(locale);
  const number = formattedNumber(quantity, asset.decimalPlaces, shape);
  let insertedNumber = false;
  // This fixed probe discovers CLDR sign and currency-code placement only. The exact
  // financial quantity is inserted from the string formatter above.
  const key = String(asset.decimalPlaces) + signDisplay;
  let formatter = shape.currencyFormats.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      currency: 'USD',
      signDisplay,
      currencyDisplay: 'code',
      maximumFractionDigits: asset.decimalPlaces,
      minimumFractionDigits: asset.decimalPlaces,
      style: 'currency',
      useGrouping: true,
    });
    shape.currencyFormats.set(key, formatter);
  }
  return formatter
    .formatToParts(quantity === '0' ? 0 : negative ? -1234.5 : 1234.5)
    .map((part) => {
      if (part.type === 'currency') return asset.displayLabel ?? asset.code;
      if (!NUMBER_PARTS.has(part.type)) return part.value;
      if (insertedNumber) return '';
      insertedNumber = true;
      return number;
    })
    .join('');
}

export function MoneyField({
  name,
  label,
  value,
  decimalPlaces,
  disabled,
  invalid = false,
  errorMessage,
  required = true,
  placeholder,
  allowExpressions = false,
  offerFormulaKeyboard = false,
  onChange,
}: {
  readonly name: string;
  readonly label: string;
  readonly value: string;
  readonly decimalPlaces: number;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly errorMessage?: string | undefined;
  readonly required?: boolean;
  readonly placeholder?: string;
  readonly allowExpressions?: boolean;
  readonly offerFormulaKeyboard?: boolean;
  readonly onChange: (value: string) => void;
}): ReactNode {
  const intl = useIntl();
  const id = useId();
  const errorId = `${id}-error`;
  const [evaluationAttempted, setEvaluationAttempted] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const keyboardButton = useRef<HTMLButtonElement>(null);
  const [formulaKeyboard, setFormulaKeyboard] = useState(false);
  const switchKeyboard = allowExpressions && offerFormulaKeyboard;
  const [editingDisplay, setEditingDisplay] = useState<{
    source: string;
    value: string;
    selectionStart: number | null;
    selectionEnd: number | null;
    selectionDirection: 'forward' | 'backward' | 'none' | null;
  } | null>(null);
  useLayoutEffect(() => {
    if (!editingDisplay || editingDisplay.source !== value) return;
    if (editingDisplay.selectionStart === null || editingDisplay.selectionEnd === null) return;
    inputRef.current?.setSelectionRange(
      editingDisplay.selectionStart,
      editingDisplay.selectionEnd,
      editingDisplay.selectionDirection ?? 'none',
    );
  }, [editingDisplay, value]);
  const parsed = allowExpressions
    ? parseExactMoneyExpression(value, intl.locale, decimalPlaces)
    : parseExactMoneyInput(value, intl.locale, decimalPlaces);
  const locallyInvalid =
    value.length > 0 && parsed === undefined && (!allowExpressions || evaluationAttempted);
  const showError = invalid || locallyInvalid;
  function calculate(keepEditing = false) {
    if (!allowExpressions) return;
    setEditingDisplay(null);
    setEvaluationAttempted(true);
    if (parsed !== undefined) {
      const localized = formatExactDecimal(parsed, intl.locale);
      if (keepEditing) {
        const edited = ungroupExactMoneyInput(localized, intl.locale, decimalPlaces, true);
        setEditingDisplay({
          source: localized,
          value: edited,
          selectionStart: edited.length,
          selectionEnd: edited.length,
          selectionDirection: 'none',
        });
      }
      if (localized !== value) onChange(localized);
    }
  }

  return (
    <div className={`${styles['field']} ${switchKeyboard ? styles['moneyWithKeyboard'] : ''}`}>
      <label className={styles['label']} htmlFor={id}>
        {label}
      </label>
      {switchKeyboard ? (
        <button
          ref={keyboardButton}
          type="button"
          className={styles['keyboardButton']}
          aria-controls={id}
          aria-pressed={formulaKeyboard}
          disabled={disabled}
          onClick={() => {
            // Apply the input mode before focus asks the OS to show its keyboard.
            flushSync(() => setFormulaKeyboard(!formulaKeyboard));
            inputRef.current?.focus();
          }}
          onBlur={(event) => {
            if (event.relatedTarget !== inputRef.current) calculate();
          }}
        >
          {intl.formatMessage(messages.formulaKeyboard)}
        </button>
      ) : null}
      <input
        ref={inputRef}
        className={styles['input']}
        id={id}
        name={name}
        type="text"
        autoComplete="off"
        inputMode={allowExpressions && (!switchKeyboard || formulaKeyboard) ? 'text' : 'decimal'}
        maxLength={allowExpressions ? MAX_EXPRESSION_LENGTH : MAX_INPUT_LENGTH}
        required={required}
        disabled={disabled}
        value={editingDisplay?.source === value ? editingDisplay.value : value}
        placeholder={placeholder}
        aria-invalid={showError}
        {...(showError ? { 'aria-describedby': errorId } : {})}
        onFocus={(event) => {
          const edited = ungroupExactMoneyInput(
            value,
            intl.locale,
            decimalPlaces,
            allowExpressions,
          );
          if (edited === value) return;
          const input = event.currentTarget;
          // Native select/focus actions finish their selection after the focus event.
          // Capture that final range before replacing the grouped display.
          queueMicrotask(() => {
            if (inputRef.current !== input || input.ownerDocument.activeElement !== input) return;
            setEditingDisplay({
              source: value,
              value: edited,
              selectionStart:
                input.selectionStart === null
                  ? null
                  : ungroupedSelectionOffset(value, edited, input.selectionStart),
              selectionEnd:
                input.selectionEnd === null
                  ? null
                  : ungroupedSelectionOffset(value, edited, input.selectionEnd),
              selectionDirection: input.selectionDirection,
            });
          });
        }}
        onChange={(event) => {
          setEditingDisplay(null);
          setEvaluationAttempted(false);
          onChange(event.target.value);
        }}
        onBlur={(event) => {
          if (keyboardButton.current && event.relatedTarget === keyboardButton.current) return;
          setEditingDisplay(null);
          calculate();
        }}
        onKeyDown={(event) => {
          if (allowExpressions && event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            calculate(true);
          }
        }}
      />
      {showError ? (
        <span className={styles['fieldError']} id={errorId}>
          {errorMessage ??
            intl.formatMessage(allowExpressions ? messages.invalidExpression : messages.invalid, {
              places: decimalPlaces,
            })}
        </span>
      ) : null}
    </div>
  );
}
