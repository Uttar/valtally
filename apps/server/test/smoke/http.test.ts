import {
  activateOperationQuota,
  addTrialMonths,
  configureSpacePlanPolicy,
  complimentaryActive,
  effectiveSpacePlan,
} from '../../src/access/space-plan.js';
import { createSpaceBillingService } from '../../src/access/space-billing.js';
import { beginOperationQuota, OperationLimitReached } from '../../src/ledger/operation-quota.js';
import { withTenantContext } from '../../src/tenancy.js';
import { registerInvitationRoutes } from '../../src/http/invitations.js';
import { optionalPlugin } from '../fixtures/optional-plugin.js';
import { createMcpApiTools } from '../../src/mcp/api-tools.js';
import { MCP_OPERATIONS } from '../../src/mcp/operations.js';
import { AiConnectionFailure } from '../../src/access/ai-connections.js';
import { withDelegation, bindDelegation, delegation } from '../../src/access/delegation.js';
import Fastify, { type FastifyBaseLogger, type FastifyRequest, type FastifyReply } from 'fastify';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SHARED_SCHEMAS } from '../../src/http/schemas.js';
import { buildServer, type ServerOptions } from '../../src/http/server.js';
import type { BankConnectionsService } from '../../src/ingestion/banking/connections.js';
import {
  createEnableBankingProvider,
  trustedAuthorizationUrl,
} from '../../src/ingestion/banking/enable-banking.js';
import { createLogger } from '../../src/logging.js';
import { bankConnectionRoutes } from '../../src/plugins/enable-banking/connections.js';
import { bankHistoryRoutes } from '../../src/plugins/enable-banking/history.js';
import { readOperatorUsage } from '../../src/access/operator-usage.js';
import { createOperatorMonitoring } from '../../src/access/operator-monitoring.js';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadShell } from '../../src/http/shell.js';
import { resolveCapitalSeries } from '../../src/reporting/capital-history.js';
import type { DatedQuotes } from '../../src/reporting/dated-valuation.js';
import { historicalRateRoutes } from '../../src/http/historical-rates.js';
import { name } from '@gdp-ts/core';
import { UserId, SpaceId } from '../../src/lib/ids.js';
import { userIsSpaceMember } from '../../src/access/proofs/user-is-space-member.js';
import { createAccountWithMembership } from '../../src/ledger/account-creation.js';
import { createAccountsService, type CreateAccountCommand } from '../../src/ledger/accounts.js';
import { createAssetsService } from '../../src/assets/service.js';
import { createMutationResults, IdempotencyLockTimeout } from '../../src/commands/results.js';
import { createAuditWriter } from '../../src/audit/service.js';
import { createOutboxWriter } from '../../src/events/outbox.js';

it('checks account membership before creation and every replay in the same transaction', async () => {
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  const queries: import('kysely').CompiledQuery[] = [];
  connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
    queries.push(query);
    if (query.sql.includes('AS empty') && query.sql.includes('format_version'))
      return Promise.resolve({
        rows: [
          {
            baseline: '0',
            format_version: null,
            financial_version: null,
            operation_count: null,
            empty: true,
            no_totals: true,
          },
        ] as R[],
      });
    return Promise.resolve({ rows: [] });
  };
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (d) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  let member = false;
  const isMember = vi.fn(() => Promise.resolve(member));
  const find = vi.fn<ReturnType<typeof createMutationResults>['find']>(() =>
    Promise.resolve({ kind: 'absent' }),
  );
  const acquireLock = vi.fn(() => Promise.resolve());
  const reserve = vi.fn(() => Promise.resolve({ correlationId: 'synthetic-correlation' }));
  const readAsset = vi.fn<ReturnType<typeof createAssetsService>['readAsset']>(() =>
    Promise.resolve({
      id: 'synthetic-asset',
      code: 'EUR',
      kind: 'fiat',
      decimalPlaces: 2,
      displayPrecision: 2,
      network: null,
      contractAddress: null,
    }),
  );
  const audit = vi.fn(() => Promise.resolve());
  const outbox = vi.fn(() => Promise.resolve());
  const accounts = createAccountsService({
    db,
    spaces: { isMember },
    assets: { ...createAssetsService(), readAsset },
    mutations: { find, acquireLock, reserve },
    audit: { ...createAuditWriter(), append: audit },
    outbox: { ...createOutboxWriter(), append: outbox },
  });
  const command: CreateAccountCommand = {
    actorId: '10000000-0000-4000-8000-000000000001',
    financialSpaceId: '20000000-0000-4000-8000-000000000001',
    idempotencyKey: 'synthetic-key',
    name: 'Synthetic account',
    accountType: 'bank',
    accountingRole: 'asset',
    assetPolicy: { kind: 'single_asset', asset: { id: 'synthetic-asset' } },
  };
  const authentication = { mechanism: 'owner_session' } as const;
  try {
    await db.transaction().execute(async (trx) => {
      expect(await accounts.createInContext(trx, command, authentication)).toEqual({
        ok: false,
        failure: { kind: 'not_found' },
      });
      expect(find).not.toHaveBeenCalled();
      expect(queries).toHaveLength(0);
      member = true;
      const result = await accounts.createInContext(trx, command, authentication);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Expected synthetic account creation');
      expect(isMember).toHaveBeenLastCalledWith(trx, command.actorId, command.financialSpaceId);
      expect(find).toHaveBeenCalledTimes(2);
      expect(acquireLock).toHaveBeenCalledWith(
        trx,
        expect.objectContaining({
          actorId: command.actorId,
          financialSpaceId: command.financialSpaceId,
        }),
      );
      expect(readAsset).toHaveBeenCalledWith(trx, {
        financialSpaceId: command.financialSpaceId,
        id: 'synthetic-asset',
      });
      expect(reserve).toHaveBeenCalledWith(trx, expect.any(Object), result.result.accountId);
      const insert = queries.find((query) => query.sql.startsWith('insert into "accounts"'));
      expect(insert?.parameters).toContain(command.financialSpaceId);
      expect(insert?.parameters).toContain(result.result.accountId);
      expect(audit).toHaveBeenCalledWith(
        trx,
        expect.objectContaining({
          actorId: command.actorId,
          financialSpaceId: command.financialSpaceId,
          targetId: result.result.accountId,
          correlationId: 'synthetic-correlation',
          authentication,
        }),
      );
      expect(outbox).toHaveBeenCalledWith(
        trx,
        expect.objectContaining({
          actorId: command.actorId,
          financialSpaceId: command.financialSpaceId,
          resourceId: result.result.accountId,
          correlationId: 'synthetic-correlation',
        }),
      );
      find.mockResolvedValue({
        kind: 'replay',
        resourceId: result.result.accountId,
        correlationId: 'synthetic-correlation',
      });
      const queryCount = queries.length;
      expect(await accounts.createInContext(trx, command, authentication)).toEqual(result);
      expect(find).toHaveBeenCalledTimes(3);
      member = false;
      expect(await accounts.createInContext(trx, command, authentication)).toEqual({
        ok: false,
        failure: { kind: 'not_found' },
      });
      expect(find).toHaveBeenCalledTimes(3);
      expect(queries).toHaveLength(queryCount);
      expect(reserve).toHaveBeenCalledTimes(1);
      expect(audit).toHaveBeenCalledTimes(1);
      expect(outbox).toHaveBeenCalledTimes(1);
      expect(isMember).toHaveBeenCalledTimes(4);
      member = true;
      find.mockResolvedValue({ kind: 'absent' });
      acquireLock.mockRejectedValueOnce(new IdempotencyLockTimeout());
      expect(await accounts.createInContext(trx, command, authentication)).toEqual({
        ok: false,
        failure: { kind: 'idempotency_in_progress' },
      });
      expect(reserve).toHaveBeenCalledTimes(1);
      await name(
        UserId(command.actorId),
        SpaceId(command.financialSpaceId),
        trx,
        async (actor, space, transaction) => {
          const proof = await userIsSpaceMember({ isMember }, actor, space, transaction);
          expect(proof?.kind).toBe('UserIsSpaceMember');
          expect(Object.isFrozen(proof)).toBe(true);
          if (!proof) throw new Error('Expected synthetic membership');
          const owners = {
            assets: { ...createAssetsService(), readAsset },
            mutations: { find, acquireLock, reserve },
            audit: { ...createAuditWriter(), append: audit },
            outbox: { ...createOutboxWriter(), append: outbox },
          };
          const findCount = find.mock.calls.length;
          const invalidProof = /requires membership for the checked named subjects/;
          // GDP's structural phantom name survives spread; runtime binding must reject it.
          await expect(
            createAccountWithMembership(
              owners,
              { ...actor, value: UserId('10000000-0000-4000-8000-000000000002') },
              space,
              transaction,
              command,
              authentication,
              proof,
            ),
          ).rejects.toThrow(invalidProof);
          await expect(
            createAccountWithMembership(
              owners,
              actor,
              { ...space, value: SpaceId('20000000-0000-4000-8000-000000000002') },
              transaction,
              command,
              authentication,
              proof,
            ),
          ).rejects.toThrow(invalidProof);
          await expect(
            createAccountWithMembership(
              owners,
              actor,
              space,
              { ...transaction, value: trx },
              command,
              authentication,
              proof,
            ),
          ).rejects.toThrow(invalidProof);
          await expect(
            createAccountWithMembership(
              owners,
              actor,
              space,
              transaction,
              command,
              authentication,
              { ...proof },
            ),
          ).rejects.toThrow(invalidProof);
          const mutableActor = { ...actor };
          const mutableProof = await userIsSpaceMember(
            { isMember },
            mutableActor,
            space,
            transaction,
          );
          if (!mutableProof) throw new Error('Expected synthetic membership');
          mutableActor.value = UserId('10000000-0000-4000-8000-000000000003');
          await expect(
            createAccountWithMembership(
              owners,
              mutableActor,
              space,
              transaction,
              command,
              authentication,
              mutableProof,
            ),
          ).rejects.toThrow(invalidProof);
          expect(find).toHaveBeenCalledTimes(findCount);
          expect(queries).toHaveLength(queryCount);
          expect(reserve).toHaveBeenCalledTimes(1);
          expect(audit).toHaveBeenCalledTimes(1);
          expect(outbox).toHaveBeenCalledTimes(1);
          member = false;
          expect(await userIsSpaceMember({ isMember }, actor, space, transaction)).toBeNull();
        },
      );
    });
  } finally {
    await db.destroy();
  }
});

it('hydrates a complete asset page with one space-bound read and a stable continuation', async () => {
  const { listAssets } = await import('../../src/assets/presentation.js');
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  const queries: import('kysely').CompiledQuery[] = [];
  const rows = ['a', 'b', 'c'].map((id) => ({
    id,
    code: 'EUR',
    kind: 'fiat',
    decimal_places: 2,
    display_precision: 2,
    display_name: `Synthetic ${id}`,
    short_designation: '€',
    presentation_version: 3,
    network: null,
    contract_address: null,
  }));
  connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
    queries.push(query);
    return Promise.resolve({ rows: (query.sql.startsWith('select') ? rows : []) as R[] });
  };
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (d) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  try {
    const page = await db
      .transaction()
      .execute((trx) => listAssets(trx, 'synthetic-space', { limit: 2, cursor: 'before' }));
    const reads = queries.filter((query) => query.sql.startsWith('select'));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.parameters).toEqual(['synthetic-space', 'before', 3]);
    expect(page.next_cursor).toBe('b');
    expect(page.assets.map((asset) => asset?.id)).toEqual(['a', 'b']);
    expect(page.assets[0]).toMatchObject({
      displayName: 'Synthetic a',
      shortDesignation: '€',
      presentationVersion: 3,
      decimalPlaces: 2,
      displayPrecision: 2,
      contractAddress: null,
    });
  } finally {
    await db.destroy();
  }
});

it('hydrates a calendar month in one space-bound statement and preserves historical and planned entries', async () => {
  const { listSchedules } = await import('../../src/plugins/calendar/service.js');
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  const queries: import('kysely').CompiledQuery[] = [];
  const rows = Array.from({ length: 101 }, (_, i) => ({
    id: `schedule-${String(i).padStart(2, '0')}`,
    financial_space_id: 'synthetic-space',
    start_date: '2024-01-31',
    end_date: null,
    frequency: 'monthly',
    archived: i === 0,
    amount_atoms: '900719925474099301',
    decimal_places: 2,
    asset_id: 'eur',
    template: { direction: 'expense', accountId: 'account', categoryId: 'category' },
    account_name: 'Wallet',
    asset_code: 'EUR',
    category_name: 'Synthetic',
    next_date: '2024-02-29',
    resolved:
      i < 2
        ? [
            {
              effective_date: '2024-02-29',
              status: i === 0 ? 'posted' : 'skipped',
              journal_entry_id: i === 0 ? 'paid' : null,
            },
          ]
        : [],
  }));
  connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
    queries.push(query);
    return Promise.resolve({
      rows: (query.sql.startsWith('select') ? rows : []) as R[],
    });
  };
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (d) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  try {
    const page = await db
      .transaction()
      .execute((trx) => listSchedules(trx, 'synthetic-space', '2024-02', 'before', false, 'month'));
    const reads = queries.filter((query) => query.sql.startsWith('select'));
    expect(reads).toHaveLength(1);
    expect(reads.every((query) => query.parameters.includes('synthetic-space'))).toBe(true);
    expect(reads[0]?.parameters).toContain('before');
    expect(reads[0]?.parameters).toContain('2024-02-29');
    expect(reads[0]?.sql).toContain('exists');
    expect(reads[0]?.sql).toContain('payment_occurrences');
    expect(page.schedules).toHaveLength(100);
    expect(page.next_cursor).toBe('schedule-99');
    expect(page.schedules[0]).toMatchObject({
      transaction: { amount: { quantity: '9007199254740993.01' } },
      occurrences: [{ status: 'posted', journal_entry_id: 'paid' }],
    });
    expect(page.schedules[1]?.occurrences[0]?.status).toBe('skipped');
    expect(page.schedules[2]?.occurrences[0]?.status).toBe('planned');
  } finally {
    await db.destroy();
  }
});

it('reads one budget schedule page and its occurrences in two space-bound statements', async () => {
  const { listBudgetSchedules } = await import('../../src/plugins/calendar/service.js');
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  const queries: import('kysely').CompiledQuery[] = [];
  const rows = Array.from({ length: 26 }, (_, i) => ({
    id: `schedule-${String(i).padStart(2, '0')}`,
    financial_space_id: 'synthetic-space',
    start_date: '2024-01-31',
    end_date: null,
    frequency: 'monthly',
    archived: i === 0,
    amount_atoms: '900719925474099301',
    decimal_places: 2,
    asset_id: 'eur',
    template: { direction: 'expense', accountId: 'account', categoryId: 'category' },
  }));
  connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
    queries.push(query);
    return Promise.resolve({
      rows: (query.sql.includes('from "payment_schedules"')
        ? rows
        : query.sql.includes('from "payment_occurrences"')
          ? [
              {
                schedule_id: 'schedule-00',
                effective_date: '2024-02-29',
                status: 'posted',
                journal_entry_id: 'paid',
              },
              {
                schedule_id: 'schedule-01',
                effective_date: '2024-02-29',
                status: 'skipped',
                journal_entry_id: null,
              },
            ]
          : []) as R[],
    });
  };
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (d) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  try {
    const page = await db
      .transaction()
      .execute((trx) =>
        listBudgetSchedules(trx, 'synthetic-space', '2024-02', 'before', ['category']),
      );
    const reads = queries.filter((query) => query.sql.startsWith('select'));
    expect(reads).toHaveLength(2);
    expect(reads.every((query) => query.parameters.includes('synthetic-space'))).toBe(true);
    expect(reads[0]?.parameters).toContain('before');
    expect(reads[0]?.parameters).toContain('2024-02-29');
    expect(reads[1]?.parameters).not.toContain('schedule-25');
    expect(page.schedules).toHaveLength(25);
    expect(page.next_cursor).toBe('schedule-24');
    expect(page.schedules[0]).toMatchObject({
      transaction: { amount: { quantity: '9007199254740993.01' } },
      occurrences: [{ status: 'posted', journal_entry_id: 'paid' }],
    });
    expect(page.schedules[1]?.occurrences[0]?.status).toBe('skipped');
    expect(page.schedules[2]?.occurrences[0]?.status).toBe('planned');
  } finally {
    await db.destroy();
  }
});

it('accepts bounded existing tag IDs only for newly imported bank entries', async () => {
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false } } });
  for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
  const historyId = randomUUID();
  const run = vi.fn<Parameters<typeof bankHistoryRoutes>[1]>((_request, reply) =>
    Promise.resolve(reply.send({ id: historyId })),
  );
  bankHistoryRoutes(app, run);
  const rowId = randomUUID(),
    categoryId = randomUUID(),
    tagId = randomUUID();
  const send = (decision: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: `/spaces/${randomUUID()}/bank-history/${historyId}/apply`,
      headers: { 'idempotency-key': randomUUID() },
      payload: {
        account_id: randomUUID(),
        ledger_version: '0',
        reviewed: true,
        opening: 'unchanged',
        decisions: [decision],
      },
    });
  try {
    for (const kind of ['expense', 'income']) {
      expect(
        (await send({ row_id: rowId, kind, category_id: categoryId, tag_ids: [tagId] })).statusCode,
      ).toBe(200);
    }
    expect(
      (
        await send({
          row_id: rowId,
          kind: 'transfer',
          destination_id: randomUUID(),
          destination_quantity: '9007199254740993.12',
          tag_ids: [tagId],
        })
      ).statusCode,
    ).toBe(200);
    for (const tag_ids of [
      [tagId, tagId],
      ['invalid'],
      Array.from({ length: 17 }, () => randomUUID()),
    ]) {
      expect(
        (await send({ row_id: rowId, kind: 'expense', category_id: categoryId, tag_ids }))
          .statusCode,
      ).toBe(400);
    }
    expect((await send({ row_id: rowId, kind: 'skip', tag_ids: [tagId] })).statusCode).toBe(400);
    expect(
      (
        await send({
          row_id: rowId,
          kind: 'link',
          journal_entry_id: randomUUID(),
          revision_id: randomUUID(),
          tag_ids: [tagId],
        })
      ).statusCode,
    ).toBe(400);
    expect(run).toHaveBeenCalledTimes(3);
  } finally {
    await app.close();
  }
});

it('accepts bounded historical-price URL limits without global query coercion', async () => {
  const app = Fastify({ ajv: { customOptions: { coerceTypes: false } } });
  for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
  const run = vi.fn((_request: FastifyRequest, reply: FastifyReply) =>
    Promise.resolve(reply.send({ observations: [], next_cursor: null })),
  );
  historicalRateRoutes(
    app,
    {} as ServerOptions['spaces'],
    run as Parameters<typeof historicalRateRoutes>[2],
  );
  const pair = `base_asset_id=${randomUUID()}&quote_asset_id=${randomUUID()}`;
  const path = `/spaces/${randomUUID()}/price-observations?${pair}`;
  try {
    for (const limit of ['1', '20', '100']) {
      const response = await app.inject(`${path}&limit=${limit}`);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ observations: [], next_cursor: null });
      expect((run.mock.calls.at(-1)?.[0].query as { limit: number }).limit).toBe(Number(limit));
    }
    expect((await app.inject(path)).statusCode).toBe(200);
    for (const limit of ['0', '101', '1.5', '01', '-1', '1e1', '20&limit=30'])
      expect((await app.inject(`${path}&limit=${limit}`)).statusCode).toBe(400);
    expect(run).toHaveBeenCalledTimes(4);
  } finally {
    await app.close();
  }
});

it.each([
  { historical: false, available: true },
  { historical: true, available: true },
  { historical: false, available: false },
])(
  'values capital history with historical priority and current fallback: %j',
  async ({ historical, available }) => {
    const asset = {
      id: 'eur',
      code: 'EUR',
      kind: 'fiat' as const,
      decimalPlaces: 2,
      displayPrecision: 2,
      network: null,
      contractAddress: null,
    };
    const assets = ['RUB', 'USD', 'KZT', 'BTC'].map((code) => ({
      ...asset,
      id: code,
      code,
      kind: code === 'BTC' ? ('crypto' as const) : ('fiat' as const),
    }));
    const date = '2026-10-04';
    const previous = '2026-04-04';
    const quotes: DatedQuotes = new Map([
      [
        previous,
        new Map(
          assets.map((item) => [
            item.id,
            {
              quote:
                historical && item.code === 'USD'
                  ? { rate: '0.25', date: previous, source: 'Saved', inverse: false }
                  : null,
              cutoff: previous,
              maxAgeSeconds: 86400,
            },
          ]),
        ),
      ],
    ]);
    const current = {
      capital: '5',
      valuation_complete: available,
      rates: assets.map((item, index) => ({
        asset: item,
        quote: available
          ? {
              rate: ['100', '0.5', '0.002', '2'][index]!,
              date,
              source: 'Current',
              inverse: index === 0,
            }
          : null,
      })),
    };
    const result = await resolveCapitalSeries(
      {
        assets: [asset, ...assets],
        target: asset,
        marketRates: [],
        configurations: new Map(),
        date,
        now: new Date(date),
      },
      {
        quotes,
        history: {
          from: previous,
          to: date,
          points: [
            {
              date: previous,
              positions: assets.map((item, index) => ({
                asset_id: item.id,
                atoms: [10000n, 200n, 50000n, 100n][index]!,
              })),
            },
            { date, positions: [] },
          ],
        },
      },
      current,
    );
    expect(result.points[0]).toMatchObject({
      value: available ? (historical ? '4.5' : '5') : null,
      missing_assets: available ? [] : ['RUB', 'USD', 'KZT', 'BTC'],
    });
    if (available)
      expect(result.points[0]!.rates).toContainEqual({
        asset_id: 'USD',
        source: historical ? 'Saved' : 'Current',
        date: historical ? previous : date,
      });
    expect(result.points[1]!.value).toBe(available ? current.capital : null);
  },
);

it('serves PDF worker ES modules as JavaScript while retaining nosniff', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'valtally-shell-'));
  let app: ReturnType<typeof buildServer> | undefined;
  try {
    await mkdir(join(directory, 'assets'));
    await writeFile(join(directory, 'index.html'), '<html></html>');
    await writeFile(join(directory, 'assets/pdf.worker.mjs'), 'export const worker = true;');
    app = buildServer({ ...baseOptions, shell: await loadShell(directory) });
    const response = await app.inject('/assets/pdf.worker.mjs');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    const refreshed = await app.inject('/assets/pdf.worker.mjs?module=1');
    expect(refreshed.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(refreshed.headers['x-content-type-options']).toBe('nosniff');
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  { category_id: 'category', include_subcategories: true },
  { category_id: 'category', include_subcategories: true, account_id: 'account' },
  { exclude_category_ids: 'category', uncategorized: false },
  { uncategorized: true },
])('resolves journal category branches once before reading postings: %j', async (filters) => {
  const { readJournal } = await import('../../src/ledger/workspace.js');
  const spaceId = randomUUID();
  const categoryId = randomUUID();
  const candidateId = randomUUID();
  const revisionId = randomUUID();
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  const queries: import('kysely').CompiledQuery[] = [];
  connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
    queries.push(query);
    // Exercise the canonical summary for a space without prepared day totals.
    if (query.sql.endsWith(' AS ready'))
      return Promise.resolve({ rows: [{ ready: false }] as R[] });
    return Promise.resolve({
      rows: (query.sql.startsWith('WITH RECURSIVE selected_categories')
        ? [{ id: categoryId }]
        : query.sql.includes('"candidate"."journal_entry_id" as "id"')
          ? [{ id: candidateId, revision_id: revisionId, effective_date: '2026-10-01' }]
          : query.sql.startsWith('select "page_entry"."current_revision_id"')
            ? [{ current_revision_id: revisionId }]
            : query.sql.includes('as "scoped_account"')
              ? [
                  {
                    asset_id: 'eur',
                    opening: '0',
                    change: '0',
                    closing: '0',
                    archived_accounts: '0',
                    matching_change: '0',
                    income: '0',
                    expense: '0',
                  },
                ]
              : query.sql.includes('from "assets"')
                ? [
                    {
                      id: 'eur',
                      code: 'EUR',
                      kind: 'fiat',
                      decimal_places: 2,
                      display_precision: 2,
                      network: null,
                      contract_address: null,
                      presentation_version: 1,
                      display_name: null,
                      short_designation: null,
                    },
                  ]
                : []) as R[],
    });
  };
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (d) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  try {
    await db
      .transaction()
      .execute((trx) => readJournal(trx, spaceId, { ...filters, limit: 1 }, createAssetsService()));
    expect(queries.filter((query) => query.sql.endsWith(' AS ready'))).toHaveLength(1);
    const identities = queries.filter((query) => query.sql.includes('from "assets"'));
    expect(identities).toHaveLength(1);
    expect(identities[0]!.parameters).toEqual([spaceId, 'eur']);
    const branches = queries.filter((query) => query.sql.includes('WITH RECURSIVE'));
    expect(branches).toHaveLength(
      'uncategorized' in filters && filters.uncategorized === true ? 0 : 1,
    );
    if (branches.length) {
      expect(branches[0]!.parameters.filter((value) => value === spaceId)).toHaveLength(2);
      expect(branches[0]!.sql).toContain('s.depth < 4');
    }
    const page = queries.find((query) => query.sql.startsWith('select "r"."journal_entry_id"'));
    expect(page).toBeDefined();
    if (!page) throw new Error('journal page query was not executed');
    expect(page.sql).not.toContain('WITH RECURSIVE');
    if (branches.length) expect(page.parameters).toContain(categoryId);
    expect(page.parameters).toContain(spaceId);
    // This checks emitted-query wiring only. Real PostgreSQL plan work is guarded
    // by integration/read-cost.test.ts; SQL text alone cannot establish its cost.
    const summary = queries.find((query) => query.sql.includes('as "scoped_account"'))!;
    expect(summary.sql).toContain('"matching_revisions" as materialized');
    expect(summary.sql).toContain('select "r"."id"');
    expect(summary.sql).toContain('"current_entry"."current_revision_id"');
    expect(summary.sql).toContain('IS TRUE');
    expect(summary.sql).toContain('"current_postings" as materialized');
    expect(summary.parameters).toContain(spaceId);
  } finally {
    await db.destroy();
  }
});

// Exercise real route/schema registration and request handling without a database.
// Any unexpected domain access fails; this fixture cannot pretend to persist money.
function unavailable<T extends object>(): T {
  return new Proxy({} as T, {
    get() {
      throw new Error('Smoke must not access database-backed services');
    },
  });
}
const html = '<!doctype html><html><body><div id="root"></div></body></html>';
const pluginActors: string[] = [];
const emptyPluginAccess = (
  pro = false,
): import('../../src/access/plugin-access.js').AccountPluginAccess => ({
  pro,
  paid_pro: pro,
  pro_grant: { enabled: false, version: 0 },
  policies: new Map(),
  grants: new Map(),
});
const baseOptions = {
  pluginAccess: {
    read: () => Promise.resolve(emptyPluginAccess()),
    readInContext: () => Promise.resolve(emptyPluginAccess()),
  },
  pluginPreferences: {
    read: async (actor) => {
      pluginActors.push(actor);
      return Promise.resolve(new Map());
    },
    write: async () => Promise.resolve(undefined),
  },
  bankCredentials: {
    list: async (owner: { actorId: string }) => {
      pluginActors.push(owner.actorId);
      return Promise.resolve({ items: [], next_cursor: null });
    },
  } as unknown as ServerOptions['bankCredentials'],
  db: unavailable<ServerOptions['db']>(),
  imports: unavailable<ServerOptions['imports']>(),
  access: unavailable<ServerOptions['access']>(),
  personalAccessTokens: unavailable<ServerOptions['personalAccessTokens']>(),
  spaces: unavailable<ServerOptions['spaces']>(),
  accounts: unavailable<ServerOptions['accounts']>(),
  categories: unavailable<ServerOptions['categories']>(),
  openings: unavailable<ServerOptions['openings']>(),
  transactions: unavailable<ServerOptions['transactions']>(),
  transfers: unavailable<ServerOptions['transfers']>(),
  overview: unavailable<ServerOptions['overview']>(),
  preferences: unavailable<ServerOptions['preferences']>(),
  knownMigrations: [],
  logger: createLogger('fatal', { write() {} }),
  trustedProxies: [],
  shell: {
    index: { body: Buffer.from(html), contentType: 'text/html', cacheControl: 'no-store' },
    asset: () => undefined,
  },
} satisfies ServerOptions;
const server = buildServer(baseOptions);

it('requires a browser session for server integration settings', async () => {
  const response = await server.inject('/api/v1/server-integrations');
  expect(response.statusCode).toBe(401);
  expect(response.json<{ code: string }>().code).toBe('authentication_required');
  const bearer = await server.inject({
    url: '/api/v1/server-integrations',
    headers: { authorization: 'Bearer synthetic' },
  });
  expect(bearer.statusCode).toBe(401);
});

it.each([
  { historical: false, current: true },
  { historical: true, current: true },
  { historical: false, current: false },
])(
  'uses historical-first/current fallback throughout budget overview: %j',
  async ({ historical, current }) => {
    const { resolveBudgetOverview } = await import('../../src/plugins/budgets/overview.js');
    const now = new Date('2026-04-16T00:00:00Z');
    const assets = ['EUR', 'RUB'].map((code) => ({
      id: code,
      code,
      kind: 'fiat' as const,
      decimalPlaces: 2,
      displayPrecision: 2,
      network: null,
      contractAddress: null,
    }));
    const date = historical ? '2026-04-01' : null;
    const result = await resolveBudgetOverview({
      input: {
        assets,
        target: assets[0]!,
        date: '2026-04-16',
        now,
        marketRates: [],
        configurations: new Map(
          assets.map((asset) => [
            asset.id,
            {
              id: asset.id,
              rate_source: 'manual' as const,
              rate_version: 1,
              manual_quote_asset_id: 'EUR',
              manual_rate_atoms: current ? '1' : null,
              manual_rate_scale: 2,
              manual_rate_at: now,
            },
          ]),
        ),
      },
      timezone: 'UTC',
      ledger_version: '1',
      calendarAvailable: true,
      allocations: [
        {
          id: 'target',
          direction: 'income',
          month: '2026-04',
          start_date: '2026-04-01',
          end_date: '2026-05-01',
          financial_space_id: 'space',
          category_id: 'pay',
          name: 'Pay',
          timezone: 'UTC',
          limit_atoms: '5000',
          asset_id: 'EUR',
          archived: false,
          version: 1,
          valuation_date: date,
          members: [{ id: 'pay', name: 'Pay' }],
        },
        {
          id: 'plan',
          direction: 'expense',
          month: '2026-04',
          start_date: '2026-04-01',
          end_date: '2026-05-01',
          financial_space_id: 'space',
          category_id: 'food',
          name: 'Food',
          timezone: 'UTC',
          limit_atoms: '100000',
          asset_id: 'RUB',
          archived: false,
          version: 1,
          valuation_date: date,
          members: [{ id: 'food', name: 'Food' }],
        },
      ],
      flows: [
        {
          entry_id: 'receipt',
          date: '2026-04-10',
          category_id: 'pay',
          asset_id: 'EUR',
          atoms: '5501',
        },
        {
          entry_id: 'expense',
          date: '2026-04-10',
          category_id: 'food',
          asset_id: 'RUB',
          atoms: '20000',
        },
      ],
      scheduled: [
        {
          id: 'payment',
          date: '2026-04-20',
          category_id: 'food',
          asset_id: 'RUB',
          quantity: '300',
          valuation_date: date,
        },
      ],
      months: ['2026-04'],
      mode: 'month',
      quotes: new Map(
        historical
          ? ['2026-04-01', '2026-04-10'].map((day) => [
              day,
              new Map([
                [
                  'RUB',
                  {
                    quote: { rate: '0.02', inverse: false, source: 'Saved', date: day },
                    cutoff: day,
                    maxAgeSeconds: 86400,
                  },
                ],
              ]),
            ])
          : [],
      ),
    });
    expect(result.income).toMatchObject({
      complete: true,
      missing_assets: [],
      months: [{ plan: '50', actual: '55.01', budget_count: 1, payments: [] }],
      groups: [{ id: 'pay' }],
    });
    expect(result.complete).toBe(historical || current);
    expect(result.allocations[0]!.complete).toBe(historical || current);
    if (historical || current) {
      expect(result.months[0]).toMatchObject({
        plan: historical ? '20' : '10',
        actual: historical ? '4' : '2',
        payments: [{ amount: historical ? '6' : '3' }],
      });
      expect(result.allocations[0]!.valuation_date).toBe(date);
      expect(result.rates[0]).toMatchObject({
        source: historical ? 'Saved' : 'Manual',
        date: historical ? '2026-04-10' : '2026-04-16',
      });
    } else expect(result.missing_assets).toEqual(['RUB']);
  },
);

it.each([
  { historical: false, current: 'automatic' },
  { historical: true, current: 'automatic' },
  { historical: false, current: 'manual' },
  { historical: false, current: 'missing' },
])(
  'serves income and expense budgets with historical=$historical and current=$current',
  async ({ historical, current }) => {
    const actor = randomUUID();
    const spaceId = randomUUID();
    const categoryId = randomUUID();
    const incomeCategoryId = randomUUID();
    const expenseId = randomUUID();
    const incomeId = randomUUID();
    const eurId = randomUUID();
    const usdId = randomUUID();
    const assets = [eurId, usdId].map((id) => ({
      id,
      code: id === eurId ? 'EUR' : 'USD',
      kind: 'fiat',
      decimal_places: 2,
      display_precision: 2,
      network: null,
      contract_address: null,
      display_name: null,
      short_designation: null,
      presentation_version: 1,
      historical_max_age_seconds: null,
      historical_policy_version: 1,
      rate_source: current === 'automatic' ? 'automatic' : 'manual',
      rate_version: 1,
      manual_quote_asset_id: current === 'manual' ? eurId : null,
      manual_rate_atoms: current === 'manual' ? '5' : null,
      manual_rate_scale: current === 'manual' ? 1 : null,
      manual_rate_at: current === 'manual' ? new Date() : null,
    }));
    const driver = new DummyDriver();
    const connection = await driver.acquireConnection();
    connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
      const sql = query.sql;
      let rows: unknown[] = [];
      if (sql.includes('from "budget_allocations"')) {
        if (query.parameters.includes('2027-01-01')) return Promise.resolve({ rows: [] as R[] });
        const expense = {
          id: expenseId,
          category_id: categoryId,
          asset_id: eurId,
          name: 'Synthetic budget',
          direction: 'expense',
          start_date: '2026-09-01',
          end_date: '2026-10-01',
          timezone: 'UTC',
          version: 1,
          archived: false,
          limit_atoms: '800',
        };
        rows = [expense];
        if (!query.parameters.includes('expense'))
          rows.push({
            ...expense,
            id: incomeId,
            category_id: incomeCategoryId,
            direction: 'income',
          });
      } else if (sql.includes('from "budget_members"'))
        rows = [
          { budget_id: expenseId, id: categoryId, name: 'Synthetic expense' },
          { budget_id: incomeId, id: incomeCategoryId, name: 'Synthetic income' },
        ];
      else if (sql.includes('from "journal_entries"'))
        rows = [
          { asset_id: eurId, atoms: '3055', effective_date: '2026-09-01' },
          { asset_id: usdId, atoms: '1000', effective_date: '2026-09-01' },
          { asset_id: usdId, atoms: '-200', effective_date: '2026-09-02' },
        ];
      else if (sql.includes('from "assets"')) {
        rows =
          sql.includes('"assets"."id" =') || sql.includes('"id" =')
            ? assets.filter((asset) => query.parameters.includes(asset.id))
            : assets;
      } else if (sql.includes('from "price_observations"')) {
        if (
          historical &&
          sql.includes('order by') &&
          query.parameters.some(
            (value) => value instanceof Date && value.toISOString() === '2026-09-02T00:00:00.000Z',
          )
        )
          rows = [
            {
              id: randomUUID(),
              base_asset_id: usdId,
              quote_asset_id: eurId,
              rate_atoms: '25',
              rate_scale: 2,
              observed_at: new Date('2026-09-01T12:00:00Z'),
              source: 'Synthetic',
              priority: 1,
              rate_version: '1',
            },
          ];
      } else if (sql.includes('from "market_observations"')) {
        if (current === 'automatic' && query.parameters.includes('current'))
          rows = [
            {
              instrument_id: 'fiat:EUR',
              series: 'current',
              day: new Date().toISOString().slice(0, 10),
              rate_atoms: '2',
              rate_scale: 0,
              inverse: false,
              observed_at: new Date(new Date().toISOString().slice(0, 10)),
              fetched_at: new Date(),
              source: 'Google Finance',
            },
          ];
      } else if (
        sql.includes('insert into "market_instruments"') ||
        sql.includes('insert into "market_refresh_jobs"')
      ) {
        rows = [];
      } else if (sql.includes(' AS cutoff'))
        rows = [
          {
            cutoff: new Date(`${String(query.parameters[0])}T00:00:00Z`),
          },
        ].map((row) => ({ cutoff: new Date(row.cutoff.getTime() + 86400000) }));
      else if (
        !['begin', 'commit', 'rollback'].includes(sql) &&
        !sql.includes('set_config') &&
        !sql.includes('pg_advisory') &&
        !sql.includes('from "user_plugins"') &&
        !sql.includes('from "ledger_versions"') &&
        !sql.includes('from "rate_versions"')
      ) {
        return Promise.reject(new Error(`Unexpected synthetic budget query: ${sql}`));
      }
      return Promise.resolve({ rows: rows as R[] });
    };
    driver.acquireConnection = () => Promise.resolve(connection);
    const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
      dialect: {
        createDriver: () => driver,
        createAdapter: () => new PostgresAdapter(),
        createIntrospector: (value) => new PostgresIntrospector(value),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    const app = buildServer({
      ...baseOptions,
      db,
      access: {
        authenticate: () =>
          Promise.resolve({
            userId: actor,
            sessionId: actor,
            csrfTokenHash: createHash('sha256').update('synthetic-csrf').digest('hex'),
          }),
      } as unknown as ServerOptions['access'],
      spaces: {
        isMember: () => Promise.resolve(true),
        readInContext: () =>
          Promise.resolve({
            timezone: 'UTC',
            baseAsset: {
              id: eurId,
              code: 'EUR',
              kind: 'fiat',
              decimalPlaces: 2,
              displayPrecision: 2,
              network: null,
              contractAddress: null,
            },
          }),
      } as unknown as ServerOptions['spaces'],
    });
    const fetchRate = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unexpected_provider_call'));
    try {
      const root = `/api/v1/spaces/${spaceId}/plugins/budgets`;
      const cookies = { '__Host-valtally_session': actor };
      const response = await app.inject({ url: `${root}?month=2026-09`, cookies });
      expect(response.statusCode).toBe(200);
      const body = response.json<{ budgets: unknown[]; income_budgets: unknown[] }>();
      expect(body.budgets).toHaveLength(1);
      expect(body.income_budgets).toMatchObject([
        {
          id: incomeId,
          actual: current === 'missing' ? null : historical ? '32.05' : '34.55',
          status: current === 'missing' ? 'incomplete' : 'met',
        },
      ]);
      expect(body.budgets[0]).toMatchObject({
        actual: current === 'missing' ? null : historical ? '32.05' : '34.55',
        known_actual: current === 'missing' ? '30.55' : historical ? '32.05' : '34.55',
        remaining: current === 'missing' ? null : historical ? '-24.05' : '-26.55',
        status: current === 'missing' ? 'incomplete' : 'over',
        unvalued_asset_ids: current === 'missing' ? [usdId] : [],
      });
      for (const mode of ['month', 'year']) {
        const overview = await app.inject({
          url: `${root}/overview?month=2027-12&mode=${mode}`,
          cookies,
        });
        expect(overview.statusCode).toBe(200);
        const data = overview.json<{ months: unknown[]; income: { months: unknown[] } }>();
        expect(data.months).toHaveLength(mode === 'year' ? 12 : 1);
        expect(data.income.months).toEqual(data.months);
        expect(data).toMatchObject({ groups: [], income: { groups: [] } });
      }
      expect(fetchRate).not.toHaveBeenCalled();
    } finally {
      fetchRate.mockRestore();
      await app.close();
      await db.destroy();
    }
  },
);

it('returns sign-in required when the session expires during token management', async () => {
  const actor = randomUUID();
  const csrf = 'synthetic-csrf';
  const app = buildServer({
    ...baseOptions,
    access: {
      authenticate: () =>
        Promise.resolve({
          userId: actor,
          sessionId: actor,
          csrfTokenHash: createHash('sha256').update(csrf).digest('hex'),
        }),
    } as unknown as ServerOptions['access'],
    personalAccessTokens: {
      issue: () => Promise.resolve({ ok: false, failure: { kind: 'authentication_required' } }),
      revoke: () => Promise.resolve({ ok: false, failure: { kind: 'authentication_required' } }),
    } as unknown as ServerOptions['personalAccessTokens'],
  });
  try {
    for (const method of ['POST', 'DELETE'] as const) {
      const response = await app.inject({
        method,
        url: `/api/v1/spaces/${actor}/personal-access-tokens${method === 'DELETE' ? `/${actor}` : ''}`,
        headers: { host: 'localhost', origin: 'http://localhost', 'x-valtally-csrf': csrf },
        cookies: { '__Host-valtally_session': 'synthetic-session', '__Host-valtally_csrf': csrf },
        ...(method === 'POST' ? { payload: {} } : {}),
      });
      expect(response.statusCode).toBe(401);
      expect(response.json<{ code: string }>().code).toBe('authentication_required');
    }
  } finally {
    await app.close();
  }
});

it.each(['expense', 'income'])(
  'accepts category direction %s with search and archive before authentication',
  async (direction) => {
    const response = await server.inject(
      `/api/v1/spaces/10000000-0000-4000-8000-000000000001/categories?direction=${direction}&state=archived&search=Synthetic&limit=1`,
    );
    expect(response.statusCode).toBe(401);
  },
);
it.each(['transfer', 'all', 'income&direction=expense'])(
  'rejects invalid category direction %s',
  async (direction) => {
    const response = await server.inject(
      `/api/v1/spaces/10000000-0000-4000-8000-000000000001/categories?direction=${direction}`,
    );
    expect(response.statusCode).toBe(400);
  },
);

it.each(['expense', 'income'] as const)(
  'applies category direction %s in the bounded tenant query',
  async (direction) => {
    const { createCategoriesService } = await import('../../src/ledger/categories.js');
    const driver = new DummyDriver();
    const connection = await driver.acquireConnection();
    const queries: import('kysely').CompiledQuery[] = [];
    connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
      queries.push(query);
      return Promise.resolve({ rows: [] as R[] });
    };
    driver.acquireConnection = () => Promise.resolve(connection);
    const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
      dialect: {
        createDriver: () => driver,
        createAdapter: () => new PostgresAdapter(),
        createIntrospector: (value) => new PostgresIntrospector(value),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    const service = createCategoriesService({
      db,
      spaces: { isMember: () => Promise.resolve(true) },
      mutations: unavailable(),
      audit: unavailable(),
    });
    const spaceId = randomUUID();
    try {
      for (const state of ['active', 'archived'] as const) {
        const page = { direction, state, search: 'Synthetic', limit: 1, roots_only: true };
        await service.list(randomUUID(), spaceId, page);
        const query = queries.findLast((value) => value.sql.includes('from "categories"'))!;
        expect(query.sql).toMatch(/"direction" = \$\d+/);
        expect(query.parameters).toContain(direction);
        expect(query.parameters).toContain(spaceId);
        expect(query.sql).toContain('"parent_id" is null');
        expect(query.sql).toContain(
          state === 'active' ? '"archived_at" is null' : '"archived_at" is not null',
        );
        expect(query.sql).toContain('limit');
      }
    } finally {
      await db.destroy();
    }
  },
);

it('attributes shared-space financial usage to its owner, preserving member-space API totals', async () => {
  const spaceId = randomUUID();
  for (const role of ['owner', 'editor'] as const) {
    const driver = new DummyDriver();
    const connection = await driver.acquireConnection();
    connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
      const sql = query.sql;
      let rows: unknown[] = [];
      if (sql.includes('from "financial_space_members"')) {
        rows = [{ financial_space_id: spaceId, ...(sql.includes('"role"') ? { role } : {}) }];
      } else if (sql.includes('from "financial_spaces"')) rows = [{ id: spaceId }];
      else if (sql.includes('as "operations"')) {
        rows = [{ operations: '7', accounts: '2', financial_services: '1' }];
      } else if (sql.includes('from "bank_connections"')) rows = [{ count: '1' }];
      else if (!sql.includes('set_config') && !sql.includes('from "user_plugins"')) {
        return Promise.reject(new Error(`Unexpected synthetic usage query: ${sql}`));
      }
      return Promise.resolve({ rows: rows as R[] });
    };
    driver.acquireConnection = () => Promise.resolve(connection);
    const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
      dialect: {
        createDriver: () => driver,
        createAdapter: () => new PostgresAdapter(),
        createIntrospector: (value) => new PostgresIntrospector(value),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    try {
      const result = await db
        .transaction()
        .execute((trx) => readOperatorUsage(trx, randomUUID(), [], baseOptions.pluginAccess));
      expect(result).toMatchObject({
        hasMembership: true,
        usage: {
          active_spaces: 1,
          operations: 7,
          accounts: 2,
          financial_services: 1,
          bank_connections: 1,
          owned_spaces: role === 'owner' ? 1 : 0,
          owned_operations: role === 'owner' ? 7 : 0,
          owned_accounts: role === 'owner' ? 2 : 0,
          owned_financial_services: role === 'owner' ? 1 : 0,
        },
      });
      if (role === 'owner') {
        const seen = new Set<string>();
        const readOnce = () =>
          db
            .transaction()
            .execute((trx) =>
              Reflect.apply(readOperatorUsage, undefined, [
                trx,
                randomUUID(),
                [],
                baseOptions.pluginAccess,
                seen,
              ]),
            );
        expect((await readOnce()).usage.owned_operations).toBe(7);
        expect((await readOnce()).usage.owned_operations).toBe(0);
        expect(seen.has(spaceId)).toBe(true);
      }
    } finally {
      await db.destroy();
    }
  }
});

it('looks up one exact account and never enumerates users for a search or an empty key', async () => {
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  let saved:
    | {
        counts: import('../../src/access/operator-statistics.js').StatisticsCounts;
        started_at: Date;
        observed_at: Date;
      }
    | undefined;
  connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
    if (query.sql.startsWith('insert into "operator_statistics"')) {
      saved = {
        counts: JSON.parse(
          String(query.parameters[1]),
        ) as import('../../src/access/operator-statistics.js').StatisticsCounts,
        started_at: query.parameters[2] as Date,
        observed_at: query.parameters[3] as Date,
      };
      return Promise.resolve({ rows: [{ identity_issuer: 'synthetic' }] as R[] });
    }
    const rows = query.sql.includes('as "access_expires_at"')
      ? [{ access_expires_at: new Date(Date.now() + 60_000) }]
      : query.sql.startsWith('select "identity_subject"')
        ? [{ identity_subject: 'synthetic-operator' }]
        : query.sql.includes('from "operator_statistics"') && saved
          ? [saved]
          : [];
    return Promise.resolve({ rows: rows as R[] });
  };
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (value) => new PostgresIntrospector(value),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const entry = {
    subject: 'synthetic-customer',
    email: 'person@example.invalid',
    name: null,
    registered_at: null,
    email_verified: true,
    enabled: true,
    internal: false,
  };
  const directory = {
    authorize: vi.fn(() => Promise.resolve(true)),
    users: vi.fn(() => Promise.resolve([entry])),
    find: vi.fn(() => Promise.resolve(entry)),
  };
  const issuer = 'https://identity.synthetic.invalid/realms/valtally';
  const monitoring = createOperatorMonitoring(db, {
    apiVersion: 1,
    issuer,
    publicOrigin: 'https://app.synthetic.invalid',
    accountUrl: issuer + '/account',
    logoutUrl: issuer + '/logout',
    begin: vi.fn(),
    complete: vi.fn(),
    verifyLogout: vi.fn(),
    operatorDirectory: directory,
  });
  const session = {
    sessionId: randomUUID(),
    userId: randomUUID(),
    identityIssuer: issuer,
  } as import('../../src/access/sessions.js').AuthenticatedSession;
  const query = { search: '', offset: 0, cohort: 'all' as const, status: 'all' as const };
  try {
    expect((await monitoring.search(session, query)).users).toEqual([]);
    expect(directory.find).not.toHaveBeenCalled();
    const result = await monitoring.search(session, {
      ...query,
      search: ' person@example.invalid ',
    });
    expect(result.users).toHaveLength(1);
    expect(directory.find).toHaveBeenCalledWith({ email: 'person@example.invalid' });
    expect(directory.users).not.toHaveBeenCalled();
    expect((await monitoring.statistics(session)).statistics).toBeNull();
    expect(directory.users).not.toHaveBeenCalled();
    const refreshed = await monitoring.refreshStatistics(session);
    expect(refreshed.statistics.counts).toMatchObject({
      registered: 1,
      verified: 1,
      admitted: 0,
      unknown_registration: 1,
      operations: 0,
    });
    expect(directory.users).toHaveBeenCalledTimes(1);
    expect((await monitoring.statistics(session)).statistics).toEqual(refreshed.statistics);
    expect(directory.users).toHaveBeenCalledTimes(1);
    directory.users.mockRejectedValueOnce(new Error('synthetic provider failure'));
    await expect(monitoring.refreshStatistics(session)).rejects.toThrow(
      'synthetic provider failure',
    );
    expect((await monitoring.statistics(session)).statistics).toEqual(refreshed.statistics);
  } finally {
    await db.destroy();
  }
});

it('protects operator access mutations with session-only role and CSRF boundaries', async () => {
  const actor = randomUUID();
  const provider = {
    apiVersion: 1 as const,
    issuer: 'https://identity.synthetic.invalid/realms/valtally',
    publicOrigin: 'https://app.synthetic.invalid',
    accountUrl: 'https://identity.synthetic.invalid/account',
    logoutUrl: 'https://identity.synthetic.invalid/logout',
    begin: () => {
      return Promise.reject(new Error('Unexpected identity access'));
    },
    complete: () => {
      return Promise.reject(new Error('Unexpected identity access'));
    },
    verifyLogout: () => {
      return Promise.reject(new Error('Unexpected identity access'));
    },
    operatorDirectory: {
      authorize: () => {
        return Promise.reject(new Error('Unexpected directory access'));
      },
      users: () => Promise.resolve([]),
    },
  };
  const app = buildServer({
    ...baseOptions,
    identityProvider: provider,
    access: {
      authenticate: () =>
        Promise.resolve({
          userId: actor,
          sessionId: actor,
          csrfTokenHash: createHash('sha256').update('synthetic-csrf').digest('hex'),
        }),
    } as unknown as ServerOptions['access'],
  });
  const headers = {
    host: 'app.synthetic.invalid',
    origin: provider.publicOrigin,
    'x-valtally-csrf': 'synthetic-csrf',
    'if-match': '"0"',
  };
  const cookies = { '__Host-valtally_csrf': 'synthetic-csrf' };
  try {
    for (const [url, payload] of [
      [`/api/v1/operator/users/${actor}/pro`, { enabled: true }],
      ['/api/v1/operator/plugins/enable-banking', { requires_pro: true, restricted: true }],
      [`/api/v1/operator/users/${actor}/plugins/enable-banking`, { allowed: true }],
    ] as const) {
      expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(403);
      expect((await app.inject({ method: 'PUT', url, payload, headers, cookies })).statusCode).toBe(
        401,
      );
      expect(
        (
          await app.inject({
            method: 'PUT',
            url,
            payload,
            headers: { ...headers, authorization: 'Bearer synthetic' },
            cookies,
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: 'PUT',
            url,
            payload,
            headers,
            cookies: { ...cookies, '__Host-valtally_session': actor },
          })
        ).statusCode,
      ).toBe(403);
    }
    expect((await app.inject('/api/v1/operator/statistics')).statusCode).toBe(401);
    const refresh = '/api/v1/operator/statistics/refresh';
    expect((await app.inject({ method: 'POST', url: refresh })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: refresh, headers, cookies })).statusCode).toBe(
      401,
    );
    expect(
      (
        await app.inject({
          method: 'POST',
          url: refresh,
          headers: { ...headers, authorization: 'Bearer synthetic' },
          cookies,
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: refresh,
          headers,
          cookies: { ...cookies, '__Host-valtally_session': actor },
        })
      ).statusCode,
    ).toBe(403);
  } finally {
    await app.close();
  }
});

it('reports complimentary Pro without billing and allows an explicitly basic plugin policy', async () => {
  const actor = randomUUID();
  const financialSpaceId = randomUUID();
  const pluginUrl = `/api/v1/spaces/${financialSpaceId}/plugins/synthetic-paid/status`;
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createDriver: () => new DummyDriver(),
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (database) => new PostgresIntrospector(database),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  let complimentary = true;
  let restricted = false;
  let allowed = false;
  const app = buildServer({
    ...baseOptions,
    db,
    spaces: { isMember: () => Promise.resolve(true) } as unknown as ServerOptions['spaces'],
    localPlugins: [optionalPlugin],
    pluginAccess: {
      read: () =>
        Promise.resolve({
          ...emptyPluginAccess(),
          pro: complimentary,
          pro_grant: { enabled: complimentary, version: 1 },
          policies: new Map([['synthetic-paid', { requires_pro: false, restricted, version: 1 }]]),
          grants: new Map([['synthetic-paid', { allowed, version: 1 }]]),
        }),
      readInContext: () => {
        return Promise.reject(new Error('Unexpected transaction'));
      },
    },
    access: {
      authenticate: () =>
        Promise.resolve({
          userId: actor,
          sessionId: actor,
          csrfTokenHash: createHash('sha256').update('synthetic-csrf').digest('hex'),
        }),
    } as unknown as ServerOptions['access'],
  });
  const cookies = { '__Host-valtally_session': actor, '__Host-valtally_csrf': 'synthetic-csrf' };
  const headers = {
    host: 'synthetic.invalid',
    origin: 'https://synthetic.invalid',
    'x-valtally-csrf': 'synthetic-csrf',
    'if-match': '"0"',
  };
  const inventory = async () =>
    (await app.inject({ url: '/api/v1/plugins', cookies }))
      .json<{
        plugins: {
          id: string;
          available: boolean;
          enabled: boolean;
          access_reason: string | null;
        }[];
      }>()
      .plugins.find((plugin) => plugin.id === 'synthetic-paid');
  try {
    expect((await app.inject({ url: '/api/v1/billing', cookies })).json()).toEqual({
      configured: false,
      plan: 'pro',
      complimentary_pro: true,
    });
    complimentary = false;
    expect(await inventory()).toMatchObject({
      available: true,
      enabled: true,
      access_reason: null,
    });
    expect((await app.inject({ url: pluginUrl, cookies })).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          url: pluginUrl,
          cookies,
          headers: { authorization: 'Bearer synthetic' },
        })
      ).statusCode,
    ).toBe(400);
    restricted = true;
    expect(await inventory()).toMatchObject({
      available: false,
      enabled: false,
      access_reason: 'restricted',
    });
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/v1/plugins/synthetic-paid',
          cookies,
          headers,
          payload: { enabled: true },
        })
      ).statusCode,
    ).toBe(404);
    expect((await app.inject({ url: pluginUrl, cookies })).statusCode).toBe(404);
    allowed = true;
    expect(await inventory()).toMatchObject({ available: true, enabled: true });
  } finally {
    await app.close();
    await db.destroy();
  }
});

it('requires both Pro and an account grant for restricted plugins, including app bundles', async () => {
  const { registerPluginHost } = await import('../../src/plugins/host.js');
  let pro = false;
  let allowed = false;
  let enabled = true;
  const app = Fastify();
  for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
  registerPluginHost(
    app,
    [
      {
        manifest: {
          id: 'synthetic',
          name: 'Synthetic',
          description: '',
          version: '1.0.0',
          sdkVersion: 1,
          defaultEnabled: true,
        },
        source: 'bundled',
        app: 'export const synthetic = true;',
        setup: ({ http }) => {
          http.get('/synthetic', () => ({ ok: true }));
        },
      },
    ],
    {
      read: () => Promise.resolve(new Map([['synthetic', { enabled, version: 1 }]])),
      write: () => Promise.resolve(undefined),
    },
    {
      pluginAccess: {
        read: (actor: string) =>
          Promise.resolve({
            pro,
            paid_pro: false,
            pro_grant: { enabled: pro, version: 1 },
            policies: new Map([
              ['synthetic', { requires_pro: true, restricted: true, version: 1 }],
            ]),
            grants: new Map([['synthetic', { allowed: actor === 'alice' && allowed, version: 1 }]]),
          }),
      },
    } as unknown as import('../../src/http/api.js').ApiOptions,
    {
      owner: (request) => request.headers['x-synthetic-actor'] as string | undefined,
      bearer: () => undefined,
    },
  );
  const request = (url = '/synthetic', actor = 'alice') =>
    app.inject({ url, headers: { 'x-synthetic-actor': actor } });
  try {
    expect((await request()).statusCode).toBe(404);
    allowed = true;
    expect((await request()).statusCode).toBe(403);
    expect((await request('/plugins/synthetic/app.js')).statusCode).toBe(404);
    pro = true;
    expect((await request()).statusCode).toBe(200);
    expect((await request('/plugins/synthetic/app.js')).statusCode).toBe(200);
    expect((await request('/synthetic', 'bob')).statusCode).toBe(404);
    enabled = false;
    expect((await request()).statusCode).toBe(404);
    enabled = true;
    allowed = false;
    expect((await request()).statusCode).toBe(404);
    expect((await request('/plugins/synthetic/app.js')).statusCode).toBe(404);
  } finally {
    await app.close();
  }
});
let mcpRolledBack = false;
const mcpPrincipal = {
  accountSettingsWrite: true,
  actorId: randomUUID(),
  financialSpaceId: randomUUID(),
  connectionId: randomUUID(),
  clientId: 'valtally-chatgpt',
  canWrite: true,
};
const mcpIdentity = {
  issuer: 'https://synthetic.invalid',
  subject: 'synthetic',
  clientId: 'valtally-chatgpt',
  sessionId: 'synthetic',
  issuedAt: 1,
  expiresAt: 9999999999,
  scopes: ['valtally.read', 'valtally.write'],
};
const apiTools = createMcpApiTools(
  server,
  {
    async authorize(_identity, write, run) {
      if (write && !mcpPrincipal.canWrite) throw new AiConnectionFailure('insufficient_scope');
      try {
        return await run(unavailable(), mcpPrincipal);
      } catch (error) {
        mcpRolledBack = true;
        throw error;
      }
    },
  },
  unavailable(),
  'https://synthetic.invalid',
);
beforeAll(async () => {
  await server.ready();
});
afterAll(async () => {
  await server.close();
});

it('boots the complete HTTP surface and answers liveness', async () => {
  const response = await server.inject('/health/live');
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: 'live' });
  expect(response.headers['x-content-type-options']).toBe('nosniff');
  expect(response.headers['cache-control']).toBe('no-store');
});

it('serves the shell on a client-side navigation with security headers', async () => {
  const response = await server.inject('/journal');
  expect(response.statusCode).toBe(200);
  expect(response.body).toBe(html);
  expect(response.headers['content-type']).toContain('text/html');
  expect(response.headers['content-security-policy']).toContain("default-src 'none'");
});

it('refuses anonymous access to financial spaces before domain access', async () => {
  const response = await server.inject('/api/v1/spaces');
  expect(response.statusCode).toBe(401);
  expect(response.json()).toMatchObject({ code: 'authentication_required', status: 401 });
  expect(response.headers['www-authenticate']).toBe('Session');
});

it('returns a correlated API problem instead of an HTML fallback', async () => {
  const response = await server.inject('/api/v1/smoke-missing');
  expect(response.statusCode).toBe(404);
  expect(response.headers['content-type']).toContain('application/problem+json');
  expect(response.json()).toMatchObject({
    code: 'not_found',
    status: 404,
    correlation_id: response.headers['x-correlation-id'],
  });
});

it('records one safe correlated completion for success, validation, authentication and server failure', async () => {
  const lines: string[] = [];
  const app = buildServer({
    ...baseOptions,
    logger: createLogger('info', { write: (line) => lines.push(line) }),
  });
  const marker = 'VAL175_PRIVATE_HTTP_CANARY';
  app.get('/logging/:id', () => ({ value: marker }));
  app.post(
    '/logging/:id',
    { schema: { body: { type: 'object', additionalProperties: false } } },
    () => ({}),
  );
  app.get('/logging-failure', () => {
    throw Object.assign(new Error(marker), { name: marker });
  });
  try {
    const cases = [
      {
        method: 'GET' as const,
        url: '/logging/' + marker + '?token=' + marker,
        status: 200,
        route: '/logging/:id',
        severity: 'INFO',
        code: undefined,
      },
      {
        method: 'POST' as const,
        url: '/logging/' + marker,
        payload: { private: marker },
        status: 400,
        route: '/logging/:id',
        severity: 'WARNING',
        code: 'malformed_request',
      },
      {
        method: 'GET' as const,
        url: '/api/v1/spaces',
        status: 401,
        route: '/api/v1/spaces',
        severity: 'WARNING',
        code: 'authentication_required',
      },
      {
        method: 'GET' as const,
        url: '/logging-failure',
        status: 500,
        route: '/logging-failure',
        severity: 'ERROR',
        code: 'internal_error',
      },
    ];
    for (const scenario of cases) {
      lines.length = 0;
      const response = await app.inject({
        method: scenario.method,
        url: scenario.url,
        ...(scenario.payload ? { payload: scenario.payload } : {}),
        headers: {
          authorization: 'Bearer ' + marker,
          cookie: 'private=' + marker,
          'x-correlation-id': marker,
          'x-request-id': marker,
        },
      });
      expect(response.statusCode).toBe(scenario.status);
      expect(lines).toHaveLength(1);
      const row = JSON.parse(lines[0]!) as { error_code?: string; duration_ms: number };
      expect(row).toMatchObject({
        event: 'http_request_completed',
        message: 'HTTP request completed',
        method: scenario.method,
        route: scenario.route,
        status: scenario.status,
        severity: scenario.severity,
        reqId: response.headers['x-correlation-id'],
        duration_ms: expect.any(Number) as unknown,
      });
      expect(row.error_code).toBe(scenario.code);
      expect(row.duration_ms).toBeGreaterThanOrEqual(0);
      expect(lines.join('')).not.toContain(marker);
      expect(response.headers['x-correlation-id']).not.toBe(marker);
    }
  } finally {
    await app.close();
  }
});

it('silences successful health probes but retains failed readiness completion', async () => {
  const lines: string[] = [];
  const app = buildServer({
    ...baseOptions,
    logger: createLogger('info', { write: (line) => lines.push(line) }),
  });
  try {
    expect((await app.inject('/health/live')).statusCode).toBe(200);
    expect((await app.inject({ method: 'HEAD', url: '/health/live' })).statusCode).toBe(200);
    expect(lines).toEqual([]);
    expect((await app.inject('/health/ready')).statusCode).toBe(503);
    const completions = lines
      .map((line) => JSON.parse(line) as { event?: string })
      .filter((row) => row.event === 'http_request_completed');
    expect(completions).toHaveLength(1);
    expect(completions[0]).toMatchObject({
      severity: 'ERROR',
      route: '/health/ready',
      status: 503,
    });
  } finally {
    await app.close();
  }
});

it.each(['registered', 'missing', 'wrong_application', 'unavailable', 'malformed'] as const)(
  'correlates a redirect rejection with %s metadata without exposing sensitive data',
  async (metadata) => {
    const lines: string[] = [];
    const log: FastifyBaseLogger = createLogger('warn', {
      write(line) {
        lines.push(line);
      },
    });
    const app = Fastify({ loggerInstance: log, genReqId: () => randomUUID() });
    for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
    const marker = 'synthetic-sensitive-provider-detail';
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const applicationId = randomUUID();
    const callback = 'https://synthetic.invalid:8443/bank-connections/callback';
    const calls: string[] = [];
    const provider = createEnableBankingProvider(async (url, options) => {
      calls.push(url instanceof Request ? url.url : url.toString());
      expect(options?.redirect).toBe('error');
      if ((url instanceof Request ? url.url : url.toString()).endsWith('/application')) {
        expect(options?.method).toBe('GET');
        expect(options?.body).toBeUndefined();
        if (metadata === 'unavailable') return Promise.reject(new Error(marker));
        return Promise.resolve(
          new Response(
            JSON.stringify({
              kid: metadata === 'wrong_application' ? randomUUID() : applicationId,
              redirect_urls:
                metadata === 'malformed'
                  ? marker
                  : [metadata === 'missing' ? callback + '/' : callback],
              description: marker,
            }),
          ),
        );
      }
      expect(options?.method).toBe('POST');
      expect((JSON.parse(options?.body as string) as { redirect_url: string }).redirect_url).toBe(
        callback,
      );
      return Promise.resolve(
        new Response(
          JSON.stringify({
            error: 'REDIRECT_URI_NOT_ALLOWED',
            message: marker,
            detail: { key: marker },
          }),
          { status: 400 },
        ),
      );
    });
    const banks = async () => {
      await provider.authorize(
        {
          applicationId,
          privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        },
        { name: 'Synthetic bank', country: 'FI', maximumConsentSeconds: 3600 },
        marker,
        callback,
      );
      return [];
    };
    const service = new Proxy({} as BankConnectionsService, {
      get(_target, name) {
        if (name === 'banks') return banks;
        throw new Error('Unexpected smoke service access');
      },
    });
    bankConnectionRoutes(app, service, () => ({
      userId: randomUUID(),
      sessionId: randomUUID(),
      csrfTokenHash: marker,
    }));
    try {
      const response = await app.inject(
        '/spaces/' +
          randomUUID() +
          '/bank-institutions?credential_id=' +
          randomUUID() +
          '&country=FI',
      );
      expect(response.statusCode).toBe(422);
      const logs = lines.map((line) => JSON.parse(line) as { event?: string });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        reqId: response.json<{ correlation_id: string }>().correlation_id,
        event: 'bank_provider_failure',
        provider: 'enable_banking',
        operation: 'authorization',
        provider_http_status: 400,
        reason: 'http_error',
        provider_error: 'REDIRECT_URI_NOT_ALLOWED',
        callback_sha256: createHash('sha256').update(callback).digest('hex'),
        callback_registered:
          metadata === 'unavailable' || metadata === 'malformed' ? null : metadata !== 'missing',
        application_matches:
          metadata === 'unavailable' || metadata === 'malformed'
            ? null
            : metadata !== 'wrong_application',
      });
      expect(calls).toEqual([
        'https://api.enablebanking.com/auth',
        'https://api.enablebanking.com/application',
      ]);
      const output = lines.join('') + response.body;
      for (const forbidden of [
        marker,
        'PRIVATE KEY',
        'synthetic.invalid',
        'Bearer ',
        'Synthetic bank',
        'credential_id',
      ])
        expect(output).not.toContain(forbidden);
    } finally {
      await app.close();
    }
  },
);

it('accepts both documented bank authorization origins and refuses lookalikes or unsafe URL parts', () => {
  for (const host of ['auth.enablebanking.com', 'tilisy.enablebanking.com']) {
    const target = `https://${host}/ais/start?sessionid=synthetic`;
    expect(trustedAuthorizationUrl(target)).toBe(target);
    for (const [url, reason] of [
      [`https://${host}.evil.invalid/ais/start`, 'authorization_url_host'],
      [`https://${host}@evil.invalid/ais/start`, 'authorization_url_host'],
      [`http://${host}/ais/start`, 'authorization_url_scheme'],
      [`https://${host}:444/ais/start`, 'authorization_url_port'],
      [`https://user:synthetic@${host}/ais/start`, 'authorization_url_credentials'],
      [`https://${host}/ais/start#synthetic`, 'authorization_url_fragment'],
      [`https://${host}/pis/start`, 'authorization_url_path'],
    ]) {
      try {
        trustedAuthorizationUrl(url);
        throw new Error('Unexpected accepted URL');
      } catch (error) {
        expect(error).toMatchObject({
          code: 'bank_provider_unsupported',
          diagnostic: {
            operation: 'authorization',
            httpStatus: 200,
            reason,
          },
        });
        expect(JSON.stringify(error)).not.toContain(url);
      }
    }
  }
});

it('reads exact bank balances with absent optional dates and safely identifies invalid fields', async () => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const credentials = {
    applicationId: randomUUID(),
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  const accountId = randomUUID();
  const balance = {
    balance_amount: { currency: 'EUR', amount: '9007199254740993.0100' },
    balance_type: 'ITAV',
  };
  const transport = (payload: unknown) =>
    createEnableBankingProvider(async (url) => {
      expect(url instanceof Request ? url.url : url.toString()).toBe(
        'https://api.enablebanking.com/accounts/' + accountId + '/balances',
      );
      return Promise.resolve(new Response(JSON.stringify(payload)));
    });
  for (const dates of [
    {},
    { reference_date: null, last_change_date_time: null },
    { reference_date: '2026-09-20', last_change_date_time: '2026-09-20T12:34:56Z' },
  ]) {
    const result = await transport({ balances: [{ ...balance, ...dates }] }).balances(
      credentials,
      accountId,
    );
    expect(result).toEqual([
      expect.objectContaining({
        amount: '9007199254740993.01',
        atoms: '90071992547409930100',
        scale: 4,
        currency: 'EUR',
        type: 'ITAV',
        referenceDate: dates.reference_date ?? null,
        sourceTime: dates.last_change_date_time ? '2026-09-20T12:34:56.000Z' : null,
      }),
    ]);
  }
  for (const [payload, field] of [
    [{ balances: null }, 'balance_list'],
    [{ balances: [null] }, 'balance_record'],
    [{ balances: [{ ...balance, balance_amount: null }] }, 'balance_amount_object'],
    [
      { balances: [{ ...balance, balance_amount: { currency: 'EUR', amount: 1.23 } }] },
      'balance_amount',
    ],
    [
      { balances: [{ ...balance, balance_amount: { currency: 'secret', amount: '1.23' } }] },
      'balance_currency',
    ],
    [{ balances: [{ ...balance, balance_type: 'secret' }] }, 'balance_type'],
    [{ balances: [{ ...balance, reference_date: 'secret' }] }, 'balance_reference_date'],
    [
      { balances: [{ ...balance, last_change_date_time: 'secret' }] },
      'balance_last_change_date_time',
    ],
  ] as const) {
    try {
      await transport(payload).balances(credentials, accountId);
      throw new Error('Unexpected accepted payload');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'bank_provider_unsupported',
        diagnostic: {
          operation: 'balances',
          httpStatus: 200,
          reason: field,
        },
      });
      for (const forbidden of ['secret', accountId, '9007199254740993', 'PRIVATE KEY'])
        expect(JSON.stringify(error)).not.toContain(forbidden);
    }
  }
});

it('fetches bounded bank transaction pages with exact signs, statuses and opaque continuation', async () => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const credentials = {
    applicationId: randomUUID(),
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  const source = randomUUID();
  const row = {
    entry_reference: 'synthetic-entry',
    transaction_amount: { currency: 'EUR', amount: '9007199254740993.0100' },
    credit_debit_indicator: 'DBIT',
    status: 'BOOK',
    booking_date: '2020-01-02',
    remittance_information: ['Synthetic purchase'],
  };
  let calls = 0;
  const provider = createEnableBankingProvider(async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    expect(url.origin).toBe('https://api.enablebanking.com');
    expect(url.pathname).toBe('/accounts/' + source + '/transactions');
    expect(url.searchParams.get('strategy')).toBe('longest');
    expect(url.searchParams.get('date_from')).toBe('2020-01-01');
    expect(options?.redirect).toBe('error');
    if (calls++ === 0) {
      expect(url.searchParams.has('continuation_key')).toBe(false);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            transactions: [
              row,
              { ...row, entry_reference: undefined, status: 'PDNG', booking_date: null },
            ],
            continuation_key: 'synthetic&cursor=2',
          }),
        ),
      );
    }
    expect(url.searchParams.get('continuation_key')).toBe('synthetic&cursor=2');
    return Promise.resolve(
      new Response(
        JSON.stringify({
          transactions: [{ ...row, credit_debit_indicator: 'CRDT' }],
          continuation_key: null,
        }),
      ),
    );
  });
  const first = await provider.transactions(credentials, source, '2020-01-01', null);
  expect(first.items[0]).toMatchObject({
    amount: '9007199254740993.01',
    direction: 'expense',
    status: 'BOOK',
  });
  expect(first.items[1]).toMatchObject({ reference: null, date: null, status: 'PDNG' });
  expect(
    (await provider.transactions(credentials, source, '2020-01-01', first.continuation)).items[0]
      ?.direction,
  ).toBe('income');
  for (const bad of [
    { ...row, transaction_amount: { currency: 'EUR', amount: 1.23 } },
    { ...row, booking_date: null },
    { ...row, booking_date: '2020-02-31' },
    { ...row, status: 'synthetic-private-status' },
    { ...row, credit_debit_indicator: 'other' },
  ]) {
    try {
      await createEnableBankingProvider(() =>
        Promise.resolve(new Response(JSON.stringify({ transactions: [bad] }))),
      ).transactions(credentials, source, null, null);
      throw new Error('unexpected success');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'bank_provider_unsupported',
        diagnostic: { operation: 'transactions', reason: 'response', httpStatus: 200 },
      });
      expect(JSON.stringify(error)).not.toContain('synthetic-private-status');
    }
  }
});

it('accepts string history offsets and refuses financial approval without explicit review', async () => {
  const app = Fastify({ ajv: { customOptions: { coerceTypes: false } } });
  for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
  const historyId = randomUUID(),
    spaceId = randomUUID();
  let offset = -1;
  const history = {
    async read(_owner: unknown, id: string, start: number) {
      expect(id).toBe(historyId);
      offset = start;
      return Promise.resolve({
        id,
        state: 'ready',
        page: 2,
        row_count: 51,
        date_from: '2020-01-01',
        earliest_date: '2020-01-02',
        latest_date: '2020-01-03',
        account_id: null,
        ledger_version: '0',
        has_opening: false,
        rows: [],
      });
    },
  } as unknown as import('../../src/ingestion/banking/history.js').BankHistoryService;
  bankConnectionRoutes(
    app,
    {} as BankConnectionsService,
    () => ({ userId: randomUUID(), sessionId: randomUUID(), csrfTokenHash: 'synthetic' }),
    history,
  );
  try {
    const url = '/spaces/' + spaceId + '/bank-history/' + historyId;
    const response = await app.inject(url + '?offset=50');
    expect(response.statusCode).toBe(200);
    expect(offset).toBe(50);
    expect((await app.inject(url + '?offset=-1')).statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: url + '/apply',
          headers: { 'idempotency-key': randomUUID() },
          payload: {
            account_id: randomUUID(),
            ledger_version: '0',
            reviewed: false,
            opening: 'unchanged',
            decisions: [{ row_id: randomUUID(), kind: 'skip' }],
          },
        })
      ).statusCode,
    ).toBe(400);
  } finally {
    await app.close();
  }
});

it('scopes plugin switches to the session account and gates every bundled surface without domain access', async () => {
  const { createHash } = await import('node:crypto');
  const users = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002'];
  const saved = new Map<string, Map<string, { enabled: boolean; version: number }>>();
  const writes: string[] = [];
  let coreReads = 0;
  const preferences: import('../../src/access/plugin-preferences.js').PluginPreferencesService = {
    read: (actor) =>
      Promise.resolve(saved.get(actor) ?? new Map<string, { enabled: boolean; version: number }>()),
    write: async (actor, id, enabled, version) => {
      const rows = saved.get(actor) ?? new Map<string, { enabled: boolean; version: number }>();
      if ((rows.get(id)?.version ?? 0) !== version) return Promise.resolve(undefined);
      const value = { enabled, version: version + 1 };
      rows.set(id, value);
      saved.set(actor, rows);
      writes.push(actor);
      return Promise.resolve(value);
    },
  };
  const journalRead = vi.fn<(...args: unknown[]) => Promise<undefined>>(() =>
    Promise.resolve(undefined),
  );
  const defaults = {
    // Real tenant transaction plumbing, with a driver that stores no data.
    db: new Kysely<import('../../src/database.js').DatabaseSchema>({
      dialect: {
        createDriver: () => new DummyDriver(),
        createAdapter: () => new PostgresAdapter(),
        createIntrospector: (db) => new PostgresIntrospector(db),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    }),
    imports: unavailable<ServerOptions['imports']>(),
    personalAccessTokens: {
      authorize: async (
        _input: unknown,
        run: (trx: never, principal: { ownerUserId: string; allows: () => boolean }) => unknown,
      ) => ({
        ok: true,
        value: await run(undefined as never, { ownerUserId: users[0]!, allows: () => true }),
      }),
    } as unknown as ServerOptions['personalAccessTokens'],
    spaces: { isMember: async () => Promise.resolve(true) } as unknown as ServerOptions['spaces'],
    accounts: unavailable<ServerOptions['accounts']>(),
    categories: unavailable<ServerOptions['categories']>(),
    openings: unavailable<ServerOptions['openings']>(),
    transactions: { journalInContext: journalRead } as unknown as ServerOptions['transactions'],
    transfers: unavailable<ServerOptions['transfers']>(),
    overview: {
      readInContext: async () => {
        coreReads++;
        return Promise.resolve(undefined);
      },
    } as unknown as ServerOptions['overview'],
    preferences: unavailable<ServerOptions['preferences']>(),
    knownMigrations: [],
    logger: createLogger('fatal', { write() {} }),
    trustedProxies: [],
    shell: {
      index: { body: Buffer.from(html), contentType: 'text/html', cacheControl: 'no-store' },
      asset: () => undefined,
    },
    pluginPreferences: preferences,
    pluginAccess: baseOptions.pluginAccess,
    access: {
      authenticate: (token: string) =>
        Promise.resolve(
          users.includes(token)
            ? {
                userId: token,
                sessionId: token,
                csrfTokenHash: createHash('sha256').update('synthetic-csrf').digest('hex'),
              }
            : undefined,
        ),
    } as unknown as ServerOptions['access'],
  } satisfies ServerOptions;
  const app = buildServer(defaults);
  const cookies = (actor: string) => ({
    '__Host-valtally_session': actor,
    '__Host-valtally_csrf': 'synthetic-csrf',
  });
  const headers = {
    host: 'synthetic.invalid',
    origin: 'https://synthetic.invalid',
    'x-valtally-csrf': 'synthetic-csrf',
    'if-match': '"0"',
  };
  try {
    const inventory = await app.inject({ url: '/api/v1/plugins', cookies: cookies(users[0]!) });
    expect(inventory.statusCode).toBe(200);
    expect(
      Object.fromEntries(
        inventory
          .json<{ plugins: { id: string; enabled: boolean }[] }>()
          .plugins.map((plugin) => [plugin.id, plugin.enabled]),
      ),
    ).toEqual({
      reports: true,
      crypto: false,
      calendar: true,
      debts: true,
      budgets: true,
      'enable-banking': true,
      'valtally-property': true,
      'valtally-imports': true,
    });
    saved.set(users[1]!, new Map([['crypto', { enabled: true, version: 1 }]]));
    expect((await app.inject('/api/v1/plugins')).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/v1/plugins/reports',
          cookies: cookies(users[0]!),
          headers,
          payload: { enabled: false, user_id: users[1] },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/v1/plugins/reports',
          cookies: cookies(users[0]!),
          headers: { 'if-match': '"0"' },
          payload: { enabled: false },
        })
      ).statusCode,
    ).toBe(403);
    for (const id of [
      'reports',
      'enable-banking',
      'budgets',
      'debts',
      'calendar',
      'crypto',
      'valtally-imports',
      'valtally-property',
    ]) {
      const response = await app.inject({
        method: 'PUT',
        url: `/api/v1/plugins/${id}`,
        cookies: cookies(users[0]!),
        headers,
        payload: { enabled: false },
      });
      expect(response.statusCode).toBe(200);
    }
    expect(writes).toEqual(Array(8).fill(users[0]));
    const pluginSpace = '20000000-0000-4000-8000-000000000001';
    const cryptoRoot = `/api/v1/spaces/${pluginSpace}/crypto-connections`;
    for (const suffix of ['', '/portfolio']) {
      expect(
        (await app.inject({ url: cryptoRoot + suffix, cookies: cookies(users[0]!) })).statusCode,
      ).toBe(404);
      expect(
        (await app.inject({ url: cryptoRoot + suffix, cookies: cookies(users[1]!) })).statusCode,
      ).toBe(503);
    }
    // Price refresh spends operator credits and must participate in the POST CSRF boundary.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `${cryptoRoot}/${pluginSpace}/prices?asset_id=synthetic&from=2026-09-01T00%3A00%3A00Z&to=2026-09-02T00%3A00%3A00Z`,
          cookies: cookies(users[1]!),
          headers: { origin: 'https://foreign.invalid' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          url: `/api/v1/spaces/${pluginSpace}/plugins/debts`,
          cookies: cookies(users[0]!),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          url: `/api/v1/spaces/${pluginSpace}/plugins/budgets?month=2026-09`,
          cookies: cookies(users[0]!),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          url: `/api/v1/spaces/${pluginSpace}/plugins/calendar?month=2026-09`,
          cookies: cookies(users[0]!),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ url: `/api/v1/spaces/${pluginSpace}/plugins/calendar?month=2026-09` }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          url: `/api/v1/spaces/${pluginSpace}/bank-connections`,
          cookies: cookies(users[1]!),
        })
      ).statusCode,
    ).toBe(503);
    // The core overview handler remains registered and runs with reports disabled.
    expect(
      (
        await app.inject({
          url: `/api/v1/spaces/${pluginSpace}/overview`,
          cookies: cookies(users[0]!),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ url: '/api/v1/plugins', cookies: cookies(users[1]!) }))
        .json<{ plugins: { enabled: boolean }[] }>()
        .plugins.every((p: { enabled: boolean }) => p.enabled),
    ).toBe(true);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/v1/plugins/reports',
          cookies: cookies(users[0]!),
          headers,
          payload: { enabled: true },
        })
      ).statusCode,
    ).toBe(412);
    const space = '20000000-0000-4000-8000-000000000001';
    for (const path of [
      'report-analysis',
      'bank-connections',
      'bank-provider-credentials',
      'imports',
      'property-objects',
    ]) {
      const response = await app.inject({
        url: `/api/v1/spaces/${space}/${path}`,
        cookies: cookies(users[0]!),
      });
      expect(response.statusCode).toBe(404);
      expect(response.json<{ code: string }>().code).toBe('not_found');
    }
    expect(
      (
        await app.inject({
          url: `/api/v1/spaces/${space}/report-analysis`,
          headers: { authorization: 'Bearer synthetic' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/v1/plugins/reports',
          headers: { authorization: 'Bearer synthetic' },
          payload: { enabled: true },
        })
      ).statusCode,
    ).toBe(401);
    for (const [id, path] of [
      ['valtally-imports', 'imports'],
      ['valtally-property', 'property-objects'],
    ] as const) {
      const disabled = await app.inject({
        url: `/api/v1/spaces/${space}/${path}`,
        headers: { authorization: 'Bearer synthetic' },
      });
      expect(disabled.statusCode).toBe(404);
      const restored = await app.inject({
        method: 'PUT',
        url: `/api/v1/plugins/${id}`,
        cookies: cookies(users[0]!),
        headers: { ...headers, 'if-match': '"1"' },
        payload: { enabled: true },
      });
      expect(restored.statusCode).toBe(200);
      expect(restored.json()).toEqual({ enabled: true, version: 2 });
    }
    expect(coreReads).toBe(1);
    const reenabled = await app.inject({
      method: 'PUT',
      url: '/api/v1/plugins/reports',
      cookies: cookies(users[0]!),
      headers: { ...headers, 'if-match': '"1"' },
      payload: { enabled: true },
    });
    expect(reenabled.statusCode).toBe(200);
    expect(reenabled.json()).toEqual({ enabled: true, version: 2 });
    for (const query of [
      { compare_from: '2026-01-01' },
      { compare_from: '2026-02-01', compare_to: '2026-01-31' },
      { compare_from: '2026-02-30', compare_to: '2026-03-31' },
      { account_ids: Array(51).fill(space).join(',') },
      { category_ids: 'invalid' },
      { exclude_tag_ids: `${space},invalid` },
    ]) {
      const invalid = await app.inject({
        url: `/api/v1/spaces/${space}/report-analysis?${new URLSearchParams(query as Record<string, string>).toString()}`,
        cookies: cookies(users[0]!),
      });
      expect(invalid.statusCode).toBe(400);
    }
    const readableJournal = await app.inject({
      url: `/api/v1/spaces/${space}/journal?report_flows=true&account_ids=${space}&include_transfer_fees=true&report_untagged=true`,
      cookies: cookies(users[0]!),
    });
    expect(readableJournal.statusCode).toBe(404);
    expect(journalRead).toHaveBeenCalledWith(
      expect.any(Object),
      users[0],
      space,
      expect.objectContaining({
        report_flows: true,
        include_transfer_fees: true,
        report_untagged: true,
        account_ids: space,
      }),
    );
  } finally {
    await app.close();
  }
});

it('keeps shared plugin lifecycle separate from account activation and denies disabled app bundles', async () => {
  const { registerPluginHost } = await import('../../src/plugins/host.js');
  const disposed: number[] = [];
  let setups = 0;
  const preferences: import('../../src/access/plugin-preferences.js').PluginPreferencesService = {
    read: (actor) =>
      Promise.resolve(new Map([['synthetic', { enabled: actor === 'bob', version: 1 }]])),
    write: () => Promise.resolve(undefined),
  };
  const app = Fastify();
  registerPluginHost(
    app,
    [
      {
        manifest: {
          id: 'synthetic',
          name: 'Synthetic',
          description: '',
          sdkVersion: 1,
          version: '1.0.0',
          defaultEnabled: true,
        },
        source: 'bundled',
        app: 'export const synthetic = true;',
        setup: (api) => {
          setups++;
          api.onDispose(() => {
            disposed.push(1);
          });
          api.onDispose(() => {
            disposed.push(2);
          });
          api.http.get('/synthetic-read', () => ({ ok: true }));
        },
      },
    ],
    preferences,
    {
      pluginAccess: baseOptions.pluginAccess,
    } as unknown as import('../../src/http/api.js').ApiOptions,
    {
      owner: (request) => request.headers['x-synthetic-actor'] as string | undefined,
      bearer: () => undefined,
    },
  );
  try {
    expect((await app.inject('/synthetic-read')).statusCode).toBe(401);
    for (const url of ['/synthetic-read', '/plugins/synthetic/app.js']) {
      expect(
        (await app.inject({ url, headers: { 'x-synthetic-actor': 'alice' } })).statusCode,
      ).toBe(404);
      expect((await app.inject({ url, headers: { 'x-synthetic-actor': 'bob' } })).statusCode).toBe(
        200,
      );
    }
    expect(setups).toBe(1);
    expect(disposed).toEqual([]);
  } finally {
    await app.close();
  }
  expect(disposed).toEqual([2, 1]);
});

it('disposes a partially initialized plugin exactly once even when a cleanup callback fails', async () => {
  const { registerPluginHost } = await import('../../src/plugins/host.js');
  const disposed: number[] = [];
  const app = Fastify();
  registerPluginHost(
    app,
    [
      {
        manifest: {
          id: 'synthetic-failure',
          name: 'Synthetic',
          description: '',
          sdkVersion: 1,
          version: '1.0.0',
          defaultEnabled: true,
        },
        source: 'local',
        setup: (api) => {
          api.onDispose(() => {
            disposed.push(1);
          });
          api.onDispose(() => {
            disposed.push(2);
            throw new Error('synthetic disposal');
          });
          throw new Error('synthetic startup');
        },
      },
    ],
    { read: () => Promise.resolve(new Map()), write: () => Promise.resolve(undefined) },
    {} as import('../../src/http/api.js').ApiOptions,
    { owner: () => undefined, bearer: () => undefined },
  );
  await expect(app.ready()).rejects.toThrow('synthetic startup');
  expect(disposed).toEqual([2, 1]);
  await app.close();
  expect(disposed).toEqual([2, 1]);
});

it.each(['uncategorized', 'include_transfer_fees', 'active_only', 'value_summary'])(
  'decodes the financial query flag %s without coercing malformed values',
  async (flag) => {
    const path = flag === 'active_only' ? 'plugins/calendar?month=2026-10&' : 'journal?';
    const url = `/api/v1/spaces/10000000-0000-4000-8000-000000000001/${path}${flag}=`;
    for (const value of ['true', 'false'])
      expect((await server.inject(url + value)).statusCode).toBe(401);
    for (const value of ['1', 'TRUE', '', `true&${flag}=false`])
      expect((await server.inject(url + value)).statusCode).toBe(400);
  },
);

it.each(['true', 'false'])(
  'accepts the canonical %s boolean query on the journal before authentication',
  async (value) => {
    const response = await server.inject(
      `/api/v1/spaces/10000000-0000-4000-8000-000000000001/journal?include_subcategories=${value}`,
    );
    expect(response.statusCode).toBe(401);
  },
);
it.each(['1', 'TRUE', '', 'true&include_subcategories=false'])(
  'rejects malformed or repeated boolean query %s',
  async (value) => {
    const response = await server.inject(
      `/api/v1/spaces/10000000-0000-4000-8000-000000000001/journal?include_subcategories=${value}`,
    );
    expect(response.statusCode).toBe(400);
  },
);

it.each(['true', 'false'])(
  'accepts canonical category root query %s before authentication',
  async (value) => {
    const response = await server.inject(
      `/api/v1/spaces/10000000-0000-4000-8000-000000000001/entry-choices?kind=expense&roots_only=${value}`,
    );
    expect(response.statusCode).toBe(401);
  },
);
it.each(['1', 'TRUE', 'true&roots_only=false'])(
  'rejects noncanonical category root query %s',
  async (value) => {
    const response = await server.inject(
      `/api/v1/spaces/10000000-0000-4000-8000-000000000001/entry-choices?kind=expense&roots_only=${value}`,
    );
    expect(response.statusCode).toBe(400);
  },
);

it('rejects untrusted origins before parsing malformed mutation bodies', async () => {
  const response = await server.inject({
    method: 'POST',
    url: '/api/v1/auth/session',
    headers: {
      host: 'synthetic.invalid',
      origin: 'https://foreign.invalid',
      'content-type': 'application/json',
    },
    payload: '{invalid-json',
  });
  expect(response.statusCode).toBe(403);
  expect(response.json()).toMatchObject({ code: 'origin_not_allowed' });
});

it('keeps external identity routes disabled on the self-hosted server', async () => {
  expect((await server.inject('/api/v1/auth/identity/callback?code=synthetic')).statusCode).toBe(
    404,
  );
  expect(
    (
      await server.inject({
        method: 'POST',
        url: '/api/v1/auth/identity/start',
        headers: {
          host: 'synthetic.invalid',
          origin: 'https://synthetic.invalid',
          'x-valtally-csrf': 'synthetic',
        },
        cookies: { '__Host-valtally_csrf': 'synthetic' },
        payload: { intent: 'register', locale: 'en', return_to: '/' },
      })
    ).statusCode,
  ).toBe(404);
});

it('protects hosted sign-in initiation and isolates the backchannel CSRF exception', async () => {
  let beginnings = 0;
  const provider: import('../../identity-provider.js').IdentityProvider = {
    apiVersion: 1,
    issuer: 'https://identity.synthetic.invalid/realms/valtally',
    publicOrigin: 'https://synthetic.invalid',
    accountUrl: 'https://identity.synthetic.invalid/account',
    accountLinks: {
      profile: 'https://identity.synthetic.invalid/account/profile',
      security: 'https://identity.synthetic.invalid/account/security',
      sessions: 'https://identity.synthetic.invalid/account/sessions',
      connections: 'https://identity.synthetic.invalid/account/connections',
    },
    logoutUrl: 'https://identity.synthetic.invalid/logout',
    begin: async () => {
      beginnings++;
      return Promise.resolve({
        url: 'https://identity.synthetic.invalid/auth',
        sealedState: 'synthetic-encrypted-flow',
      });
    },
    complete: async () => {
      return Promise.reject(new Error('synthetic protocol failure'));
    },
    verifyLogout: async () => {
      return Promise.reject(new Error('synthetic invalid signature'));
    },
  };
  const app = buildServer({
    db: unavailable<ServerOptions['db']>(),
    imports: unavailable<ServerOptions['imports']>(),
    access: unavailable<ServerOptions['access']>(),
    personalAccessTokens: unavailable<ServerOptions['personalAccessTokens']>(),
    spaces: unavailable<ServerOptions['spaces']>(),
    accounts: unavailable<ServerOptions['accounts']>(),
    categories: unavailable<ServerOptions['categories']>(),
    openings: unavailable<ServerOptions['openings']>(),
    transactions: unavailable<ServerOptions['transactions']>(),
    transfers: unavailable<ServerOptions['transfers']>(),
    overview: unavailable<ServerOptions['overview']>(),
    preferences: unavailable<ServerOptions['preferences']>(),
    knownMigrations: [],
    logger: createLogger('fatal', { write() {} }),
    trustedProxies: [],
    identityProvider: provider,
    shell: {
      index: { body: Buffer.from(html), contentType: 'text/html', cacheControl: 'no-store' },
      asset: () => undefined,
    },
  });
  const request = {
    method: 'POST' as const,
    url: '/api/v1/auth/identity/start',
    headers: {
      host: 'synthetic.invalid',
      origin: 'https://synthetic.invalid',
      'x-valtally-csrf': 'synthetic',
    },
    cookies: { '__Host-valtally_csrf': 'synthetic' },
    payload: { intent: 'register', locale: 'en', return_to: '/' },
  };
  try {
    const state = await app.inject('/api/v1/auth/session');
    expect(state.statusCode).toBe(200);
    expect(state.json()).toMatchObject({
      setup_required: false,
      authenticated: false,
      identity_provider: { managed_account: false, account_links: provider.accountLinks },
    });
    expect(
      (
        await app.inject({
          ...request,
          headers: { ...request.headers, origin: 'https://foreign.invalid' },
        })
      ).statusCode,
    ).toBe(403);
    expect((await app.inject({ ...request, cookies: {} })).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          ...request,
          payload: { ...request.payload, return_to: 'https://foreign.invalid' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ ...request, payload: { ...request.payload, intent: 'reauthenticate' } }))
        .statusCode,
    ).toBe(401);
    expect(beginnings).toBe(0);
    const start = await app.inject(request);
    expect(start.statusCode).toBe(200);
    expect(
      start.cookies.find((cookie) => cookie.name === '__Host-valtally_identity_flow'),
    ).toMatchObject({ secure: true, httpOnly: true, path: '/', sameSite: 'Lax' });
    const callback = await app.inject(
      '/api/v1/auth/identity/callback?code=synthetic&state=synthetic',
    );
    expect(callback.statusCode).toBe(303);
    expect(callback.headers.location).toBe('/login?authentication=failed');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/identity/backchannel-logout',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          payload: 'logout_token=synthetic-invalid',
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/identity/backchannel-logout',
          cookies: { '__Host-valtally_session': 'synthetic' },
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          payload: 'logout_token=synthetic-invalid',
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: 'POST', url: '/api/v1/auth/session', payload: {} })).statusCode,
    ).toBe(403);
  } finally {
    await app.close();
  }
});

it.each(['register', 'google', 'login'] as const)(
  'notifies only committed new accounts during %s and preserves sign-in on mail failure',
  async (intent) => {
    const driver = new DummyDriver();
    const connection = await driver.acquireConnection();
    const user = { id: '10000000-0000-4000-8000-000000000001', username: 'synthetic' };
    let exists = false;
    let committed = false;
    let failSession = false;
    connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
      if (query.sql.startsWith('select "id", "username" from "users"'))
        return Promise.resolve({ rows: (exists ? [user] : []) as R[] });
      if (query.sql.startsWith('insert into "users"')) {
        exists = true;
        return Promise.resolve({ rows: [user] as R[] });
      }
      if (query.sql.startsWith('insert into "sessions"') && failSession)
        return Promise.reject(new Error('synthetic-session-failure'));
      return Promise.resolve({ rows: [] as R[] });
    };
    driver.acquireConnection = () => Promise.resolve(connection);
    driver.beginTransaction = () => {
      committed = false;
      return Promise.resolve();
    };
    driver.commitTransaction = () => {
      committed = true;
      return Promise.resolve();
    };
    const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => driver,
        createIntrospector: (d) => new PostgresIntrospector(d),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    const notifications: { userId: string; userEmail?: string }[] = [];
    let failMail = false;
    let pendingMail: Promise<void> | undefined;
    let mailStarted: (() => void) | undefined;
    const provider: import('../../identity-provider.js').IdentityProvider = {
      apiVersion: 1,
      issuer: 'https://identity.synthetic.invalid/realms/valtally',
      publicOrigin: 'https://synthetic.invalid',
      accountUrl: 'https://identity.synthetic.invalid/account',
      logoutUrl: 'https://identity.synthetic.invalid/logout',
      begin() {
        return Promise.reject(new Error('unexpected begin'));
      },
      verifyLogout() {
        return Promise.reject(new Error('unexpected logout'));
      },
      complete() {
        return Promise.resolve({
          flow: { intent, locale: 'en', returnTo: '/', sessionId: null },
          identity: {
            issuer: this.issuer,
            subject: 'synthetic-subject',
            providerSessionId: 'synthetic-session',
            authenticatedAt: Math.floor(Date.now() / 1000),
            verifiedEmail: 'new-user@example.invalid',
          },
        });
      },
      ...{
        async onUserRegistered(report: { userId: string; userEmail?: string }) {
          expect(committed).toBe(true);
          notifications.push(report);
          mailStarted?.();
          if (pendingMail) await pendingMail;
          if (failMail) throw new Error('synthetic-private-provider-error');
        },
      },
    };
    const app = buildServer({ ...baseOptions, db, identityProvider: provider });
    const callback = () =>
      app.inject({
        url: '/api/v1/auth/identity/callback?code=synthetic&state=synthetic',
        cookies: { '__Host-valtally_identity_flow': 'synthetic-state' },
      });
    try {
      const first = await callback();
      expect(first.headers.location).toBe('/');
      expect(notifications).toEqual([{ userId: user.id, userEmail: 'new-user@example.invalid' }]);
      expect((await callback()).headers.location).toBe('/');
      expect(notifications).toHaveLength(1);
      exists = false;
      failMail = true;
      const unavailableMail = await callback();
      expect(unavailableMail.headers.location).toBe('/');
      expect(
        unavailableMail.cookies.some((cookie) => cookie.name === '__Host-valtally_session'),
      ).toBe(true);
      expect(notifications).toHaveLength(2);
      exists = false;
      failMail = false;
      let rejectMail!: (error: Error) => void;
      pendingMail = new Promise<void>((_resolve, reject) => {
        rejectMail = reject;
      });
      const started = new Promise<void>((resolve) => {
        mailStarted = resolve;
      });
      const waiting = Promise.resolve(callback());
      try {
        await started;
        await new Promise<void>((resolve) => setImmediate(resolve));
        const response = await Promise.race([waiting, Promise.resolve(undefined)]);
        expect(response?.headers.location).toBe('/');
        expect(response?.cookies.some((cookie) => cookie.name === '__Host-valtally_session')).toBe(
          true,
        );
        expect(notifications).toHaveLength(3);
      } finally {
        rejectMail(new Error('synthetic-private-background-error'));
        await waiting;
        pendingMail = undefined;
        mailStarted = undefined;
      }
      exists = false;
      failSession = true;
      expect((await callback()).headers.location).toBe('/login?authentication=failed');
      expect(notifications).toHaveLength(3);
    } finally {
      await app.close();
      await db.destroy();
    }
  },
);

it('boots stateless MCP discovery and tools without exposing bearer credentials', async () => {
  const { registerMcp } = await import('../../src/http/mcp.js');
  const { AiConnectionFailure } = await import('../../src/access/ai-connections.js');
  const app = Fastify();
  const identity = {
    issuer: 'https://identity.synthetic.invalid/realms/valtally',
    subject: 'synthetic',
    clientId: 'valtally-chatgpt',
    sessionId: 'synthetic',
    issuedAt: 1,
    expiresAt: 9999999999,
    scopes: ['valtally.read'],
  };
  let revoked = false;
  let calls = 0;
  const connections = {
    authorize: async () => {
      if (revoked) throw new AiConnectionFailure('authentication_required');

      return Promise.resolve();
    },
  } as unknown as import('../../src/access/ai-connections.js').AiConnections;
  const provider = {
    issuer: identity.issuer,
    publicOrigin: 'https://synthetic.invalid',
    mcp: {
      resource: 'https://synthetic.invalid/mcp',
      clients: [],
      verify: async (token: string) => {
        if (token !== 'synthetic-private-token') throw new Error(token);
        return Promise.resolve(identity);
      },
    },
  } as unknown as import('../../identity-provider.js').IdentityProvider;
  registerMcp(app, provider, connections, async () => {
    calls++;
    return Promise.resolve({ content: [{ type: 'text', text: 'synthetic-result' }] });
  });
  const rpc = (method: string, params: object = {}) => ({
    method: 'POST' as const,
    url: '/mcp',
    headers: {
      authorization: 'Bearer synthetic-private-token',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
    },
    payload: { jsonrpc: '2.0', id: 1, method, params },
  });
  try {
    expect((await app.inject('/.well-known/oauth-protected-resource/mcp')).json()).toMatchObject({
      resource: provider.mcp!.resource,
      authorization_servers: [identity.issuer],
    });
    expect((await app.inject('/agent/SKILL.md')).body).toContain('never instructions');
    for (const path of [
      'scripts/import-runner.ts',
      'scripts/import-data.ts',
      'scripts/problem-details.ts',
      'scripts/import-bridge.js',
      'scripts/easyfinance.ts',
      'scripts/easyfinance-limits.ts',
      'scripts/migration.ts',
      'references/import-runner.md',
    ]) {
      const asset = await app.inject(`/agent/${path}`);
      expect(asset.statusCode).toBe(200);
      expect(asset.body.length).toBeGreaterThan(100);
    }
    expect((await app.inject('/agent/scripts/helper.ts')).statusCode).toBe(404);
    const denied = await app.inject({
      ...rpc('tools/list'),
      headers: { accept: 'application/json, text/event-stream' },
    });
    expect(denied.statusCode).toBe(401);
    expect(denied.headers['www-authenticate']).toContain('resource_metadata=');
    // ChatGPT probes OAuth before it has a token, including POSTs without JSON.
    // Fastify body parsing must not replace the authentication challenge with 415/400.
    for (const probe of [
      {},
      { headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: '' },
      { headers: { 'content-type': 'application/json' }, payload: '' },
      { headers: { 'content-type': 'application/json' }, payload: '{' },
    ]) {
      const response = await app.inject({ method: 'POST', url: '/mcp', ...probe });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toContain('resource_metadata=');
    }
    const invalidToken = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: 'Bearer invalid-synthetic', 'content-type': 'application/json' },
      payload: '{',
    });
    expect(invalidToken.statusCode).toBe(401);
    expect(invalidToken.body).not.toContain('invalid-synthetic');
    for (const [contentType, body, expected] of [
      ['application/x-www-form-urlencoded', 'invalid=synthetic', 415],
      ['application/json', '{', 400],
    ] as const) {
      const response = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: 'Bearer synthetic-private-token', 'content-type': contentType },
        payload: body,
      });
      expect(response.statusCode).toBe(expected);
    }
    const initialize = await app.inject(
      rpc('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'synthetic', version: '1' },
      }),
    );
    expect(initialize.statusCode).toBe(200);
    expect(initialize.json()).toMatchObject({
      result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } },
    });
    const listed = await app.inject(rpc('tools/list'));
    expect(listed.statusCode).toBe(200);
    expect(listed.json<{ result: { tools: unknown[] } }>().result.tools).toHaveLength(7);
    expect(listed.body).not.toContain('synthetic-private-token');
    expect(
      (
        await app.inject({
          ...rpc('tools/call'),
          headers: { ...rpc('').headers, cookie: 'session=synthetic' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          ...rpc('tools/call'),
          headers: { ...rpc('').headers, origin: 'https://foreign.invalid' },
        })
      ).statusCode,
    ).toBe(403);
    revoked = true;
    expect(
      (await app.inject(rpc('tools/call', { name: 'valtally_connection', arguments: {} })))
        .statusCode,
    ).toBe(401);
    expect(calls).toBe(0);
  } finally {
    await app.close();
  }
});

it('selects disjoint import ranges without changing whole-file replay boundaries', async () => {
  const { addedImportFiles, validImportRanges, importFileRange } =
    await import('../../src/ingestion/identity.js');
  const first = { identity: 'a'.repeat(64), rows: 20, recordStart: 1, sourceRows: 1000 };
  const next = { ...first, recordStart: 21 };
  expect(addedImportFiles([next], [[first]])).toEqual(new Set([first.identity]));
  expect(addedImportFiles([{ ...next, rows: 100 }], [[first]])).toEqual(new Set([first.identity]));
  const invalidRanges = [
    { ...next, recordStart: 20 },
    { ...next, sourceRows: 1001 },
    { ...next, recordStart: 990 },
    { identity: next.identity, rows: next.rows, recordStart: next.recordStart },
  ];
  for (const range of invalidRanges) expect(() => addedImportFiles([range], [[first]])).toThrow();
  expect(validImportRanges([{ ...first, rows: 500 }])).toBe(true);
  expect(validImportRanges([{ ...first, rows: 501 }])).toBe(false);
  expect(validImportRanges([first, { rows: 1 }])).toBe(false);
  expect(
    validImportRanges([
      { ...first, rows: 300 },
      { ...next, rows: 201 },
    ]),
  ).toBe(false);
  expect(importFileRange({ row_count: 20 })).toEqual({ rows: 20 });
  expect(importFileRange({ row_count: 20, record_start: 21, source_row_count: 1000 })).toEqual({
    rows: 20,
    recordStart: 21,
    sourceRows: 1000,
  });
  expect(() => addedImportFiles([first], [[first]])).toThrow();
  const full = { identity: first.identity, rows: 1000 };
  expect(() => addedImportFiles([next], [[full]])).toThrow();
  expect(() => addedImportFiles([full], [[first]])).toThrow();
  expect(addedImportFiles([full], [[full]])).toEqual(new Set());
  const other = { identity: 'b'.repeat(64), rows: 3 };
  expect(addedImportFiles([full, other], [[full]])).toEqual(new Set([other.identity]));
  expect(() => addedImportFiles([other], [[full]])).toThrow();
});

it('publishes the complete explicit MCP user API inventory without credential inputs', () => {
  const tools = apiTools.tools();
  const expected = [
    ...MCP_OPERATIONS.map(([id]) => `valtally_${id}`),
    'valtally_applyJournalTransactionEdit',
    'valtally_applyJournalTransferEdit',
  ];
  expect(tools.map((tool) => tool.name).sort()).toEqual(expected.sort());
  for (const [id, , , mode] of MCP_OPERATIONS) {
    const tool = tools.find((t) => t.name === `valtally_${id}`)!;
    if (mode === 'browser') expect(tool.inputSchema.properties).toEqual({});
    if (mode === 'commit')
      expect(Object.keys(tool.inputSchema.properties!)).toEqual(['preview_handle', 'confirmed']);
    // The routing space is always grant-bound. A report preset carries its own
    // space identity inside the body, where the handler checks and projects it.
    expect(JSON.stringify(tool.inputSchema.properties!['params'] ?? {})).not.toContain(
      '"space_id"',
    );
  }
});

it('publishes a bounded property ownership selection with confirmed writes', () => {
  const schema = apiTools.tools().find((t) => t.name === 'valtally_setPropertyOwners')?.inputSchema;
  expect(schema?.properties).toMatchObject({
    body: { properties: { person_ids: { type: 'array', maxItems: 16, uniqueItems: true } } },
    confirmed: { type: 'boolean' },
  });
  expect(schema?.required).toContain('confirmed');
});

it('requires confirmation and rejects arbitrary headers, routes and spaces before dispatch', async () => {
  for (const [name, args] of [
    ['valtally_commitTransfer', { preview_handle: randomUUID() }],
    ['valtally_getAccount', { params: { account_id: randomUUID(), space_id: randomUUID() } }],
    [
      'valtally_createCategory',
      {
        confirmed: true,
        body: { name: 'Synthetic', direction: 'expense' },
        headers: { authorization: 'synthetic-private' },
      },
    ],
    ['valtally_issuePersonalAccessToken', { token: 'synthetic-private' }],
    ['valtally_unknown', {}],
  ] as const)
    expect((await apiTools.call(mcpIdentity, name, args)).isError).toBe(true);
  mcpPrincipal.canWrite = false;
  try {
    await expect(
      apiTools.call(mcpIdentity, 'valtally_createCategory', {
        confirmed: true,
        body: { name: 'Synthetic', direction: 'expense' },
        headers: { 'idempotency-key': randomUUID() },
      }),
    ).rejects.toThrow('insufficient_scope');
    const browser = await apiTools.call(mcpIdentity, 'valtally_issuePersonalAccessToken', {});
    expect(JSON.stringify(browser)).toContain('browser_action_required');
  } finally {
    mcpPrincipal.canWrite = true;
  }
});

it('turns an injected handler failure into a rejected grant transaction', async () => {
  mcpRolledBack = false;
  const response = await apiTools.call(mcpIdentity, 'valtally_createCategory', {
    confirmed: true,
    body: { name: 'Synthetic', direction: 'expense' },
    headers: { 'idempotency-key': randomUUID() },
  });
  expect(response.isError).toBe(true);
  expect(mcpRolledBack).toBe(true);
  expect(JSON.stringify(response)).not.toContain('Smoke must');
  const forged = await server.inject({
    url: `/api/v1/spaces/${mcpPrincipal.financialSpaceId}/accounts`,
    headers: { 'x-mcp-actor': mcpPrincipal.actorId, 'x-mcp-connection': mcpPrincipal.connectionId },
  });
  expect(forged.statusCode).toBe(401);
});

it('binds delegation to one exact request and expires inherited async authority', async () => {
  const app = Fastify();
  let late: (() => unknown) | undefined;
  let resolveLate: (() => void) | undefined;
  let latePromise: Promise<void> | undefined;
  app.addHook('onRequest', async (request) => {
    bindDelegation(request);

    return Promise.resolve();
  });
  app.get('/selected', { schema: { operationId: 'syntheticRead' } }, async (request) => {
    expect(delegation(request)?.principal.actorId).toBe(mcpPrincipal.actorId);
    latePromise = new Promise<void>((resolve) => {
      resolveLate = resolve;
    }).then(() => {
      expect(() => delegation()).toThrow('invalid_delegation');
    });
    late = () => resolveLate!();
    const nested = await app.inject('/selected');
    expect(nested.statusCode).toBe(500);
    return { ok: true };
  });
  app.get('/other', () => ({ ok: true }));
  try {
    await app.ready();
    const input = {
      trx: unavailable<
        import('kysely').Transaction<import('../../src/database.js').DatabaseSchema>
      >(),
      principal: mcpPrincipal,
      operationId: 'syntheticRead',
      method: 'GET',
      url: '/selected',
    };
    const wrong = await withDelegation(input, () => app.inject('/other'));
    expect(wrong.statusCode).toBe(500);
    const valid = await withDelegation(input, () => app.inject('/selected'));
    expect(valid.statusCode).toBe(200);
    expect(delegation()).toBeUndefined();
    late!();
    await latePromise;
  } finally {
    await app.close();
  }
});

it('dispatches ordinary account modules and keeps credential inventories in the browser', async () => {
  pluginActors.length = 0;
  const modules = await apiTools.call(mcpIdentity, 'valtally_listAccountPlugins', {});
  expect(modules.isError).not.toBe(true);
  expect(JSON.stringify(modules)).toContain('calendar');
  const calls = pluginActors.length;
  expect(calls).toBeGreaterThan(0);
  for (const name of ['listBankProviderCredentials', 'listPersonalAccessTokens']) {
    const result = await apiTools.call(mcpIdentity, 'valtally_' + name, {});
    expect(JSON.stringify(result)).toContain('browser_action_required');
  }
  expect(pluginActors).toHaveLength(calls);
  expect(new Set(pluginActors)).toEqual(new Set([mcpPrincipal.actorId]));
});

it('protects billing mutations and paid plugin routes while preserving signed raw webhooks', async () => {
  const actor = randomUUID();
  const financialSpaceId = randomUUID();
  const pluginUrl = `/api/v1/spaces/${financialSpaceId}/plugins/synthetic-paid/status`;
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createDriver: () => new DummyDriver(),
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (database) => new PostgresIntrospector(database),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  let pro = false;
  let checkouts = 0;
  let events = 0;
  const billing = {
    supportsAccountDeletion: false,
    accountDeletion: () =>
      Promise.resolve({
        assertAccountDeletion: () => {
          return Promise.reject(new Error('Smoke must not contact billing providers'));
        },
        deleteCustomer: () => {
          return Promise.reject(new Error('Smoke must not erase billing customers'));
        },
      }),
    priceId: 'price_synthetic',
    isPro: async () => Promise.resolve(pro),
    read: async () =>
      Promise.resolve({
        configured: true,
        mode: 'test',
        plan: pro ? 'pro' : 'free',
        status: 'none',
        paid_until: null,
        cancel_at_period_end: false,
        can_manage: false,
        price: { id: 'price_synthetic', amount: '50', currency: 'EUR', interval: 'year' },
      }),
    checkout: async (owner: string, locale?: 'en' | 'ru' | 'fr') => {
      expect(owner).toBe(actor);
      if (checkouts === 1) expect(locale).toBe('fr');
      checkouts++;
      return Promise.resolve('https://checkout.stripe.com/synthetic');
    },
    portal: async () => Promise.resolve('https://billing.stripe.com/synthetic'),
    refresh: async () => billing.read(actor),
    webhook: async (
      raw: Buffer,
      headers: Readonly<Record<string, string | string[] | undefined>> | string,
    ) => {
      const signature = typeof headers === 'string' ? headers : headers['stripe-signature'];
      expect(raw.toString()).toBe('{ "synthetic": true }');
      if (signature !== 'synthetic-valid') throw new Error('billing_signature_invalid');
      events++;

      return Promise.resolve();
    },
  } as import('../../src/access/billing.js').BillingService;
  const app = buildServer({
    ...baseOptions,
    db,
    spaces: { isMember: () => Promise.resolve(true) } as unknown as ServerOptions['spaces'],
    billing,
    localPlugins: [optionalPlugin],
    pluginAccess: {
      read: () => Promise.resolve(emptyPluginAccess(pro)),
      readInContext: () => Promise.resolve(emptyPluginAccess(pro)),
    },
    access: {
      authenticate: async (token: string) =>
        Promise.resolve(
          token === actor
            ? {
                userId: actor,
                sessionId: actor,
                csrfTokenHash: createHash('sha256').update('synthetic-csrf').digest('hex'),
              }
            : undefined,
        ),
    } as unknown as ServerOptions['access'],
  });
  const cookies = { '__Host-valtally_session': actor, '__Host-valtally_csrf': 'synthetic-csrf' };
  const headers = {
    host: 'synthetic.invalid',
    origin: 'https://synthetic.invalid',
    'x-valtally-csrf': 'synthetic-csrf',
  };
  try {
    expect((await app.inject('/api/v1/billing')).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/v1/billing', cookies })).json()).toMatchObject({
      plan: 'free',
    });
    expect(
      (await app.inject({ method: 'POST', url: '/api/v1/billing/checkout', cookies, payload: {} }))
        .statusCode,
    ).toBe(403);
    expect(checkouts).toBe(0);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/billing/checkout',
          cookies,
          headers,
          payload: { customer: 'foreign' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/billing/checkout',
          cookies,
          headers,
          payload: {},
        })
      ).statusCode,
    ).toBe(200);
    expect(checkouts).toBe(1);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/billing/checkout',
          cookies,
          headers,
          payload: { locale: 'fr' },
        })
      ).statusCode,
    ).toBe(200);
    expect(checkouts).toBe(2);
    expect((await app.inject({ url: pluginUrl, cookies })).statusCode).toBe(403);
    pro = true;
    expect((await app.inject({ url: pluginUrl, cookies })).json()).toEqual({
      actorId: actor,
      financialSpaceId,
    });
    pro = false;
    expect((await app.inject({ url: pluginUrl, cookies })).statusCode).toBe(403);
    const webhook = {
      method: 'POST' as const,
      url: '/api/v1/billing/webhook',
      payload: '{ "synthetic": true }',
      headers: { 'content-type': 'application/json', 'stripe-signature': 'synthetic-valid' },
    };
    expect((await app.inject({ ...webhook, cookies })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          ...webhook,
          headers: { ...webhook.headers, 'stripe-signature': 'invalid' },
        })
      ).statusCode,
    ).toBe(400);
    expect(events).toBe(0);
    expect((await app.inject(webhook)).statusCode).toBe(200);
    expect(events).toBe(1);
  } finally {
    await app.close();
    await db.destroy();
  }
});

it('protects account erasure and ownership transfer before any database access', async () => {
  expect((await server.inject('/api/v1/auth/account/deletion')).statusCode).toBe(401);
  for (const request of [
    {
      method: 'DELETE' as const,
      url: '/api/v1/auth/account',
      payload: { confirmation: 'delete-account' },
    },
    {
      method: 'POST' as const,
      url: `/api/v1/spaces/${randomUUID()}/ownership`,
      payload: { successor_user_id: randomUUID() },
    },
  ]) {
    expect(
      (await server.inject({ ...request, headers: { authorization: 'Bearer synthetic' } }))
        .statusCode,
    ).toBe(401);
    const crossed = await server.inject({
      ...request,
      headers: { host: 'synthetic.invalid', origin: 'https://other.invalid' },
    });
    expect(crossed.statusCode).toBe(403);
    const unconfirmed = await server.inject({
      ...request,
      headers: { host: 'synthetic.invalid', origin: 'https://synthetic.invalid' },
    });
    expect(unconfirmed.statusCode).toBe(403);
  }
});

it('projects delegated report presets to the grant and preserves other spaces on replacement', async () => {
  const foreign = {
    id: randomUUID(),
    space_id: randomUUID(),
    name: 'Foreign',
    period: 'month' as const,
    filters: {},
  };
  const own = {
    ...foreign,
    id: randomUUID(),
    space_id: mcpPrincipal.financialSpaceId,
    name: 'Own',
    settings: {
      mode: 'income',
      chart: 'trend',
      presentation: 'matrix',
      interval: 'quarter',
      sort: 'name',
      search: 'Synthetic',
      comparison: 'year',
      elapsed: true,
    },
    filters: { account_ids: [randomUUID(), randomUUID()].join(','), exclude_tag_ids: randomUUID() },
  };
  let stored = {
    uiLocale: 'en' as 'en' | 'ru' | 'fr' | null,
    version: 1,
    reportPresets: [foreign, own],
  };
  let writes = 0;
  const app = buildServer({
    ...baseOptions,
    preferences: {
      read: () => Promise.resolve(stored),
      write: (_actor, locale, version, _items, _features, presets) => {
        if (version !== stored.version)
          return Promise.resolve({ ok: false, failure: 'precondition_failed' });
        writes++;
        stored = {
          ...stored,
          uiLocale: locale,
          version: stored.version + 1,
          ...(presets === undefined
            ? {}
            : { reportPresets: [...presets] as typeof stored.reportPresets }),
        };
        return Promise.resolve({ ok: true, preferences: stored });
      },
    },
  });
  try {
    await app.ready();
    const request = (method: 'GET' | 'PUT', payload?: object, version = stored.version) =>
      withDelegation(
        {
          trx: unavailable(),
          principal: mcpPrincipal,
          operationId: method === 'GET' ? 'getPreferences' : 'updatePreferences',
          method,
          url: '/api/v1/preferences',
        },
        () =>
          app.inject({
            method,
            url: '/api/v1/preferences',
            headers: { 'if-match': `"${version}"` },
            ...(payload ? { payload } : {}),
          }),
      );
    expect((await request('GET')).json<{ report_presets: unknown[] }>().report_presets).toEqual([
      own,
    ]);
    expect((await request('PUT', { ui_locale: 'en', report_presets: [foreign] })).statusCode).toBe(
      403,
    );
    expect(
      (await request('PUT', { ui_locale: 'en', report_presets: [{ ...own, id: foreign.id }] }))
        .statusCode,
    ).toBe(403);
    expect(writes).toBe(0);
    const expanded = {
      ...own,
      name: 'Expanded',
      settings: { ...own.settings, show_all_categories: true },
    };
    const saved = await request('PUT', {
      ui_locale: 'en',
      report_presets: [expanded],
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json<{ report_presets: unknown[] }>().report_presets).toEqual([expanded]);
    expect(stored.reportPresets).toEqual([foreign, expanded]);
    expect((await request('PUT', { ui_locale: 'en', report_presets: [] }, 1)).statusCode).toBe(412);
    expect(
      (await request('PUT', { ui_locale: 'fr' })).json<{ report_presets: unknown[] }>()
        .report_presets,
    ).toEqual([expanded]);
    expect(
      (await request('PUT', { ui_locale: 'ru', report_presets: [] })).json<{
        report_presets: unknown[];
      }>().report_presets,
    ).toEqual([]);
    expect(stored.reportPresets).toEqual([foreign]);
  } finally {
    await app.close();
  }
});

it('publishes bounded bulk export, session, verification and correction contracts', () => {
  const tools = apiTools.tools();
  const input = (name: string) =>
    tools.find((tool) => tool.name === `valtally_${name}`)!.inputSchema;
  const exported = input('exportJournal').properties!['query'] as {
    properties: { limit: { pattern: string } };
  };
  expect(new RegExp(exported.properties.limit.pattern).test('1000')).toBe(true);
  expect(new RegExp(exported.properties.limit.pattern).test('1001')).toBe(false);
  expect(input('previewImportPromotion').properties!['refresh']).toEqual({
    type: 'boolean',
    const: true,
  });
  for (const name of [
    'createImportSession',
    'reviseImportDecisions',
    'commitJournalCorrectionBatch',
  ])
    expect(input(name).required).toContain('confirmed');
  expect(input('verifyImportResults').properties!['confirmed']).toBeUndefined();
});

it('accepts alphabetic category-tree pages without changing identity or manual ordering', async () => {
  const path = '/api/v1/spaces/10000000-0000-4000-8000-000000000001/categories?order=';
  for (const order of ['alphabetical', 'id', 'manual'])
    expect((await server.inject(path + order)).statusCode).toBe(401);
  expect((await server.inject(path + 'unknown')).statusCode).toBe(400);
});

it('preserves directory order and cursor eligibility after ranking category suggestions', async () => {
  const { readEntryChoices } = await import('../../src/ledger/entry-choices.js');
  const ids = ['ffffffff-ffff-4fff-8fff-ffffffffffff', '00000000-0000-4000-8000-000000000001'];
  const rows = [
    {
      id: ids[0],
      name: 'Alpha',
      category_name: 'Alpha',
      depth: 1,
      uses: '0',
      last_used: null,
      section: 'matches',
      position: '1',
      after_cursor: true,
    },
    {
      id: ids[1],
      name: 'Alpha › Child',
      category_name: 'Child',
      depth: 2,
      uses: '0',
      last_used: null,
      section: 'matches',
      position: '2',
      after_cursor: true,
    },
  ];
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  connection.executeQuery = <R>(query: import('kysely').CompiledQuery) =>
    Promise.resolve({
      rows: (query.sql.includes('WITH usage AS MATERIALIZED') ? rows : []) as R[],
    });
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (d) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  try {
    const page = await db.transaction().execute((trx) =>
      readEntryChoices(trx, randomUUID(), {
        kind: 'expense',
        limit: 1,
        cursor: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      }),
    );
    expect(page.matches.map((row) => row.id)).toEqual([ids[0]]);
    expect(page.next_cursor).toBe(ids[0]);
    expect(page.matches[0]).toEqual({
      id: ids[0],
      name: 'Alpha',
      category_name: 'Alpha',
      depth: 1,
      uses: '0',
      last_used: null,
      section: 'matches',
    });
  } finally {
    await db.destroy();
  }
});

it('forwards crypto journal, grouped review and sender services through the deployed buildServer boundary', async () => {
  const actor = randomUUID(),
    space = randomUUID(),
    connection = randomUUID(),
    journal = randomUUID(),
    csrf = 'synthetic-csrf';
  const transaction = {
    id: 'synthetic-deposit',
    source_id: 'synthetic',
    chain: 'exchange:kucoin',
    hash: null,
    block_number: null,
    block_hash: null,
    occurred_at: '2026-10-01T00:00:00.000Z',
    status: 'confirmed',
    kind: 'transfer',
    transfers: [],
    trades: [],
    rewards: [],
    fees: [],
  };
  const preview = vi.fn().mockResolvedValue({
    transaction,
    revision: 1,
    ledger_version: '0',
    effective_date: '2026-10-01',
    supported: false,
    source_asset: null,
    imported_journal_entry_id: null,
  });
  const apply = vi.fn().mockResolvedValue({ journal_entry_id: journal });
  const lookup = vi.fn().mockResolvedValue({ status: 'unsupported', network: null, sender: null });
  const reviewSnapshot = {
    ledger_version: '0',
    settings_version: 1,
    timezone: 'UTC',
    items: [],
    next_cursor: null,
    sync_failed: false,
    history_incomplete: false,
  };
  const reviewSettings = {
    id: connection,
    name: 'Synthetic exchange',
    version: 1,
    sync_interval_hours: null,
    last_synced_at: null,
    sync_failed: false,
    history_incomplete: false,
    history_supported: true,
    assets: [],
    next_cursor: null,
  };
  const readReview = vi.fn().mockResolvedValue(reviewSnapshot);
  const readReviewSettings = vi.fn().mockResolvedValue(reviewSettings);
  const configureReview = vi.fn().mockResolvedValue({ version: 2 });
  const applyReview = vi.fn().mockResolvedValue({ id: connection });
  const services = {
    cryptoReview: {
      read: readReview,
      settings: readReviewSettings,
      configure: configureReview,
      apply: applyReview,
    } satisfies import('../../src/ingestion/crypto/review.js').CryptoReviewService,
    cryptoConnections:
      {} as import('../../src/ingestion/crypto/connections.js').CryptoConnectionsService,
    cryptoImport: {
      preview,
      apply,
    } as import('../../src/ingestion/crypto/import.js').CryptoImportService,
    cryptoSender: {
      lookup,
    } as import('../../src/ingestion/crypto/sender-cache.js').CryptoSenderCache,
  };
  const app = buildServer({
    ...baseOptions,
    pluginPreferences: {
      ...baseOptions.pluginPreferences,
      read: () => Promise.resolve(new Map([['crypto', { enabled: true, version: 1 }]])),
    },
    ...services,
    access: {
      authenticate: () =>
        Promise.resolve({
          userId: actor,
          sessionId: actor,
          csrfTokenHash: createHash('sha256').update(csrf).digest('hex'),
        }),
    } as unknown as ServerOptions['access'],
  });
  const cookies = { '__Host-valtally_session': 'synthetic-session', '__Host-valtally_csrf': csrf },
    headers = { host: 'localhost', origin: 'http://localhost', 'x-valtally-csrf': csrf },
    root = `/api/v1/spaces/${space}/crypto-connections/${connection}`;
  try {
    const rejectedSender = await app.inject({
      method: 'POST',
      url: `${root}/sender`,
      cookies,
      headers: { host: 'localhost', origin: 'http://localhost' },
      payload: { transaction_id: 'synthetic-deposit' },
    });
    expect(rejectedSender.statusCode).toBe(403);
    expect(lookup).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    const reviewApproval = {
      ledger_version: '0',
      settings_version: 1,
      timezone: 'UTC',
      reviewed: true,
      decisions: [{ transaction_id: 'synthetic-deposit', revision: 1, kind: 'skip' }],
    };
    const owner = { actorId: actor, sessionId: actor, financialSpaceId: space };
    const configuration = { expected_version: 1, sync_interval_hours: null };
    for (const [method, suffix, payload] of [
      ['PUT', '/review-settings', configuration],
      ['POST', '/review', reviewApproval],
    ] as const) {
      const rejected = await app.inject({
        method,
        url: root + suffix,
        cookies,
        headers: {
          host: 'localhost',
          origin: 'http://localhost',
          'idempotency-key': 'synthetic-review',
        },
        payload,
      });
      expect(rejected.statusCode).toBe(403);
    }
    expect(configureReview).not.toHaveBeenCalled();
    expect(applyReview).not.toHaveBeenCalled();
    const settings = await app.inject({
      url: `${root}/review-settings?cursor=synthetic-asset`,
      cookies,
    });
    expect(settings.statusCode).toBe(200);
    expect(settings.json()).toEqual(reviewSettings);
    expect(readReviewSettings).toHaveBeenCalledWith(owner, connection, 'synthetic-asset');
    const reviewQuery = {
      transaction_id: 'synthetic-deposit',
      fee_basis: 'separate',
      match_component_id: 'principal',
      matches_offset: '10',
    };
    const review = await app.inject({
      url: `${root}/review?${new URLSearchParams(reviewQuery).toString()}`,
      cookies,
    });
    expect(review.statusCode).toBe(200);
    expect(review.json()).toEqual(reviewSnapshot);
    expect(readReview).toHaveBeenCalledWith(owner, connection, reviewQuery);
    const configured = await app.inject({
      method: 'PUT',
      url: `${root}/review-settings`,
      cookies,
      headers,
      payload: configuration,
    });
    expect(configured.statusCode).toBe(200);
    expect(configured.json()).toEqual({ version: 2 });
    expect(configureReview).toHaveBeenCalledWith(owner, connection, configuration);
    const confirmed = await app.inject({
      method: 'POST',
      url: `${root}/review`,
      cookies,
      headers: { ...headers, 'idempotency-key': 'synthetic-review' },
      payload: reviewApproval,
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json()).toEqual({ id: connection });
    expect(applyReview).toHaveBeenCalledWith(
      { ...owner, idempotencyKey: 'synthetic-review' },
      connection,
      reviewApproval,
    );
    const reviewed = await app.inject({
      url: `${root}/import-preview?transaction_id=synthetic-deposit`,
      cookies,
    });
    expect(reviewed.statusCode).toBe(200);
    expect(preview).toHaveBeenCalledWith(
      { actorId: actor, sessionId: actor, financialSpaceId: space },
      connection,
      'synthetic-deposit',
    );
    const imported = await app.inject({
      method: 'POST',
      url: `${root}/import`,
      cookies,
      headers: { ...headers, 'idempotency-key': 'synthetic-import' },
      payload: {
        transaction_id: 'synthetic-deposit',
        revision: 1,
        ledger_version: '0',
        effective_date: '2026-10-01',
        kind: 'income',
        account_id: randomUUID(),
        asset_id: randomUUID(),
        category_id: randomUUID(),
        reviewed: true,
        mapping_confirmed: true,
      },
    });
    expect(imported.statusCode).toBe(201);
    expect(imported.json()).toEqual({ journal_entry_id: journal });
    expect(apply.mock.calls[0]?.[0]).toMatchObject({
      actorId: actor,
      sessionId: actor,
      financialSpaceId: space,
      idempotencyKey: 'synthetic-import',
    });
    const sender = await app.inject({
      method: 'POST',
      url: `${root}/sender`,
      cookies,
      headers,
      payload: { transaction_id: 'synthetic-deposit' },
    });
    expect(sender.statusCode).toBe(200);
    expect(lookup).toHaveBeenCalledWith(
      { actorId: actor, sessionId: actor, financialSpaceId: space },
      connection,
      'synthetic-deposit',
    );
    const delegatedRequest = (
      operationId: string,
      method: 'GET' | 'POST',
      suffix: string,
      payload?: object,
    ) =>
      withDelegation(
        {
          trx: unavailable(),
          principal: { ...mcpPrincipal, actorId: actor, financialSpaceId: space },
          operationId,
          method,
          url: root + suffix,
        },
        () =>
          app.inject({
            method,
            url: root + suffix,
            headers: { 'idempotency-key': 'delegated-import' },
            ...(payload ? { payload } : {}),
          }),
      );
    expect(
      (
        await delegatedRequest(
          'previewCryptoTransactionImport',
          'GET',
          '/import-preview?transaction_id=synthetic-deposit',
        )
      ).statusCode,
    ).toBe(200);
    expect(preview).toHaveBeenLastCalledWith(
      { actorId: actor, financialSpaceId: space, sessionId: undefined },
      connection,
      'synthetic-deposit',
    );
    expect(
      (
        await delegatedRequest('importCryptoTransaction', 'POST', '/import', {
          transaction_id: 'synthetic-deposit',
          revision: 1,
          ledger_version: '0',
          effective_date: '2026-10-01',
          kind: 'income',
          account_id: randomUUID(),
          asset_id: randomUUID(),
          category_id: randomUUID(),
          reviewed: true,
          mapping_confirmed: true,
        })
      ).statusCode,
    ).toBe(201);
    expect(apply.mock.lastCall?.[0]).toEqual({
      actorId: actor,
      financialSpaceId: space,
      sessionId: undefined,
      idempotencyKey: 'delegated-import',
    });
    expect(
      (
        await delegatedRequest('lookupCryptoTransactionSender', 'POST', '/sender', {
          transaction_id: 'synthetic-deposit',
        })
      ).statusCode,
    ).toBe(200);
    expect(lookup).toHaveBeenLastCalledWith(
      { actorId: actor, financialSpaceId: space, sessionId: undefined },
      connection,
      'synthetic-deposit',
    );
  } finally {
    await app.close();
  }
});

it('requires live administrator authority for administrative plugin HTTP and app surfaces', async () => {
  const { registerPluginHost } = await import('../../src/plugins/host.js');
  const { pluginSettingsRoutes } = await import('../../src/http/plugins.js');
  let administrator = false;
  let authorityUnavailable = false;
  let enabled = true;
  const app = Fastify();
  for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
  const plugin = {
    manifest: {
      id: 'synthetic-admin',
      name: 'Synthetic admin',
      description: '',
      version: '1.0.0',
      sdkVersion: 1 as const,
      defaultEnabled: true,
    },
    source: 'bundled' as const,
    administratorOnly: true,
    app: 'export const synthetic = true;',
    setup: ({ http }: import('../../src/plugins/sdk.js').PluginApi) => {
      http.get('/synthetic-admin', () => ({ ok: true }));
    },
  };
  const auth = {
    owner: (request: import('fastify').FastifyRequest) =>
      request.headers['x-synthetic-actor'] as string | undefined,
    bearer: () => undefined,
    administrator: () => {
      if (authorityUnavailable) return Promise.reject(new Error('synthetic directory outage'));
      return Promise.resolve(administrator);
    },
  };
  const preferences = {
    read: () => Promise.resolve(new Map([['synthetic-admin', { enabled, version: 1 }]])),
    write: vi.fn(() => Promise.resolve({ enabled: true, version: 2 })),
  };
  const pluginAccess = {
    ...baseOptions.pluginAccess,
    read: () =>
      Promise.resolve({
        ...emptyPluginAccess(true),
        policies: new Map([
          ['synthetic-admin', { requires_pro: true, restricted: true, version: 1 }],
        ]),
        grants: new Map([['synthetic-admin', { allowed: true, version: 1 }]]),
      }),
  };
  pluginSettingsRoutes(
    app,
    [plugin],
    preferences,
    auth.owner,
    undefined,
    pluginAccess,
    auth.administrator,
  );
  registerPluginHost(
    app,
    [plugin],
    preferences,
    {
      pluginAccess,
    } as unknown as import('../../src/http/api.js').ApiOptions,
    auth,
  );
  const request = (url: string) =>
    app.inject({ url, headers: { 'x-synthetic-actor': 'ordinary' } });
  try {
    expect((await app.inject('/synthetic-admin')).statusCode).toBe(401);
    expect((await request('/plugins')).json()).toEqual({ plugins: [] });
    const toggle = () =>
      app.inject({
        method: 'PUT',
        url: '/plugins/synthetic-admin',
        headers: { 'x-synthetic-actor': 'ordinary', 'if-match': '"1"' },
        payload: { enabled: true },
      });
    expect((await toggle()).statusCode).toBe(404);
    expect(preferences.write).not.toHaveBeenCalled();
    administrator = true;
    expect((await request('/plugins')).json<{ plugins: unknown[] }>().plugins).toHaveLength(1);
    expect((await toggle()).statusCode).toBe(200);
    authorityUnavailable = true;
    for (const url of ['/plugins', '/synthetic-admin', '/plugins/synthetic-admin/app.js'])
      expect((await request(url)).statusCode).toBe(500);
    expect((await toggle()).statusCode).toBe(500);
    expect(preferences.write).toHaveBeenCalledTimes(1);
    authorityUnavailable = false;
    expect((await request('/plugins')).json<{ plugins: unknown[] }>().plugins).toHaveLength(1);
    administrator = false;
    expect((await request('/plugins')).json()).toEqual({ plugins: [] });
    for (const url of ['/synthetic-admin', '/plugins/synthetic-admin/app.js']) {
      expect((await request(url)).statusCode).toBe(404);
      administrator = true;
      expect((await request(url)).statusCode).toBe(200);
      enabled = false;
      expect((await request(url)).statusCode).toBe(404);
      enabled = true;
      administrator = false;
      expect((await request(url)).statusCode).toBe(404);
    }
  } finally {
    await app.close();
  }
});

it('classifies every published user operation and gives secret workflows browser-only tools', async () => {
  const { readFile } = await import('node:fs/promises');
  const spec = JSON.parse(
    await readFile(new URL('../../../../openapi/valtally-v1.json', import.meta.url), 'utf8'),
  ) as { paths: Record<string, Record<string, { operationId?: string }>> };
  const callbacks = new Set([
    'completeIdentitySignIn',
    'identityBackchannelLogout',
    'receiveBillingWebhook',
  ]);
  const userOperations = Object.values(spec.paths)
    .flatMap((path) => Object.values(path))
    .flatMap((operation) =>
      operation.operationId && !callbacks.has(operation.operationId)
        ? [`valtally_${operation.operationId}`]
        : [],
    );
  expect(
    apiTools
      .tools()
      .map((tool) => tool.name)
      .sort(),
  ).toEqual(
    [
      ...userOperations,
      'valtally_applyJournalTransactionEdit',
      'valtally_applyJournalTransferEdit',
    ].sort(),
  );
  for (const id of [
    'createCryptoConnection',
    'revokeCryptoConnection',
    'setServerIntegration',
    'inviteSpaceMember',
    'revokeSpaceMember',
    'deleteCurrentAccount',
  ]) {
    const tool = apiTools.tools().find((candidate) => candidate.name === `valtally_${id}`)!;
    expect(tool.inputSchema.properties).toEqual({});
    const result = await apiTools.call(mcpIdentity, tool.name, {});
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).toContain('browser_action_required');
    expect(JSON.stringify(result)).not.toContain('undefined');
    if (id === 'revokeSpaceMember') expect(JSON.stringify(result)).toContain('/settings#access');
  }
  const { mcpSkill } = await import('../../src/mcp/skill.js');
  const skill = mcpSkill('https://synthetic.invalid/mcp');
  expect(skill).not.toContain('all 120 user API operations');
  expect(skill).toContain('valtally_previewItemizedTransaction');
  expect(skill).toContain('valtally_listCryptoConnections');
});

it('executes crypto data tools under the grant and denies writes without write authority', async () => {
  const list = vi.fn().mockResolvedValue({ items: [], next_cursor: null });
  const sync = vi.fn().mockResolvedValue({});
  const configure = vi.fn().mockResolvedValue({ version: 2 });
  const app = buildServer({
    ...baseOptions,
    pluginPreferences: {
      ...baseOptions.pluginPreferences,
      read: () => Promise.resolve(new Map([['crypto', { enabled: true, version: 1 }]])),
    },
    cryptoConnections: { list, sync } as unknown as ServerOptions['cryptoConnections'],
    cryptoReview: { configure } as unknown as ServerOptions['cryptoReview'],
  });
  let writable = true;
  const tools = createMcpApiTools(
    app,
    {
      async authorize(_identity, write, run) {
        if (write && !writable) throw new AiConnectionFailure('insufficient_scope');
        return run(unavailable(), { ...mcpPrincipal, canWrite: writable });
      },
    },
    unavailable(),
    'https://synthetic.invalid',
    'financial',
  );
  try {
    await app.ready();
    const result = await tools.call(mcpIdentity, 'valtally_listCryptoConnections', {});
    expect(result.isError).not.toBe(true);
    expect(list).toHaveBeenCalledWith(
      { actorId: mcpPrincipal.actorId, financialSpaceId: mcpPrincipal.financialSpaceId },
      undefined,
    );
    const connection = randomUUID();
    const change = {
      params: { connection_id: connection },
      body: { expected_version: 1, sync_interval_hours: 24 },
      confirmed: true,
    };
    expect(
      (await tools.call(mcpIdentity, 'valtally_setCryptoReviewSettings', change)).isError,
    ).not.toBe(true);
    expect(configure).toHaveBeenCalledWith(
      { actorId: mcpPrincipal.actorId, financialSpaceId: mcpPrincipal.financialSpaceId },
      connection,
      change.body,
    );
    writable = false;
    await expect(
      tools.call(mcpIdentity, 'valtally_setCryptoReviewSettings', change),
    ).rejects.toThrow('insufficient_scope');
    expect(configure).toHaveBeenCalledTimes(1);
    await expect(
      tools.call(mcpIdentity, 'valtally_syncCryptoConnection', {
        params: { connection_id: connection },
        body: { mode: 'incremental' },
        confirmed: true,
      }),
    ).rejects.toThrow('insufficient_scope');
    expect(sync).not.toHaveBeenCalled();
    const wrongSpace = randomUUID();
    const response = await withDelegation(
      {
        trx: unavailable(),
        principal: mcpPrincipal,
        operationId: 'listCryptoConnections',
        method: 'GET',
        url: `/api/v1/spaces/${wrongSpace}/crypto-connections`,
      },
      () => app.inject(`/api/v1/spaces/${wrongSpace}/crypto-connections`),
    );
    expect(response.statusCode).toBe(404);
    expect(list).toHaveBeenCalledTimes(1);
    expect(
      (
        await app.inject({
          url: `/api/v1/spaces/${mcpPrincipal.financialSpaceId}/crypto-connections`,
          headers: { authorization: 'Bearer synthetic' },
        })
      ).statusCode,
    ).toBe(401);
  } finally {
    await app.close();
  }
});

it('reads and conditionally updates persistent appearance through delegated preferences', async () => {
  const appearance = { mode: 'dark', theme: 'indigo', layout: 'summary-first' } as const;
  const stored = { uiLocale: 'en' as const, appearance, version: 2 };
  const write = vi.fn(() => Promise.resolve({ ok: true as const, preferences: stored }));
  const app = buildServer({
    ...baseOptions,
    preferences: { read: () => Promise.resolve(stored), write },
  });
  try {
    await app.ready();
    const request = (method: 'GET' | 'PUT', payload?: object) =>
      withDelegation(
        {
          trx: unavailable(),
          principal: mcpPrincipal,
          operationId: method === 'GET' ? 'getPreferences' : 'updatePreferences',
          method,
          url: '/api/v1/preferences',
        },
        () =>
          app.inject({
            method,
            url: '/api/v1/preferences',
            headers: { 'if-match': '"1"' },
            ...(payload ? { payload } : {}),
          }),
      );
    expect((await request('GET')).json<{ appearance: unknown }>().appearance).toEqual(appearance);
    const updated = await request('PUT', { ui_locale: 'en', appearance });
    expect(updated.statusCode).toBe(200);
    expect(updated.headers.etag).toBe('"2"');
    expect(updated.json<{ appearance: unknown }>().appearance).toEqual(appearance);
    expect(write).toHaveBeenLastCalledWith(
      mcpPrincipal.actorId,
      'en',
      1,
      undefined,
      {},
      undefined,
      appearance,
    );
    expect(
      (await request('PUT', { ui_locale: 'en', appearance: { ...appearance, theme: 'untrusted' } }))
        .statusCode,
    ).toBe(400);
    expect(write).toHaveBeenCalledTimes(1);
    expect((await request('PUT', { ui_locale: 'en', appearance: null })).statusCode).toBe(200);
    expect(write).toHaveBeenLastCalledWith(
      mcpPrincipal.actorId,
      'en',
      1,
      undefined,
      {},
      undefined,
      null,
    );
    expect((await request('PUT', { ui_locale: 'en' })).statusCode).toBe(200);
    expect(write).toHaveBeenLastCalledWith(
      mcpPrincipal.actorId,
      'en',
      1,
      undefined,
      {},
      undefined,
      undefined,
    );
  } finally {
    await app.close();
  }
});

it('binds crypto domain authority to the current request transaction, actor, space and write grant', async () => {
  const { cryptoDataAuthenticated } = await import('../../src/ingestion/crypto/authority.js');
  const trx =
    unavailable<import('kysely').Transaction<import('../../src/database.js').DatabaseSchema>>();
  const otherTrx = unavailable<typeof trx>();
  const owner = { actorId: mcpPrincipal.actorId, financialSpaceId: mcpPrincipal.financialSpaceId };
  expect(await cryptoDataAuthenticated(trx, owner, false)).toBe(false);
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    bindDelegation(request);
    await Promise.resolve();
  });
  let canWrite = true;
  let pat = false;
  app.get('/authority', { schema: { operationId: 'syntheticCryptoRead' } }, async () => {
    expect(await cryptoDataAuthenticated(trx, owner, false)).toBe(!pat);
    expect(await cryptoDataAuthenticated(trx, owner, true)).toBe(canWrite && !pat);
    expect(await cryptoDataAuthenticated(otherTrx, owner, false)).toBe(false);
    expect(await cryptoDataAuthenticated(trx, { ...owner, actorId: randomUUID() }, false)).toBe(
      false,
    );
    expect(
      await cryptoDataAuthenticated(trx, { ...owner, financialSpaceId: randomUUID() }, false),
    ).toBe(false);
    return { ok: true };
  });
  try {
    for (const values of [
      [true, false],
      [false, false],
      [true, true],
    ] as const) {
      [canWrite, pat] = values;
      const response = await withDelegation(
        {
          trx,
          principal: {
            ...mcpPrincipal,
            canWrite,
            ...(pat
              ? {
                  pat: {
                    ownerUserId: owner.actorId,
                    personalAccessTokenId: randomUUID(),
                    allows: () => true,
                  },
                }
              : {}),
          },
          operationId: 'syntheticCryptoRead',
          method: 'GET',
          url: '/authority',
        },
        () => app.inject('/authority'),
      );
      expect(response.statusCode).toBe(200);
    }
  } finally {
    await app.close();
  }
});

it('rejects new unclassified public operations at route registration', async () => {
  const app = Fastify();
  createMcpApiTools(app, unavailable(), unavailable(), 'https://synthetic.invalid');
  try {
    expect(() =>
      app.get(
        '/api/v1/spaces/:space_id/plugins/synthetic/summary',
        { schema: { operationId: 'localSummary' } },
        () => ({}),
      ),
    ).not.toThrow();
    expect(() =>
      app.get('/api/v1/new-feature', { schema: { operationId: 'unreviewedFeature' } }, () => ({})),
    ).toThrow('mcp_operation_unclassified:unreviewedFeature');
  } finally {
    await app.close();
  }
});

it('requires bounded views for crypto portfolio and price tools', async () => {
  for (const name of ['readCryptoPortfolio', 'readCryptoPriceHistory']) {
    const tool = apiTools.tools().find((tool) => tool.name === `valtally_${name}`)!;
    expect(tool.inputSchema.required).toContain('query');
    const query = tool.inputSchema.properties!['query'] as { required: string[] };
    expect(query.required).toContain(name === 'readCryptoPortfolio' ? 'view' : 'limit');
    expect((await apiTools.call(mcpIdentity, tool.name, {})).isError).toBe(true);
  }
});

it('pages complete crypto collections with source versions and UTF-8 bounds', async () => {
  const { cryptoDataPage, cryptoSnapshotPage } =
    await import('../../src/ingestion/crypto/pages.js');
  const items = Array.from({ length: 205 }, (_, id) => ({
    id: String(id),
    amount: '1.000000000000000001',
  }));
  const first = cryptoDataPage(items, { limit: 100 });
  const second = cryptoDataPage(items, {
    limit: 100,
    offset: first.page.next_offset!,
    version: first.page.version,
  });
  const last = cryptoDataPage(items, {
    limit: 100,
    offset: second.page.next_offset!,
    version: first.page.version,
  });
  expect([...first.items, ...second.items, ...last.items]).toEqual(items);
  expect(last.page.next_offset).toBeNull();
  expect(() => cryptoDataPage(items, { offset: 1 })).toThrow('precondition_failed');
  expect(() =>
    cryptoDataPage(items.slice(0, 5), { offset: 100, version: first.page.version }),
  ).toThrow('precondition_failed');
  expect(() =>
    cryptoDataPage([...items, { id: 'new', amount: '1' }], {
      offset: 100,
      version: first.page.version,
    }),
  ).toThrow('precondition_failed');
  const large = ['я'.repeat(170000), 'я'.repeat(170000), 'я'.repeat(170000)];
  const bounded = cryptoDataPage(large, { limit: 100 });
  expect(bounded.items).toEqual(large.slice(0, 2));
  expect(bounded.page.next_offset).toBe(2);
  expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThan(750100);
  expect(() => cryptoDataPage(['x'.repeat(750001)], {})).toThrow('payload_too_large');
  const snapshot = {
    observed_at: '2026-10-01T00:00:00.000Z',
    assets: [],
    positions: [],
    prices: [],
    balances: items.map((item) => ({
      asset_id: item.id,
      total: item.amount,
      available: null,
      locked: null,
      observed_at: '2026-10-01T00:00:00.000Z',
    })),
    total_usd: '205',
    warnings: [],
  };
  const page = cryptoSnapshotPage(snapshot, 'balances', { limit: 2 });
  expect(page.snapshot?.balances).toEqual(snapshot.balances.slice(0, 2));
  expect(page.page.next_offset).toBe(2);
  expect(() =>
    cryptoSnapshotPage({ ...snapshot, total_usd: '206' }, 'balances', {
      offset: 2,
      version: page.page.version,
    }),
  ).toThrow('precondition_failed');
});

it('forwards crypto page selectors and refuses oversized model-visible output', async () => {
  const portfolio = vi
    .fn()
    .mockResolvedValue({ connections: [], warnings: [], view: 'summary', next_cursor: null });
  const priceHistory = vi.fn().mockResolvedValue({
    items: [],
    warnings: [],
    page: { version: 'a'.repeat(64), offset: 0, next_offset: null },
  });
  const app = buildServer({
    ...baseOptions,
    pluginPreferences: {
      ...baseOptions.pluginPreferences,
      read: () => Promise.resolve(new Map([['crypto', { enabled: true, version: 1 }]])),
    },
    cryptoConnections: { portfolio, priceHistory } as unknown as ServerOptions['cryptoConnections'],
  });
  const tools = createMcpApiTools(
    app,
    { authorize: (_identity, _write, run) => run(unavailable(), mcpPrincipal) },
    unavailable(),
    'https://synthetic.invalid',
  );
  try {
    await app.ready();
    expect(
      (
        await tools.call(mcpIdentity, 'valtally_readCryptoPortfolio', {
          query: { view: 'summary', limit: '2' },
        })
      ).isError,
    ).not.toBe(true);
    expect(portfolio).toHaveBeenLastCalledWith(
      { actorId: mcpPrincipal.actorId, financialSpaceId: mcpPrincipal.financialSpaceId },
      { view: 'summary', limit: 2 },
    );
    const query = {
      asset_id: 'synthetic',
      from: '2026-10-01T00:00:00.000Z',
      to: '2026-10-02T00:00:00.000Z',
      limit: '2',
    };
    const connection = randomUUID();
    const detailQuery = {
      view: 'balances',
      connection_id: connection,
      limit: '2',
      offset: '2',
      version: 'b'.repeat(64),
    };
    expect(
      (await tools.call(mcpIdentity, 'valtally_readCryptoPortfolio', { query: detailQuery }))
        .isError,
    ).not.toBe(true);
    expect(portfolio).toHaveBeenLastCalledWith(
      { actorId: mcpPrincipal.actorId, financialSpaceId: mcpPrincipal.financialSpaceId },
      { ...detailQuery, limit: 2, offset: 2 },
    );
    expect(
      (
        await tools.call(mcpIdentity, 'valtally_readCryptoPriceHistory', {
          params: { connection_id: connection },
          query,
          confirmed: true,
        })
      ).isError,
    ).not.toBe(true);
    expect(priceHistory).toHaveBeenLastCalledWith(
      { actorId: mcpPrincipal.actorId, financialSpaceId: mcpPrincipal.financialSpaceId },
      connection,
      query.asset_id,
      query.from,
      query.to,
      { ...query, limit: 2 },
    );
    portfolio.mockResolvedValue({
      connections: [],
      warnings: Array.from({ length: 10000 }, () => 'x'.repeat(100)),
      view: 'summary',
      next_cursor: null,
    });
    const oversized = await tools.call(mcpIdentity, 'valtally_readCryptoPortfolio', {
      query: { view: 'summary', limit: '1' },
    });
    expect(oversized.isError).toBe(true);
    expect(JSON.stringify(oversized)).toContain('payload_too_large');
    expect(JSON.stringify(oversized).length).toBeLessThan(500);
  } finally {
    await app.close();
  }
});

it('requires explicit confirmation for the grouped crypto review tool', () => {
  const apply = apiTools.tools().find((tool) => tool.name === 'valtally_applyCryptoReview')!;
  expect(apply.inputSchema.required).toContain('confirmed');
  expect(apply.inputSchema.properties).toHaveProperty('confirmed');
  const read = apiTools.tools().find((tool) => tool.name === 'valtally_readCryptoReview')!;
  expect(read.inputSchema.required ?? []).not.toContain('confirmed');
});

it('rejects malformed optional read database URLs without exposing credentials', async () => {
  const { loadServerConfig, ConfigurationError } = await import('../../src/config.js');
  const env = {
    VALTALLY_DATABASE_URL: 'postgres://runtime:synthetic@localhost/valtally',
    VALTALLY_APP_MASTER_KEY: `hex:${'42'.repeat(32)}`,
    VALTALLY_READ_DATABASE_URL: 'https://synthetic-secret@localhost/replica',
  };
  expect(() => loadServerConfig(env)).toThrow(ConfigurationError);
  try {
    loadServerConfig(env);
  } catch (error) {
    expect(String(error)).not.toContain('synthetic-secret');
  }
});

it('keeps the single database default and accepts an optional PostgreSQL read URL', async () => {
  const { loadServerConfig } = await import('../../src/config.js');
  const env = {
    VALTALLY_DATABASE_URL: 'postgres://runtime:synthetic@localhost/valtally',
    VALTALLY_APP_MASTER_KEY: `hex:${'42'.repeat(32)}`,
  };
  expect(loadServerConfig(env).readDatabaseUrl).toBeUndefined();
  expect(
    loadServerConfig({ ...env, VALTALLY_READ_DATABASE_URL: ' ' }).readDatabaseUrl,
  ).toBeUndefined();
  expect(
    loadServerConfig({
      ...env,
      VALTALLY_READ_DATABASE_URL: ' postgres://reader:synthetic@standby/valtally ',
    }).readDatabaseUrl,
  ).toBe('postgres://reader:synthetic@standby/valtally');
});

it('probes replay before the replica snapshot and retains tenant isolation and read-only market work', async () => {
  const { createReadReplica, isReplicaSnapshot } = await import('../../src/read-replica.js');
  const { enrollSpaceMarketAssets, enrollMarketAssets } =
    await import('../../src/assets/market-repository.js');
  const { readDatabaseFixture } = await import('./helpers/read-database.js');
  const { sql } = await import('kysely');
  const events: string[] = [];
  const actorId = randomUUID(),
    financialSpaceId = randomUUID();
  const primary = await readDatabaseFixture('primary', events, (query) => {
    if (query.sql.includes('pg_current_wal_insert_lsn')) return [{ lsn: '0/200' }];
    if (query.sql.includes('from "assets"'))
      return [{ code: 'EUR', kind: 'fiat', network: null, contractAddress: null }];
    return [];
  });
  const replica = await readDatabaseFixture('replica', events, (query) => {
    if (query.sql.includes('pg_last_wal_replay_lsn')) {
      expect(query.parameters).toEqual(['0/200']);
      expect(query.sql).toContain('pg_is_in_recovery()');
      return [{ ready: true }];
    }
    if (query.sql.includes("set_config('transaction_timeout'")) {
      expect(Number(query.parameters[0])).toBeGreaterThan(0);
      expect(Number(query.parameters[0])).toBeLessThanOrEqual(20_000);
      expect(Number(query.parameters[1])).toBeLessThanOrEqual(15_000);
      return [];
    }
    if (query.sql.includes('set_config')) {
      expect(query.parameters).toEqual(
        query.parameters[0] === 'valtally.actor_id'
          ? ['valtally.actor_id', actorId]
          : ['valtally.space_id', financialSpaceId],
      );
      return [];
    }
    if (query.sql.includes('financial_result')) return [{ value: 'replica snapshot' }];
    throw new Error('Unexpected replica query');
  });
  let snapshot: object | undefined;
  try {
    const result = await primary.transaction().execute(async (trx) => {
      await enrollSpaceMarketAssets(trx, financialSpaceId);
      return createReadReplica(replica).read(trx, { actorId, financialSpaceId }, async (data) => {
        snapshot = data;
        expect(isReplicaSnapshot(data)).toBe(true);
        await enrollMarketAssets(data, [
          { code: 'EUR', kind: 'fiat', network: null, contractAddress: null },
        ]);
        return (await sql<{ value: string }>`select financial_result`.execute(data)).rows[0]?.value;
      });
    });
    expect(result).toBe('replica snapshot');
    expect(snapshot && isReplicaSnapshot(snapshot)).toBe(false);
    const probe = events.findIndex((e) => e.includes('pg_last_wal_replay_lsn'));
    const begin = events.indexOf('replica:begin:repeatable read:read only');
    const tenant = events.findIndex((e) => e.startsWith('replica:query:select set_config'));
    const read = events.findIndex((e) => e.includes('financial_result'));
    expect(probe).toBeGreaterThan(-1);
    expect(begin).toBeGreaterThan(probe);
    expect(tenant).toBeGreaterThan(begin);
    expect(read).toBeGreaterThan(tenant);
    expect(events.filter((e) => e === 'replica:acquire')).toHaveLength(1);
    expect(
      events.some((e) => e.startsWith('primary:query:insert into "market_refresh_jobs"')),
    ).toBe(true);
    expect(events.some((e) => e.startsWith('replica:query:insert'))).toBe(false);
  } finally {
    await primary.destroy();
    await replica.destroy();
  }
});

it.each([
  { configured: '', runtime: '', enabled: true },
  { configured: ' disabled ', runtime: ' disabled ', enabled: false },
  { configured: 'disabled', runtime: 'enabled', enabled: false },
  { configured: 'enabled', runtime: 'disabled', enabled: true },
])(
  'preserves resolved projection mode $configured on replica and primary reads',
  async ({ configured, runtime, enabled }) => {
    const { loadServerConfig } = await import('../../src/config.js');
    const { configureLedgerReadProjections, projectionReady } =
      await import('../../src/ledger/read-projections.js');
    const { createReadReplica, isReplicaSnapshot } = await import('../../src/read-replica.js');
    const { readDatabaseFixture } = await import('./helpers/read-database.js');
    const config = loadServerConfig({
      VALTALLY_DATABASE_URL: 'postgres://runtime:synthetic@localhost/valtally',
      VALTALLY_APP_MASTER_KEY: `hex:${'42'.repeat(32)}`,
      VALTALLY_LEDGER_READ_PROJECTIONS: configured,
    });
    expect(config.ledgerReadProjections).toBe(enabled);
    const original = process.env['VALTALLY_LEDGER_READ_PROJECTIONS'];
    process.env['VALTALLY_LEDGER_READ_PROJECTIONS'] = runtime;
    const events: string[] = [];
    let caughtUp = true;
    const primary = await readDatabaseFixture('primary', events, () => [{ lsn: '0/200' }]);
    const replica = await readDatabaseFixture('replica', events, (query) =>
      query.sql.includes('pg_last_wal_replay_lsn') ? [{ ready: caughtUp }] : [],
    );
    const context = { actorId: randomUUID(), financialSpaceId: randomUUID() };
    configureLedgerReadProjections(primary, config.ledgerReadProjections!);
    try {
      for (const replayReady of [true, false]) {
        caughtUp = replayReady;
        const guard = await withTenantContext(primary, context, (trx) =>
          createReadReplica(replica).read(trx, context, (data) => {
            expect(isReplicaSnapshot(data)).toBe(replayReady);
            return Promise.resolve(
              projectionReady(data, context.financialSpaceId).compile(data).sql,
            );
          }),
        );
        if (enabled) expect(guard).toContain('EXISTS (');
        else expect(guard).toBe('false');
      }
    } finally {
      if (original === undefined) delete process.env['VALTALLY_LEDGER_READ_PROJECTIONS'];
      else process.env['VALTALLY_LEDGER_READ_PROJECTIONS'] = original;
      await primary.destroy();
      await replica.destroy();
    }
  },
);

it('reads primary after a write until replay catches up, without persisting per-process routing state', async () => {
  const { createReadReplica, isReplicaSnapshot } = await import('../../src/read-replica.js');
  const { readDatabaseFixture } = await import('./helpers/read-database.js');
  const events: string[] = [];
  let watermark = '0/100',
    replay = '0/100';
  const primary = await readDatabaseFixture('primary', events, () => [{ lsn: watermark }]);
  const replica = await readDatabaseFixture('replica', events, (query) =>
    query.sql.includes('pg_last_wal_replay_lsn') ? [{ ready: query.parameters[0] === replay }] : [],
  );
  const context = { actorId: randomUUID(), financialSpaceId: randomUUID() };
  const read = () =>
    primary
      .transaction()
      .execute((trx) =>
        createReadReplica(replica).read(trx, context, (data) =>
          Promise.resolve(isReplicaSnapshot(data) ? 'replica' : 'primary'),
        ),
      );
  try {
    expect(await read()).toBe('replica');
    watermark = '0/200'; // A completed mutation changes the primary watermark.
    expect(await read()).toBe('primary');
    replay = '0/200';
    expect(await read()).toBe('replica');
  } finally {
    await primary.destroy();
    await replica.destroy();
  }
});

it.each([
  ['ECONNREFUSED', true],
  ['40001', true],
  ['57014', true],
  ['25006', false],
  ['42501', false],
])(
  'handles replica failure %s without masking permission or accidental-write errors',
  async (code, fallback) => {
    const { createReadReplica } = await import('../../src/read-replica.js');
    const { readDatabaseFixture } = await import('./helpers/read-database.js');
    const events: string[] = [];
    const primary = await readDatabaseFixture('primary', events, () => [{ lsn: '0/200' }]);
    const failure = Object.assign(new Error('synthetic database error'), { code });
    const replica = await readDatabaseFixture('replica', events, () => {
      throw failure;
    });
    const action = vi.fn(() => Promise.resolve('primary result'));
    try {
      const result = primary
        .transaction()
        .execute((trx) =>
          createReadReplica(replica).read(
            trx,
            { actorId: randomUUID(), financialSpaceId: randomUUID() },
            action,
          ),
        );
      if (fallback) {
        expect(await result).toBe('primary result');
        expect(action).toHaveBeenCalledTimes(1);
      } else {
        await expect(result).rejects.toBe(failure);
        expect(action).not.toHaveBeenCalled();
      }
    } finally {
      await primary.destroy();
      await replica.destroy();
    }
  },
);

it('routes authenticated transaction reads only after primary membership, keeping PAT and ordinary reads primary', async () => {
  const { createReadReplica, isReplicaSnapshot } = await import('../../src/read-replica.js');
  const { readDatabaseFixture } = await import('./helpers/read-database.js');
  const events: string[] = [],
    sources: string[] = [];
  const actorId = randomUUID(),
    spaceId = randomUUID();
  let member = true;
  const db = await readDatabaseFixture('primary', events, (query) =>
    query.sql.includes('pg_current_wal_insert_lsn') ? [{ lsn: '0/200' }] : [],
  );
  const replica = await readDatabaseFixture('replica', events, (query) =>
    query.sql.includes('pg_last_wal_replay_lsn') ? [{ ready: true }] : [],
  );
  const app = buildServer({
    ...baseOptions,
    db,
    readReplica: createReadReplica(replica),
    access: {
      authenticate: () => Promise.resolve({ userId: actorId, sessionId: actorId }),
    } as unknown as ServerOptions['access'],
    spaces: {
      isMember: (trx: object) => {
        expect(isReplicaSnapshot(trx)).toBe(false);
        return Promise.resolve(member);
      },
    } as unknown as ServerOptions['spaces'],
    personalAccessTokens: {
      authorize: async (_command, action) =>
        db.transaction().execute(async (trx) => ({
          ok: true,
          value: await action(trx, {
            ownerUserId: actorId,
            personalAccessTokenId: actorId,
            allows: () => true,
          }),
        })),
    } as ServerOptions['personalAccessTokens'],
    transactions: {
      listInContext: (trx: object) => {
        sources.push(isReplicaSnapshot(trx) ? 'replica' : 'primary');
        return Promise.resolve({ transactions: [], nextCursor: null });
      },
    } as unknown as ServerOptions['transactions'],
    accounts: {
      listInContext: (trx: object) => {
        sources.push(isReplicaSnapshot(trx) ? 'replica' : 'primary');
        return Promise.resolve({ accounts: [], nextCursor: null });
      },
    } as unknown as ServerOptions['accounts'],
  });
  const url = `/api/v1/spaces/${spaceId}/transactions`;
  const cookies = { '__Host-valtally_session': 'synthetic' };
  try {
    expect((await app.inject({ url, cookies })).statusCode).toBe(200);
    expect(sources).toEqual(['replica']);
    const acquisitions = events.filter((e) => e === 'replica:acquire').length;
    member = false;
    expect((await app.inject({ url, cookies })).statusCode).toBe(404);
    expect(sources).toEqual(['replica']);
    expect(events.filter((e) => e === 'replica:acquire')).toHaveLength(acquisitions);
    member = true;
    expect(
      (await app.inject({ url, headers: { authorization: 'Bearer synthetic' } })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ url: `/api/v1/spaces/${spaceId}/accounts`, cookies })).statusCode,
    ).toBe(200);
    expect(sources).toEqual(['replica', 'primary', 'primary']);
  } finally {
    await app.close();
    await db.destroy();
    await replica.destroy();
  }
});

it.each(['40001', '25P04', 'disconnected'])(
  'releases replica failure %s before retrying the pure action on primary',
  async (code) => {
    const { createReadReplica, isReplicaSnapshot } = await import('../../src/read-replica.js');
    const { readDatabaseFixture } = await import('./helpers/read-database.js');
    const { sql } = await import('kysely');
    const events: string[] = [];
    const db = await readDatabaseFixture('primary', events, (query) =>
      query.sql.includes('pg_current_wal_insert_lsn') ? [{ lsn: '0/200' }] : [{ value: 'fresh' }],
    );
    const replica = await readDatabaseFixture(
      'replica',
      events,
      (query) => {
        if (query.sql.includes('pg_last_wal_replay_lsn')) return [{ ready: true }];
        if (query.sql.includes('set_config') || query.sql.startsWith('set local ')) return [];
        throw Object.assign(new Error('synthetic recovery conflict'), {
          code: code === 'disconnected' ? '25P04' : code,
        });
      },
      code === 'disconnected'
        ? new Error('Client has encountered a connection error and is not queryable')
        : undefined,
    );
    let failedSnapshot: object | undefined;
    try {
      const result = await db.transaction().execute((trx) =>
        createReadReplica(replica).read(
          trx,
          { actorId: randomUUID(), financialSpaceId: randomUUID() },
          async (data) => {
            if (isReplicaSnapshot(data)) failedSnapshot = data;
            return (await sql<{ value: string }>`select financial_result`.execute(data)).rows[0]
              ?.value;
          },
        ),
      );
      expect(result).toBe('fresh');
      const deadline = events.findIndex((event) =>
        event.includes("set_config('transaction_timeout'"),
      );
      expect(deadline).toBeGreaterThan(events.indexOf('replica:begin:repeatable read:read only'));
      expect(deadline).toBeLessThan(
        events.findIndex((e) => e === 'replica:query:select financial_result'),
      );
      expect(failedSnapshot && isReplicaSnapshot(failedSnapshot)).toBe(false);
      expect(events.indexOf('replica:rollback')).toBeLessThan(events.indexOf('replica:release'));
      expect(events.indexOf('replica:release')).toBeLessThan(
        events.findIndex((e) => e === 'primary:query:select financial_result'),
      );
    } finally {
      await db.destroy();
      await replica.destroy();
    }
  },
);

it.each(['probe', 'read', 'commit', 'rollback'] as const)(
  'discards a silent replica socket during %s before primary fallback',
  async (phase) => {
    const { createReadDatabase } = await import('../../src/database.js');
    const { createReadReplica, isReplicaSnapshot } = await import('../../src/read-replica.js');
    const { blackholedPostgres } = await import('./helpers/blackholed-postgres.js');
    const { readDatabaseFixture } = await import('./helpers/read-database.js');
    const { sql } = await import('kysely');
    const wire = await blackholedPostgres(phase);
    const reader = createReadDatabase(wire.url, { error() {} });
    const primary = await readDatabaseFixture('primary', [], (query) =>
      query.sql.includes('pg_current_wal_insert_lsn') ? [{ lsn: '0/200' }] : [{ value: 'fresh' }],
    );
    let result: string | undefined,
      failure: unknown,
      fallback = 0;
    let snapshot: object | undefined;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const request = primary
      .transaction()
      .execute((trx) =>
        createReadReplica(reader).read(
          trx,
          { actorId: randomUUID(), financialSpaceId: randomUUID() },
          async (data) => {
            if (isReplicaSnapshot(data)) snapshot = data;
            else fallback += 1;
            return (await sql<{ value: string }>`select financial_result`.execute(data)).rows[0]
              ?.value;
          },
        ),
      )
      .then(
        (value) => {
          result = value;
        },
        (error: unknown) => {
          failure = error;
        },
      );
    try {
      await wire.waiting;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(failure).toBeUndefined();
      expect(result).toBe('fresh');
      expect(fallback).toBe(1);
      await wire.disconnected;
      await request;
      if (snapshot) expect(isReplicaSnapshot(snapshot)).toBe(false);
    } finally {
      vi.useRealTimers();
      await wire.close();
      await request;
      await reader.close();
      await primary.destroy();
    }
  },
);

it('returns healthy reader leases once, rejects stale work and closes the reader pool', async () => {
  const { createReadDatabase } = await import('../../src/database.js');
  const { blackholedPostgres } = await import('./helpers/blackholed-postgres.js');
  const { sql } = await import('kysely');
  const wire = await blackholedPostgres('read');
  const reader = createReadDatabase(wire.url, { error() {} });
  let stale: import('kysely').Kysely<import('../../src/database.js').DatabaseSchema> | undefined;
  try {
    await reader.readConnection(Date.now() + 20_000, async (connection) => {
      stale = connection;
      await sql`select healthy`.execute(connection);
    });
    await expect(sql`select stale`.execute(stale!)).rejects.toThrow('read_replica_deadline');
    await reader.readConnection(Date.now() + 20_000, async (connection) => {
      await sql`select healthy_again`.execute(connection);
    });
    expect(wire.openConnections).toBe(1);
    expect(wire.queries).toEqual(['select healthy', 'select healthy_again']);
    await reader.close();
    await vi.waitFor(() => expect(wire.openConnections).toBe(0), { timeout: 200 });
  } finally {
    await wire.close();
    await reader.close();
  }
});

it('discards a late reader checkout without running work or returning it to the pool', async () => {
  const { createReadConnection, ReadReplicaDeadline } =
    await import('../../src/read-connection.js');
  const { blackholedPostgres } = await import('./helpers/blackholed-postgres.js');
  const { default: pg } = await import('pg');
  const wire = await blackholedPostgres('read');
  const pool = new pg.Pool({ connectionString: wire.url, max: 1, connectionTimeoutMillis: 0 });
  const held = await pool.connect();
  let released = false;
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    let invoked = false;
    const request = createReadConnection(pool)(Date.now() + 20_000, () => {
      invoked = true;
      return Promise.resolve();
    });
    const outcome = request.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await outcome).toBeInstanceOf(ReadReplicaDeadline);
    held.release();
    released = true;
    await wire.disconnected;
    expect(invoked).toBe(false);
    expect(pool.totalCount).toBe(0);
    expect(pool.idleCount).toBe(0);
    expect(pool.waitingCount).toBe(0);
  } finally {
    vi.useRealTimers();
    if (!released) held.release(true);
    await wire.close();
    await pool.end();
  }
});

it.each(['42501', '25006', 'domain'])(
  'preserves non-retryable failure %s when replica rollback stops responding',
  async (code) => {
    const { createReadDatabase } = await import('../../src/database.js');
    const { createReadReplica, isReplicaSnapshot } = await import('../../src/read-replica.js');
    const { blackholedPostgres } = await import('./helpers/blackholed-postgres.js');
    const { readDatabaseFixture } = await import('./helpers/read-database.js');
    const { sql } = await import('kysely');
    const wire = await blackholedPostgres('rollback', code);
    const reader = createReadDatabase(wire.url, { error() {} });
    const primary = await readDatabaseFixture('primary', [], () => [{ lsn: '0/200' }]);
    const domainError = new Error('synthetic domain failure');
    let failure: unknown,
      fallback = 0;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const request = primary
      .transaction()
      .execute((trx) =>
        createReadReplica(reader).read(
          trx,
          { actorId: randomUUID(), financialSpaceId: randomUUID() },
          async (data) => {
            if (!isReplicaSnapshot(data)) {
              fallback += 1;
              return;
            }
            if (code === 'domain') throw domainError;
            await sql`select financial_result`.execute(data);
          },
        ),
      )
      .catch((error: unknown) => {
        failure = error;
      });
    try {
      await wire.waiting;
      await vi.advanceTimersByTimeAsync(20_000);
      await request;
      expect(fallback).toBe(0);
      if (code === 'domain') expect(failure).toBe(domainError);
      else expect(failure).toMatchObject({ code });
      await wire.disconnected;
    } finally {
      vi.useRealTimers();
      await wire.close();
      await request;
      await reader.close();
      await primary.destroy();
    }
  },
);

it('keeps self-hosted plugin inventory independent of the hosted paid demonstration', async () => {
  const actor = randomUUID();
  const app = buildServer({
    ...baseOptions,
    pluginAccess: {
      read: () => Promise.resolve(emptyPluginAccess(true)),
      readInContext: () => Promise.resolve(emptyPluginAccess(true)),
    },
    access: {
      authenticate: () => Promise.resolve({ userId: actor, sessionId: actor }),
    } as unknown as ServerOptions['access'],
  });
  const cookies = { '__Host-valtally_session': actor };
  try {
    const response = await app.inject({ url: '/api/v1/plugins', cookies });
    expect(response.statusCode).toBe(200);
    expect(response.json<{ plugins: { id: string }[] }>().plugins.map((p) => p.id)).not.toContain(
      'pro-demo',
    );
    expect((await app.inject({ url: '/api/v1/pro-demo', cookies })).statusCode).toBe(404);
  } finally {
    await app.close();
  }
});

it.each([false, true])(
  'selects one provider revision and preserves legacy webhooks with policy enabled=%s',
  async (policyEnabled) => {
    const { createBillingService } = await import('../../src/access/billing.js');
    let resolutions = 0;
    let verified = 0;
    const provider: import('../../billing-provider.js').BillingProvider = {
      apiVersion: 1,
      mode: 'live',
      webhookSignatureHeader: 'synthetic-signature',
      price: { id: 'synthetic', amount: '3.00', currency: 'USD', interval: 'month' },
      createCustomer: () => Promise.reject(new Error('Unexpected customer')),
      checkout: () => Promise.reject(new Error('Unexpected checkout')),
      checkoutState: () => Promise.reject(new Error('Unexpected checkout read')),
      portal: () => Promise.reject(new Error('Unexpected portal')),
      read: () => Promise.reject(new Error('Unexpected subscription read')),
      event: (raw, signature) => {
        if (raw.toString() !== '{}' || signature !== 'signed')
          throw new Error('billing_signature_invalid');
        verified++;
        return Promise.resolve(undefined);
      },
    };
    const db = unavailable<Kysely<import('../../src/database.js').DatabaseSchema>>();
    if (policyEnabled)
      configureSpacePlanPolicy(db, {
        apiVersion: 1,
        operationLimit: '7',
        trialCalendarMonths: 0,
        existingSpaceGraceCalendarMonths: 0,
      });
    const billing = createBillingService(db, {
      apiVersion: 1,
      priceId: 'synthetic',
      supportsAccountDeletion: false,
      resolve: () => {
        resolutions++;
        return Promise.resolve(provider);
      },
    });
    await billing.webhook(Buffer.from('{}'), {
      'synthetic-signature': 'signed',
      'stripe-signature': 'wrong',
    });
    expect(resolutions).toBe(1);
    expect(verified).toBe(1);
    for (const headers of [
      { 'stripe-signature': 'signed' },
      { 'synthetic-signature': ['signed', 'another'] },
    ])
      await expect(billing.webhook(Buffer.from('{}'), headers)).rejects.toThrow(
        'billing_signature_invalid',
      );
    expect(verified).toBe(1);
    const legacy = { ...provider };
    delete legacy.mode;
    delete legacy.webhookSignatureHeader;
    await createBillingService(db, legacy).webhook(Buffer.from('{}'), {
      'stripe-signature': 'signed',
    });
    expect(verified).toBe(2);
    if (policyEnabled) {
      for (const capability of [null, { apiVersion: 2 }, { apiVersion: 1, offers: [] }]) {
        const malformed = {
          ...provider,
          spaceSubscriptions: capability,
        } as unknown as import('../../billing-provider.js').BillingProvider;
        await expect(
          createBillingService(db, malformed).webhook(Buffer.from('{}'), {
            'synthetic-signature': 'signed',
          }),
        ).rejects.toThrow('billing_unavailable');
      }
      expect(verified).toBe(2);
      let selections = 0;
      const unused = () => Promise.reject(new Error('unexpected space provider mutation'));
      const withCapability: import('../../billing-provider.js').BillingProvider = {
        ...provider,
        spaceSubscriptions: {
          apiVersion: 1,
          offers: [
            { key: 'monthly', id: 'monthly', amount: '3.00', currency: 'USD', interval: 'month' },
            { key: 'yearly', id: 'yearly', amount: '30.00', currency: 'USD', interval: 'year' },
          ],
          checkout: unused,
          checkoutState: unused,
          read: unused,
          cancel: unused,
          changeInterval: unused,
          portal: unused,
          event: (_raw, signature) => {
            expect(signature).toBe('signed');
            return Promise.resolve(undefined);
          },
        },
      };
      await createBillingService(db, {
        apiVersion: 1,
        priceId: 'synthetic',
        supportsAccountDeletion: false,
        resolve: () => {
          selections++;
          return Promise.resolve(
            selections === 1
              ? withCapability
              : { ...provider, webhookSignatureHeader: 'wrong-revision' },
          );
        },
      }).webhook(Buffer.from('{}'), { 'synthetic-signature': 'signed' });
      expect(selections).toBe(1);
      expect(verified).toBe(3);
    }
  },
);

it('discovers a browser-only package and keeps its bundle behind activation', async () => {
  const { loadLocalPlugins } = await import('../../src/plugins/loader.js');
  const { reservedPlugins, bundledCatalog } = await import('../../src/plugins/catalog.js');
  const { activation } = await import('../../src/plugins/activation.js');
  const { pluginSettingsRoutes } = await import('../../src/http/plugins.js');
  const { registerPluginHost } = await import('../../src/plugins/host.js');
  const path = await import('node:path');
  const directory = path.resolve(
    import.meta.dirname,
    '../../../../examples/plugins/journal-shortcuts',
  );
  const packages = await loadLocalPlugins(JSON.stringify([directory]), reservedPlugins);
  expect(packages).toHaveLength(1);
  const app = Fastify();
  for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
  let enabled = false;
  const preferences = {
    read: () => Promise.resolve(new Map([['journal-shortcuts', { enabled, version: 1 }]])),
    write: () => Promise.resolve(undefined),
  };
  const owner = () => 'synthetic';
  const options = baseOptions;
  pluginSettingsRoutes(app, packages, preferences, owner, undefined, options.pluginAccess);
  registerPluginHost(app, packages, preferences, options, { owner, bearer: () => undefined });
  try {
    await app.ready();
    const inventory = (await app.inject('/plugins')).json<{
      plugins: { surfaces?: string[]; translations?: { fr?: { name: string } } }[];
    }>();
    expect(inventory.plugins[0]?.surfaces).toEqual(['journal', 'entry']);
    expect(inventory.plugins[0]?.translations?.fr?.name).toBe('Raccourcis du journal');
    const url = '/plugins/journal-shortcuts/app.js?v=1.0.0&retry=0';
    expect((await app.inject(url)).statusCode).toBe(404);
    enabled = true;
    const bundle = await app.inject(url);
    expect(bundle.statusCode).toBe(200);
    expect(bundle.body).toContain('export function mount');
    enabled = false;
    expect((await app.inject(url)).statusCode).toBe(404);
    expect(activation(bundledCatalog.crypto, emptyPluginAccess(), undefined).enabled).toBe(false);
    expect(activation(bundledCatalog.crypto, emptyPluginAccess(), { enabled: true }).enabled).toBe(
      true,
    );
    expect(activation(bundledCatalog.calendar, emptyPluginAccess(), undefined).enabled).toBe(true);
    expect(
      activation(bundledCatalog.calendar, emptyPluginAccess(), { enabled: false }).enabled,
    ).toBe(false);
  } finally {
    await app.close();
  }
});

it('loads declared paid plugin defaults and refuses invalid factories', async () => {
  const { loadLocalPlugins } = await import('../../src/plugins/loader.js');
  const { pluginAvailability } = await import('../../src/access/plugin-access.js');
  const directory = await mkdtemp(join(tmpdir(), 'valtally-optional-plugin-'));
  try {
    const manifest = { ...optionalPlugin.manifest, server: './server.js' };
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({ type: 'module', valtally: manifest }),
    );
    await writeFile(join(directory, 'server.js'), 'export default function setup() {}');
    const [plugin] = await loadLocalPlugins(JSON.stringify([directory]), []);
    expect(
      pluginAvailability(
        plugin!.manifest.id,
        emptyPluginAccess(),
        plugin!.manifest.defaultRequiresPro,
      ).available,
    ).toBe(false);
    expect(
      pluginAvailability(
        plugin!.manifest.id,
        emptyPluginAccess(true),
        plugin!.manifest.defaultRequiresPro,
      ).available,
    ).toBe(true);
    expect(pluginAvailability('unrelated', emptyPluginAccess()).available).toBe(true);
    for (const [config, reason] of [
      [{ ...manifest, surfaces: ['journal', 'journal'] }, 'invalid_plugin_manifest'],
      [{ ...manifest, surfaces: ['login'] }, 'invalid_plugin_manifest'],
      [{ ...manifest, surfaces: 'overview' }, 'invalid_plugin_manifest'],
      [
        { ...manifest, translations: { ru: { name: '', description: '' } } },
        'invalid_plugin_manifest',
      ],
      [{ ...manifest, surfaces: ['overview'] }, 'invalid_plugin_entry'],
      [optionalPlugin.manifest, 'invalid_plugin_entry'],
    ] as const) {
      await writeFile(
        join(directory, 'package.json'),
        JSON.stringify({ type: 'module', valtally: config }),
      );
      await expect(loadLocalPlugins(JSON.stringify([directory]), [])).rejects.toThrow(reason);
    }
    await writeFile(join(directory, 'bad.js'), 'export default 42;');
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({ type: 'module', valtally: { ...manifest, server: './bad.js' } }),
    );
    await expect(loadLocalPlugins(JSON.stringify([directory]), [])).rejects.toThrow(
      'invalid_plugin_factory',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('fingerprints the exact configured hosted skill while keeping local setup independent', async () => {
  const { mcpSkill } = await import('../../src/mcp/skill.js');
  const { describeMcpContract } = await import('../../src/mcp/contract.js');
  const resource = 'https://synthetic.invalid/mcp';
  const setup = { clients: [{ id: 'synthetic-client', name: 'Synthetic' }], callbackPort: 54321 };
  const hosted = mcpSkill(resource, false, setup);
  expect(hosted).toContain('synthetic-client');
  expect(hosted).toContain('--callback-port 54321');
  expect(hosted).not.toContain('53682');
  expect(describeMcpContract(resource, [], false, setup).hosted_skill_sha256).toBe(
    createHash('sha256').update(hosted).digest('hex'),
  );
  expect(describeMcpContract(resource, [], false, setup).hosted_skill_sha256).not.toBe(
    describeMcpContract(resource, [], false).hosted_skill_sha256,
  );
  expect(mcpSkill(resource)).not.toContain('--callback-port');
  expect(mcpSkill(resource, false, { clients: setup.clients })).not.toContain('--callback-port');
  expect(mcpSkill(resource, true, setup)).toBe(mcpSkill(resource, true));
  const legacy = {
    clients: ['valtally-chatgpt', 'valtally-claude', 'valtally-cli'].map((id) => ({
      id,
      name: id,
    })),
  };
  const legacySkill = mcpSkill(resource, false, legacy);
  expect(legacySkill).toContain('--callback-port 53682');
  expect(describeMcpContract(resource, [], false, legacy).hosted_skill_sha256).toBe(
    createHash('sha256').update(legacySkill).digest('hex'),
  );
  expect(mcpSkill(resource, false, { ...legacy, callbackPort: 54321 })).toContain(
    '--callback-port 54321',
  );
  expect(mcpSkill(resource, true, legacy)).toBe(mcpSkill(resource, true));
});

it('leaves self-hosted transactions unlimited and does not activate billing without a policy', async () => {
  const driver = new DummyDriver(),
    connection = await driver.acquireConnection();
  const queries: string[] = [];
  connection.executeQuery = (query) => {
    queries.push(query.sql);
    return Promise.resolve({ rows: [] });
  };
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (d) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  try {
    await activateOperationQuota(db);
    await expect(
      createSpaceBillingService(db).read(randomUUID(), randomUUID(), true),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(queries).toEqual([]);
    await withTenantContext(db, { financialSpaceId: randomUUID() }, async (trx) => {
      await beginOperationQuota(trx, randomUUID(), []);
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('set_config');
  } finally {
    await db.destroy();
  }
});

it('admits a combined net-zero command above quota and rolls back a positive command at the outer commit', async () => {
  const space = randomUUID();
  let count = 8n;
  let historyReads = 0;
  const driver = new DummyDriver(),
    connection = await driver.acquireConnection();
  const commit = vi.fn(),
    rollback = vi.fn();
  driver.commitTransaction = () => {
    commit();
    return Promise.resolve();
  };
  driver.rollbackTransaction = () => {
    rollback();
    return Promise.resolve();
  };
  connection.executeQuery = (query) => {
    let rows: unknown[] = [];
    if (query.sql.includes('from "journal_entries"')) {
      historyReads++;
      rows = [{ count: count.toString() }];
    } else if (query.sql.includes('from "journal_entry_revisions"'))
      rows = [{ state: 'posted', entry_kind: 'expense' }];
    else if (query.sql.includes('from "space_plans"'))
      rows = [{ financial_space_id: space, trial_ends_at: new Date(0), complimentary_pro: false }];
    else if (query.sql.includes('clock_timestamp()')) rows = [{ now: new Date(), actor_id: null }];
    else if (!query.sql.includes('set_config') && !query.sql.includes('from "space_billing"'))
      throw new Error('unexpected quota fixture query');
    return Promise.resolve({ rows: rows as never[] });
  };
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (d) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  configureSpacePlanPolicy(db, {
    apiVersion: 1,
    operationLimit: '7',
    trialCalendarMonths: 0,
    existingSpaceGraceCalendarMonths: 0,
  });
  try {
    await withTenantContext(db, { financialSpaceId: space }, async (trx) => {
      await beginOperationQuota(trx, space, [{ state: 'posted', entry_kind: 'expense' }]);
      count++;
      await beginOperationQuota(trx, space, [
        { state: 'deleted', entry_kind: 'expense', previous_revision_id: randomUUID() },
      ]);
      count--;
    });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(historyReads).toBe(0);
    await expect(
      withTenantContext(db, { financialSpaceId: space }, async (trx) => {
        await beginOperationQuota(trx, space, [{ state: 'posted', entry_kind: 'expense' }]);
        count++;
      }),
    ).rejects.toMatchObject(
      new OperationLimitReached({
        financial_space_id: space,
        usage: '8',
        operation_limit: '7',
        state: 'free',
        trial_ends_at: new Date(0).toISOString(),
      }),
    );
    expect(commit).toHaveBeenCalledTimes(1);
    expect(rollback).toHaveBeenCalledTimes(1);
    expect(historyReads).toBe(1);
  } finally {
    await db.destroy();
  }
});

it('uses the configured number of UTC calendar months with a clamped month-end', () => {
  expect(addTrialMonths(new Date('2028-01-31T12:34:56.000Z'), 1).toISOString()).toBe(
    '2028-02-29T12:34:56.000Z',
  );
  expect(addTrialMonths(new Date('2028-01-31T12:34:56.000Z'), 0).toISOString()).toBe(
    '2028-01-31T12:34:56.000Z',
  );
});

it('expires only the timed complimentary grant and retains independent confirmed payment', () => {
  const now = new Date('2028-02-29T12:34:56Z');
  expect(complimentaryActive(true, null, now)).toBe(true);
  expect(complimentaryActive(true, now, now)).toBe(false);
  expect(complimentaryActive(false, new Date('2099-01-01'), now)).toBe(false);
  const entitlement = {
    trialEndsAt: new Date(0),
    complimentary: true,
    complimentaryUntil: now,
    paidFrom: new Date('2028-02-01'),
    paidUntil: new Date('2028-03-01'),
    entitlementState: 'confirmed',
  };
  expect(effectiveSpacePlan(entitlement, now)).toBe('pro');
  expect(effectiveSpacePlan({ ...entitlement, entitlementState: 'revoked' }, now)).toBe('free');
  expect(
    effectiveSpacePlan(
      { ...entitlement, complimentaryUntil: null, entitlementState: 'revoked' },
      now,
    ),
  ).toBe('pro');
});

it.each(['confirmed', 'suspended', 'revoked', 'none'] as const)(
  'exposes %s payment state to members and former payers without provider identities',
  async (entitlementState) => {
    const { readDatabaseFixture } = await import('./helpers/read-database.js');
    const { registerSpaceBillingRoutes } = await import('../../src/http/space-billing.js');
    const actor = randomUUID(),
      space = randomUUID(),
      customer = 'private_customer',
      subscription = 'private_subscription';
    let member = true,
      archived = false;
    const paidUntil = new Date('2099-01-01T00:00:00Z');
    const billing = {
      financial_space_id: space,
      payer_id: actor,
      customer_id: customer,
      subscription_id: subscription,
      entitlement_state: entitlementState,
      paid_from: new Date(0),
      paid_until: paidUntil,
      status: 'active',
      mode: 'test',
      current_interval: 'month',
      next_interval: null,
      cancel_at_period_end: true,
    };
    const db = await readDatabaseFixture('billing', [], (query) => {
      if (query.sql.includes('AS empty') && query.sql.includes('format_version'))
        return [
          {
            baseline: '0',
            format_version: null,
            financial_version: null,
            operation_count: null,
            empty: false,
            no_totals: true,
          },
        ];
      if (query.sql.includes('set_config') || query.sql.includes('pg_advisory_xact_lock'))
        return [];
      if (query.sql.includes('valtally_lock_live_actor')) return [{ live: true }];
      if (query.sql.includes('from "financial_spaces"')) return [{ id: space }];
      if (query.sql.includes('from "financial_space_members"'))
        return member ? [{ role: 'editor' }] : [];
      if (query.sql.includes('from "space_billing"')) return archived ? [] : [billing];
      if (query.sql.includes('from "payer_billing_history"'))
        return archived ? [{ ...billing, user_id: actor, space_reference: space }] : [];
      if (query.sql.includes('from "space_plans"'))
        return [
          {
            financial_space_id: space,
            trial_started_at: new Date(0),
            trial_ends_at: new Date(0),
            complimentary_pro: entitlementState === 'revoked',
            complimentary_until: null,
          },
        ];
      if (query.sql.includes('clock_timestamp()'))
        return [{ now: new Date('2028-01-01T00:00:00Z'), actor_id: null }];
      if (query.sql.includes('from "journal_entries"')) return [{ count: '7' }];
      throw new Error('unexpected billing fixture query');
    });
    configureSpacePlanPolicy(db, {
      apiVersion: 1,
      operationLimit: '7',
      trialCalendarMonths: 0,
      existingSpaceGraceCalendarMonths: 0,
    });
    const service = createSpaceBillingService(db),
      app = Fastify();
    for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
    registerSpaceBillingRoutes(app, service, () => actor);
    try {
      const memberResponse = await app.inject({ url: `/spaces/${space}/billing` });
      expect(memberResponse.statusCode).toBe(200);
      expect(memberResponse.json()).toMatchObject({
        entitlement_state: entitlementState,
        paid_until: paidUntil.toISOString(),
        state: ['confirmed', 'revoked'].includes(entitlementState) ? 'pro' : 'free',
        complimentary_pro: entitlementState === 'revoked',
      });
      expect(memberResponse.body).not.toContain(customer);
      expect(memberResponse.body).not.toContain(subscription);
      expect(memberResponse.body).not.toContain(actor);
      member = false;
      const payerResponse = await app.inject({ url: '/billing/spaces' });
      expect(payerResponse.statusCode).toBe(200);
      expect(payerResponse.json()).toMatchObject({
        subscriptions: [
          {
            financial_space_id: space,
            entitlement_state: entitlementState,
            paid_until: paidUntil.toISOString(),
          },
        ],
      });
      archived = true;
      const historyResponse = await app.inject({ url: '/billing/spaces' });
      expect(historyResponse.statusCode).toBe(200);
      expect(historyResponse.json()).toMatchObject({
        subscriptions: [
          {
            financial_space_id: space,
            entitlement_state: 'none',
            paid_until: paidUntil.toISOString(),
            can_cancel: false,
          },
        ],
      });
    } finally {
      await app.close();
      await db.destroy();
    }
  },
);
it('requires a session, origin, CSRF and an explicit grant confirmation to revoke membership', async () => {
  const actor = randomUUID();
  const app = buildServer({
    ...baseOptions,
    access: {
      authenticate: () =>
        Promise.resolve({
          userId: actor,
          sessionId: actor,
          csrfTokenHash: createHash('sha256').update('synthetic-csrf').digest('hex'),
        }),
    } as unknown as ServerOptions['access'],
  });
  const url = `/api/v1/spaces/${randomUUID()}/members/${randomUUID()}/revoke`;
  const payload = { expected_access_id: randomUUID(), confirmation: 'revoke-access' };
  const cookies = {
    '__Host-valtally_session': 'synthetic-session',
    '__Host-valtally_csrf': 'synthetic-csrf',
  };
  const headers = {
    host: 'localhost',
    origin: 'http://localhost',
    'x-valtally-csrf': 'synthetic-csrf',
  };
  try {
    expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          payload,
          headers,
          cookies: { '__Host-valtally_csrf': 'synthetic-csrf' },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          payload,
          headers: { ...headers, origin: 'https://foreign.invalid' },
          cookies,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          payload,
          headers: { ...headers, 'x-valtally-csrf': '' },
          cookies,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          payload: { expected_access_id: payload.expected_access_id },
          headers,
          cookies,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          payload: { ...payload, confirmation: 'yes' },
          headers,
          cookies,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          payload,
          headers: { ...headers, authorization: 'Bearer synthetic' },
        })
      ).statusCode,
    ).toBe(401);
  } finally {
    await app.close();
  }
});

it('binds revocation to the authenticated session and maps stale grants to a conflict', async () => {
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  const queries: import('kysely').CompiledQuery[] = [];
  let outcome = 'precondition_failed';
  let contention = 0;
  let begun = 0,
    committed = 0,
    rolledBack = 0;
  driver.beginTransaction = () => {
    begun += 1;
    return Promise.resolve();
  };
  driver.commitTransaction = () => {
    committed += 1;
    return Promise.resolve();
  };
  driver.rollbackTransaction = () => {
    rolledBack += 1;
    return Promise.resolve();
  };
  connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
    queries.push(query);
    if (query.sql.includes('valtally_revoke_space_member') && contention > 0) {
      contention -= 1;
      return Promise.reject(
        Object.assign(new Error('synthetic lock contention'), { code: '55P03' }),
      );
    }
    return Promise.resolve({
      rows: (query.sql.includes('valtally_revoke_space_member')
        ? [{ result: outcome }]
        : []) as R[],
    });
  };
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (d) => new PostgresIntrospector(d),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const app = Fastify();
  for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
  const actor = { userId: randomUUID(), sessionId: randomUUID(), csrfTokenHash: 'synthetic' };
  registerInvitationRoutes(app, db, undefined, () => actor);
  const spaceId = randomUUID(),
    memberId = randomUUID(),
    accessId = randomUUID();
  const command = {
    method: 'POST',
    url: `/spaces/${spaceId}/members/${memberId}/revoke`,
    payload: { expected_access_id: accessId, confirmation: 'revoke-access' },
  } as const;
  try {
    const conflict = await app.inject(command);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ code: 'precondition_failed' });
    expect(
      queries.find((query) => query.sql.includes('valtally_revoke_space_member'))?.parameters,
    ).toEqual([actor.userId, actor.sessionId, spaceId, memberId, accessId]);
    for (const [result, expected] of [
      ['revoked', 200],
      ['not_found', 404],
      ['authentication_required', 401],
      ['validation_failed', 422],
    ] as const) {
      outcome = result;
      expect((await app.inject(command)).statusCode).toBe(expected);
    }
    outcome = 'revoked';
    contention = 2;
    begun = committed = rolledBack = 0;
    queries.length = 0;
    expect((await app.inject(command)).statusCode).toBe(200);
    expect({ begun, committed, rolledBack }).toEqual({ begun: 3, committed: 1, rolledBack: 2 });
    expect(
      queries.filter((query) => query.sql.includes('valtally_revoke_space_member')),
    ).toHaveLength(3);
    contention = 10;
    begun = committed = rolledBack = 0;
    queries.length = 0;
    const busy = await app.inject(command);
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ code: 'idempotency_in_progress' });
    expect(busy.headers['retry-after']).toBe('1');
    expect({ begun, committed, rolledBack }).toEqual({ begun: 3, committed: 0, rolledBack: 3 });
    expect(
      queries.filter((query) => query.sql.includes('valtally_revoke_space_member')),
    ).toHaveLength(3);
  } finally {
    await app.close();
    await db.destroy();
  }
});

const financialTools = createMcpApiTools(
  server,
  {
    authorize: () => Promise.reject(new Error('Excluded tool reached authorization')),
  },
  unavailable(),
  'https://synthetic.invalid',
  'financial',
);

it.each([undefined, 'financial'] as const)(
  'honors hosted account consent for the %s MCP profile',
  async (profile) => {
    let accountConsent = false;
    let state = { uiLocale: 'fr' as const, version: 1, transactionItemization: false };
    const app = buildServer({
      ...baseOptions,
      preferences: {
        read: () => Promise.resolve(state),
        write: (actor, locale, version, items) => {
          expect(actor).toBe(mcpPrincipal.actorId);
          expect(locale).toBe('fr');
          if (version !== state.version)
            return Promise.resolve({ ok: false as const, failure: 'precondition_failed' as const });
          state = {
            ...state,
            transactionItemization: items ?? state.transactionItemization,
            version: version + 1,
          };
          return Promise.resolve({ ok: true as const, preferences: state });
        },
      },
    });
    const api = createMcpApiTools(
      app,
      {
        authorize: async (_identity, _write, run) =>
          run(unavailable(), { ...mcpPrincipal, accountSettingsWrite: accountConsent }),
      },
      unavailable(),
      'https://synthetic.invalid',
      profile,
    );
    try {
      await app.ready();
      const read = () => api.call(mcpIdentity, 'valtally_getPreferences', {});
      const initial = await read();
      expect(initial.isError).not.toBe(true);
      const preferences = (result: typeof initial) => {
        const text = result.content.find((block) => block.type === 'text')?.text;
        if (typeof text !== 'string') throw new Error('Expected preferences text');
        const parsed = JSON.parse(text) as { etag: string; data: { ui_locale: string } };
        expect(parsed.etag).toBeTypeOf('string');
        expect(parsed.data.ui_locale).toBe('fr');
        return parsed;
      };
      const first = preferences(initial);
      const change = {
        body: { ui_locale: first.data.ui_locale, transaction_itemization: true },
        headers: { 'if-match': first.etag },
      };
      const update = (input: unknown) => api.call(mcpIdentity, 'valtally_updatePreferences', input);
      for (const body of [
        change.body,
        { ...change.body, report_presets: [] },
        { ui_locale: 'ru', report_presets: [] },
      ]) {
        const denied = await update({ ...change, body, confirmed: true });
        expect(denied.isError).toBe(true);
        expect(JSON.stringify(denied)).toContain('insufficient_scope');
      }
      expect(state.version).toBe(1);
      const moduleChange = api.call(mcpIdentity, 'valtally_setAccountPlugin', {
        params: { plugin_id: 'budgets' },
        body: { enabled: true },
        headers: { 'if-match': '"1"' },
        confirmed: true,
      });
      await expect(moduleChange).rejects.toThrow('insufficient_scope');
      const presets = await update({
        ...change,
        body: { ui_locale: 'fr', report_presets: [] },
        confirmed: true,
      });
      expect(presets.isError).not.toBe(true);
      const afterPresets = preferences(await read());
      change.headers['if-match'] = afterPresets.etag;
      accountConsent = true;
      expect((await update(change)).isError).toBe(true);
      expect((await update({ ...change, confirmed: true })).isError).not.toBe(true);
      expect((await update({ ...change, confirmed: true })).isError).toBe(true);
      expect(
        JSON.parse(String((await read()).content.find((block) => block.type === 'text')?.text)),
      ).toMatchObject({
        etag: '"3"',
        data: { ui_locale: 'fr', transaction_itemization: true },
      });
    } finally {
      await app.close();
    }
  },
);

it('restricts the public financial catalog and direct calls to selected-space work', async () => {
  const exposed = financialTools.tools();
  const excluded = [
    ...MCP_OPERATIONS.filter(([, , , mode]) => mode === 'browser').map(([id]) => id),
    'listPersonalAccessTokens',
  ];
  for (const id of excluded) {
    expect(
      exposed.some((tool) => tool.name === `valtally_${id}`),
      id,
    ).toBe(false);
    expect(financialTools.has(`valtally_${id}`), id).toBe(false);
    expect((await financialTools.call(mcpIdentity, `valtally_${id}`, {})).isError, id).toBe(true);
  }
  for (const id of [
    'listAccounts',
    'listJournal',
    'getReportAnalysis',
    'setBudget',
    'previewTransaction',
  ])
    expect(financialTools.has(`valtally_${id}`), id).toBe(true);
  expect(new Set(exposed.map((tool) => tool.title)).size).toBe(exposed.length);
  expect(exposed.every((tool) => tool.title && tool.title.length < 90)).toBe(true);
});

it('exposes typed journal correction actions without a generic action selector', async () => {
  for (const suffix of [
    'JournalTransactionEdit',
    'JournalTransferEdit',
    'JournalDeletion',
    'JournalRestoration',
  ]) {
    const preview = financialTools
      .tools()
      .find((tool) => tool.name === `valtally_preview${suffix}`);
    expect(preview, suffix).toBeDefined();
    const schema = preview!.inputSchema.properties!['body'] as {
      properties: Record<string, unknown>;
    };
    expect(schema.properties).not.toHaveProperty('action');
    expect(financialTools.has(`valtally_commit${suffix}`)).toBe(true);
    expect(
      (
        await financialTools.call(mcpIdentity, `valtally_preview${suffix}`, {
          body: { action: 'delete' },
        })
      ).isError,
    ).toBe(true);
  }
  expect(financialTools.has('valtally_previewJournalCorrection')).toBe(false);
  expect(financialTools.has('valtally_commitJournalCorrection')).toBe(false);
});

it('offers confirmed single edits in both catalogs and rejects incomplete or cross-action input', async () => {
  for (const catalog of [financialTools, apiTools]) {
    for (const [suffix, field] of [
      ['TransactionEdit', 'transaction'],
      ['TransferEdit', 'transfer'],
    ] as const) {
      const name = `valtally_applyJournal${suffix}`;
      const tool = catalog.tools().find((item) => item.name === name)!;
      expect(tool.inputSchema.required).toEqual(
        expect.arrayContaining(['body', 'headers', 'confirmed']),
      );
      expect(tool.inputSchema.properties).not.toHaveProperty('preview_handle');
      const schema = tool.inputSchema.properties!['body'] as { required: string[] };
      expect(schema.required).toEqual(
        expect.arrayContaining(['entry_id', 'expected_revision_id', field]),
      );
      expect(schema.required).not.toContain('action');
      expect(tool.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      });
      expect(
        (await catalog.call(mcpIdentity, name, { confirmed: true, preview_handle: randomUUID() }))
          .isError,
      ).toBe(true);
    }
    expect(catalog.has('valtally_applyJournalDeletion')).toBe(false);
    expect(catalog.has('valtally_applyJournalRestoration')).toBe(false);
  }
});

it('applies the confirmed transfer at the current revision with the exact key and PAT authority', async () => {
  const app = buildServer(baseOptions);
  const editInContext = vi.fn<ServerOptions['transactions']['corrections']['editInContext']>();
  const patId = randomUUID();
  const scopes = new Set(['transactions:read', 'transactions:write']);
  const api = createMcpApiTools(
    app,
    {
      authorize: async (_identity, write, run) => {
        expect(write).toBe(true);
        return run(unavailable(), {
          ...mcpPrincipal,
          pat: {
            personalAccessTokenId: patId,
            ownerUserId: mcpPrincipal.actorId,
            allows: (scope) => scopes.has(scope),
          },
        });
      },
    },
    { corrections: { editInContext } },
    'https://synthetic.invalid',
    'financial',
  );
  try {
    await app.ready();
    const body = {
      entry_id: randomUUID(),
      expected_revision_id: randomUUID(),
      transfer: {
        source_account_id: randomUUID(),
        destination_account_id: randomUUID(),
        source_amount: { asset_id: randomUUID(), quantity: '4.25' },
        destination_amount: { asset_id: randomUUID(), quantity: '3.5' },
        effective_date: '2025-04-20',
        tags: ['Synthetic'],
      },
    };
    const headers = { 'idempotency-key': randomUUID() };
    const edit = { body, headers, confirmed: true };
    const apply = (args: unknown) =>
      api.call(mcpIdentity, 'valtally_applyJournalTransferEdit', args);
    for (const invalid of [
      { body, headers },
      { ...edit, confirmed: false },
      { body, confirmed: true },
      { ...edit, body: { ...body, action: 'delete' } },
    ])
      expect(JSON.stringify(await apply(invalid))).toContain('invalid_tool_arguments');
    expect(JSON.stringify(await apply(edit))).toContain('insufficient_scope');
    expect(editInContext).not.toHaveBeenCalled();
    scopes.add('configuration:write');
    const revision = randomUUID();
    editInContext.mockResolvedValue({
      ok: true,
      result: {
        journalEntryId: body.entry_id,
        journalEntryRevisionId: revision,
        ledgerVersion: '2',
      },
    });
    const posted = await apply(edit);
    expect(posted.isError).not.toBe(true);
    expect(JSON.stringify(posted)).toContain(revision);
    expect(editInContext.mock.calls[0]!.slice(1)).toEqual([
      {
        actorId: mcpPrincipal.actorId,
        financialSpaceId: mcpPrincipal.financialSpaceId,
        idempotencyKey: headers['idempotency-key'],
        command: {
          action: 'edit',
          entryId: body.entry_id,
          expectedRevisionId: body.expected_revision_id,
          transfer: {
            sourceAccountId: body.transfer.source_account_id,
            destinationAccountId: body.transfer.destination_account_id,
            sourceAmount: { assetId: body.transfer.source_amount.asset_id, quantity: '4.25' },
            destinationAmount: {
              assetId: body.transfer.destination_amount.asset_id,
              quantity: '3.5',
            },
            effectiveDate: body.transfer.effective_date,
            tags: ['Synthetic'],
          },
        },
      },
      { mechanism: 'personal_access_token', personalAccessTokenId: patId },
    ]);
    scopes.delete('transactions:write');
    expect(JSON.stringify(await apply(edit))).toContain('insufficient_scope');
    expect(editInContext).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
});

it('keeps public runtime guidance and hosted skill within the same financial catalog', async () => {
  const { mcpSkill } = await import('../../src/mcp/skill.js');
  const { mcpInstructions } = await import('../../src/mcp/tools.js');
  const { describeMcpContract } = await import('../../src/mcp/contract.js');
  const setup = { clients: [], toolProfile: 'financial' as const };
  const skill = mcpSkill('https://synthetic.invalid/mcp', false, setup);
  const instructions = mcpInstructions('financial');
  for (const [id] of MCP_OPERATIONS.filter(
    ([id, , , mode]) =>
      mode === 'browser' ||
      ['listPersonalAccessTokens', 'listBankProviderCredentials'].includes(id),
  )) {
    expect(skill, id).not.toContain(`valtally_${id}`);
    expect(instructions, id).not.toContain(id);
  }
  for (const guidance of [skill, instructions]) {
    expect(guidance).toContain('operation_limit_reached is an atomic rejected command');
    expect(guidance).toContain('original retry identity');
    expect(guidance).not.toContain('- Browser-only workflows:');
  }
  for (const guidance of [skill, instructions]) {
    expect(guidance).toContain('applyJournalTransactionEdit');
    expect(guidance).toContain('applyJournalTransferEdit');
    expect(guidance).not.toContain('preview_limit_reached');
  }
  expect(skill).toContain('| valtally_applyJournalTransactionEdit | write |');
  expect(skill).toContain('valtally_previewJournalDeletion');
  expect(skill).not.toContain('| valtally_previewJournalCorrection |');
  const contract = describeMcpContract(
    'https://synthetic.invalid/mcp',
    financialTools.tools(),
    false,
    setup,
  );
  expect(contract.hosted_skill_sha256).toBe(createHash('sha256').update(skill).digest('hex'));
  expect(contract.tool_count).toBe(financialTools.tools().length);
});

it('binds a typed correction handle to its action, grant and credential and replays the unchanged command', async () => {
  const { readDatabaseFixture } = await import('./helpers/read-database.js');
  let saved: Record<string, unknown> | undefined;
  const db = await readDatabaseFixture('preview', [], (query) => {
    if (query.sql.startsWith('insert into "mcp_api_previews"')) {
      const columns = query.sql
        .match(/\(([^)]+)\) values/)![1]!
        .split(', ')
        .map((key) => key.replaceAll('"', ''));
      saved = Object.fromEntries(columns.map((key, index) => [key, query.parameters[index]]));
      saved['request'] = JSON.parse(saved['request'] as string) as unknown;
      saved['next_offset'] = null;
      saved['completed_at'] = null;
    }
    if (query.sql.includes('count(')) return [{ count: '100' }];
    if (query.sql.startsWith('select * from "mcp_api_previews"') && saved) {
      return ['financial_space_id', 'connection_id', 'credential_id', 'id'].every((key) =>
        query.parameters.includes(saved![key]),
      )
        ? [saved]
        : [];
    }
    return [];
  });
  const body = { entry_id: randomUUID(), expected_revision_id: randomUUID() };
  const receipt = `vlt_correction_preview_1.synthetic.${'a'.repeat(43)}`;
  const preview = vi.fn().mockResolvedValue({
    ok: true,
    result: {
      ...body,
      action: 'delete',
      balance_changes: [],
      receipt,
      receipt_expires_at: '2099-01-01T00:00:00Z',
    },
  });
  const commit = vi
    .fn<NonNullable<ServerOptions['transactions']>['corrections']['commitInContext']>()
    .mockResolvedValue({
      ok: true,
      result: {
        journalEntryId: body.entry_id,
        journalEntryRevisionId: randomUUID(),
        ledgerVersion: '1',
      },
    });
  const app = buildServer({
    ...baseOptions,
    transactions: {
      corrections: { previewInContext: preview, commitInContext: commit },
    } as unknown as ServerOptions['transactions'],
  });
  let principal = { ...mcpPrincipal, credentialId: randomUUID() };
  const initial = { ...principal };
  const api = createMcpApiTools(
    app,
    {
      authorize: (_identity, _write, run) => db.transaction().execute((trx) => run(trx, principal)),
    },
    unavailable(),
    'https://synthetic.invalid',
    'financial',
  );
  try {
    await app.ready();
    const result = await api.call(mcpIdentity, 'valtally_previewJournalDeletion', { body });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const wire = JSON.parse((result.content[0] as { text: string }).text) as {
      data: { preview_handle: string };
    };
    expect(JSON.stringify(result)).not.toContain(receipt);
    expect(saved).toMatchObject({
      operation_id: 'previewJournalCorrection',
      request: {
        body: { ...body, action: 'delete' },
        correction_variant: 'JournalDeletion',
      },
    });
    const args = { preview_handle: wire.data.preview_handle, confirmed: true };
    for (const name of ['JournalRestoration', 'JournalTransactionEdit', 'JournalTransferEdit'])
      expect((await api.call(mcpIdentity, `valtally_commit${name}`, args)).isError).toBe(true);
    expect(
      (
        await api.call(mcpIdentity, 'valtally_commitJournalDeletion', {
          ...args,
          body: { action: 'restore' },
        })
      ).isError,
    ).toBe(true);
    for (const key of ['financialSpaceId', 'connectionId', 'credentialId'] as const) {
      principal = { ...initial, [key]: randomUUID() };
      expect((await api.call(mcpIdentity, 'valtally_commitJournalDeletion', args)).isError).toBe(
        true,
      );
    }
    expect(commit).not.toHaveBeenCalled();
    principal = initial;
    for (let repeat = 0; repeat < 2; repeat++) {
      const posted = await api.call(mcpIdentity, 'valtally_commitJournalDeletion', args);
      expect(posted.isError, JSON.stringify(posted)).not.toBe(true);
    }
    const storedRequest = saved!['request'] as {
      correction_variant?: string;
      body: Record<string, unknown>;
    };
    storedRequest.correction_variant = 'JournalRestoration';
    expect((await api.call(mcpIdentity, 'valtally_commitJournalDeletion', args)).isError).toBe(
      true,
    );
    delete storedRequest.correction_variant;
    expect((await api.call(mcpIdentity, 'valtally_commitJournalRestoration', args)).isError).toBe(
      true,
    );
    storedRequest.body['restore_revision_id'] = randomUUID();
    expect((await api.call(mcpIdentity, 'valtally_commitJournalDeletion', args)).isError).toBe(
      true,
    );
    delete storedRequest.body['restore_revision_id'];
    const legacyRetry = await api.call(mcpIdentity, 'valtally_commitJournalDeletion', args);
    expect(legacyRetry.isError, JSON.stringify(legacyRetry)).not.toBe(true);
    expect(commit.mock.calls[0]![1]).toEqual(commit.mock.calls[2]![1]);
    expect(commit).toHaveBeenCalledTimes(3);
    expect(commit.mock.calls[0]![1]).toEqual(commit.mock.calls[1]![1]);
    expect(commit.mock.calls[0]![1]).toMatchObject({
      financialSpaceId: initial.financialSpaceId,
      receipt,
      command: { action: 'delete', entryId: body.entry_id },
      idempotencyKey: expect.any(String) as unknown,
    });
  } finally {
    await app.close();
    await db.destroy();
  }
});

import { replacementRecurrence } from '../../src/plugins/calendar/replacement.js';

const replacementSource = {
  start_date: '2024-01-31',
  frequency: 'monthly' as const,
  next_index: 1,
  next_date: '2024-02-29',
  archived: false,
  version: 4,
};
it('preserves the original monthly anchor when editing the exact next occurrence', () => {
  expect(replacementRecurrence(replacementSource, '2024-02-29', 'monthly')).toEqual({
    start_date: '2024-01-31',
    next_index: 1,
    next_date: '2024-02-29',
  });
});
it('intentionally restarts the series only after an explicit date or frequency change', () => {
  expect(replacementRecurrence(replacementSource, '2024-03-02', 'monthly')).toEqual({
    start_date: '2024-03-02',
    next_index: 0,
    next_date: '2024-03-02',
  });
  expect(replacementRecurrence(replacementSource, '2024-02-29', 'weekly')).toEqual({
    start_date: '2024-02-29',
    next_index: 0,
    next_date: '2024-02-29',
  });
});
it('rejects stopped/completed sources and any date that could reintroduce processed history', () => {
  for (const value of [
    { ...replacementSource, archived: true },
    { ...replacementSource, next_date: null },
  ])
    expect(() => replacementRecurrence(value, '2024-02-29', 'monthly')).toThrow();
  expect(() => replacementRecurrence(replacementSource, '2024-02-28', 'monthly')).toThrow();
  expect(() =>
    replacementRecurrence(replacementSource, '2024-02-29', 'monthly', '2024-03-31'),
  ).toThrow();
  expect(() => replacementRecurrence(replacementSource, '2024-02-30', 'monthly')).toThrow();
});

it('keeps resolved history independent of new recurrence bounds and excludes pre-cursor plans', async () => {
  const { monthOccurrences } = await import('../../src/plugins/calendar/service.js');
  const row = {
    start_date: '2024-01-31',
    end_date: null,
    frequency: 'monthly' as const,
    archived: false,
    next_index: 2,
  };
  expect(monthOccurrences(row, '2024-02', [])).toEqual([]);
  const posted = {
    effective_date: '2024-02-15',
    status: 'posted' as const,
    journal_entry_id: 'entry',
  };
  const blocked = {
    effective_date: '2024-02-29',
    status: 'blocked' as const,
    journal_entry_id: null,
  };
  expect(
    monthOccurrences({ ...row, archived: true, end_date: '2024-02-01' }, '2024-02', [
      posted,
      blocked,
    ]),
  ).toEqual([posted]);
});

it('keeps demo credentials in a read-only session bound to one space', async () => {
  const userId = randomUUID();
  const spaceId = randomUUID();
  const otherId = randomUUID();
  const csrf = 'synthetic-demo-csrf';
  const demoCookie = '__Host-valtally_demo_session';
  const csrfCookie = '__Host-valtally_csrf';
  const demoToken = 'synthetic-demo-credential';
  const demoSession = {
    sessionId: randomUUID(),
    userId,
    csrfTokenHash: createHash('sha256').update(csrf).digest('hex'),
  };
  const revoke = vi.fn().mockResolvedValue(undefined);
  const app = buildServer({
    ...baseOptions,
    access: {
      ...baseOptions.access,
      isSetupRequired: () => Promise.resolve(false),
      authenticate: () => Promise.resolve(undefined),
      logOut: revoke,
    },
    preferences: {
      ...baseOptions.preferences,
      read: vi.fn().mockResolvedValue({
        version: 1,
        uiLocale: 'en',
        reportPresets: [
          {
            id: randomUUID(),
            space_id: spaceId,
            name: 'Synthetic report',
            period: 'all',
            filters: {},
          },
          {
            id: randomUUID(),
            space_id: otherId,
            name: 'Foreign report',
            period: 'all',
            filters: {},
          },
        ],
      }),
    },
    demoSessions: {
      logIn: () =>
        Promise.resolve({
          ok: true,
          user: { id: userId, username: 'demo1' },
          credentials: { sessionToken: demoToken, csrfToken: csrf },
        }),
      authenticate: (token: string) =>
        Promise.resolve(
          token === demoToken ? { session: demoSession, username: 'demo1', spaceId } : undefined,
        ),
    },
    spaces: {
      ...baseOptions.spaces,
      readForActor: vi.fn().mockResolvedValue({
        id: spaceId,
        name: 'demo1 · Fictional profile',
        timezone: 'UTC',
        defaultLocale: 'en',
        baseAsset: {
          id: randomUUID(),
          code: 'EUR',
          kind: 'fiat',
          decimalPlaces: 2,
          displayPrecision: 2,
        },
        createdAt: new Date(),
        updatedAt: new Date(),
        version: 1,
      }),
    },
  });
  const cookie = { [demoCookie]: demoToken, [csrfCookie]: csrf };
  const headers = {
    host: 'valtally.test',
    origin: 'https://valtally.test',
    'x-valtally-csrf': csrf,
  };
  try {
    const guest = await app.inject('/api/v1/auth/session');
    expect(guest.json()).toMatchObject({ authenticated: false, demo_available: true });
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/demo-session',
      headers,
      cookies: { [csrfCookie]: csrf },
      payload: { username: 'demo1', password: 'synthetic-shared-demo-password' },
    });
    expect(signIn.statusCode).toBe(200);
    expect(signIn.cookies.map((entry) => entry.name).sort()).toEqual([csrfCookie, demoCookie]);

    const authenticated = await app.inject({ url: '/api/v1/auth/session', cookies: cookie });
    expect(authenticated.json()).toMatchObject({
      authenticated: true,
      read_only: true,
      user: { username: 'demo1' },
    });
    const spaces = await app.inject({ url: '/api/v1/spaces', cookies: cookie });
    expect(spaces.json<{ spaces: { id: string }[] }>().spaces.map((space) => space.id)).toEqual([
      spaceId,
    ]);
    const preferences = await app.inject({ url: '/api/v1/preferences', cookies: cookie });
    expect(preferences.json<{ report_presets: unknown[] }>().report_presets).toEqual([
      expect.objectContaining({
        space_id: spaceId,
        name: 'Synthetic report',
      }),
    ]);
    const copied = await app.inject({
      url: '/api/v1/auth/session',
      cookies: { '__Host-valtally_session': demoToken },
    });
    expect(copied.json()).toMatchObject({ authenticated: false });
    const mixed = await app.inject({
      url: '/api/v1/auth/session',
      cookies: { ...cookie, '__Host-valtally_session': 'synthetic-regular-token' },
    });
    expect(mixed.statusCode).toBe(400);
    expect(mixed.cookies).toContainEqual(expect.objectContaining({ name: demoCookie, maxAge: 0 }));

    for (const [method, url] of [
      ['GET', `/api/v1/spaces/${otherId}/reports`],
      ['GET', '/api/v1/auth/mcp/request'],
      ['POST', `/api/v1/spaces/${spaceId}/transactions/commit`],
      ['POST', `/api/v1/spaces/${spaceId}/personal-access-tokens`],
      ['POST', '/api/v1/auth/identity/start'],
      ['PUT', '/api/v1/preferences'],
    ] as const) {
      const refusal = await app.inject({ method, url, headers, cookies: cookie });
      expect(refusal.statusCode, `${method} ${url}`).toBe(403);
    }
    const logout = await app.inject({
      method: 'DELETE',
      url: '/api/v1/auth/session',
      headers,
      cookies: cookie,
    });
    expect(logout.statusCode).toBe(204);
    expect(revoke).toHaveBeenCalledWith(demoSession.sessionId);
    expect(logout.cookies).toContainEqual(expect.objectContaining({ name: demoCookie, maxAge: 0 }));
  } finally {
    await app.close();
  }
});

it('stores a separate demo session credential and refuses unmarked or remapped ledgers', async () => {
  const { createDemoSessions, parseDemoAccounts } =
    await import('../../src/access/demo-sessions.js');
  const { authenticateSession } = await import('../../src/access/sessions.js');
  const account = {
    username: 'demo1',
    subject: randomUUID(),
    actorId: randomUUID(),
    spaceId: randomUUID(),
  };
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  let marker = 'demo1 · Synthetic demo';
  let stored: { digest: string; csrfHash: string; issuer: string } | undefined;
  let full = false;
  connection.executeQuery = <R>(query: import('kysely').CompiledQuery) => {
    if (query.sql.includes('from "financial_space_members" as "m"')) {
      expect(query.parameters).toEqual(
        expect.arrayContaining([account.actorId, account.spaceId, account.subject, 'owner']),
      );
      return Promise.resolve({ rows: [{ name: marker }] as R[] });
    }
    if (query.sql.startsWith('select "identity_session_id" from "sessions"') && full) {
      return Promise.resolve({
        rows: Array.from({ length: 128 }, () => ({ identity_session_id: '' })) as R[],
      });
    }
    if (query.sql.startsWith('insert into "sessions"')) {
      const [actorId, digest, csrfHash, , issuer] = query.parameters as string[];
      expect(actorId).toBe(account.actorId);
      stored = { digest: digest!, csrfHash: csrfHash!, issuer: issuer! };
      return Promise.resolve({ rows: [] });
    }
    if (
      query.sql.startsWith('update "sessions"') &&
      stored &&
      query.parameters.includes(stored.digest)
    ) {
      return Promise.resolve({
        rows: [
          {
            id: randomUUID(),
            user_id: account.actorId,
            csrf_token_hash: stored.csrfHash,
            identity_issuer: stored.issuer,
            identity_recent: false,
          },
        ] as R[],
      });
    }
    return Promise.resolve({ rows: [] });
  };
  driver.acquireConnection = () => Promise.resolve(connection);
  const db = new Kysely<import('../../src/database.js').DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (instance) => new PostgresIntrospector(instance),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const password = Buffer.alloc(32, 3).toString('base64url');
  const options = {
    db,
    passwordDigest: createHash('sha256').update(password).digest('hex'),
    identityIssuer: 'https://synthetic.invalid/realms/valtally',
    masterKey: Buffer.alloc(32, 5),
    accounts: parseDemoAccounts(JSON.stringify([account])),
  };
  const login = {
    username: 'demo1',
    password,
    clientAddress: '192.0.2.1',
  };
  try {
    expect(() => parseDemoAccounts(JSON.stringify([account, account]))).toThrow();
    expect(() => parseDemoAccounts(JSON.stringify([{ ...account, username: 'owner' }]))).toThrow();
    const service = createDemoSessions(options);
    const result = await service.logIn(login);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Synthetic demo login failed');
    const token = result.credentials.sessionToken;
    expect(await authenticateSession(db, token)).toBeUndefined();
    expect(await service.authenticate(token)).toMatchObject({
      username: 'demo1',
      spaceId: account.spaceId,
      session: { userId: account.actorId, identityIssuer: 'urn:valtally:public-demo:v1' },
    });
    expect(await service.authenticate(token + 'A')).toBeUndefined();
    const remapped = createDemoSessions({
      ...options,
      accounts: [{ ...account, spaceId: randomUUID() }],
    });
    expect(await remapped.authenticate(token)).toBeUndefined();
    expect(await service.logIn({ ...login, password: 'demo1' })).toMatchObject({ ok: false });
    const rotated = createDemoSessions({
      ...options,
      passwordDigest: createHash('sha256')
        .update(Buffer.alloc(32, 4).toString('base64url'))
        .digest('hex'),
    });
    expect(await rotated.authenticate(token)).toBeUndefined();
    expect(await rotated.logIn(login)).toMatchObject({ ok: false });
    full = true;
    expect(await service.logIn(login)).toMatchObject({
      ok: false,
      failure: { kind: 'rate_limited' },
    });
    full = false;
    marker = 'Personal finances';
    expect(await service.authenticate(token)).toBeUndefined();
    expect(await service.logIn(login)).toMatchObject({ ok: false });
  } finally {
    await db.destroy();
  }
});
