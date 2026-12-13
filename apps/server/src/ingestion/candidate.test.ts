import { expect, it } from 'vitest';
import { validateCandidate, proposalsFor, type StagedCandidate } from './candidate.js';
import { postingQuantityFailure } from './staging.js';
import { importEntryTagIds } from '../ledger/import-batch.js';

it('preserves the legacy import tag and distinct bank tags within the revision limit', () => {
  expect(importEntryTagIds({})).toEqual([]);
  expect(importEntryTagIds({ tagId: 'legacy' })).toEqual(['legacy']);
  expect(importEntryTagIds({ tagId: 'legacy', tagIds: ['first', 'legacy', 'second'] })).toEqual([
    'legacy',
    'first',
    'second',
  ]);
  expect(
    importEntryTagIds({ tagIds: Array.from({ length: 16 }, (_, index) => String(index)) }),
  ).toHaveLength(16);
  expect(() =>
    importEntryTagIds({ tagIds: Array.from({ length: 17 }, (_, index) => String(index)) }),
  ).toThrow('validation_failed');
});

it('bounds new import tag names together with existing identities', () => {
  const selected = { tagIds: Array.from({ length: 16 }, (_, index) => String(index)) };
  expect(() => importEntryTagIds({ ...selected, tagNames: ['Synthetic new tag'] })).toThrow(
    'validation_failed',
  );
  for (const name of ['', ' ', 'x'.repeat(81), '\u0000', '\ud800'])
    expect(() => importEntryTagIds({ tagNames: [name] })).toThrow('validation_failed');
  expect(() => importEntryTagIds({ tagNames: ['same', 'same'] })).toThrow('validation_failed');
  expect(importEntryTagIds({ tagNames: ['Synthetic new tag'] })).toEqual([]);
});

const expense: StagedCandidate = {
  file_handle: 'f1',
  file_sha256: 'a'.repeat(64),
  record: 1,
  effective_date: '2020-01-01',
  operation: 'expense',
  source_account: 'Synthetic account',
  source_currency: 'EUR',
  source_quantity: '1.23',
  destination: null,
  category: { name: 'Synthetic category', direction: 'expense' },
  tag: 'One; exact tag',
  comment: '',
  provenance: {
    reporting_quantity: '1.23',
    reporting_currency: 'EUR',
    advisory_rate: null,
    source_precision: 2,
    comparison_precision: 2,
    system_category: 'Synthetic source',
    transfer_category: null,
  },
  warnings: [],
};
it('accepts exact source facts and keeps single tags and directional categories distinct', () => {
  expect(validateCandidate(expense).ok).toBe(true);
  expect(validateCandidate({ ...expense, merchant: 'Synthetic shop' })).toMatchObject({
    ok: true,
    candidate: { merchant: 'Synthetic shop' },
  });
  expect(validateCandidate({ ...expense, merchant: null }).ok).toBe(true);
  const proposals = proposalsFor([expense]);
  expect(proposals.filter((item) => item.kind === 'tag').map((item) => item.source_name)).toEqual([
    'One; exact tag',
  ]);
  expect(
    proposals.filter((item) => item.kind === 'category').map((item) => item.direction),
  ).toEqual(['expense']);
  expect(proposals.every((item) => item.decision === null)).toBe(true);
});
it('rejects forged or malformed helper content without exposing it', () => {
  for (const candidate of [
    { ...expense, source_quantity: 1.23 },
    { ...expense, source_quantity: '1.230' },
    { ...expense, effective_date: '2020-02-30' },
    { ...expense, comment: '\ud800' },
    { ...expense, comment: '\u0000' },
    { ...expense, merchant: '\u0000' },
    { ...expense, merchant: '\ud800' },
    { ...expense, merchant: 'x'.repeat(2001) },
    { ...expense, merchant: 1 },
    { ...expense, category: { name: 'Synthetic category', direction: 'income' } },
    {
      ...expense,
      operation: 'same_asset_transfer',
      destination: { account: 'Other', currency: 'USD', quantity: '1.23' },
    },
    { ...expense, file_sha256: '../synthetic-path' },
  ]) {
    const outcome = validateCandidate(candidate);
    expect(outcome.ok).toBe(false);
    expect(JSON.stringify(outcome).includes('synthetic-path')).toBe(false);
  }
});

it('warns only inferred same-asset destination currencies and keeps explicit FX facts distinct', () => {
  const transfer: StagedCandidate = {
    ...expense,
    operation: 'fx_transfer',
    category: null,
    destination: { account: 'Synthetic destination', currency: 'USD', quantity: '2.46' },
    provenance: {
      ...expense.provenance,
      system_category: '',
      transfer_category: 'Synthetic provenance',
      advisory_rate: '2',
    },
  };
  const explicit = proposalsFor([transfer]);
  expect(
    explicit.filter((item) => item.kind === 'account').every((item) => item.warnings.length === 0),
  ).toBe(true);
  const inferred = proposalsFor([
    {
      ...transfer,
      operation: 'same_asset_transfer',
      destination: { account: 'Synthetic destination', currency: 'EUR', quantity: '1.23' },
      provenance: { ...transfer.provenance, advisory_rate: null },
    },
  ]);
  expect(
    inferred.some(
      (item) =>
        item.source_name === 'Synthetic destination' &&
        item.warnings.includes('destination_only_currency'),
    ),
  ).toBe(true);
});

import { sessionContainsFiles, sessionDecision } from './session.js';
import { importOperationsDigest } from './verification.js';
import type { ImportSessionPlan } from './contracts.js';
it('reuses only the approved exact mapping across a destination-only range', () => {
  const source = proposalsFor([
    {
      ...expense,
      operation: 'same_asset_transfer',
      category: null,
      destination: { account: 'Destination', currency: 'EUR', quantity: '1.23' },
    },
  ]).find((item) => item.kind === 'account' && item.source_name === 'Destination')!;
  expect(source.warnings).toContain('destination_only_currency');
  const plan: ImportSessionPlan = {
    files: [],
    accepted_warnings: [],
    bindings: [
      { kind: 'asset', source_name: 'EUR', id: 'asset' },
      { kind: 'account', source_name: 'Destination', source_currency: 'EUR', id: 'destination' },
    ],
  };
  expect(sessionDecision(plan, source)).toEqual({
    kind: 'existing_account',
    id: 'destination',
    confirm_warnings: true,
    opening: { mode: 'none' },
  });
  expect(sessionDecision(plan, { ...source, source_currency: 'USD' })).toBeNull();
  expect(
    sessionDecision(plan, { ...source, warnings: ['conflicting_source_currency'] }),
  ).toBeNull();
  expect(sessionDecision({ ...plan, bindings: [plan.bindings[1]!] }, source)).toBeNull();
});
it('pins the original source manifest for every session range', () => {
  const file = { file_handle: 'f1', file_sha256: 'a'.repeat(64), bytes: 100, row_count: 1000 };
  const plan: ImportSessionPlan = { files: [file], accepted_warnings: [], bindings: [] };
  const range = { ...file, record_start: 21, source_row_count: 1000, row_count: 100 };
  expect(sessionContainsFiles(plan, [range])).toBe(true);
  for (const changed of [
    { bytes: 101 },
    { source_row_count: 1001 },
    { file_sha256: 'b'.repeat(64) },
  ])
    expect(sessionContainsFiles(plan, [{ ...range, ...changed }])).toBe(false);
});
it('digests the full operation multiset including repeated transfers and metadata', () => {
  const operation = {
    effective_date: '2020-01-01',
    kind: 'transfer',
    category: null,
    merchant: null,
    comment: 'Synthetic',
    tags: ['b', 'a'],
    legs: [
      { account_id: 'a', asset: { id: 'eur' }, quantity: '-1.23' },
      { account_id: 'b', asset: { id: 'usd' }, quantity: '2.46' },
    ],
  };
  const digest = importOperationsDigest([operation, operation]);
  expect(importOperationsDigest([operation])).not.toBe(digest);
  expect(importOperationsDigest([operation, { ...operation, comment: 'changed' }])).not.toBe(
    digest,
  );
  expect(
    importOperationsDigest([operation, { ...operation, legs: operation.legs.slice(0, 1) }]),
  ).not.toBe(digest);
  expect(
    importOperationsDigest([
      operation,
      { ...operation, legs: [...operation.legs].reverse(), tags: ['a', 'b'] },
    ]),
  ).toBe(digest);
});

it('preserves reporting precision and enforces each mapped posting scale without rounding', () => {
  const scales = new Map([
    ['EUR', 2],
    ['USD', 2],
  ]);
  const row = {
    ...expense,
    file_handle: 'f2',
    record: 305,
    provenance: {
      ...expense.provenance,
      reporting_quantity: '1.232456',
      comparison_precision: 6,
      source_precision: 6,
    },
  };
  expect(validateCandidate(row)).toEqual({ ok: true, candidate: row });
  expect(postingQuantityFailure(row, scales)).toBeUndefined();
  const issue = {
    file_handle: 'f2',
    record: 305,
    field: 'source_quantity',
    allowed_precision: 2,
    actual_precision: 6,
  };
  expect(postingQuantityFailure({ ...row, source_quantity: '1.232456' }, scales)).toEqual({
    precision: issue,
  });
  const fx = {
    ...row,
    operation: 'fx_transfer' as const,
    category: null,
    destination: { account: 'Example', currency: 'USD', quantity: '2.345' },
    provenance: { ...row.provenance, transfer_category: 'Transfer', system_category: '' },
  };
  expect(validateCandidate(fx).ok).toBe(true);
  expect(postingQuantityFailure(fx, scales)).toEqual({
    precision: { ...issue, field: 'destination.quantity', actual_precision: 3 },
  });
  expect(postingQuantityFailure(fx, new Map([['EUR', 2]]))).toBeUndefined();
  expect(postingQuantityFailure({ ...row, source_quantity: '9'.repeat(78) }, scales)).toEqual({});
  expect(
    validateCandidate({ ...row, provenance: { ...row.provenance, comparison_precision: 2 } }),
  ).toEqual({
    ok: false,
    precision: { ...issue, field: 'provenance.reporting_quantity' },
  });
});
