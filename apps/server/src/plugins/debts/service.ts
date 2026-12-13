import { deleteAccountActivity } from '../../ledger/account-activity-deletion.js';
import { acquireLedgerWriteLock } from '../../ledger/journal.js';
// tenancy-family: debts
import { sql, type Transaction } from 'kysely';
import type { SpacesService } from '../../access/spaces.js';
import { createAuditWriter, type AccountCreatedAuditReference } from '../../audit/service.js';
import {
  beginConfigurationCommand,
  ConfigurationFailure,
  type ConfigurationCommand,
} from '../../commands/configuration.js';
import type { DatabaseSchema } from '../../database.js';
import { createOutboxWriter } from '../../events/outbox.js';
import { assetBody } from '../../http/views.js';
import type { AccountsService } from '../../ledger/accounts.js';
import { readDebtPositions } from '../../ledger/debt-positions.js';
import { formatAtomicQuantity } from '../../ledger/opening-amount.js';
import { readReportVersion } from '../../ledger/reports.js';
import type { TransfersService } from '../../ledger/transfers.js';

export type Direction = 'lent' | 'borrowed';
export function debtProgress(
  debits: bigint,
  credits: bigint,
  direction: Direction,
  due: string | null,
  today: string,
  needsReview = false,
) {
  const principal = direction === 'lent' ? debits : credits;
  const repaid = direction === 'lent' ? credits : debits;
  const remaining = principal - repaid;
  return {
    principal,
    repaid,
    remaining,
    state:
      needsReview || remaining < 0n
        ? ('review' as const)
        : principal === 0n && repaid === 0n
          ? ('draft' as const)
          : remaining === 0n
            ? ('settled' as const)
            : due && due < today
              ? ('overdue' as const)
              : ('open' as const),
  };
}
export interface DebtFunding {
  money_account_id: string;
  quantity: string;
  effective_date: string;
}
export interface DebtInput {
  direction: Direction;
  counterparty: string;
  due_date: string | null;
  note: string;
  account_id: string | null;
  asset_id: string;
}
export async function setDebt(
  trx: Transaction<DatabaseSchema>,
  spaces: SpacesService,
  accounts: AccountsService,
  command: ConfigurationCommand & DebtInput & { funding?: DebtFunding },
  authentication: AccountCreatedAuditReference['authentication'],
  transfers?: TransfersService,
) {
  if (
    !command.counterparty.trim() ||
    [...command.counterparty].length > 80 ||
    [...command.note].length > 2000 ||
    (command.due_date !== null &&
      (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(command.due_date) ||
        !Number.isFinite(Date.parse(`${command.due_date}T00:00:00Z`)) ||
        new Date(`${command.due_date}T00:00:00Z`).toISOString().slice(0, 10) !== command.due_date))
  )
    throw new ConfigurationFailure('validation_failed');
  if (
    command.funding &&
    (command.expectedVersion !== 0 || command.account_id !== null || !transfers)
  )
    throw new ConfigurationFailure('validation_failed');
  const work = await beginConfigurationCommand(trx, spaces, command, 'setDebt', [
    command.direction,
    command.counterparty,
    command.due_date,
    command.note,
    command.account_id,
    command.asset_id,
    ...(command.funding
      ? [
          'funding-v1',
          command.funding.money_account_id,
          command.funding.quantity,
          command.funding.effective_date,
        ]
      : []),
  ]);
  if (work.replayed) return { resource_id: command.id };
  await acquireLedgerWriteLock(trx, command.financialSpaceId);
  const prior = await trx
    .selectFrom('debts')
    .selectAll()
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .executeTakeFirst();
  if (prior?.deleted_at) throw new ConfigurationFailure('not_found');
  if ((prior?.version ?? 0) !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  if (prior && (prior.account_id !== command.account_id || prior.direction !== command.direction))
    throw new ConfigurationFailure('validation_failed');
  let accountId = command.account_id;
  if (!prior) {
    const count = await trx
      .selectFrom('debts')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('deleted_at', 'is', null)
      .executeTakeFirstOrThrow();
    if (BigInt(count.count) >= 500n) throw new ConfigurationFailure('validation_failed');
  }
  if (!accountId) {
    const created = await accounts.createInContext(
      trx,
      {
        actorId: command.actorId,
        financialSpaceId: command.financialSpaceId,
        idempotencyKey: `debt-account:${command.id}`,
        name: command.counterparty,
        accountType: 'generic',
        accountingRole: command.direction === 'lent' ? 'asset' : 'liability',
        accountGroup: command.direction === 'lent' ? 'receivables' : 'liabilities',
        assetPolicy: { kind: 'single_asset', asset: { id: command.asset_id } },
      },
      authentication,
    );
    if (!created.ok) throw new ConfigurationFailure(created.failure.kind);
    accountId = created.result.accountId;
  }
  const account = await accounts.readInContext(
    trx,
    command.actorId,
    command.financialSpaceId,
    accountId,
  );
  if (!account) throw new ConfigurationFailure('not_found');
  if (
    account.assetPolicy.asset.id !== command.asset_id ||
    account.accountingRole !== (command.direction === 'lent' ? 'asset' : 'liability') ||
    (!prior &&
      (account.archived ||
        account.accountGroup !== (command.direction === 'lent' ? 'receivables' : 'liabilities')))
  )
    throw new ConfigurationFailure('validation_failed');
  const duplicate = await trx
    .selectFrom('debts')
    .select('id')
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('account_id', '=', accountId)
    .where('id', '!=', command.id)
    .executeTakeFirst();
  if (duplicate) throw new ConfigurationFailure('validation_failed');
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  const metadata = {
    counterparty: command.counterparty,
    due_date: command.due_date,
    note: command.note,
  };
  if (prior)
    await trx
      .updateTable('debts')
      .set({ ...metadata, version: prior.version + 1 })
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('id', '=', command.id)
      .execute();
  else
    await trx
      .insertInto('debts')
      .values({
        ...metadata,
        id: command.id,
        financial_space_id: command.financialSpaceId,
        account_id: accountId,
        direction: command.direction,
      })
      .execute();
  if (command.funding && transfers) {
    const funding = command.funding;
    const money = await accounts.readInContext(
      trx,
      command.actorId,
      command.financialSpaceId,
      funding.money_account_id,
    );
    if (!money) throw new ConfigurationFailure('not_found');
    if (
      money.archived ||
      money.accountGroup !== 'money' ||
      money.assetPolicy.asset.id !== command.asset_id
    )
      throw new ConfigurationFailure('validation_failed');
    const request = {
      actorId: command.actorId,
      financialSpaceId: command.financialSpaceId,
      command: {
        sourceAccountId: command.direction === 'lent' ? money.id : accountId,
        destinationAccountId: command.direction === 'lent' ? accountId : money.id,
        sourceAmount: { assetId: command.asset_id, quantity: funding.quantity },
        destinationAmount: { assetId: command.asset_id, quantity: funding.quantity },
        effectiveDate: funding.effective_date,
      },
    };
    const preview = await transfers.previewInContext(trx, request);
    if (!preview.ok)
      throw new ConfigurationFailure(
        preview.failure.kind === 'not_found' ? 'not_found' : 'validation_failed',
      );
    const committed = await transfers.commitInContext(
      trx,
      {
        ...request,
        receipt: preview.result.receipt,
        idempotencyKey: `debt-funding:${command.id}`,
      },
      authentication,
    );
    if (!committed.ok)
      throw new ConfigurationFailure(
        committed.failure.kind === 'idempotency_conflict' ||
          committed.failure.kind === 'idempotency_in_progress' ||
          committed.failure.kind === 'not_found'
          ? committed.failure.kind
          : 'validation_failed',
      );
  }
  const ref = {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: command.id,
    resourceId: command.id,
    occurredAt: new Date(),
    correlationId: reservation.correlationId,
    authentication,
    kind: 'debt.updated' as const,
  };
  await createAuditWriter().append(trx, ref);
  await createOutboxWriter().append(trx, ref);
  return { resource_id: command.id };
}
export async function listDebts(
  trx: Transaction<DatabaseSchema>,
  spaces: SpacesService,
  accounts: AccountsService,
  spaceId: string,
  actorId: string,
) {
  const ledger_version = await readReportVersion(trx, spaceId);
  const space = await spaces.readInContext(trx, spaceId);
  if (!space) throw new ConfigurationFailure('not_found');
  const clock = await sql<{
    today: string;
  }>`select (current_timestamp AT TIME ZONE ${space.timezone})::date::text as today`.execute(trx);
  const today = clock.rows[0]!.today;
  const rows = await trx
    .selectFrom('debts')
    .selectAll()
    .select(sql<string | null>`due_date::text`.as('due_date'))
    .where('financial_space_id', '=', spaceId)
    .where('deleted_at', 'is', null)
    .orderBy('id')
    .execute();
  const positions = await readDebtPositions(
    trx,
    spaceId,
    rows.map((r) => r.account_id),
  );
  const debts = [];
  const totals = new Map<
    string,
    { asset: ReturnType<typeof assetBody>; owed_to_me: bigint; i_owe: bigint }
  >();
  for (const d of rows) {
    const account = await accounts.readInContext(trx, actorId, spaceId, d.account_id);
    if (!account) throw new ConfigurationFailure('not_found');
    const asset = assetBody(account.assetPolicy.asset);
    const p = positions.find((p) => p.account_id === d.account_id);
    const progress = debtProgress(
      BigInt(p?.debits ?? '0'),
      BigInt(p?.credits ?? '0'),
      d.direction,
      d.due_date,
      today,
      p?.non_principal_activity ?? false,
    );
    const format = (n: bigint) => formatAtomicQuantity(n, asset.decimal_places);
    const total = totals.get(asset.id) ?? { asset, owed_to_me: 0n, i_owe: 0n };
    if (d.direction === 'lent') total.owed_to_me += progress.remaining;
    else total.i_owe += progress.remaining;
    totals.set(asset.id, total);
    debts.push({
      id: d.id,
      version: d.version,
      account_id: d.account_id,
      account_name: account.name,
      archived: account.archived ?? false,
      direction: d.direction,
      counterparty: d.counterparty,
      due_date: d.due_date,
      note: d.note,
      asset,
      first_date: p?.first_date ?? null,
      principal: format(progress.principal),
      repaid: format(progress.repaid),
      remaining: format(progress.remaining),
      state: progress.state,
    });
  }
  return {
    ledger_version,
    today,
    debts,
    totals: [...totals.values()].map((t) => ({
      asset: t.asset,
      owed_to_me: formatAtomicQuantity(t.owed_to_me, t.asset.decimal_places),
      i_owe: formatAtomicQuantity(t.i_owe, t.asset.decimal_places),
    })),
  };
}

/** One transaction owns the debt tombstone, Ledger deletions and durable retry result. */
export async function deleteDebt(
  trx: Transaction<DatabaseSchema>,
  spaces: SpacesService,
  command: ConfigurationCommand & { expectedLedgerVersion: string },
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const work = await beginConfigurationCommand(trx, spaces, command, 'deleteDebt', [
    command.expectedLedgerVersion,
  ]);
  if (work.replayed) return { resource_id: command.id };
  await acquireLedgerWriteLock(trx, command.financialSpaceId);
  const debt = await trx
    .selectFrom('debts')
    .selectAll()
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!debt) throw new ConfigurationFailure('not_found');
  if (debt.version !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  await readReportVersion(trx, command.financialSpaceId, command.expectedLedgerVersion);
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  const occurredAt = new Date();
  await deleteAccountActivity(
    trx,
    {
      financialSpaceId: command.financialSpaceId,
      actorId: command.actorId,
      accountId: debt.account_id,
      correlationId: reservation.correlationId,
      occurredAt,
    },
    authentication,
  );
  await trx
    .updateTable('debts')
    .set({ deleted_at: occurredAt, version: debt.version + 1 })
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .execute();
  const ref = {
    kind: 'debt.deleted' as const,
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: command.id,
    resourceId: command.id,
    occurredAt,
    correlationId: reservation.correlationId,
    authentication,
  };
  await createAuditWriter().append(trx, ref);
  await createOutboxWriter().append(trx, ref);
  return { resource_id: command.id };
}
