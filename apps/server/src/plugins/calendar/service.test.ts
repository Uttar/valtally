import { expect, it } from 'vitest';
import type { SchedulesTable } from '../../database.js';
import { scheduleCommand, monthOccurrences } from './service.js';

it('preserves clamped anchors, skipped dates and paid archived occurrences in the month projection', () => {
  const schedule = {
    start_date: '2024-01-31',
    end_date: null,
    frequency: 'monthly' as const,
    archived: false,
  };
  expect(monthOccurrences(schedule, '2024-02', [])).toEqual([
    { effective_date: '2024-02-29', status: 'planned', journal_entry_id: null },
  ]);
  const posted = {
    effective_date: '2024-02-29',
    status: 'posted' as const,
    journal_entry_id: 'entry',
  };
  const skipped = { ...posted, status: 'skipped' as const, journal_entry_id: null };
  expect(monthOccurrences(schedule, '2024-02', [skipped])).toEqual([skipped]);
  expect(monthOccurrences({ ...schedule, archived: true }, '2024-02', [posted])).toEqual([posted]);
  expect(monthOccurrences({ ...schedule, archived: true }, '2024-02', [])).toEqual([]);
  expect(monthOccurrences({ ...schedule, end_date: '2024-02-28' }, '2024-02', [])).toEqual([]);
  expect(monthOccurrences({ ...schedule, frequency: 'once' }, '2024-02', [])).toEqual([]);
  expect(monthOccurrences({ ...schedule, frequency: 'yearly' }, '2024-02', [])).toEqual([]);
});

it('reconstructs the exact scheduled transfer input and retains its fee and destination', () => {
  const row: SchedulesTable = {
    id: 'schedule',
    financial_space_id: 'space',
    actor_id: 'actor',
    account_id: 'source',
    destination_account_id: 'destination',
    category_id: null,
    asset_id: 'eur',
    amount_atoms: '900719925474099312',
    decimal_places: 2,
    template: {
      sourceAccountId: 'source',
      destinationAccountId: 'destination',
      destinationAmount: { assetId: 'usd', quantity: '12.34' },
      effectiveDate: '2026-10-01',
      fee: {
        asset_id: 'eur',
        quantity: '0.12',
        category_id: 'fee',
        included_in_source: true,
      },
      participantId: null,
    },
    start_date: '2026-10-01',
    end_date: null,
    frequency: 'monthly',
    mode: 'confirmation',
    next_index: 0,
    next_date: '2026-10-01',
    archived: false,
    version: 1,
  };
  expect(scheduleCommand(row, '2026-11-01')).toEqual({
    ...row.template,
    effectiveDate: '2026-11-01',
    sourceAmount: { assetId: 'eur', quantity: '9007199254740993.12' },
  });
});
