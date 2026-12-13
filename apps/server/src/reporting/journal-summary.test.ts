import { describe, expect, it } from 'vitest';
import { resolveJournalSummary } from './journal-summary.js';
import type { AssetIdentity } from '../assets/service.js';
import type { AccountGroup } from '../ledger/account-groups.js';

const eur: AssetIdentity = {
  id: 'eur',
  code: 'EUR',
  kind: 'fiat',
  decimalPlaces: 2,
  displayPrecision: 2,
  network: null,
  contractAddress: null,
};
const usd: AssetIdentity = { ...eur, id: 'usd', code: 'USD' };
const imported: AssetIdentity = {
  ...eur,
  id: 'imported',
  code: 'VTU000001',
  kind: 'crypto',
  decimalPlaces: 8,
};
const unknown: AssetIdentity = { ...eur, id: 'unknown', code: 'SYN' };
const valuation = {
  asset: eur,
  date: '2026-10-05',
  rates: [
    { asset: eur, quote: { rate: '1', source: 'Identity', date: '2026-10-05' } },
    { asset: usd, quote: { rate: '2', inverse: true, source: 'Synthetic', date: '2026-10-05' } },
    { asset: imported, quote: { rate: '1', source: 'Identity', date: '2026-10-05' } },
    { asset: unknown, quote: null },
  ],
};
const position = (
  asset_id: string,
  closing: string,
  income = '0',
  expense = '0',
  account_group: AccountGroup = 'money',
) => ({
  asset_id,
  account_group,
  closing,
  income,
  expense,
});

describe('journal summary in the default currency', () => {
  it('matches Money rather than Capital without changing filtered income and expense', () => {
    const positions = [
      position('eur', '11389840'),
      position('eur', '-50000', '0', '-200', 'liabilities'),
      position('usd', '1000000', '100', '0', 'investments'),
      position('unknown', '999999999', '0', '0', 'property'),
      position('eur', '100000', '0', '0', 'receivables'),
    ];
    expect(resolveJournalSummary(positions, valuation)).toMatchObject({
      closing: '113898.4',
      income: '0.5',
      expense: '2',
      valuation_complete: true,
    });
  });

  it('retains the balance of an explicitly selected non-money account', () => {
    expect(
      resolveJournalSummary([position('eur', '-50000', '0', '0', 'liabilities')], valuation, true),
    ).toMatchObject({ closing: '-500', valuation_complete: true });
  });
  it('rounds each closing account once, matching account group totals', () => {
    const result = resolveJournalSummary(
      [
        position('usd', '1'),
        position('usd', '1'),
        position('usd', '-3'),
        position('eur', '900719925474099302', '7', '-2'),
        position('imported', '100000001'),
      ],
      valuation,
    );
    expect(result).toMatchObject({
      asset: eur,
      closing: '9007199254740994',
      income: '0.07',
      expense: '0.02',
      valuation_complete: true,
    });
  });

  it('values all positions beyond the native summary page limit', () => {
    expect(
      resolveJournalSummary(
        Array.from({ length: 55 }, () => position('eur', '1')),
        valuation,
      ),
    ).toMatchObject({ closing: '0.55', valuation_complete: true });
  });

  it('marks nonzero missing quotes as partial and keeps zero positions complete', () => {
    expect(resolveJournalSummary([position('unknown', '0')], valuation)).toMatchObject({
      closing: '0',
      valuation_complete: true,
    });
    expect(
      resolveJournalSummary([position('eur', '100'), position('unknown', '10')], valuation),
    ).toMatchObject({ closing: '1', valuation_complete: false });
    expect(resolveJournalSummary([position('unknown', '0', '1')], valuation)).toMatchObject({
      income: '0',
      valuation_complete: false,
    });
  });
});
