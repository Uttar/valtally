import { createHash } from 'node:crypto';
import {
  SourceError,
  readSelectedFile,
  reproduces,
  type Candidate,
  type ParsedFile,
} from './easyfinance.ts';
import { EASYFINANCE_LIMITS_V1 as limits } from './easyfinance-limits.ts';

type Field =
  | 'date'
  | 'account'
  | 'currency'
  | 'amount'
  | 'outflow'
  | 'inflow'
  | 'category'
  | 'comment'
  | 'merchant'
  | 'payee'
  | 'tag'
  | 'direction'
  | 'destination_account'
  | 'destination_currency'
  | 'destination_amount'
  | 'rate'
  | 'status';
type Operation = 'expense' | 'income' | 'transfer';
export interface MigrationProfile {
  readonly version: 1;
  readonly source: string;
  readonly delimiter?: ',' | ';' | '\t';
  readonly encoding?: 'utf-8' | 'utf-16le';
  readonly date_format?: 'ymd' | 'dmy' | 'mdy';
  readonly decimal_separator?: '.' | ',';
  readonly group_separator?: '.' | ',' | ' ';
  readonly amount_sign?: 'negative-expense' | 'positive-expense';
  readonly columns?: Partial<Record<Field, string>>;
  readonly defaults?: Partial<
    Record<'account' | 'currency' | 'expense_category' | 'income_category', string>
  >;
  readonly directions?: Readonly<Record<string, Operation>>;
  readonly posted_values?: readonly string[];
  /** Every unmapped column must be explicitly acknowledged; never silently drop data. */
  readonly ignored_columns?: readonly string[];
}
const fields: readonly Field[] = [
  'date',
  'account',
  'currency',
  'amount',
  'outflow',
  'inflow',
  'category',
  'comment',
  'merchant',
  'payee',
  'tag',
  'direction',
  'destination_account',
  'destination_currency',
  'destination_amount',
  'rate',
  'status',
];
const keys = [
  'version',
  'source',
  'delimiter',
  'encoding',
  'date_format',
  'decimal_separator',
  'group_separator',
  'amount_sign',
  'columns',
  'defaults',
  'directions',
  'posted_values',
  'ignored_columns',
];
function fail(code: string, handle: string, record?: number, column?: number): never {
  throw new SourceError({
    code: `source_${code}`,
    file_handle: handle,
    ...(record === undefined ? {} : { record }),
    ...(column === undefined ? {} : { column }),
  });
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function stringMap(value: unknown, allowed?: readonly string[]): boolean {
  return (
    object(value) &&
    Object.entries(value).every(
      ([key, item]) =>
        (allowed === undefined || allowed.includes(key)) &&
        typeof item === 'string' &&
        item.length > 0 &&
        item.length <= 256 &&
        !/[\p{Cc}\p{Cs}]/u.test(item),
    )
  );
}
const zenmoney: MigrationProfile = {
  version: 1,
  source: 'zenmoney',
  delimiter: ';',
  date_format: 'ymd',
  decimal_separator: '.',
  columns: {
    date: 'date',
    category: 'categoryName',
    payee: 'payee',
    comment: 'comment',
    account: 'outcomeAccountName',
    outflow: 'outcome',
    currency: 'outcomeCurrencyShortTitle',
    destination_account: 'incomeAccountName',
    inflow: 'income',
    destination_currency: 'incomeCurrencyShortTitle',
  },
  ignored_columns: ['createdDate', 'changedDate'],
};
/** Source names are metadata, not a claim that arbitrary vendor exports match a preset. */
export function validateMigrationProfile(value: unknown): MigrationProfile {
  if (
    !object(value) ||
    Object.keys(value).some((key) => !keys.includes(key)) ||
    value['version'] !== 1 ||
    typeof value['source'] !== 'string' ||
    !/^[a-z][a-z0-9-]{0,47}$/.test(value['source'])
  )
    fail('profile_invalid', 'profile');
  if (
    value['source'] === 'zenmoney' &&
    Object.keys(value).every((key) => ['version', 'source', 'defaults'].includes(key))
  )
    value = { ...zenmoney, ...(value as object) };
  const raw = value as Record<string, unknown>;
  for (const [key, choices] of Object.entries({
    delimiter: [',', ';', '\t'],
    encoding: ['utf-8', 'utf-16le'],
    date_format: ['ymd', 'dmy', 'mdy'],
    decimal_separator: ['.', ','],
    group_separator: ['.', ',', ' '],
    amount_sign: ['negative-expense', 'positive-expense'],
  })) {
    if (raw[key] !== undefined && !choices.includes(raw[key] as string))
      fail('profile_invalid', 'profile');
  }
  if (
    !stringMap(raw['columns'], fields) ||
    !object(raw['columns']) ||
    typeof raw['columns']['date'] !== 'string' ||
    raw['date_format'] === undefined ||
    raw['delimiter'] === undefined ||
    raw['decimal_separator'] === undefined ||
    raw['group_separator'] === raw['decimal_separator']
  )
    fail('profile_required', 'profile');
  if (
    raw['defaults'] !== undefined &&
    !stringMap(raw['defaults'], ['account', 'currency', 'expense_category', 'income_category'])
  )
    fail('profile_invalid', 'profile');
  if (
    raw['directions'] !== undefined &&
    (!stringMap(raw['directions']) ||
      !Object.values(raw['directions'] as object).every((item: unknown) =>
        ['expense', 'income', 'transfer'].includes(item as string),
      ))
  )
    fail('profile_invalid', 'profile');
  for (const key of ['posted_values', 'ignored_columns']) {
    const list = raw[key];
    if (
      list !== undefined &&
      (!Array.isArray(list) ||
        list.length > 64 ||
        !list.every((item: unknown) => typeof item === 'string' && item.length <= 256))
    )
      fail('profile_invalid', 'profile');
  }
  const profile = raw as unknown as MigrationProfile;
  if (
    profile.columns?.amount !== undefined &&
    profile.amount_sign === undefined &&
    profile.columns.direction === undefined
  )
    fail('profile_required', 'profile');
  if (
    profile.columns?.status !== undefined &&
    (!profile.posted_values || profile.posted_values.length === 0)
  )
    fail('profile_required', 'profile');
  return profile;
}
export function readMigrationProfile(path: string): MigrationProfile {
  const bytes = readSelectedFile(path, 'profile');
  try {
    if (bytes.length > limits.selectionBytes) fail('profile_limit', 'profile');
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
    } catch {
      fail('profile_invalid', 'profile');
    }
    return validateMigrationProfile(value);
  } finally {
    bytes.fill(0);
  }
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (object(value))
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}
/** Strict RFC-style quoted records, including embedded newlines; bounded before retention. */
function* records(text: string, delimiter: string, handle: string): Generator<string[]> {
  let position = 0,
    ordinal = 0;
  while (position < text.length) {
    const row: string[] = [];
    let done = false;
    while (!done) {
      let field = '';
      const append = (part: string) => {
        field += part;
        if (field.length > limits.fieldBytes) fail('field_limit', handle, ordinal, row.length + 1);
      };
      if (text[position] === '"') {
        position++;
        let closed = false;
        while (position < text.length) {
          const char = text[position++]!;
          if (char !== '"') append(char);
          else if (text[position] === '"') {
            position++;
            append('"');
          } else {
            closed = true;
            break;
          }
        }
        if (!closed) fail('csv_framing', handle, ordinal);
      } else {
        while (position < text.length && ![delimiter, '\r', '\n'].includes(text[position]!)) {
          if (text[position] === '"') fail('csv_framing', handle, ordinal);
          append(text[position++]!);
        }
      }
      if (
        Buffer.byteLength(field) > limits.fieldBytes ||
        field.includes('\u0000') ||
        /[\p{Cs}]/u.test(field)
      )
        fail('field_limit', handle, ordinal, row.length + 1);
      row.push(field);
      if (row.length > 64) fail('field_count', handle, ordinal);
      const next = text[position];
      if (next === delimiter) position++;
      else if (next === '\n' || next === undefined) {
        position++;
        done = true;
      } else if (next === '\r' && text[position + 1] === '\n') {
        position += 2;
        done = true;
      } else fail('csv_framing', handle, ordinal);
    }
    yield row;
    ordinal++;
    if (ordinal > limits.rows + 1) fail('set_row_limit', handle);
  }
}
function quantity(
  raw: string,
  profile: MigrationProfile,
  handle: string,
  record: number,
): { value: string; negative: boolean; precision: number } {
  let text = raw.trim(),
    negative = false;
  if (/^[+-]/.test(text)) {
    negative = text[0] === '-';
    text = text.slice(1);
  }
  const parts = text.split(profile.decimal_separator!);
  if (parts.length > 2) fail('decimal', handle, record);
  let whole = parts[0]!,
    tail = parts[1];
  if (profile.group_separator !== undefined && whole.includes(profile.group_separator)) {
    const groups = whole.split(profile.group_separator);
    if (
      !/^[0-9]{1,3}$/.test(groups[0]!) ||
      !groups.slice(1).every((part) => /^[0-9]{3}$/.test(part))
    )
      fail('decimal', handle, record);
    whole = groups.join('');
  }
  if (!/^[0-9]+$/.test(whole) || (tail !== undefined && !/^[0-9]+$/.test(tail)))
    fail('decimal', handle, record);
  const precision = tail?.length ?? 0;
  whole = whole.replace(/^0+(?=[0-9])/, '');
  tail = tail?.replace(/0+$/, '');
  const result = whole + (tail ? `.${tail}` : '');
  if (result.length > 110) fail('decimal', handle, record);
  return { value: result, negative: negative && result !== '0', precision };
}
function date(
  raw: string,
  format: MigrationProfile['date_format'],
  handle: string,
  record: number,
): string {
  const match = /^([0-9]{1,4})([-/.])([0-9]{1,2})\2([0-9]{1,4})$/.exec(raw);
  if (!match) fail('date', handle, record);
  const [first, middle, last] = [match[1]!, match[3]!, match[4]!];
  const [year, month, day] =
    format === 'ymd'
      ? [first, middle, last]
      : format === 'dmy'
        ? [last, middle, first]
        : [last, first, middle];
  const result = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const parsed = new Date(`${result}T00:00:00Z`);
  if (
    year.length !== 4 ||
    year === '0000' ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== result
  )
    fail('date', handle, record);
  return result;
}
export function parseMigration(bytes: Buffer, input: MigrationProfile, handle = 'f1'): ParsedFile {
  const profile = validateMigrationProfile(input);
  if (bytes.length > limits.fileBytes) fail('file_limit', handle);
  let text: string;
  try {
    text = new TextDecoder(profile.encoding ?? 'utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail('encoding', handle);
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  const profileHash = createHash('sha256')
    .update(JSON.stringify(canonical(profile)))
    .digest('hex');
  const candidates: Candidate[] = [];
  let header: string[] | undefined,
    retained = 0;
  for (const row of records(text, profile.delimiter!, handle)) {
    if (header === undefined) {
      header = row;
      const named = Object.values(profile.columns!);
      if (
        new Set(row).size !== row.length ||
        row.some((name) => !name) ||
        named.some((name) => !row.includes(name)) ||
        row.some((name) => !named.includes(name) && !profile.ignored_columns?.includes(name))
      )
        fail('header', handle, 0);
      continue;
    }
    const ordinal = candidates.length + 1;
    if (row.length !== header.length) fail('field_count', handle, ordinal);
    const get = (field: Field): string => {
      const name = profile.columns![field];
      return name === undefined ? '' : row[header!.indexOf(name)]!;
    };
    if (profile.columns?.status && !profile.posted_values!.includes(get('status')))
      fail('unposted_record', handle, ordinal);
    const parse = (value: string) => quantity(value, profile, handle, ordinal);
    let operation: Operation;
    let amount: string;
    let sourcePrecision: number;
    let targetPrecision = 0;
    const outflow =
      get('outflow') === '' ? { value: '0', negative: false, precision: 0 } : parse(get('outflow'));
    const inflow =
      get('inflow') === '' ? { value: '0', negative: false, precision: 0 } : parse(get('inflow'));
    if (outflow.negative || inflow.negative) fail('operation_shape', handle, ordinal);
    if (profile.columns?.outflow || profile.columns?.inflow) {
      if (profile.columns.amount) fail('profile_invalid', 'profile');
      operation =
        outflow.value !== '0' && inflow.value !== '0'
          ? 'transfer'
          : outflow.value !== '0'
            ? 'expense'
            : 'income';
      amount = operation === 'income' ? inflow.value : outflow.value;
      sourcePrecision = operation === 'income' ? inflow.precision : outflow.precision;
    } else {
      const signed = parse(get('amount'));
      amount = signed.value;
      sourcePrecision = signed.precision;
      if (profile.columns?.direction) {
        const mapped = profile.directions?.[get('direction')];
        if (!mapped || !['expense', 'income', 'transfer'].includes(mapped))
          fail('operation', handle, ordinal);
        operation = mapped;
      } else
        operation =
          signed.negative === (profile.amount_sign === 'negative-expense') ? 'expense' : 'income';
    }
    if (profile.columns?.direction) {
      const mapped = profile.directions?.[get('direction')];
      if (!mapped || !['expense', 'income', 'transfer'].includes(mapped))
        fail('operation', handle, ordinal);
      if (
        (mapped === 'income' && outflow.value !== '0') ||
        (mapped === 'expense' && inflow.value !== '0')
      )
        fail('operation_shape', handle, ordinal);
      operation = mapped;
    }
    if (
      operation === 'transfer' &&
      (profile.columns?.outflow || profile.columns?.inflow) &&
      outflow.value === '0'
    )
      fail('operation_shape', handle, ordinal);
    if (
      operation !== 'transfer' &&
      (get('destination_amount') !== '' ||
        get('rate') !== '' ||
        ((operation === 'expense' || profile.columns?.inflow === undefined) &&
          (get('destination_account') !== '' || get('destination_currency') !== '')))
    )
      fail('operation_shape', handle, ordinal);
    if (amount === '0') fail('zero_amount', handle, ordinal);
    const receiving = operation === 'income' && profile.columns?.inflow !== undefined;
    if (
      receiving &&
      ((get('account') &&
        get('destination_account') &&
        get('account') !== get('destination_account')) ||
        (get('currency') &&
          get('destination_currency') &&
          get('currency') !== get('destination_currency')))
    )
      fail('operation_shape', handle, ordinal);
    const account =
      (receiving ? get('destination_account') || get('account') : get('account')) ||
      profile.defaults?.account ||
      '';
    const currency =
      (receiving ? get('destination_currency') || get('currency') : get('currency')) ||
      profile.defaults?.currency ||
      '';
    const checkCurrency = (value: string) => {
      if (
        !value ||
        value !== value.trim() ||
        [...value].length > 32 ||
        /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
      )
        fail('currency_required', handle, ordinal);
    };
    checkCurrency(currency);
    if (!account) fail('account_required', handle, ordinal);
    const category =
      get('category') ||
      (operation === 'expense'
        ? profile.defaults?.expense_category
        : profile.defaults?.income_category) ||
      '';
    let destination: Candidate['destination'] = null;
    if (operation === 'transfer') {
      const targetAccount = get('destination_account');
      const targetCurrency = get('destination_currency') || currency;
      const targetQuantity = get('destination_amount') ? parse(get('destination_amount')) : inflow;
      if (inflow.value !== '0' && targetQuantity.value !== inflow.value)
        fail('operation_shape', handle, ordinal);
      targetPrecision = targetQuantity.precision;
      if (
        !targetAccount ||
        targetQuantity.value === '0' ||
        targetQuantity.negative ||
        (targetAccount === account && targetCurrency === currency)
      )
        fail('transfer_incomplete', handle, ordinal);
      checkCurrency(targetCurrency);
      if (currency === targetCurrency && amount !== targetQuantity.value)
        fail('transfer_unbalanced', handle, ordinal);
      destination = {
        account: targetAccount,
        currency: targetCurrency,
        quantity: targetQuantity.value,
      };
    } else if (!category) fail('category_required', handle, ordinal);
    const rate = get('rate') ? parse(get('rate')) : null;
    if (rate && (rate.negative || rate.value === '0')) fail('decimal', handle, ordinal);
    const isFx = destination !== null && destination.currency !== currency;
    if (rate !== null && !isFx) fail('operation_shape', handle, ordinal);
    const candidate: Candidate = {
      file_handle: handle,
      file_sha256: digest,
      record: ordinal,
      effective_date: date(get('date'), profile.date_format, handle, ordinal),
      operation:
        operation === 'transfer' ? (isFx ? 'fx_transfer' : 'same_asset_transfer') : operation,
      source_account: account,
      source_currency: currency,
      source_quantity: amount,
      destination,
      category: operation === 'transfer' ? null : { name: category, direction: operation },
      tag: get('tag') || null,
      ...(get('merchant') ? { merchant: get('merchant') } : {}),
      comment: [get('payee'), get('comment')].filter(Boolean).join('\n'),
      provenance: {
        reporting_quantity: amount,
        reporting_currency: currency,
        advisory_rate: isFx ? (rate?.value ?? null) : null,
        source_precision: sourcePrecision,
        comparison_precision: destination === null ? sourcePrecision : targetPrecision,
        system_category: operation === 'transfer' ? '' : category,
        transfer_category: operation === 'transfer' ? get('category') || 'Imported transfer' : null,
      },
      warnings:
        rate &&
        destination &&
        !reproduces(amount, rate.value, destination.quantity, targetPrecision)
          ? [{ code: 'source_rate_mismatch', file_handle: handle, record: ordinal, column: 9 }]
          : [],
    };
    if ((candidate.merchant?.length ?? 0) > 2000) fail('merchant_limit', handle, ordinal);
    const size = Buffer.byteLength(JSON.stringify(candidate));
    retained += size;
    if (size > 48 * 1024) fail('record_staging_limit', handle, ordinal);
    if (retained > limits.retainedBytes) fail('retained_limit', handle);
    if (candidates.length >= limits.rows) fail('set_row_limit', handle);
    candidates.push(candidate);
  }
  if (!header || candidates.length === 0) fail('empty_selection', handle);
  return {
    file_handle: handle,
    file_sha256: digest,
    bytes: bytes.length,
    candidates,
    adapter_version: `migration.${profile.source}.v1`,
    profile_sha256: profileHash,
  };
}
