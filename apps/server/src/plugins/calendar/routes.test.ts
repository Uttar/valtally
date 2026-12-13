import { afterEach, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { createConfigurationRunner } from '../../http/personal-setup.js';
import { SHARED_SCHEMAS } from '../../http/schemas.js';
import type { TransactionCommand } from '../../ledger/transactions.js';
import type { TransferCommand } from '../../ledger/transfers.js';
import { calendarRoutes } from './routes.js';
import { listSchedules } from './service.js';

vi.mock('../../http/personal-setup.js', () => ({ createConfigurationRunner: vi.fn() }));
vi.mock('./service.js', () => ({
  listSchedules: vi.fn(),
  setSchedule: vi.fn(),
  resolveSchedule: vi.fn(),
}));

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  vi.resetAllMocks();
});
const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const space = id(1);
const cursor = id(20);
const nextCursor = id(30);
const metadata = {
  effectiveDate: '2026-10-01',
  comment: 'Synthetic scheduled operation',
  tags: ['synthetic schedule'],
  tagIds: [id(6)],
  participantId: null,
};
const paymentCommand: TransactionCommand = {
  ...metadata,
  direction: 'expense',
  accountId: id(2),
  categoryId: id(3),
  amount: { assetId: id(4), quantity: '9007199254740993.12' },
};
const transferCommand: TransferCommand = {
  ...metadata,
  sourceAccountId: id(2),
  destinationAccountId: id(5),
  sourceAmount: { assetId: id(4), quantity: '9007199254740993.12' },
  destinationAmount: { assetId: id(7), quantity: '12345678901234567890.12345678' },
  fee: {
    asset_id: id(4),
    quantity: '0.12',
    category_id: id(3),
    included_in_source: true,
  },
};
const wireMetadata = {
  effective_date: metadata.effectiveDate,
  comment: metadata.comment,
  tags: metadata.tags,
  tag_ids: metadata.tagIds,
  participant_id: null,
};
const wirePayment = {
  ...wireMetadata,
  direction: 'expense',
  account_id: id(2),
  category_id: id(3),
  amount: { asset_id: id(4), quantity: '9007199254740993.12' },
};
const wireTransfer = {
  ...wireMetadata,
  source_account_id: id(2),
  destination_account_id: id(5),
  source_amount: { asset_id: id(4), quantity: '9007199254740993.12' },
  destination_amount: { asset_id: id(7), quantity: '12345678901234567890.12345678' },
  fee: {
    asset_id: id(4),
    quantity: '0.12',
    category_id: id(3),
    included_in_source: true,
  },
};
type Schedule = Awaited<ReturnType<typeof listSchedules>>['schedules'][number];
const common = {
  version: 1,
  mode: 'confirmation' as const,
  frequency: 'monthly' as const,
  archived: false,
  end_date: null,
  next_date: '2026-10-01',
  category_name: 'Synthetic category',
  account_name: 'Synthetic source account',
  asset_code: 'EUR',
  decimal_places: 2,
  occurrences: [
    { effective_date: '2026-10-01', status: 'planned' as const, journal_entry_id: null },
    { effective_date: '2026-10-02', status: 'posted' as const, journal_entry_id: id(8) },
  ],
};
const payment: Schedule = { ...common, id: id(21), transaction: paymentCommand };
const transfer: Schedule = {
  ...common,
  id: id(22),
  transaction: transferCommand,
  destination_account_name: 'Synthetic destination account',
  destination_asset_code: 'USD',
  destination_decimal_places: 8,
};

function fixture() {
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false } } });
  apps.push(app);
  for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
  const trx = {} as Transaction<DatabaseSchema>;
  const runner: ReturnType<typeof createConfigurationRunner> = async (
    _request,
    _reply,
    _space,
    _scopes,
    action,
  ) => action(trx, id(9), { mechanism: 'owner_session' });
  const run = vi.fn(runner);
  vi.mocked(createConfigurationRunner).mockReturnValue(
    run as ReturnType<typeof createConfigurationRunner>,
  );
  calendarRoutes(app, {} as Parameters<typeof calendarRoutes>[1]);
  return { app, trx, run };
}

it('serializes mixed schedule pages into compatible payment and transfer arrays without losing exact commands', async () => {
  const { app, trx, run } = fixture();
  vi.mocked(listSchedules).mockResolvedValue({
    schedules: [payment, transfer],
    next_cursor: nextCursor,
  });
  const response = await app.inject({
    url: `/spaces/${space}/plugins/calendar?month=2026-10&cursor=${cursor}&active_only=true`,
  });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({
    next_cursor: nextCursor,
    schedules: [{ ...payment, transaction: wirePayment }],
    transfer_schedules: [{ ...transfer, transaction: wireTransfer }],
  });
  expect(listSchedules).toHaveBeenCalledExactlyOnceWith(
    trx,
    space,
    '2026-10',
    cursor,
    true,
    undefined,
  );
  expect(run.mock.calls[0]?.slice(2, 4)).toEqual([space, ['transactions:read']]);

  vi.mocked(listSchedules).mockResolvedValue({ schedules: [transfer], next_cursor: null });
  const transferPage = await app.inject({
    url: `/spaces/${space}/plugins/calendar?month=2026-10`,
  });
  expect(transferPage.statusCode).toBe(200);
  expect(transferPage.json()).toEqual({
    next_cursor: null,
    schedules: [],
    transfer_schedules: [{ ...transfer, transaction: wireTransfer }],
  });
});

it('rejects a transfer serialized in the legacy schedules field', async () => {
  const { app, run } = fixture();
  run.mockResolvedValueOnce({
    next_cursor: null,
    schedules: [{ ...transfer, transaction: wireTransfer }],
    transfer_schedules: [],
  });
  const response = await app.inject({ url: `/spaces/${space}/plugins/calendar?month=2026-10` });
  expect(response.statusCode).toBe(500);
  expect(listSchedules).not.toHaveBeenCalled();
});

it('passes paired replacement identity and source version to the same atomic configuration command', async () => {
  const { setSchedule } = await import('./service.js');
  const { app, trx } = fixture();
  vi.mocked(setSchedule).mockResolvedValue({ resource_id: id(50) });
  const response = await app.inject({
    method: 'POST',
    url: `/spaces/${space}/plugins/calendar/${id(50)}`,
    headers: { 'idempotency-key': 'synthetic-replacement' },
    payload: {
      expected_version: 0,
      archived: false,
      mode: 'confirmation',
      frequency: 'monthly',
      transaction: wirePayment,
      replaces_schedule_id: payment.id,
      expected_replaced_version: 1,
    },
  });
  expect(response.statusCode).toBe(200);
  expect(setSchedule).toHaveBeenCalledWith(
    trx,
    expect.anything(),
    expect.objectContaining({
      id: id(50),
      replacesScheduleId: payment.id,
      expectedReplacedVersion: 1,
      expectedVersion: 0,
    }),
    { mechanism: 'owner_session' },
  );
});
