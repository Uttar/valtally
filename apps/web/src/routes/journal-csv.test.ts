import { describe, expect, it } from 'vitest';
import type { ListJournal200OperationsItem } from '../api/generated/valtally.js';
import { JOURNAL_CSV_HEADER, journalCsvRows } from './journal-csv.js';

describe('selected journal CSV', () => {
  it('keeps formula-like cells literal, escapes separators and preserves exact decimals and both transfer legs', () => {
    const asset = {
      id: 'unit',
      code: 'UNIT',
      kind: 'fiat',
      decimal_places: 2,
      display_precision: 2,
      network: null,
      contract_address: null,
    } as const;
    const operation: ListJournal200OperationsItem = {
      id: 'entry',
      revision_id: 'revision',
      state: 'posted',
      kind: 'transfer',
      effective_date: '2020-01-01',
      merchant: '=Synthetic shop',
      category: { id: 'category', name: '\t=SUM(1,2)' },
      tags: ['@formula', 'a,b'],
      comment: '"\r\n=HYPERLINK("synthetic")',
      legs: [
        { account_id: 'from', account_name: '+formula', asset, quantity: '-9007199254740993.01' },
        { account_id: 'to', account_name: '-formula', asset, quantity: '9007199254740993.01' },
      ],
    };
    const csv = JOURNAL_CSV_HEADER + journalCsvRows([operation]);
    expect(csv).toContain('"\'\t=SUM(1,2)"');
    expect(csv).toContain('"\'""\r\n=HYPERLINK(""synthetic"")"');
    expect(csv).toContain('"\'=Synthetic shop"');
    expect(csv).toContain('"\'+formula"');
    expect(csv).toContain('"\'-formula"');
    expect(csv).toContain('"\'-9007199254740993.01",');
    expect(csv).toContain('"\'9007199254740993.01",');
    expect(csv.match(/"'entry","'revision"/g)).toHaveLength(2);
    expect(csv).toContain('"\'[""@formula"",""a,b""]"');
  });
});
