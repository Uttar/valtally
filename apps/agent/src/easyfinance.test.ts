import { expect, it } from 'vitest';
import { decodeProtocol } from './valtally/scripts/helper.js';

it('accepts bounded local analysis commands without filesystem authority', () => {
  expect(
    decodeProtocol(Buffer.from('{"command":"source-analysis","offset":0,"limit":2}\n')).ok,
  ).toBe(true);
  expect(
    decodeProtocol(
      Buffer.from('{"command":"source-candidates","file_handle":"f1","offset":0,"limit":2}\n'),
    ).ok,
  ).toBe(true);
  expect(
    decodeProtocol(Buffer.from('{"command":"source-analysis","path":"/private/unselected"}\n')).ok,
  ).toBe(false);
});

import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EASYFINANCE_HEADER,
  parseEasyFinance,
  SourceAnalysis,
  SourceError,
  readSelectedFile,
  parseSourceSelection,
} from './valtally/scripts/easyfinance.ts';
import { EASYFINANCE_LIMITS_V1 as limits } from './valtally/scripts/easyfinance-limits.ts';

const expense = [
  '29-02-2024',
  ' Lunar wallet ',
  '',
  'расход',
  '0012,500',
  ' MOON ',
  '0012,500',
  ' MOON ',
  '',
  '',
  '',
  ' A "quoted"; note\r\nsecond line ',
  'one,tag;only',
  ' Orbit food ',
  'Imported expense',
];
function csv(rows: readonly (readonly string[])[], newline = '\n', bom = ''): Buffer {
  return Buffer.from(
    bom +
      [EASYFINANCE_HEADER, ...rows]
        .map((row) => row.map((field) => `"${field.replaceAll('"', '""')}"`).join(';'))
        .join(newline) +
      newline,
  );
}
function changed(column: number, value: string, row = expense): string[] {
  const copy = [...row];
  copy[column - 1] = value;
  return copy;
}
function diagnostic(bytes: Buffer): unknown {
  try {
    parseEasyFinance(bytes);
    return { unexpected_success: true };
  } catch (error) {
    return error instanceof SourceError ? error.diagnostic : { unexpected_error: true };
  }
}
it.each(['\n', '\r\n'])(
  'preserves exact bytes, duplicate ordinals and significant quoted text with %j framing',
  (newline) => {
    const bytes = csv([expense, expense], newline, '\ufeff');
    const parsed = parseEasyFinance(bytes);
    expect(parsed.file_sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(parsed.candidates.map((row) => row.record)).toEqual([1, 2]);
    expect(parsed.candidates[0]).toMatchObject({
      effective_date: '2024-02-29',
      source_account: ' Lunar wallet ',
      source_quantity: '12.5',
      source_currency: 'MOON',
      tag: 'one,tag;only',
      comment: expense[11],
      category: { name: ' Orbit food ', direction: 'expense' },
      provenance: {
        reporting_quantity: '12.5',
        source_precision: 3,
        system_category: 'Imported expense',
      },
    });
    expect(parseEasyFinance(bytes, 'f2').file_sha256).toBe(parsed.file_sha256);
    expect(parseEasyFinance(csv([expense, expense], newline)).file_sha256).not.toBe(
      parsed.file_sha256,
    );
  },
);
it('accepts unquoted fields and a final record without newline', () => {
  const row = changed(12, 'plain');
  row[12] = 'single';
  expect(
    parseEasyFinance(Buffer.from(EASYFINANCE_HEADER.join(';') + '\n' + row.join(';'))).candidates,
  ).toHaveLength(1);
});
it.each([
  [1, '29-02-1900', 'source_date'],
  [1, '31-04-2024', 'source_date'],
  [1, '01-01-0000', 'source_date'],
  [1, '1-01-2024', 'source_date'],
  [4, 'expense', 'source_operation'],
  [7, '0,000', 'source_non_positive'],
  [7, '-1', 'source_decimal'],
  [7, '+1', 'source_decimal'],
  [7, '1.5', 'source_decimal'],
  [7, '1e2', 'source_decimal'],
  [7, ' 1', 'source_decimal'],
  [7, '١', 'source_decimal'],
  [7, '1,', 'source_decimal'],
  [7, 'NaN', 'source_decimal'],
  [7, 'Infinity', 'source_decimal'],
  [8, ' '.repeat(4), 'source_currency'],
  [8, 'A\u200bB', 'source_currency'],
  [8, 'A\nB', 'source_currency'],
  [8, '😀'.repeat(33), 'source_currency'],
  [9, '0', 'source_non_positive'],
  [9, 'broken', 'source_decimal'],
  [9, '-2', 'source_decimal'],
  [3, 'Other', 'source_must_be_blank'],
  [10, '2', 'source_must_be_blank'],
  [11, 'MOON', 'source_must_be_blank'],
  [14, '', 'source_required'],
  [15, '', 'source_required'],
] as const)('rejects invalid column %s using safe typed code %s', (column, value, code) => {
  expect(diagnostic(csv([changed(column, value)]))).toEqual({
    code,
    file_handle: 'f1',
    record: 1,
    column,
  });
});
it('accepts Gregorian century leap day, scalar currency length, and long exact quantities', () => {
  let row = changed(1, '29-02-2000');
  row = changed(8, '  ' + '😀'.repeat(32) + '  ', row);
  row = changed(7, '9'.repeat(100) + ',0000000000000000001', row);
  const candidate = parseEasyFinance(csv([row])).candidates[0]!;
  expect(candidate.source_currency).toBe('😀'.repeat(32));
  expect(candidate.source_quantity).toBe('9'.repeat(100) + '.0000000000000000001');
});
it.each([0, 17])(
  'preserves a maximum-field fraction with an internal zero run and %s trailing zeros',
  (trailingZeros) => {
    const significantFraction = '0'.repeat(limits.fieldBytes - 3 - trailingZeros) + '1';
    const quantity = '0,' + significantFraction + '0'.repeat(trailingZeros);
    expect(Buffer.byteLength(quantity)).toBe(limits.fieldBytes);
    const bytes = csv([changed(7, quantity)]);
    const parsed = parseEasyFinance(bytes);
    expect(parsed.file_sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(parsed.candidates[0]).toMatchObject({
      record: 1,
      source_quantity: '0.' + significantFraction,
      provenance: { source_precision: limits.fieldBytes - 2 },
    });
  },
);
it('trims maximum-field surrounding ASCII spaces while preserving internal currency text', () => {
  const label = 'A   B';
  const currency = ' '.repeat(32765) + label + ' '.repeat(32766);
  expect(Buffer.byteLength(currency)).toBe(limits.fieldBytes);
  const bytes = csv([changed(8, currency)]);
  const parsed = parseEasyFinance(bytes);
  expect(parsed.file_sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  expect(parsed.candidates[0]).toMatchObject({ record: 1, source_currency: label });
});
it('retains the typed currency failure for a maximum-field internal space run followed by text', () => {
  const currency = 'A' + ' '.repeat(limits.fieldBytes - 2) + 'B';
  expect(Buffer.byteLength(currency)).toBe(limits.fieldBytes);
  expect(diagnostic(csv([changed(8, currency)]))).toEqual({
    code: 'source_currency',
    file_handle: 'f1',
    record: 1,
    column: 8,
  });
});
it('rejects header, UTF8, quoting, bare CR and field counts without excerpts', () => {
  const valid = csv([expense]);
  const cases: [Buffer, string][] = [
    [Buffer.from(''), 'source_header'],
    [Buffer.from(valid.toString().replace('дата', 'Дата')), 'source_header'],
    [Buffer.concat([valid, Buffer.from([0xff])]), 'source_utf8'],
    [Buffer.from(EASYFINANCE_HEADER.join(';') + '\n"unterminated'), 'source_csv_framing'],
    [Buffer.from(valid.toString().replace('" Lunar wallet "', 'bad"quote')), 'source_csv_framing'],
    [Buffer.from(valid.toString().replace('" Lunar wallet "', '"okay"tail')), 'source_csv_framing'],
    [Buffer.from(EASYFINANCE_HEADER.join(';') + '\r'), 'source_csv_framing'],
    [csv([expense.slice(0, 14)]), 'source_field_count'],
    [csv([[...expense, 'extra']]), 'source_field_count'],
  ];
  for (const [bytes, code] of cases)
    expect(diagnostic(bytes)).toMatchObject({ code, file_handle: 'f1' });
});
const same = [
  '01-03-2024',
  'Orbit source',
  'Orbit destination',
  'перевод со счёта',
  '20,00',
  'MOON',
  '20,00',
  'MOON',
  '',
  '',
  '',
  'transfer note',
  'one tag',
  'Transfer provenance',
  '',
];
const fx = changed(11, 'STAR', changed(10, '40,00', changed(9, '2', same)));
it('maps income to the source-named receiver and keeps same-asset and FX quantities authoritative', () => {
  const rows = parseEasyFinance(csv([changed(4, 'доход'), same, fx])).candidates;
  expect(rows[0]).toMatchObject({
    operation: 'income',
    source_account: expense[1],
    category: { direction: 'income' },
    destination: null,
  });
  expect(rows[1]).toMatchObject({
    operation: 'same_asset_transfer',
    source_quantity: '20',
    destination: { quantity: '20', currency: 'MOON' },
    category: null,
    provenance: { transfer_category: 'Transfer provenance', system_category: '' },
  });
  expect(rows[2]).toMatchObject({
    operation: 'fx_transfer',
    source_quantity: '20',
    destination: { quantity: '40', currency: 'STAR' },
    warnings: [],
  });
});
it.each([
  [3, '', 'source_required'],
  [9, '1', 'source_must_be_blank'],
  [10, '2', 'source_partial_destination'],
  [11, 'STAR', 'source_partial_destination'],
  [15, 'system', 'source_must_be_blank'],
] as const)('enforces same-asset shape column %s', (column, value, code) => {
  expect(diagnostic(csv([changed(column, value, same)]))).toMatchObject({
    code,
    file_handle: 'f1',
    record: 1,
  });
});
it('blocks missing/invalid FX advisory data and never rewrites a mismatch', () => {
  expect(diagnostic(csv([changed(9, '', fx)]))).toMatchObject({
    code: 'source_required',
    column: 9,
  });
  expect(diagnostic(csv([changed(10, '0', fx)]))).toMatchObject({
    code: 'source_non_positive',
    column: 10,
  });
  const row = parseEasyFinance(csv([changed(9, '3', fx)])).candidates[0]!;
  expect(row.destination?.quantity).toBe('40');
  expect(row.source_quantity).toBe('20');
  expect(row.warnings).toEqual([
    { code: 'source_rate_mismatch', file_handle: 'f1', record: 1, column: 9 },
  ]);
});
it('uses lexical target precision for advisory tolerance without implicit amount rounding', () => {
  const coarse = changed(10, '40', changed(9, '2,02', fx));
  const fine = changed(10, '40,00', coarse);
  const rows = parseEasyFinance(
    csv([coarse, fine, changed(9, '2', changed(5, '25,000'))]),
  ).candidates;
  expect(rows.map((row) => row.warnings.length)).toEqual([0, 1, 0]);
  expect(rows.slice(0, 2).map((row) => row.destination?.quantity)).toEqual(['40', '40']);
});
it('enforces byte, field, row, selection and oversized-single-record output bounds', () => {
  expect(diagnostic(Buffer.alloc(limits.fileBytes + 1))).toMatchObject({
    code: 'source_file_limit',
  });
  expect(diagnostic(csv([changed(12, 'a'.repeat(limits.fieldBytes + 1))]))).toMatchObject({
    code: 'source_field_limit',
    record: 1,
    column: 12,
  });
  expect(
    parseEasyFinance(csv([changed(12, 'a'.repeat(limits.fieldBytes))])).candidates[0]?.comment,
  ).toHaveLength(limits.fieldBytes);
  const large = [...expense];
  for (const index of [1, 11, 12, 13, 14]) large[index] = '\u0001'.repeat(limits.fieldBytes);
  expect(diagnostic(csv([large]))).toMatchObject({ code: 'source_record_output_limit', record: 1 });
  const minimal = [
    '01-01-2024',
    'A',
    '',
    'расход',
    '1',
    'X',
    '1',
    'X',
    '',
    '',
    '',
    '',
    '',
    'C',
    'S',
  ];
  expect(diagnostic(csv(Array.from({ length: limits.rows + 1 }, () => minimal)))).toMatchObject({
    code: 'source_row_limit',
  });
  for (const text of [
    '{}',
    '[1]',
    'x',
    JSON.stringify(Array.from({ length: limits.files + 1 }, () => '/synthetic')),
    ' '.repeat(limits.selectionBytes + 1),
  ]) {
    let rejected = false;
    try {
      parseSourceSelection(text);
    } catch (error) {
      rejected = error instanceof SourceError;
    }
    expect(rejected).toBe(true);
  }
});

it('pins selected regular files, rejects traversal/symlinks/special files, and pages immutable read-only analysis', async () => {
  const root = await mkdtemp(join(tmpdir(), 'valtally-source-test-'));
  try {
    const selected = join(root, 'selected.csv');
    const bytes = csv([same, expense, changed(8, 'STAR', changed(2, 'Orbit source'))]);
    await writeFile(selected, bytes, { mode: 0o400 });
    const source = new SourceAnalysis([selected]);
    expect(await readFile(selected)).toEqual(bytes);
    await rename(selected, join(root, 'original.csv'));
    await writeFile(selected, Buffer.from('replacement'));
    expect(
      source.page({ command: 'source-candidates', file_handle: 'f1', offset: 1, limit: 1 }),
    ).toMatchObject({
      data: { total: 3, items: [{ record: 2 }], next_offset: 2, approved_mappings: false },
    });
    expect(source.page({ command: 'source-analysis', offset: 0, limit: 200 })).toMatchObject({
      data: {
        items: expect.arrayContaining([
          expect.objectContaining({
            kind: 'account',
            name: 'Orbit destination',
            warnings: ['source_destination_only_currency_requires_owner'],
          }),
          expect.objectContaining({
            kind: 'account',
            name: 'Orbit source',
            status: 'conflict',
            currencies: ['MOON', 'STAR'],
          }),
        ]) as unknown,
      },
    });
    for (const command of [
      { command: 'source-analysis', offset: 0, limit: 201 },
      { command: 'source-analysis', offset: 99999, limit: 1 },
      { command: 'source-candidates', file_handle: 'f2', offset: 0, limit: 1 },
    ] as const)
      expect(() => source.page(command)).toThrow(SourceError);
    await symlink(selected, join(root, 'link'));
    await symlink(root, join(root, 'directory-link'));
    await mkdir(join(root, 'directory'));
    execFileSync('mkfifo', [join(root, 'fifo')]);
    for (const path of [
      join(root, 'link'),
      `${root}/directory-link/selected.csv`,
      `${root}/../unselected`,
      join(root, 'directory'),
      join(root, 'fifo'),
      '/dev/zero',
      'relative.csv',
    ]) {
      let safe: unknown;
      try {
        readSelectedFile(path, 'f1');
        safe = { unexpected_success: true };
      } catch (error) {
        safe = error instanceof SourceError ? error.diagnostic : { unexpected_error: true };
      }
      expect(safe).toMatchObject({ file_handle: 'f1' });
      expect(Object.keys(safe as object).sort()).toEqual(['code', 'file_handle']);
    }
    expect(
      () => new SourceAnalysis(Array.from({ length: limits.files + 1 }, () => selected)),
    ).toThrow(SourceError);
  } finally {
    await chmod(root, 0o700);
    await rm(root, { recursive: true, force: true });
  }
});

it('enforces aggregate bytes and pages large records contiguously without truncation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'valtally-source-bound-'));
  try {
    const selected = join(root, 'synthetic.csv');
    const large = changed(12, 'x'.repeat(limits.fieldBytes));
    await writeFile(selected, csv(Array.from({ length: 20 }, () => large)));
    const source = new SourceAnalysis([selected]);
    let offset = 0;
    const ordinals: number[] = [];
    do {
      const page = source.page({
        command: 'source-candidates',
        file_handle: 'f1',
        offset,
        limit: 200,
      }) as { data: { items: { record: number; comment: string }[]; next_offset: number | null } };
      expect(Buffer.byteLength(JSON.stringify(page)) < limits.outputBytes).toBe(true);
      for (const row of page.data.items) {
        expect(row.comment).toHaveLength(limits.fieldBytes);
        ordinals.push(row.record);
      }
      if (page.data.next_offset === null) break;
      expect(page.data.next_offset > offset).toBe(true);
      offset = page.data.next_offset;
    } while (offset < 20);
    expect(ordinals).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    // Each file fits; their aggregate exceeds the local source-set cap.
    await writeFile(selected, csv(Array.from({ length: 130 }, () => large)));
    let error: unknown;
    try {
      new SourceAnalysis([selected, selected]);
    } catch (caught) {
      error = caught instanceof SourceError ? caught.diagnostic : undefined;
    }
    expect(error).toEqual({ code: 'source_set_limit', file_handle: 'f2' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('accepts bounded import identities and rejects source injection and weak versions', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const tag = `"import-${id}-1"`;
  const decode = (value: unknown) => decodeProtocol(Buffer.from(`${JSON.stringify(value)}\n`)).ok;
  for (const coordinates of [
    { network: 'x'.repeat(65), contractAddress: null },
    { network: null, contractAddress: 'x'.repeat(129) },
  ]) {
    expect(
      decode({
        command: 'revise-import',
        command_id: id,
        draft_id: id,
        etag: tag,
        proposal_id: id,
        decision: {
          kind: 'new_asset',
          definition: {
            code: 'SYN',
            kind: 'crypto',
            decimalPlaces: 2,
            displayPrecision: 2,
            ...coordinates,
          },
          confirm_warnings: false,
        },
      }),
    ).toBe(false);
  }
  expect(decode({ command: 'create-import', command_id: id })).toBe(true);
  expect(
    decode({ command: 'append-import', command_id: id, draft_id: id, etag: tag, offset: 0 }),
  ).toBe(true);
  expect(decode({ command: 'create-import', command_id: id, files: [] })).toBe(false);
  expect(
    decode({ command: 'append-import', command_id: id, draft_id: id, etag: `W/${tag}`, offset: 0 }),
  ).toBe(false);
  expect(
    decode({ command: 'append-import', command_id: id, draft_id: id, etag: tag, offset: -1 }),
  ).toBe(false);
  expect(
    decode({
      command: 'revise-import',
      command_id: id,
      draft_id: id,
      etag: tag,
      proposal_id: id,
      decision: { kind: 'new_tag', name: 'One; tag', confirm_warnings: false },
    }),
  ).toBe(true);
  expect(
    decode({
      command: 'revise-import',
      command_id: id,
      draft_id: id,
      etag: tag,
      proposal_id: id,
      decision: { kind: 'new_tag', name: 'One', confirm_warnings: false, approved: true },
    }),
  ).toBe(false);
});
