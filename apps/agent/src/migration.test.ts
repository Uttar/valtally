import { expect, it } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import { ImportFileSchema } from '../../server/src/ingestion/contracts.js';

it('accepts versioned migration provenance without changing legacy file manifests', () => {
  const legacy = { file_handle: 'f1', file_sha256: 'a'.repeat(64), row_count: 1, bytes: 100 };
  expect(Value.Check(ImportFileSchema, legacy)).toBe(true);
  expect(
    Value.Check(ImportFileSchema, {
      ...legacy,
      adapter_version: 'migration.custom.v1',
      profile_sha256: 'b'.repeat(64),
    }),
  ).toBe(true);
});

import { parseMigration, type MigrationProfile } from './valtally/scripts/migration.ts';
import { validateCandidate } from '../../server/src/ingestion/candidate.js';
import { importFileDigest, createImportIdentity } from '../../server/src/ingestion/identity.js';
const profile: MigrationProfile = {
  version: 1,
  source: 'custom',
  delimiter: ',',
  date_format: 'ymd',
  decimal_separator: '.',
  amount_sign: 'negative-expense',
  columns: {
    date: 'Date',
    account: 'Account',
    currency: 'Currency',
    amount: 'Amount',
    category: 'Category',
    comment: 'Note',
  },
};
const input = Buffer.from(
  'Date,Account,Currency,Amount,Category,Note\n2024-02-29,Lunar,USD,-9007199254740993.01,Food,"a, b"\n',
);
it('normalizes exact quantities and text into server-valid candidates', () => {
  const parsed = parseMigration(input, profile);
  expect(parsed.candidates[0]).toMatchObject({
    source_quantity: '9007199254740993.01',
    operation: 'expense',
    comment: 'a, b',
  });
  expect(validateCandidate(parsed.candidates[0]).ok).toBe(true);
  expect(parsed.adapter_version).toBe('migration.custom.v1');
});
it('binds interpretation to file identity and keeps duplicate occurrences', () => {
  const a = parseMigration(input, profile);
  const b = parseMigration(input, { ...profile, amount_sign: 'positive-expense' });
  expect(a.file_sha256).toBe(b.file_sha256);
  expect(importFileDigest(a)).not.toBe(importFileDigest(b));
  const lines = input.toString().split('\n');
  const duplicates = parseMigration(
    Buffer.from(`${lines[0]}\n${lines[1]}\n${lines[1]}\n`),
    profile,
  );
  expect(duplicates.candidates.map((row) => row.record)).toEqual([1, 2]);
  const key = Buffer.alloc(32, 7);
  expect(createImportIdentity(key, 'space')('file', a.file_sha256)).not.toBe(
    createImportIdentity(key, 'space', 'migration.custom.v1')('file', a.file_sha256),
  );
});
it.each([
  ['2024-02-29', '2024-02-30'],
  ['-9007199254740993.01', '1e3'],
  ['-9007199254740993.01', '0'],
  ['Date,Account', 'Date,Date'],
  ['"a, b"', '"unterminated'],
])('rejects malformed source without echoing values (%s)', (before, after) => {
  expect(() =>
    parseMigration(Buffer.from(input.toString().replace(before, after)), profile),
  ).toThrow(/^source_/);
});
it('requires declared date convention and exact decimal grouping', () => {
  const p = {
    ...profile,
    date_format: 'dmy' as const,
    delimiter: ';' as const,
    decimal_separator: ',' as const,
    group_separator: '.' as const,
  };
  const data =
    'Date;Account;Currency;Amount;Category;Note\n29/02/2024;Lunar;EUR;-1.234,50;Food;memo\n';
  expect(parseMigration(Buffer.from(data), p).candidates[0]?.source_quantity).toBe('1234.5');
  expect(() => parseMigration(Buffer.from(data.replace('1.234,50', '12.34,50')), p)).toThrow(
    /^source_/,
  );
});
it('imports a two-leg Zenmoney transfer without creating income or expense', () => {
  const data =
    'date;categoryName;payee;comment;outcomeAccountName;outcome;outcomeCurrencyShortTitle;incomeAccountName;income;incomeCurrencyShortTitle;createdDate;changedDate\n2024-02-29;;Synthetic;memo;Lunar;12.50;USD;Solar;12.50;USD;;\n';
  const result = parseMigration(Buffer.from(data), { version: 1, source: 'zenmoney' });
  expect(result.candidates[0]).toMatchObject({
    operation: 'same_asset_transfer',
    source_account: 'Lunar',
    source_quantity: '12.5',
    destination: { account: 'Solar', currency: 'USD', quantity: '12.5' },
  });
  expect(result.candidates[0]?.merchant).toBeUndefined();
  expect(validateCandidate(result.candidates[0]).ok).toBe(true);
});

it('keeps authoritative FX sides when an export has no advisory rate', () => {
  const data =
    'date;categoryName;payee;comment;outcomeAccountName;outcome;outcomeCurrencyShortTitle;incomeAccountName;income;incomeCurrencyShortTitle;createdDate;changedDate\n2024-02-29;;Synthetic;memo;Lunar;3;USD;Solar;2;EUR;;\n';
  const result = parseMigration(Buffer.from(data), { version: 1, source: 'zenmoney' });
  expect(result.candidates[0]).toMatchObject({
    operation: 'fx_transfer',
    source_quantity: '3',
    destination: { quantity: '2' },
    provenance: { advisory_rate: null },
  });
  expect(validateCandidate(result.candidates[0]).ok).toBe(true);
});

it('honors explicit direction with separate debit/credit columns and rejects unknown types', () => {
  const p: MigrationProfile = {
    ...profile,
    columns: {
      date: 'Date',
      account: 'Account',
      currency: 'Currency',
      outflow: 'Debit',
      inflow: 'Credit',
      direction: 'Type',
      category: 'Category',
      destination_account: 'Target',
      destination_amount: 'Target Amount',
    },
    directions: { Expense: 'expense', Income: 'income', Transfer: 'transfer' },
  };
  const data =
    'Date,Account,Currency,Debit,Credit,Type,Category,Target,Target Amount\n2024-02-29,Lunar,USD,10,,Transfer,Transfers,Solar,10\n';
  expect(parseMigration(Buffer.from(data), p).candidates[0]?.operation).toBe('same_asset_transfer');
  expect(() =>
    parseMigration(Buffer.from(data.replace(',,Transfer,', ',,Investment,')), p),
  ).toThrow('source_operation');
  expect(() => parseMigration(Buffer.from(data.replace(',,Transfer,', ',,Expense,')), p)).toThrow(
    'source_operation_shape',
  );
});

it('accepts UTF-16 TSV and multiline quoted text without changing source bytes', () => {
  const p = { ...profile, delimiter: '\t' as const, encoding: 'utf-16le' as const };
  const source = Buffer.from(
    '\ufeffDate\tAccount\tCurrency\tAmount\tCategory\tNote\r\n2024-02-29\tLunar\tUSD\t-1.20\tFood\t"one\r\ntwo"\r\n',
    'utf16le',
  );
  const before = Buffer.from(source);
  expect(parseMigration(source, p).candidates[0]?.comment).toBe('one\r\ntwo');
  expect(source.equals(before)).toBe(true);
});
it('blocks pending records, unacknowledged columns, mismatched transfers and invalid profiles', () => {
  const p = {
    ...profile,
    columns: { ...profile.columns, status: 'Status' },
    posted_values: ['Posted'],
  };
  const text = input
    .toString()
    .replace('Category,Note', 'Category,Note,Status')
    .replace('"a, b"', '"a, b",Pending');
  expect(() => parseMigration(Buffer.from(text), p)).toThrow('source_unposted_record');
  expect(() => parseMigration(Buffer.from(text), profile)).toThrow('source_header');
  expect(() =>
    parseMigration(input, { ...profile, date_format: undefined } as unknown as MigrationProfile),
  ).toThrow('source_profile_required');
  const transfer: MigrationProfile = {
    ...profile,
    columns: {
      ...profile.columns,
      direction: 'Type',
      destination_account: 'Target',
      destination_amount: 'Received',
    },
    directions: { Transfer: 'transfer' },
  };
  const text2 = input
    .toString()
    .replace('Category,Note', 'Category,Note,Type,Target,Received')
    .replace('"a, b"', '"a, b",Transfer,Solar,1');
  expect(() => parseMigration(Buffer.from(text2), transfer)).toThrow('source_transfer_unbalanced');
});

it('rejects incomplete and conflicting explicit transfer legs', () => {
  const p: MigrationProfile = {
    ...profile,
    columns: {
      date: 'Date',
      account: 'Account',
      currency: 'Currency',
      outflow: 'Debit',
      inflow: 'Credit',
      direction: 'Type',
      category: 'Category',
      destination_account: 'Target',
      destination_currency: 'Target Currency',
      destination_amount: 'Target Amount',
    },
    directions: { Expense: 'expense', Income: 'income', Transfer: 'transfer' },
  };
  const header =
    'Date,Account,Currency,Debit,Credit,Type,Category,Target,Target Currency,Target Amount\n';
  for (const row of [
    '2024-02-29,Lunar,USD,,10,Transfer,Transfers,Solar,USD,10',
    '2024-02-29,Lunar,USD,10,9,Transfer,Transfers,Solar,EUR,8',
    '2024-02-29,Lunar,USD,10,,Expense,Food,Solar,USD,',
  ]) {
    expect(() => parseMigration(Buffer.from(header + row + '\n'), p)).toThrow(
      'source_operation_shape',
    );
  }
});
it('retains quoted decimal precision for FX advisory mismatch warnings', () => {
  const p: MigrationProfile = {
    ...profile,
    columns: {
      date: 'Date',
      account: 'Account',
      currency: 'Currency',
      amount: 'Amount',
      direction: 'Type',
      category: 'Category',
      destination_account: 'Target',
      destination_currency: 'Target Currency',
      destination_amount: 'Target Amount',
      rate: 'Rate',
    },
    directions: { Transfer: 'transfer' },
  };
  const source =
    'Date,Account,Currency,Amount,Type,Category,Target,Target Currency,Target Amount,Rate\n2024-02-29,Lunar,USD,1.00,Transfer,Transfers,Solar,EUR,2.00,2.10\n';
  const row = parseMigration(Buffer.from(source), p).candidates[0]!;
  expect(row.provenance.comparison_precision).toBe(2);
  const validated = validateCandidate(row);
  expect(row.warnings).toEqual([
    { code: 'source_rate_mismatch', file_handle: row.file_handle, record: row.record, column: 9 },
  ]);
  expect(validated.ok && validated.candidate.warnings).toEqual(row.warnings);
  expect(validated.ok && validated.candidate.warnings[0]?.code).toBe('source_rate_mismatch');
});

it('maps merchant independently from notes and preserves missing sellers without guessing', () => {
  const p = { ...profile, columns: { ...profile.columns, merchant: 'Seller' } };
  const bytes = Buffer.from(
    'Date,Account,Currency,Amount,Category,Note,Seller\n2020-01-01,Synthetic account,EUR,-1,Food,Synthetic note,Synthetic shop\n',
  );
  const candidate = parseMigration(bytes, p).candidates[0]!;
  expect(candidate).toMatchObject({ merchant: 'Synthetic shop', comment: 'Synthetic note' });
  expect(validateCandidate(candidate).ok).toBe(true);
  expect(parseMigration(input, profile).candidates[0]?.merchant).toBeUndefined();
  expect(() =>
    parseMigration(Buffer.from(bytes.toString().replace('Synthetic shop', 'x'.repeat(2001))), p),
  ).toThrow();
});
