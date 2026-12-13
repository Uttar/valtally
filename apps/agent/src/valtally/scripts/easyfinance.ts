import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { EASYFINANCE_LIMITS_V1 as limits } from './easyfinance-limits.ts';

export const EASYFINANCE_HEADER = [
  'дата',
  'счет откуда',
  'счет куда',
  'тип операции',
  'сумма в валюте по умолчанию',
  'валюта по умолчанию',
  'сумма в валюте счета откуда',
  'валюта счета откуда',
  'курс обмена',
  'сумма в валюте счета куда',
  'валюта счета куда',
  'комментарий',
  'тэг',
  'категория',
  'системная категория',
] as const;

export interface SourceDiagnostic {
  readonly code: string;
  readonly file_handle: string;
  readonly record?: number;
  readonly column?: number;
}
export class SourceError extends Error {
  readonly diagnostic: SourceDiagnostic;
  constructor(diagnostic: SourceDiagnostic) {
    super(diagnostic.code);
    this.diagnostic = diagnostic;
  }
}
function fail(code: string, file_handle: string, record?: number, column?: number): never {
  throw new SourceError({
    code,
    file_handle,
    ...(record === undefined ? {} : { record }),
    ...(column === undefined ? {} : { column }),
  });
}
export interface Candidate {
  readonly file_handle: string;
  readonly file_sha256: string;
  readonly record: number;
  readonly effective_date: string;
  readonly operation: 'expense' | 'income' | 'same_asset_transfer' | 'fx_transfer';
  readonly source_account: string;
  readonly source_currency: string;
  readonly source_quantity: string;
  readonly destination: {
    readonly account: string;
    readonly currency: string;
    readonly quantity: string;
  } | null;
  readonly category: { readonly name: string; readonly direction: 'expense' | 'income' } | null;
  readonly tag: string | null;
  readonly merchant?: string | null;
  readonly comment: string;
  readonly provenance: {
    readonly reporting_quantity: string;
    readonly reporting_currency: string;
    readonly advisory_rate: string | null;
    readonly source_precision: number;
    readonly comparison_precision: number;
    readonly system_category: string;
    readonly transfer_category: string | null;
  };
  readonly warnings: readonly SourceDiagnostic[];
}
export interface ParsedFile {
  readonly adapter_version?: string;
  readonly profile_sha256?: string;
  readonly file_handle: string;
  readonly file_sha256: string;
  readonly bytes: number;
  readonly candidates: readonly Candidate[];
}

/** A fixed byte-level framing state machine; decoded fields are bounded before allocation. */
function* records(bytes: Buffer, handle: string): Generator<string[]> {
  let index = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0;
  let record = 0;
  while (index < bytes.length) {
    const start = index;
    const fields: string[] = [];
    let ended = false;
    while (!ended) {
      const column = fields.length + 1;
      if (column > limits.columns) fail('source_field_count', handle, record, column);
      const field: number[] = [];
      const append = (byte: number) => {
        if (field.length >= limits.fieldBytes) fail('source_field_limit', handle, record, column);
        field.push(byte);
      };
      if (bytes[index] === 34) {
        index++;
        let closed = false;
        while (index < bytes.length) {
          const byte = bytes[index++]!;
          if (byte === 34) {
            if (bytes[index] === 34) {
              index++;
              append(34);
            } else {
              closed = true;
              break;
            }
          } else {
            append(byte);
          }
        }
        if (!closed) fail('source_csv_framing', handle, record, column);
      } else {
        while (index < bytes.length && ![59, 10, 13].includes(bytes[index]!)) {
          const byte = bytes[index++]!;
          if (byte === 34) fail('source_csv_framing', handle, record, column);
          append(byte);
        }
      }
      let decoded: string;
      try {
        decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
          new Uint8Array(field),
        );
      } catch {
        fail('source_utf8', handle, record, column);
      }
      fields.push(decoded);
      const delimiter = bytes[index++];
      if (delimiter === 13) {
        if (bytes[index++] !== 10) fail('source_csv_framing', handle, record, column);
        ended = true;
      } else if (delimiter === 10 || delimiter === undefined) {
        ended = true;
      } else if (delimiter !== 59) {
        fail('source_csv_framing', handle, record, column);
      }
      if (index - start > limits.recordBytes) fail('source_record_limit', handle, record);
    }
    if (fields.length !== limits.columns) fail('source_field_count', handle, record);
    yield fields;
    record++;
    if (record > limits.rows && index < bytes.length) fail('source_row_limit', handle, record);
  }
}

function decimal(
  value: string,
  handle: string,
  record: number,
  column: number,
): { canonical: string; precision: number } {
  if (!/^[0-9]+(?:,[0-9]+)?$/.test(value)) fail('source_decimal', handle, record, column);
  const [whole = '', fraction = ''] = value.split(',');
  const integer = whole.replace(/^0+/, '') || '0';
  let fractionEnd = fraction.length;
  while (fractionEnd > 0 && fraction[fractionEnd - 1] === '0') fractionEnd--;
  const tail = fraction.slice(0, fractionEnd);
  const canonical = integer + (tail === '' ? '' : `.${tail}`);
  if (canonical === '0') fail('source_non_positive', handle, record, column);
  return { canonical, precision: fraction.length };
}
function currency(value: string, handle: string, record: number, column: number): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === ' ') start++;
  while (end > start && value[end - 1] === ' ') end--;
  const label = value.slice(start, end);
  if ([...label].length < 1 || [...label].length > 32 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(label))
    fail('source_currency', handle, record, column);
  return label;
}
function date(value: string, handle: string, record: number): string {
  if (!/^[0-9]{2}-[0-9]{2}-[0-9]{4}$/.test(value)) fail('source_date', handle, record, 1);
  const day = Number(value.slice(0, 2)),
    month = Number(value.slice(3, 5)),
    year = Number(value.slice(6));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || day < 1 || month < 1 || month > 12 || day > days[month - 1]!)
    fail('source_date', handle, record, 1);
  return `${value.slice(6)}-${value.slice(3, 5)}-${value.slice(0, 2)}`;
}
function rational(value: string): { units: bigint; scale: bigint } {
  const [whole = '', fraction = ''] = value.split('.');
  return { units: BigInt(whole + fraction), scale: 10n ** BigInt(fraction.length) };
}
/** Compare source * advisory rate to the target within half a target lexical unit. No amount is rounded. */
export function reproduces(
  source: string,
  rate: string,
  target: string,
  precision: number,
): boolean {
  const a = rational(source),
    r = rational(rate),
    b = rational(target);
  const difference = a.units * r.units * b.scale - b.units * a.scale * r.scale;
  const absolute = difference < 0n ? -difference : difference;
  return absolute * 2n * 10n ** BigInt(precision) <= a.scale * r.scale * b.scale;
}
function candidate(fields: string[], handle: string, digest: string, record: number): Candidate {
  const at = (column: number) => fields[column - 1]!;
  const required = (column: number) => {
    if (at(column) === '') fail('source_required', handle, record, column);
  };
  const blank = (column: number) => {
    if (at(column) !== '') fail('source_must_be_blank', handle, record, column);
  };
  for (const column of [1, 2, 4, 5, 6, 7, 8, 14]) required(column);
  const operation =
    at(4) === 'расход'
      ? 'expense'
      : at(4) === 'доход'
        ? 'income'
        : at(4) === 'перевод со счёта'
          ? 'transfer'
          : fail('source_operation', handle, record, 4);
  const effective_date = date(at(1), handle, record);
  const reporting = decimal(at(5), handle, record, 5);
  const reportingCurrency = currency(at(6), handle, record, 6);
  const source = decimal(at(7), handle, record, 7);
  const sourceCurrency = currency(at(8), handle, record, 8);
  let destination: Candidate['destination'] = null;
  let target = reporting;
  let semantic: Candidate['operation'];
  if (operation === 'transfer') {
    required(3);
    blank(15);
    if ((at(10) === '') !== (at(11) === ''))
      fail('source_partial_destination', handle, record, at(10) === '' ? 10 : 11);
    if (at(10) === '') {
      blank(9);
      semantic = 'same_asset_transfer';
      destination = { account: at(3), currency: sourceCurrency, quantity: source.canonical };
    } else {
      required(9);
      semantic = 'fx_transfer';
      target = decimal(at(10), handle, record, 10);
      destination = {
        account: at(3),
        currency: currency(at(11), handle, record, 11),
        quantity: target.canonical,
      };
    }
  } else {
    for (const column of [3, 10, 11]) blank(column);
    required(15);
    semantic = operation;
  }
  const rate = at(9) === '' ? null : decimal(at(9), handle, record, 9).canonical;
  const warnings: SourceDiagnostic[] = [];
  if (rate !== null && !reproduces(source.canonical, rate, target.canonical, target.precision))
    warnings.push({ code: 'source_rate_mismatch', file_handle: handle, record, column: 9 });
  return {
    file_handle: handle,
    file_sha256: digest,
    record,
    effective_date,
    operation: semantic,
    source_account: at(2),
    source_currency: sourceCurrency,
    source_quantity: source.canonical,
    destination,
    category: operation === 'transfer' ? null : { name: at(14), direction: operation },
    tag: at(13) === '' ? null : at(13),
    comment: at(12),
    provenance: {
      reporting_quantity: reporting.canonical,
      reporting_currency: reportingCurrency,
      advisory_rate: rate,
      source_precision: source.precision,
      comparison_precision: target.precision,
      system_category: at(15),
      transfer_category: operation === 'transfer' ? at(14) : null,
    },
    warnings,
  };
}

export function parseEasyFinance(bytes: Buffer, handle = 'f1'): ParsedFile {
  if (bytes.length > limits.fileBytes) fail('source_file_limit', handle);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const candidates: Candidate[] = [];
  let ordinal = 0,
    retained = 0;
  for (const fields of records(bytes, handle)) {
    if (ordinal === 0) {
      if (!fields.every((value, index) => value === EASYFINANCE_HEADER[index]))
        fail('source_header', handle, 0);
    } else {
      const parsed = candidate(fields, handle, digest, ordinal);
      const size = Buffer.byteLength(JSON.stringify(parsed));
      if (size + 1024 > limits.outputBytes) fail('source_record_output_limit', handle, ordinal);
      retained += size;
      if (retained > limits.retainedBytes) fail('source_retained_limit', handle, ordinal);
      candidates.push(parsed);
    }
    ordinal++;
  }
  if (ordinal === 0) fail('source_header', handle, 0);
  return { file_handle: handle, file_sha256: digest, bytes: bytes.length, candidates };
}

/** Pin each directory by FD, refusing symlinks at every segment, including the leaf.
 * Linux /proc/self/fd supplies openat-style traversal using only Node's platform API.
 * No socket command accepts a path; selection and snapshot finish before publication. */
export function readSelectedFile(path: string, handle: string): Buffer {
  if (
    process.platform !== 'linux' ||
    !path.startsWith('/') ||
    Buffer.byteLength(path) > limits.pathBytes ||
    path.includes('\0')
  )
    fail('source_unsafe_path', handle);
  const segments = path.slice(1).split('/');
  if (
    segments.length > limits.pathSegments ||
    segments.some((part) => part === '' || part === '.' || part === '..')
  )
    fail('source_unsafe_path', handle);
  const linuxOPath = 0x200000;
  let fd: number | undefined;
  try {
    fd = openSync('/', constants.O_RDONLY | constants.O_DIRECTORY);
    for (let index = 0; index < segments.length; index++) {
      const next = openSync(
        `/proc/self/fd/${String(fd)}/${segments[index]!}`,
        constants.O_NOFOLLOW |
          (index < segments.length - 1 ? constants.O_RDONLY | constants.O_DIRECTORY : linuxOPath),
      );
      closeSync(fd);
      fd = next;
    }
    const before = fstatSync(fd, { bigint: true });
    if (!before.isFile()) fail('source_not_regular', handle);
    if (before.size > BigInt(limits.fileBytes)) fail('source_file_limit', handle);
    const readable = openSync(
      `/proc/self/fd/${String(fd)}`,
      constants.O_RDONLY | constants.O_NONBLOCK,
    );
    closeSync(fd);
    fd = readable;
    const opened = fstatSync(fd, { bigint: true });
    if (opened.dev !== before.dev || opened.ino !== before.ino) fail('source_changed', handle);
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, Math.min(64 * 1024, bytes.length - length), null);
      if (read === 0) break;
      length += read;
    }
    const after = fstatSync(fd, { bigint: true });
    if (
      BigInt(length) !== before.size ||
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs
    )
      fail('source_changed', handle);
    return bytes.subarray(0, length);
  } catch (error) {
    if (error instanceof SourceError) throw error;
    return fail('source_read_failed', handle);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export interface SourcePageCommand {
  readonly command: 'source-analysis' | 'source-candidates';
  readonly file_handle?: string;
  readonly offset: number;
  readonly limit: number;
}
type AnalysisItem =
  | {
      readonly kind: 'file';
      readonly file_handle: string;
      readonly file_sha256: string;
      readonly bytes: number;
      readonly records: number;
    }
  | {
      readonly kind: 'account';
      readonly name: string;
      readonly currencies: readonly string[];
      readonly status: 'suggestion' | 'conflict';
      readonly warnings: readonly string[];
    }
  | { readonly kind: 'currency' | 'tag'; readonly name: string; readonly status: 'suggestion' }
  | {
      readonly kind: 'category';
      readonly name: string;
      readonly direction: 'expense' | 'income';
      readonly status: 'suggestion';
    };

function analyze(files: readonly ParsedFile[]): AnalysisItem[] {
  const items: AnalysisItem[] = [];
  const accounts = new Map<
    string,
    { currencies: Set<string>; source: boolean; inferred: boolean }
  >();
  const currencies = new Set<string>(),
    tags = new Set<string>(),
    categories = new Set<string>();
  const observe = (name: string, currency: string, source: boolean, inferred: boolean) => {
    const seen = accounts.get(name) ?? {
      currencies: new Set<string>(),
      source: false,
      inferred: false,
    };
    seen.currencies.add(currency);
    seen.source ||= source;
    seen.inferred ||= inferred;
    accounts.set(name, seen);
  };
  for (const file of files) {
    items.push({
      kind: 'file',
      file_handle: file.file_handle,
      file_sha256: file.file_sha256,
      bytes: file.bytes,
      records: file.candidates.length,
    });
    for (const row of file.candidates) {
      observe(row.source_account, row.source_currency, true, false);
      currencies.add(row.source_currency);
      currencies.add(row.provenance.reporting_currency);
      if (row.destination !== null) {
        observe(
          row.destination.account,
          row.destination.currency,
          false,
          row.operation === 'same_asset_transfer',
        );
        currencies.add(row.destination.currency);
      }
      if (row.tag !== null) tags.add(row.tag);
      if (row.category !== null)
        categories.add(JSON.stringify([row.category.name, row.category.direction]));
    }
  }
  for (const [name, seen] of accounts)
    items.push({
      kind: 'account',
      name,
      currencies: [...seen.currencies],
      status: seen.currencies.size > 1 ? 'conflict' : 'suggestion',
      warnings: [
        ...(seen.currencies.size > 1 ? ['source_account_asset_conflict'] : []),
        ...(!seen.source && seen.inferred
          ? ['source_destination_only_currency_requires_owner']
          : []),
      ],
    });
  for (const name of currencies) items.push({ kind: 'currency', name, status: 'suggestion' });
  for (const key of categories) {
    const [name, direction] = JSON.parse(key) as [string, 'expense' | 'income'];
    items.push({ kind: 'category', name, direction, status: 'suggestion' });
  }
  for (const name of tags) items.push({ kind: 'tag', name, status: 'suggestion' });
  return items;
}

/** Session-local, read-only, bounded source snapshot. Nothing is staged or sent to HTTP. */
export class SourceAnalysis {
  readonly #files: readonly ParsedFile[];
  readonly #items: readonly AnalysisItem[];
  constructor(
    paths: readonly string[],
    parser: (bytes: Buffer, handle: string) => ParsedFile = parseEasyFinance,
  ) {
    if (paths.length > limits.files) fail('source_file_count_limit', 'selection');
    const files: ParsedFile[] = [];
    let bytes = 0,
      rows = 0,
      retained = 0;
    for (const [index, path] of paths.entries()) {
      const handle = `f${String(index + 1)}`;
      const raw = readSelectedFile(path, handle);
      try {
        bytes += raw.length;
        if (bytes > limits.sourceSetBytes) fail('source_set_limit', handle);
        const file = parser(raw, handle);
        rows += file.candidates.length;
        if (rows > limits.rows) fail('source_set_row_limit', handle);
        retained += Buffer.byteLength(JSON.stringify(file));
        if (retained > limits.retainedBytes) fail('source_retained_limit', handle);
        files.push(file);
      } finally {
        raw.fill(0);
      }
    }
    this.#files = files;
    this.#items = analyze(files);
    if (retained + Buffer.byteLength(JSON.stringify(this.#items)) > limits.retainedBytes)
      fail('source_retained_limit', 'selection');
  }

  manifest(): readonly {
    file_handle: string;
    file_sha256: string;
    row_count: number;
    bytes: number;
    adapter_version?: string;
    profile_sha256?: string;
  }[] {
    if (this.#files.length === 0 || this.#files.some((file) => file.candidates.length === 0))
      fail('source_empty_selection', 'selection');
    return this.#files.map((file) => ({
      file_handle: file.file_handle,
      file_sha256: file.file_sha256,
      row_count: file.candidates.length,
      ...(file.adapter_version === undefined
        ? {}
        : { adapter_version: file.adapter_version, profile_sha256: file.profile_sha256! }),
      bytes: file.bytes,
    }));
  }

  importPage(offset: number): readonly Candidate[] {
    const total = this.#files.reduce((sum, file) => sum + file.candidates.length, 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= total)
      fail('source_page_offset', 'selection');
    const page: Candidate[] = [];
    let skipped = 0,
      bytes = 1024;
    for (const file of this.#files)
      for (const candidate of file.candidates) {
        if (skipped++ < offset) continue;
        const size = Buffer.byteLength(JSON.stringify(candidate)) + 1;
        if (size > 49152) fail('source_record_staging_limit', file.file_handle, candidate.record);
        if (page.length === 200 || bytes + size > 65536) return page;
        page.push(candidate);
        bytes += size;
      }
    return page;
  }

  page(command: SourcePageCommand): unknown {
    const handle = command.file_handle ?? 'selection';
    if (
      !Number.isSafeInteger(command.offset) ||
      command.offset < 0 ||
      !Number.isSafeInteger(command.limit) ||
      command.limit < 1 ||
      command.limit > limits.pageRows
    )
      fail('source_page_limit', handle);
    let all: readonly (Candidate | AnalysisItem)[];
    if (command.command === 'source-candidates') {
      const file = this.#files.find((file) => file.file_handle === handle);
      if (file === undefined) fail('source_unknown_handle', handle);
      all = file.candidates;
    } else {
      all = this.#items;
    }
    if (command.offset > all.length) fail('source_page_offset', handle);
    const items: (Candidate | AnalysisItem)[] = [];
    let size = 1024;
    for (
      let index = command.offset;
      index < Math.min(all.length, command.offset + command.limit);
      index++
    ) {
      const item = all[index]!;
      const bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
      if (size + bytes > limits.outputBytes) {
        if (items.length === 0)
          fail('source_record_output_limit', handle, 'record' in item ? item.record : undefined);
        break;
      }
      items.push(item);
      size += bytes;
    }
    const next = command.offset + items.length;
    return {
      ok: true,
      data: {
        profile: this.#files[0]?.adapter_version ?? 'easyfinance-local.v1',
        total: all.length,
        items,
        next_offset: next < all.length ? next : null,
        approved_mappings: false,
      },
    };
  }
}

export function parseSourceSelection(value: string | undefined): readonly string[] {
  if (value === undefined) return [];
  if (Buffer.byteLength(value) > limits.selectionBytes) fail('source_selection_limit', 'selection');
  let paths: unknown;
  try {
    paths = JSON.parse(value) as unknown;
  } catch {
    fail('source_selection_invalid', 'selection');
  }
  if (
    !Array.isArray(paths) ||
    paths.length > limits.files ||
    !paths.every((path: unknown) => typeof path === 'string')
  )
    fail('source_selection_invalid', 'selection');
  return paths;
}
