import { readSpaceEntitlement, spacePlanPolicy } from '../../access/space-plan.js';
import { readOperationUsage } from '../../ledger/operation-quota.js';
// tenancy-family: background jobs
import { sql, type Transaction } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import type { DatabaseSchema, SchedulesTable } from '../../database.js';
import type { SpacesService } from '../../access/spaces.js';
import type { TransactionsService, TransactionCommand } from '../../ledger/transactions.js';
import type { TransfersService, TransferCommand } from '../../ledger/transfers.js';
import { acquireLedgerWriteLock, readLedgerClock } from '../../ledger/journal.js';
import { formatAtomicQuantity } from '../../ledger/opening-amount.js';
import { createAuditWriter, type AccountCreatedAuditReference } from '../../audit/service.js';
import { createOutboxWriter } from '../../events/outbox.js';
import {
  beginConfigurationCommand,
  ConfigurationFailure,
  type ConfigurationCommand,
} from '../../commands/configuration.js';
import { occurrenceDate, occurrenceIndex, validDate, type Frequency } from './dates.js';
import { replacementRecurrence } from './replacement.js';
import { activation } from '../activation.js';
import { bundledCatalog } from '../catalog.js';
import { createPluginAccessService, type PluginAccessService } from '../../access/plugin-access.js';

type Trx = Transaction<DatabaseSchema>;
type Auth = AccountCreatedAuditReference['authentication'];
export type Owners = {
  spaces: SpacesService;
  transactions: TransactionsService;
  transfers: TransfersService;
  pluginAccess?: PluginAccessService | undefined;
};
function schedules(trx: Trx, space: string) {
  return trx
    .selectFrom('payment_schedules')
    .selectAll()
    .select([
      sql<string>`start_date::text`.as('start_date'),
      sql<string | null>`end_date::text`.as('end_date'),
      sql<string | null>`next_date::text`.as('next_date'),
    ])
    .where('financial_space_id', '=', space);
}
export type ScheduleCommand = TransactionCommand | TransferCommand;
export function scheduleCommand(row: SchedulesTable, date = row.start_date): ScheduleCommand {
  const amount = {
    assetId: row.asset_id,
    quantity: formatAtomicQuantity(BigInt(row.amount_atoms), row.decimal_places),
  };
  if ('sourceAccountId' in row.template)
    return { ...row.template, effectiveDate: date, sourceAmount: amount };
  return {
    ...row.template,
    effectiveDate: date,
    amount,
  };
}
async function emit(
  trx: Trx,
  command: ConfigurationCommand,
  authentication: Auth,
  correlationId: string,
  archived: boolean,
) {
  const ref = {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: command.id,
    resourceId: command.id,
    correlationId,
    occurredAt: new Date(),
    authentication,
    kind: 'schedule.updated' as const,
  };
  await createAuditWriter().append(trx, ref);
  await createOutboxWriter().append(trx, { ...ref, archived });
}
export async function setSchedule(
  trx: Trx,
  owners: Owners,
  input: ConfigurationCommand & {
    transaction?: ScheduleCommand | undefined;
    replacesScheduleId?: string | undefined;
    expectedReplacedVersion?: number | undefined;
    frequency?: Frequency | undefined;
    endDate?: string | null | undefined;
    mode: 'automatic' | 'confirmation';
    archived: boolean;
  },
  authentication: Auth,
) {
  const replacing = input.replacesScheduleId !== undefined;
  if (
    replacing !== (input.expectedReplacedVersion !== undefined) ||
    (replacing &&
      (input.expectedVersion !== 0 ||
        input.replacesScheduleId === input.id ||
        !Number.isSafeInteger(input.expectedReplacedVersion) ||
        input.expectedReplacedVersion! < 1))
  )
    throw new ConfigurationFailure('validation_failed');
  const work = await beginConfigurationCommand(trx, owners.spaces, input, 'setSchedule', [
    input.transaction ?? null,
    input.frequency ?? null,
    input.endDate ?? null,
    input.mode,
    input.archived,
    // Keep legacy request digests identical for ordinary create/mode/stop retries.
    ...(replacing ? [input.replacesScheduleId, input.expectedReplacedVersion] : []),
  ]);
  if (work.replayed) return { resource_id: input.id };
  await acquireLedgerWriteLock(trx, input.financialSpaceId);
  const prior = await schedules(trx, input.financialSpaceId)
    .where('id', '=', input.id)
    .executeTakeFirst();
  if ((prior?.version ?? 0) !== input.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  let replaced: SchedulesTable | undefined;
  if (prior) {
    if (
      replacing ||
      input.transaction ||
      input.frequency ||
      input.endDate ||
      (prior.archived && !input.archived)
    )
      throw new ConfigurationFailure('validation_failed');
  } else {
    const command = input.transaction;
    const space = await owners.spaces.readInContext(trx, input.financialSpaceId);
    if (replacing) {
      replaced = await schedules(trx, input.financialSpaceId)
        .where('id', '=', input.replacesScheduleId!)
        .executeTakeFirst();
      if (!replaced) throw new ConfigurationFailure('not_found');
      if (replaced.version !== input.expectedReplacedVersion)
        throw new ConfigurationFailure('precondition_failed');
    }
    const processed = replaced
      ? await trx
          .selectFrom('payment_occurrences')
          .select(sql<string>`effective_date::text`.as('effective_date'))
          .where('financial_space_id', '=', input.financialSpaceId)
          .where('schedule_id', '=', replaced.id)
          .where('status', 'in', ['posted', 'skipped'])
          .orderBy('effective_date', 'desc')
          .limit(1)
          .executeTakeFirst()
      : undefined;
    const recurrence =
      replaced && command && input.frequency
        ? replacementRecurrence(
            replaced,
            command.effectiveDate,
            input.frequency,
            processed?.effective_date,
          )
        : undefined;
    if (
      !command ||
      !space ||
      !input.frequency ||
      input.archived ||
      !validDate(command.effectiveDate) ||
      (!replaced &&
        command.effectiveDate < (await readLedgerClock(trx, space.timezone)).localDate) ||
      (input.endDate && (!validDate(input.endDate) || input.endDate < command.effectiveDate)) ||
      Buffer.byteLength(JSON.stringify(command)) > 8192
    )
      throw new ConfigurationFailure('validation_failed');
    let values: Pick<
      SchedulesTable,
      | 'account_id'
      | 'destination_account_id'
      | 'category_id'
      | 'asset_id'
      | 'amount_atoms'
      | 'decimal_places'
      | 'template'
    >;
    const context = { actorId: input.actorId, financialSpaceId: input.financialSpaceId };
    if ('sourceAccountId' in command) {
      const prepared = await owners.transfers.prepareInContext(trx, { ...context, command });
      if (!prepared.ok)
        throw new ConfigurationFailure(
          prepared.failure.kind === 'not_found' ? 'not_found' : 'validation_failed',
        );
      const { sourceAmount, ...template } = command;
      values = {
        account_id: command.sourceAccountId,
        destination_account_id: command.destinationAccountId,
        category_id: null,
        asset_id: sourceAmount.assetId,
        amount_atoms: String(
          prepared.value.sourceAtoms +
            (command.fee?.included_in_source ? prepared.value.feeAtoms : 0n),
        ),
        decimal_places: prepared.value.sourceAsset.decimalPlaces,
        template,
      };
    } else {
      const { amount, items, ...template } = command;
      if (items?.length) throw new ConfigurationFailure('validation_failed');
      const prepared = await owners.transactions.validateScheduledInContext(trx, {
        ...context,
        command,
      });
      if (!prepared.ok)
        throw new ConfigurationFailure(
          prepared.failure.kind === 'not_found' ? 'not_found' : 'validation_failed',
        );
      values = {
        account_id: command.accountId,
        destination_account_id: null,
        category_id: command.categoryId,
        asset_id: amount.assetId,
        amount_atoms: String(prepared.value.atoms),
        decimal_places: prepared.value.asset.decimalPlaces,
        template,
      };
    }
    const count = await trx
      .selectFrom('payment_schedules')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('financial_space_id', '=', input.financialSpaceId)
      .where('archived', '=', false)
      .where('next_date', 'is not', null)
      .executeTakeFirstOrThrow();
    if (BigInt(count.count) >= (replaced ? 501n : 500n))
      throw new ConfigurationFailure('validation_failed');
    if (replaced)
      await trx
        .updateTable('payment_schedules')
        .set({ archived: true, version: replaced.version + 1 })
        .where('financial_space_id', '=', input.financialSpaceId)
        .where('id', '=', replaced.id)
        .execute();
    await trx
      .insertInto('payment_schedules')
      .values({
        id: input.id,
        financial_space_id: input.financialSpaceId,
        actor_id: input.actorId,
        ...values,
        start_date: recurrence?.start_date ?? command.effectiveDate,
        end_date: input.endDate ?? null,
        frequency: input.frequency,
        mode: input.mode,
        next_index: recurrence?.next_index ?? 0,
        next_date: recurrence?.next_date ?? command.effectiveDate,
        archived: false,
        version: 1,
      })
      .execute();
  }
  const reservation = await work.mutations.reserve(trx, work.identity, input.id);
  if (prior)
    await trx
      .updateTable('payment_schedules')
      .set({ mode: input.mode, archived: input.archived, version: prior.version + 1 })
      .where('financial_space_id', '=', input.financialSpaceId)
      .where('id', '=', input.id)
      .execute();
  if (replaced)
    await emit(trx, { ...input, id: replaced.id }, authentication, reservation.correlationId, true);
  await emit(trx, input, authentication, reservation.correlationId, input.archived);
  return { resource_id: input.id };
}
export async function resolveSchedule(
  trx: Trx,
  owners: Owners,
  input: ConfigurationCommand & { date: string; action: 'post' | 'skip' },
  authentication: Auth,
) {
  const work = await beginConfigurationCommand(trx, owners.spaces, input, 'resolveSchedule', [
    input.date,
    input.action,
  ]);
  if (work.replayed) return { resource_id: input.id };
  await acquireLedgerWriteLock(trx, input.financialSpaceId);
  const row = await schedules(trx, input.financialSpaceId)
    .where('id', '=', input.id)
    .executeTakeFirst();
  if (!row) throw new ConfigurationFailure('not_found');
  if (authentication.mechanism === 'scheduled') {
    const preference = await trx
      .selectFrom('user_plugins')
      .select('enabled')
      .where('user_id', '=', input.actorId)
      .where('plugin_id', '=', 'calendar')
      .executeTakeFirst();
    const access = await (owners.pluginAccess ?? createPluginAccessService(trx)).readInContext(
      trx,
      input.actorId,
    );
    if (
      row.actor_id !== input.actorId ||
      row.mode !== 'automatic' ||
      !activation(bundledCatalog.calendar, access, preference).enabled
    )
      throw new ConfigurationFailure('precondition_failed');
  }
  const existing = await trx
    .selectFrom('payment_occurrences')
    .selectAll()
    .where('financial_space_id', '=', input.financialSpaceId)
    .where('schedule_id', '=', input.id)
    .where('effective_date', '=', input.date)
    .executeTakeFirst();
  if (existing && existing.status !== 'blocked') {
    if (existing.status !== (input.action === 'post' ? 'posted' : 'skipped'))
      throw new ConfigurationFailure('precondition_failed');
    await work.mutations.reserve(trx, work.identity, input.id);
    return { resource_id: input.id };
  }
  if (row.version !== input.expectedVersion) throw new ConfigurationFailure('precondition_failed');
  const space = await owners.spaces.readInContext(trx, input.financialSpaceId);
  const dateIndex = occurrenceIndex(row.start_date, row.frequency, input.date);
  if (
    !space ||
    row.archived ||
    dateIndex === null ||
    dateIndex < row.next_index ||
    (row.end_date && input.date > row.end_date) ||
    input.date > (await readLedgerClock(trx, space.timezone)).localDate
  )
    throw new ConfigurationFailure('validation_failed');
  let entry: string | null = null;
  if (input.action === 'post') {
    const context = {
      actorId: input.actorId,
      financialSpaceId: input.financialSpaceId,
    };
    const command = scheduleCommand(row, input.date);
    if ('sourceAccountId' in command) {
      const request = { ...context, command };
      const preview = await owners.transfers.previewInContext(trx, request);
      if (!preview.ok)
        throw new ConfigurationFailure(
          preview.failure.kind === 'not_found' ? 'not_found' : 'validation_failed',
        );
      const posted = await owners.transfers.commitInContext(
        trx,
        {
          ...request,
          receipt: preview.result.receipt,
          idempotencyKey: `schedule:${input.id}:${input.date}`,
        },
        authentication,
      );
      if (!posted.ok) throw new ConfigurationFailure('validation_failed');
      entry = posted.result.journalEntryId;
    } else {
      const request = { ...context, command };
      const preview = await owners.transactions.previewInContext(trx, request);
      if (!preview.ok)
        throw new ConfigurationFailure(
          preview.failure.kind === 'not_found' ? 'not_found' : 'validation_failed',
        );
      const posted = await owners.transactions.commitInContext(
        trx,
        {
          ...request,
          receipt: preview.result.receipt,
          idempotencyKey: `schedule:${input.id}:${input.date}`,
        },
        authentication,
      );
      if (!posted.ok) throw new ConfigurationFailure('validation_failed');
      entry = posted.result.journalEntryId;
    }
  }
  const reservation = await work.mutations.reserve(trx, work.identity, input.id);
  await trx
    .insertInto('payment_occurrences')
    .values({
      financial_space_id: input.financialSpaceId,
      schedule_id: input.id,
      effective_date: input.date,
      status: input.action === 'post' ? 'posted' : 'skipped',
      journal_entry_id: entry,
    })
    .onConflict((c) =>
      c.columns(['financial_space_id', 'schedule_id', 'effective_date']).doUpdateSet({
        status: input.action === 'post' ? 'posted' : 'skipped',
        journal_entry_id: entry,
        blocked_reason: null,
        blocked_until: null,
      }),
    )
    .execute();
  let index = row.next_index;
  let next = row.next_date;
  // Move through already resolved dates; other dates can be confirmed independently.
  while (next) {
    const done = await trx
      .selectFrom('payment_occurrences')
      .select('status')
      .where('financial_space_id', '=', input.financialSpaceId)
      .where('schedule_id', '=', input.id)
      .where('effective_date', '=', next)
      .executeTakeFirst();
    if (!done || done.status === 'blocked') break;
    next = occurrenceDate(row.start_date, row.frequency, ++index);
    if (row.end_date && next && next > row.end_date) next = null;
  }
  await trx
    .updateTable('payment_schedules')
    .set({ next_index: index, next_date: next })
    .where('financial_space_id', '=', input.financialSpaceId)
    .where('id', '=', input.id)
    .execute();
  await emit(trx, input, authentication, reservation.correlationId, false);
  return { resource_id: input.id };
}
export type ScheduleView = 'month' | 'overdue' | 'management';

export async function listSchedules(
  trx: Trx,
  space: string,
  month: string,
  cursor?: string,
  activeOnly = false,
  view?: ScheduleView,
) {
  const start = `${month}-01`;
  if (!validDate(start)) throw new ConfigurationFailure('validation_failed');
  const lastDay = new Date(`${start}T00:00:00Z`);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  const end = lastDay.toISOString().slice(0, 10);
  const limit = view ? 100 : 25;
  const includeOccurrences = !view || view === 'month';
  const rows = await trx
    .selectFrom('payment_schedules as s')
    .leftJoin('categories as category', (j) =>
      j
        .onRef('category.financial_space_id', '=', 's.financial_space_id')
        .onRef('category.id', '=', 's.category_id'),
    )
    .leftJoin('accounts as account', (j) =>
      j
        .onRef('account.financial_space_id', '=', 's.financial_space_id')
        .onRef('account.id', '=', 's.account_id')
        .on('account.deleted_at', 'is', null),
    )
    .innerJoin('assets as asset', (j) =>
      j
        .onRef('asset.financial_space_id', '=', 's.financial_space_id')
        .onRef('asset.id', '=', 's.asset_id'),
    )
    .leftJoin('accounts as dest', (j) =>
      j
        .onRef('dest.financial_space_id', '=', 's.financial_space_id')
        .onRef('dest.id', '=', 's.destination_account_id')
        .on('dest.deleted_at', 'is', null),
    )
    .leftJoin('assets as dest_asset', (j) =>
      j
        .onRef('dest_asset.financial_space_id', '=', 's.financial_space_id')
        .onRef('dest_asset.id', '=', 'dest.asset_id'),
    )
    .selectAll('s')
    .select([
      'category.name as category_name',
      'account.name as account_name',
      'asset.code as asset_code',
      'dest.name as destination_account_name',
      'dest_asset.code as destination_asset_code',
      'dest_asset.decimal_places as destination_decimal_places',
    ])
    .select((eb) => [
      eb.cast<string>('s.start_date', 'text').as('start_date'),
      eb.cast<string | null>('s.end_date', 'text').as('end_date'),
      eb.cast<string | null>('s.next_date', 'text').as('next_date'),
    ])
    .$if(includeOccurrences, (q) =>
      q.select((eb) =>
        jsonArrayFrom(
          eb
            .selectFrom('payment_occurrences as o')
            .select(['o.status', 'o.journal_entry_id'])
            .select((e) => e.cast<string>('o.effective_date', 'text').as('effective_date'))
            .whereRef('o.financial_space_id', '=', 's.financial_space_id')
            .whereRef('o.schedule_id', '=', 's.id')
            .where('o.effective_date', '>=', start)
            .where('o.effective_date', '<=', end),
        ).as('resolved'),
      ),
    )
    .where('s.financial_space_id', '=', space)
    .$if(activeOnly, (q) => q.where('s.archived', '=', false).where('s.next_date', 'is not', null))
    .$if(view === 'management', (q) => q.where('s.archived', '=', false))
    .$if(view === 'overdue', (q) =>
      q.where('s.archived', '=', false).where('s.next_date', '<', (eb) =>
        eb
          .selectFrom('financial_spaces')
          .select(sql<string>`(current_timestamp at time zone timezone)::date`.as('today'))
          .where('id', '=', space),
      ),
    )
    .$if(view === 'month', (q) =>
      q.where((eb) =>
        eb.or([
          // Completed history survives archival, replacement and advancement of next_date.
          eb.exists(
            eb
              .selectFrom('payment_occurrences as o')
              .select('o.schedule_id')
              .whereRef('o.financial_space_id', '=', 's.financial_space_id')
              .whereRef('o.schedule_id', '=', 's.id')
              .where('o.effective_date', '>=', start)
              .where('o.effective_date', '<=', end)
              .where('o.status', 'in', ['posted', 'skipped']),
          ),
          eb.and([
            eb('s.archived', '=', false),
            eb('s.next_date', '<=', end),
            // The first unresolved occurrence in or after the month start must fit
            // before both cutoffs. Use the original anchor for month/year clamping.
            sql<boolean>`case
              when s.next_date >= ${start}::date then s.next_date
              when s.frequency = 'daily' then ${start}::date
              when s.frequency = 'weekly' then
                ${start}::date + ((7 - ((${start}::date - s.next_date) % 7)) % 7)
              when s.frequency = 'monthly' or
                (s.frequency = 'yearly' and date_part('month', s.start_date) = ${lastDay.getUTCMonth() + 1})
                then ${start}::date + (least(date_part('day', s.start_date)::integer, ${lastDay.getUTCDate()}::integer) - 1)
            end <= least(${end}::date, coalesce(s.end_date, ${end}::date))`,
          ]),
        ]),
      ),
    )
    .$if(cursor !== undefined, (q) => q.where('s.id', '>', cursor!))
    .orderBy('s.id')
    .limit(limit + 1)
    .execute();
  const result = [];
  for (const row of rows.slice(0, limit)) {
    const occurrences = includeOccurrences ? monthOccurrences(row, month, row.resolved ?? []) : [];
    if (view === 'month' && !occurrences.length) continue;
    if (
      row.account_name === null ||
      (row.category_id && row.category_name === null) ||
      (row.destination_account_id && row.destination_account_name === null)
    )
      throw new Error('schedule reference unavailable');
    result.push({
      id: row.id,
      version: row.version,
      mode: row.mode,
      frequency: row.frequency,
      archived: row.archived,
      end_date: row.end_date,
      next_date: row.archived ? null : row.next_date,
      transaction: scheduleCommand(row),
      category_name: row.category_name ?? '',
      account_name: row.account_name,
      ...(row.destination_account_name != null &&
      row.destination_asset_code != null &&
      row.destination_decimal_places != null
        ? {
            destination_account_name: row.destination_account_name,
            destination_asset_code: row.destination_asset_code,
            destination_decimal_places: row.destination_decimal_places,
          }
        : {}),
      asset_code: row.asset_code,
      decimal_places: row.decimal_places,
      occurrences,
    });
  }
  const hasSchedules =
    view === 'month' && !cursor
      ? rows.length > 0 ||
        !!(await trx
          .selectFrom('payment_schedules')
          .select('id')
          .where('financial_space_id', '=', space)
          .limit(1)
          .executeTakeFirst())
      : undefined;
  return {
    schedules: result,
    next_cursor: rows.length > limit ? rows[limit - 1]!.id : null,
    ...(hasSchedules === undefined ? {} : { has_schedules: hasSchedules }),
  };
}
/** Budget projection: month-relevant schedules and one batched occurrence read, without UI labels. */
export async function listBudgetSchedules(
  trx: Trx,
  space: string,
  month: string,
  cursor: string | undefined,
  categoryIds: readonly string[],
) {
  if (!validDate(`${month}-01`)) throw new ConfigurationFailure('validation_failed');
  if (!categoryIds.length) return { schedules: [], next_cursor: null };
  const start = `${month}-01`;
  const endDate = new Date(`${start}T00:00:00Z`);
  endDate.setUTCMonth(endDate.getUTCMonth() + 1, 0);
  const end = endDate.toISOString().slice(0, 10);
  const rows = await schedules(trx, space)
    .where((eb) =>
      eb.or([
        eb('category_id', 'in', categoryIds),
        sql<boolean>`template->'fee'->>'category_id' = any(${categoryIds}::text[])`,
      ]),
    )
    .where((eb) =>
      eb.or([
        eb.exists(
          eb
            .selectFrom('payment_occurrences as occurrence')
            .select('occurrence.schedule_id')
            .whereRef('occurrence.financial_space_id', '=', 'payment_schedules.financial_space_id')
            .whereRef('occurrence.schedule_id', '=', 'payment_schedules.id')
            .where('occurrence.effective_date', '>=', start)
            .where('occurrence.effective_date', '<=', end)
            .where('occurrence.status', '=', 'posted'),
        ),
        // Preserve historical planned occurrences even if next_date has advanced beyond this month.
        eb.and([
          eb('archived', '=', false),
          eb('start_date', '<=', end),
          eb.or([eb('end_date', 'is', null), eb('end_date', '>=', start)]),
          eb.or([eb('frequency', '!=', 'once'), eb('start_date', '>=', start)]),
          eb.or([
            eb('frequency', '!=', 'yearly'),
            sql<boolean>`extract(month from start_date) = ${Number(month.slice(5, 7))}`,
          ]),
        ]),
      ]),
    )
    .where('id', '>', cursor ?? '00000000-0000-0000-0000-000000000000')
    .orderBy('id')
    .limit(26)
    .execute();
  const page = rows.slice(0, 25);
  const resolved = page.length
    ? await trx
        .selectFrom('payment_occurrences')
        .select(['schedule_id', 'status', 'journal_entry_id'])
        .select(sql<string>`effective_date::text`.as('effective_date'))
        .where('financial_space_id', '=', space)
        .where(
          'schedule_id',
          'in',
          page.map((row) => row.id),
        )
        .where('effective_date', '>=', start)
        .where('effective_date', '<=', end)
        .execute()
    : [];
  const bySchedule = new Map<string, MonthOccurrence[]>();
  for (const occurrence of resolved) {
    const { schedule_id: scheduleId, ...value } = occurrence;
    const group = bySchedule.get(scheduleId) ?? [];
    group.push(value);
    bySchedule.set(scheduleId, group);
  }
  return {
    schedules: page.map((row) => ({
      id: row.id,
      transaction: scheduleCommand(row),
      occurrences: monthOccurrences(row, month, bySchedule.get(row.id) ?? []),
    })),
    next_cursor: rows.length > 25 ? rows[24]!.id : null,
  };
}

export async function automaticCandidates(
  trx: Trx,
  space: string,
  today: string,
  actorId?: string,
) {
  const candidates = await schedules(trx, space)
    .$if(actorId !== undefined, (query) => query.where('actor_id', '=', actorId!))
    .where('archived', '=', false)
    .where('mode', '=', 'automatic')
    .where('next_date', '<=', today)
    .orderBy('payment_schedules.next_date')
    .orderBy('id')
    .limit(500)
    .execute();
  if (!candidates.length) return candidates;
  const policy = spacePlanPolicy(trx);
  if (
    !policy ||
    (await readSpaceEntitlement(trx, space)).admissionState !== 'free' ||
    (await readOperationUsage(trx, space)) < BigInt(policy.operationLimit)
  )
    return candidates;
  const blocked = await trx
    .selectFrom('payment_occurrences')
    .select('schedule_id')
    .where('financial_space_id', '=', space)
    .where('status', '=', 'blocked')
    .execute();
  const ids = new Set(blocked.map((row) => row.schedule_id));
  return candidates.filter((row) => !ids.has(row.id));
}

export async function markScheduleBlocked(
  trx: Trx,
  owners: Owners,
  actorId: string,
  space: string,
  id: string,
  date: string,
) {
  if (!(await owners.spaces.isMember(trx, actorId, space))) return;
  await acquireLedgerWriteLock(trx, space);
  const row = await schedules(trx, space)
    .where('id', '=', id)
    .where('actor_id', '=', actorId)
    .executeTakeFirst();
  if (!row || row.archived || row.next_date !== date) return;
  await trx
    .insertInto('payment_occurrences')
    .values({
      financial_space_id: space,
      schedule_id: id,
      effective_date: date,
      status: 'blocked',
      journal_entry_id: null,
      blocked_reason: 'operation_limit_reached',
    })
    .onConflict((c) =>
      c.columns(['financial_space_id', 'schedule_id', 'effective_date']).doNothing(),
    )
    .execute();
}

type MonthOccurrence = {
  effective_date: string;
  status: 'planned' | 'posted' | 'skipped' | 'blocked';
  journal_entry_id: string | null;
};

export function monthOccurrences(
  row: Pick<SchedulesTable, 'start_date' | 'end_date' | 'frequency' | 'archived'> &
    Partial<Pick<SchedulesTable, 'next_index'>>,
  month: string,
  resolved: readonly MonthOccurrence[],
): MonthOccurrence[] {
  // Seek directly to the first occurrence in the requested month, even for old schedules.
  let low = 0,
    high = 3660000;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const date = occurrenceDate(row.start_date, row.frequency, mid);
    if (!date || date >= `${month}-01`) high = mid;
    else low = mid + 1;
  }
  // Resolved history survives stopping/replacing a template and changing bounds.
  const dates: MonthOccurrence[] = resolved.filter(
    (row) =>
      row.effective_date.startsWith(month) && (row.status === 'posted' || row.status === 'skipped'),
  );
  if (row.archived) return dates.sort((a, b) => a.effective_date.localeCompare(b.effective_date));
  low = Math.max(low, row.next_index ?? 0);
  for (let i = low; i < low + 31; i++) {
    const date = occurrenceDate(row.start_date, row.frequency, i);
    if (!date || !date.startsWith(month) || (row.end_date && date > row.end_date)) break;
    const done = resolved.find((r) => r.effective_date === date);
    if (done) {
      if (done.status === 'blocked') dates.push(done);
    } else dates.push({ effective_date: date, status: 'planned', journal_entry_id: null });
  }
  return dates.sort((a, b) => a.effective_date.localeCompare(b.effective_date));
}
