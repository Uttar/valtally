import { useMedia } from '../../appearance/provider.js';
import { useDemoReadOnly } from '../../auth/session.js';
import { DateInput } from '../../routes/date-input.js';
import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import {
  getTag,
  getCategory,
  resolveSchedule,
  setSchedule,
  type Space,
} from '../../api/generated/valtally.js';
import { ApiProblem } from '../../api/http.js';
import { spaceQueryKey } from '../../api/space-cache.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { formatExactMoney } from '../../i18n/money.js';
import { FormAlert } from '../../routes/credential-form.js';
import { PageHeading } from '../../routes/page-heading.js';
import { messages as journalMessages } from '../../routes/workspace-messages.js';
import { useNavigationGuard } from '../../routes/navigation-guard.js';
import { displayDate, displayMonth, localToday } from '../../routes/journal-period.js';
import { OperationDrawer, OperationDrawerSession } from '../../routes/operation-drawer.js';
import { QuickEntry } from '../../routes/quick-entry.js';
import { feeMessages } from '../../routes/transfer-fee.js';
import { itemAmountFromAtoms, itemAtoms } from '../../routes/transaction-items.js';
import { scheduleEditSeed } from './schedule-edit.js';
import { calendarQuery, type Schedule } from './data.js';
import { matchesScheduleSearch } from './dates.js';
import { calendarMessages as m } from './messages.js';
import { createConfirmationBatch, type ConfirmationBatch } from './confirmation-batch.js';
import styles from './view.module.css';

type Occurrence = Schedule['occurrences'][number] & { schedule: Schedule };
type BatchPhase = 'Posting' | 'Paused' | 'Refreshing' | 'RefreshFailed' | 'Stopped' | 'Done';
interface BatchProgress {
  completed: number;
  total: number;
  phase: BatchPhase;
}
function scheduledAmount(schedule: Schedule) {
  return 'source_amount' in schedule.transaction
    ? schedule.transaction.source_amount
    : schedule.transaction.amount;
}
function shift(month: string, by: number) {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
}
export function Calendar({
  space,
  onSaved,
  onJournal,
}: {
  space: Space;
  onSaved: () => Promise<void>;
  onJournal: (date: string, accountId: string, accountName: string) => void;
}) {
  const intl = useIntl();
  const readOnly = useDemoReadOnly();
  const t = (key: keyof typeof m) => intl.formatMessage(m[key]);
  const today = localToday(space.timezone);
  const [params] = useSearchParams();
  const requestedDate = params.get('date');
  const initialDate =
    requestedDate &&
    /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(requestedDate) &&
    Number.isFinite(Date.parse(`${requestedDate}T00:00:00Z`)) &&
    new Date(`${requestedDate}T00:00:00Z`).toISOString().slice(0, 10) === requestedDate
      ? requestedDate
      : undefined;
  const [month, setMonth] = useState((initialDate ?? today).slice(0, 7));
  const [selected, setSelected] = useState<string | undefined>(initialDate);
  const phone = useMedia('(max-width: 600px)');
  const calendar = useRef<HTMLDivElement>(null);
  const dayHeading = useRef<HTMLHeadingElement>(null);
  const overdueHeading = useRef<HTMLHeadingElement>(null);
  const [adding, setAdding] = useState<string>();
  const [editing, setEditing] = useState<Schedule>();
  const editOpener = useRef<HTMLButtonElement | null>(null);
  const manageSummary = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (editing || !editOpener.current) return;
    // A successful atomic replacement removes the original active-list button.
    (editOpener.current.isConnected ? editOpener.current : manageSummary.current)?.focus();
    editOpener.current = null;
  }, [editing]);
  const [stopping, setStopping] = useState<Schedule>();
  const [scheduleSearch, setScheduleSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchProgress>();
  const attempt = useRef<
    | {
        run: () => Promise<void>;
        committed: boolean;
        batch?: ConfirmationBatch;
        terminalFailure?: ApiProblem;
      }
    | undefined
  >(undefined);
  const lock = useRef(false);
  useNavigationGuard(busy || !!attempt.current || !!editing);
  const [manageOpen, setManageOpen] = useState(false);
  const query = useQuery(calendarQuery(space.id, 'month', month));
  const overdueQuery = useQuery(calendarQuery(space.id, 'overdue', today));
  const management = useQuery({
    ...calendarQuery(space.id, 'management', today.slice(0, 7)),
    enabled: manageOpen,
  });
  // Capture the selected schedule, including its version, once. Background reads
  // may refresh the calendar but must never replace an editor's draft or retry.
  const editor = useQuery({
    queryKey: spaceQueryKey(
      space.id,
      'calendar-editor',
      editing?.id,
      editing?.version,
      editing?.next_date,
    ),
    enabled: !!editing,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (!editing) throw new Error('schedule unavailable');
      const tx = editing.transaction;
      const [tags, feeCategory] = await Promise.all([
        Promise.all(
          (tx.tag_ids ?? []).map(async (id) => {
            const result = await getTag(space.id, id, { signal });
            if (result.status !== 200) throw new Error('schedule tag unavailable');
            return [id, result.data.name] as const;
          }),
        ),
        'source_amount' in tx && tx.fee
          ? getCategory(space.id, tx.fee.category_id, { signal }).then((result) => {
              if (result.status !== 200) throw new Error('schedule fee category unavailable');
              return result.data.name;
            })
          : undefined,
      ]);
      const seed = scheduleEditSeed(editing, new Map(tags), feeCategory);
      if (!seed) throw new Error('schedule unavailable');
      return seed;
    },
  });
  const schedules = query.data?.rows ?? [];
  const occurrences: Occurrence[] = schedules.flatMap((schedule) =>
    schedule.occurrences.map((o) => ({ ...o, schedule })),
  );
  const overdue: Occurrence[] = (overdueQuery.data?.rows ?? [])
    .filter((s) => s.next_date && s.next_date < today)
    .map((schedule) => ({
      schedule,
      effective_date: schedule.next_date!,
      status: 'planned',
      journal_entry_id: null,
    }));
  const money = (s: Schedule, quantity = scheduledAmount(s).quantity) =>
    formatExactMoney(
      quantity,
      { code: s.asset_code, decimalPlaces: s.decimal_places },
      intl.locale,
    );
  function totals(rows: Occurrence[], direction: 'expense' | 'income') {
    const sums = new Map<string, { schedule: Schedule; atoms: bigint }>();
    for (const row of rows) {
      if (row.status === 'skipped') continue;
      const s = row.schedule;
      const command = s.transaction;
      const amount =
        'source_amount' in command
          ? direction === 'expense' && command.fee
            ? { asset_id: command.fee.asset_id, quantity: command.fee.quantity }
            : undefined
          : command.direction === direction
            ? command.amount
            : undefined;
      if (!amount) continue;
      const prior = sums.get(amount.asset_id);
      sums.set(amount.asset_id, {
        schedule: s,
        atoms: (prior?.atoms ?? 0n) + itemAtoms(amount.quantity, s.decimal_places),
      });
    }
    return [...sums.values()].map((v) => (
      <bdi key={scheduledAmount(v.schedule).asset_id} className={styles['total']}>
        {money(v.schedule, itemAmountFromAtoms(v.atoms, v.schedule.decimal_places))}
      </bdi>
    ));
  }
  async function execute(run?: () => Promise<void>, batch?: ConfirmationBatch) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(attempt.current?.terminalFailure);
    setSaved(false);
    if (!attempt.current && run) {
      attempt.current = { run, committed: false, ...(batch ? { batch } : {}) };
      if (!batch) setBatchProgress(undefined);
    }
    function progress(phase: BatchPhase) {
      const current = attempt.current?.batch;
      if (current) setBatchProgress({ completed: current.completed, total: current.total, phase });
    }
    try {
      const pending = attempt.current;
      if (!pending) return;
      if (!pending.committed && !pending.terminalFailure) {
        progress('Posting');
        try {
          await pending.run();
          pending.committed = true;
        } catch (failure) {
          if (
            !(failure instanceof ApiProblem) ||
            ![
              'validation_failed',
              'not_found',
              'precondition_failed',
              'idempotency_conflict',
            ].includes(failure.code)
          ) {
            throw failure;
          }
          // Earlier batch items may have posted. Stop writes, then refresh all financial views.
          pending.terminalFailure = failure;
          setError(failure);
        }
      }
      progress('Refreshing');
      await onSaved();
      progress(pending.terminalFailure ? 'Stopped' : 'Done');
      setError(pending.terminalFailure);
      attempt.current = undefined;
      setSaved(!pending.batch && !pending.terminalFailure);
      if (!pending.terminalFailure) setStopping(undefined);
    } catch (failure) {
      setError(failure);
      // A terminal rejection also leaves a read-only retry; never resume its rejected remainder.
      progress(
        attempt.current?.committed || attempt.current?.terminalFailure ? 'RefreshFailed' : 'Paused',
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function resolve(row: Occurrence, action: 'post' | 'skip') {
    const key = crypto.randomUUID();
    void execute(async () => {
      const r = await resolveSchedule(
        space.id,
        row.schedule.id,
        row.effective_date,
        { action, expected_version: row.schedule.version },
        { 'idempotency-key': key },
      );
      if (r.status !== 200) throw new Error('payment unavailable');
    });
  }
  function update(schedule: Schedule, archived: boolean, mode = schedule.mode) {
    const key = crypto.randomUUID();
    void execute(async () => {
      const r = await setSchedule(
        space.id,
        schedule.id,
        { mode, archived, expected_version: schedule.version },
        { 'idempotency-key': key },
      );
      if (r.status !== 200) throw new Error('schedule unavailable');
    });
  }
  const writeDisabled = busy || !!attempt.current || !!editing;
  const monthDisabled = writeDisabled || query.isFetching || query.isError;
  const overdueDisabled = writeDisabled || overdueQuery.isFetching || overdueQuery.isError;
  const manageDisabled = writeDisabled || management.isFetching || management.isError;
  function confirmAll() {
    if (lock.current || overdueDisabled || !overdue.length) return;
    const batch = createConfirmationBatch(
      overdue.map((row) => ({
        scheduleId: row.schedule.id,
        date: row.effective_date,
        expectedVersion: row.schedule.version,
      })),
      () => crypto.randomUUID(),
    );
    void execute(
      () =>
        batch.run(
          async (command) => {
            const response = await resolveSchedule(
              space.id,
              command.scheduleId,
              command.date,
              { action: 'post', expected_version: command.expectedVersion },
              { 'idempotency-key': command.key },
            );
            if (response.status !== 200) throw new Error('payment unavailable');
          },
          (completed) => setBatchProgress({ completed, total: batch.total, phase: 'Posting' }),
        ),
      batch,
    );
  }
  function title(s: Schedule) {
    return (
      s.transaction.merchant ||
      ('source_amount' in s.transaction
        ? `${s.account_name} → ${s.destination_account_name}`
        : s.category_name) ||
      s.transaction.comment ||
      intl.formatMessage(
        journalMessages['direction' in s.transaction ? s.transaction.direction : 'transfer'],
      )
    );
  }
  function paymentAmount(s: Schedule) {
    return 'source_amount' in s.transaction ? (
      <FormattedMessage
        {...m.transferAmounts}
        values={{
          source: <bdi>{money(s)}</bdi>,
          destination: (
            <bdi>
              {formatExactMoney(
                s.transaction.destination_amount.quantity,
                { code: s.destination_asset_code!, decimalPlaces: s.destination_decimal_places! },
                intl.locale,
              )}
            </bdi>
          ),
        }}
      />
    ) : (
      <bdi>{money(s)}</bdi>
    );
  }
  function card(row: Occurrence, actionsDisabled: boolean) {
    const s = row.schedule;
    return (
      <li className={styles['payment']} key={`${s.id}:${row.effective_date}`}>
        <div>
          <strong>
            <bdi>{title(s)}</bdi>
          </strong>
          <p>
            <FormattedMessage
              {...('source_amount' in s.transaction ? m.transferAccounts : m.accountCategory)}
              values={
                'source_amount' in s.transaction
                  ? {
                      source: <bdi>{s.account_name}</bdi>,
                      destination: <bdi>{s.destination_account_name}</bdi>,
                    }
                  : {
                      account: <bdi>{s.account_name}</bdi>,
                      category: <bdi>{s.category_name}</bdi>,
                    }
              }
            />
          </p>
          {'source_amount' in s.transaction && s.transaction.fee ? (
            <>
              <dl>
                <dt>{intl.formatMessage(feeMessages.fee)}</dt>
                <dd>
                  <bdi>{money(s, s.transaction.fee.quantity)}</bdi>
                </dd>
              </dl>
              <p>
                {intl.formatMessage(
                  s.transaction.fee.included_in_source
                    ? feeMessages.included
                    : feeMessages.additional,
                )}
              </p>
            </>
          ) : null}
          <small>
            <FormattedMessage
              {...m.occurrenceDetails}
              values={{
                date: displayDate(row.effective_date, intl.locale),
                frequency: t(s.frequency),
                status: t(row.status === 'planned' ? s.mode : row.status),
              }}
            />
          </small>
        </div>
        <strong
          className={'direction' in s.transaction ? styles[s.transaction.direction] : undefined}
        >
          {paymentAmount(s)}
        </strong>
        {!readOnly &&
        (row.status === 'planned' || row.status === 'blocked') &&
        row.effective_date <= today ? (
          <div className={styles['actions']}>
            <button
              type="button"
              className={styles['primary']}
              disabled={actionsDisabled}
              onClick={() => resolve(row, 'post')}
            >
              {t('confirm')}
            </button>
            <button type="button" disabled={actionsDisabled} onClick={() => resolve(row, 'skip')}>
              {t('skip')}
            </button>
          </div>
        ) : row.status === 'posted' ? (
          <button
            type="button"
            onClick={() =>
              onJournal(
                row.effective_date,
                'source_account_id' in s.transaction
                  ? s.transaction.source_account_id
                  : s.transaction.account_id,
                s.account_name,
              )
            }
          >
            {t('openJournal')}
          </button>
        ) : (
          <span>{t(row.status)}</span>
        )}
        {!readOnly &&
        (row.status === 'planned' || row.status === 'blocked') &&
        !s.archived &&
        s.next_date ? (
          <button
            type="button"
            disabled={actionsDisabled}
            aria-description={t('editHint')}
            onClick={(event) => {
              editOpener.current = event.currentTarget;
              setEditing(s);
            }}
          >
            {t('editSchedule')}
          </button>
        ) : null}
      </li>
    );
  }
  const daysInMonth = new Date(`${month}-01T00:00:00Z`);
  const offset = (daysInMonth.getUTCDay() + 6) % 7;
  daysInMonth.setUTCMonth(daysInMonth.getUTCMonth() + 1, 0);
  const days = Array.from(
    { length: daysInMonth.getUTCDate() },
    (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`,
  );
  const byDay = new Map<string, Occurrence[]>();
  for (const row of occurrences) {
    const day = byDay.get(row.effective_date) ?? [];
    day.push(row);
    byDay.set(row.effective_date, day);
  }
  const planned = occurrences.filter((row) => row.status === 'planned');
  const expenses = totals(planned, 'expense');
  const income = totals(planned, 'income');
  const filtered = occurrences
    .filter((o) => !selected || o.effective_date === selected)
    .sort(
      (a, b) =>
        a.effective_date.localeCompare(b.effective_date) ||
        a.schedule.id.localeCompare(b.schedule.id),
    );
  function changeMonth(value: string) {
    if (/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
      setMonth(value);
      setSelected(undefined);
    }
  }
  return (
    <section className={styles['workspace']}>
      <PageHeading
        title={t('title')}
        actions={
          readOnly ? null : (
            <button
              className={styles['primary']}
              type="button"
              disabled={monthDisabled}
              onClick={() =>
                setAdding(
                  selected && selected >= today
                    ? selected
                    : `${month}-01` > today
                      ? `${month}-01`
                      : today,
                )
              }
            >
              {t('schedule')}
            </button>
          )
        }
      />
      <div className={styles['toolbar']}>
        <div className={styles['monthControls']}>
          <button
            aria-label={t('previous')}
            disabled={month === '0001-01'}
            onClick={() => changeMonth(shift(month, -1))}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M15 5 8 12l7 7" />
            </svg>
          </button>
          <DateInput
            aria-label={t('month')}
            type="month"
            required
            min="0001-01"
            max="9999-12"
            value={month}
            onChange={(e) => changeMonth(e.target.value)}
          />
          <button
            aria-label={t('next')}
            disabled={month === '9999-12'}
            onClick={() => changeMonth(shift(month, 1))}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M9 5l7 7-7 7" />
            </svg>
          </button>
          <button
            onClick={() => {
              setMonth(today.slice(0, 7));
              setSelected(today);
            }}
          >
            {t('today')}
          </button>
        </div>
      </div>
      {query.isPending ? <p role="status">{t('loading')}</p> : null}
      {query.error || error ? (
        <FormAlert message={problemMessage(problemCodeOf(error ?? query.error))} />
      ) : null}
      {attempt.current && !busy ? (
        <button type="button" onClick={() => void execute()}>
          {t(
            attempt.current.committed || attempt.current.terminalFailure
              ? 'refresh'
              : attempt.current.batch
                ? 'retryBatch'
                : 'retryUpdate',
          )}
        </button>
      ) : query.error ? (
        <button onClick={() => void query.refetch()}>{t('refresh')}</button>
      ) : null}
      {saved ? <p role="status">{t('saved')}</p> : null}
      {batchProgress ? (
        <div className={styles['batchStatus']} role="status" aria-live="polite" aria-atomic="true">
          <p>
            <FormattedMessage
              {...m.batchProgress}
              values={{ completed: batchProgress.completed, count: batchProgress.total }}
            />
          </p>
          <p>{t(`batch${batchProgress.phase}`)}</p>
        </div>
      ) : null}
      {phone && !readOnly && overdue.length > 0 ? (
        <button
          type="button"
          className={styles['jump']}
          onClick={() => overdueHeading.current?.focus()}
        >
          {t('overdue')} <span>{intl.formatNumber(overdue.length)}</span>
          <span aria-hidden="true" className={styles['jumpArrow']} />
        </button>
      ) : null}
      {query.isSuccess && query.data.hasSchedules ? (
        <div className={styles['summary']}>
          <section>
            <span>{t(expenses.length ? 'expenses' : 'noPlannedExpenses')}</span>
            {expenses.length ? <strong className={styles['expense']}>{expenses}</strong> : null}
          </section>
          <section>
            <span>{t(income.length ? 'income' : 'noPlannedIncome')}</span>
            {income.length ? <strong className={styles['income']}>{income}</strong> : null}
          </section>
        </div>
      ) : null}
      <div
        ref={calendar}
        className={styles['calendar']}
        role="group"
        aria-label={displayMonth(month, intl.locale)}
      >
        {Array.from({ length: 7 }, (_, i) => (
          <div className={styles['weekday']} key={i}>
            {intl.formatDate(new Date(Date.UTC(2026, 8, 21 + i)), {
              weekday: 'short',
              timeZone: 'UTC',
            })}
          </div>
        ))}
        {Array.from({ length: offset }, (_, i) => (
          <div className={styles['blank']} key={`blank${i}`} />
        ))}
        {days.map((date) => {
          const rows = byDay.get(date) ?? [];
          const plannedRows = rows.filter((row) => row.status === 'planned');
          return (
            <button
              type="button"
              key={date}
              className={styles['day']}
              data-today={date === today}
              aria-pressed={selected === date}
              aria-label={intl.formatMessage(m.day, {
                date: displayDate(date, intl.locale),
                count: rows.length,
              })}
              onClick={() => {
                setSelected(date);
                if (phone) requestAnimationFrame(() => dayHeading.current?.focus());
              }}
            >
              <span>{intl.formatNumber(Number(date.slice(-2)))}</span>
              <span className={styles['expense']}>{totals(plannedRows, 'expense')}</span>
              <span className={styles['income']}>{totals(plannedRows, 'income')}</span>
              {rows.length ? <small>{intl.formatNumber(rows.length)}</small> : null}
            </button>
          );
        })}
      </div>
      <section>
        <header className={styles['toolbar']}>
          <h2 ref={dayHeading} tabIndex={-1}>
            {selected ? displayDate(selected, intl.locale) : displayMonth(month, intl.locale)}
          </h2>
          {selected ? (
            <button
              onClick={() => {
                if (phone)
                  calendar.current
                    ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
                    ?.focus();
                setSelected(undefined);
              }}
            >
              {t('allDays')}
            </button>
          ) : null}
        </header>
        {!query.isPending && !query.error && !filtered.length ? (
          <p>{t(query.data?.hasSchedules ? 'noDay' : 'empty')}</p>
        ) : (
          <ul className={styles['list']}>{filtered.map((row) => card(row, monthDisabled))}</ul>
        )}
      </section>
      {overdueQuery.isPending ? <p role="status">{t('loadingOverdue')}</p> : null}
      {overdueQuery.isError ? (
        <div>
          <FormAlert message={problemMessage(problemCodeOf(overdueQuery.error))} />
          <button onClick={() => void overdueQuery.refetch()}>{t('refresh')}</button>
        </div>
      ) : null}
      {!readOnly && overdue.length ? (
        <section className={styles['overdue']}>
          <header className={styles['toolbar']}>
            <h2 ref={overdueHeading} tabIndex={-1}>
              {t('overdue')}
            </h2>
            <button
              className={styles['primary']}
              type="button"
              disabled={overdueDisabled}
              onClick={confirmAll}
              aria-describedby="calendar-confirm-all-scope"
            >
              <FormattedMessage {...m.confirmAll} values={{ count: overdue.length }} />
            </button>
          </header>
          <p>{t('overdueHint')}</p>
          <p id="calendar-confirm-all-scope">{t('confirmAllHint')}</p>
          <ul className={styles['list']}>{overdue.map((row) => card(row, overdueDisabled))}</ul>
        </section>
      ) : null}
      <details onToggle={(event) => setManageOpen(event.currentTarget.open)}>
        <summary ref={manageSummary}>{t('manage')}</summary>
        {manageOpen && management.isPending ? <p role="status">{t('loading')}</p> : null}
        {manageOpen && management.isError ? (
          <div>
            <FormAlert message={problemMessage(problemCodeOf(management.error))} />
            <button onClick={() => void management.refetch()}>{t('refresh')}</button>
          </div>
        ) : null}
        <label>
          {t('searchSchedules')}
          <input
            type="search"
            value={scheduleSearch}
            onChange={(event) => setScheduleSearch(event.target.value)}
          />
        </label>
        <ul className={styles['list']}>
          {(manageOpen ? (management.data?.rows ?? []) : [])
            .filter((s) =>
              matchesScheduleSearch(
                [title(s), s.account_name, s.category_name, s.destination_account_name],
                [s.next_date, s.end_date],
                scheduleSearch,
                intl.locale,
              ),
            )
            .sort(
              (a, b) =>
                (a.next_date ?? '9999-99-99').localeCompare(b.next_date ?? '9999-99-99') ||
                a.id.localeCompare(b.id),
            )
            .map((s) => (
              <li key={s.id} className={styles['payment']}>
                <div>
                  <strong>
                    <bdi>{title(s)}</bdi>
                  </strong>
                  <p>
                    <FormattedMessage
                      {...m.scheduleDetails}
                      values={{ account: <bdi>{s.account_name}</bdi>, frequency: t(s.frequency) }}
                    />
                  </p>
                  <p>
                    <FormattedMessage
                      {...m.nextPaymentDate}
                      values={{
                        date: s.next_date ? (
                          <time dateTime={s.next_date}>
                            {displayDate(s.next_date, intl.locale)}
                          </time>
                        ) : (
                          t('noNextPayment')
                        ),
                      }}
                    />
                  </p>
                  {s.end_date ? (
                    <small>
                      <FormattedMessage
                        {...m.endDateValue}
                        values={{
                          date: (
                            <time dateTime={s.end_date}>
                              {displayDate(s.end_date, intl.locale)}
                            </time>
                          ),
                        }}
                      />
                    </small>
                  ) : null}
                </div>
                <span>{paymentAmount(s)}</span>
                {s.archived ? (
                  <span>{t('stopped')}</span>
                ) : readOnly ? (
                  <span>{t(s.mode)}</span>
                ) : (
                  <div className={styles['actions']}>
                    <label>
                      {t('mode')}
                      <select
                        disabled={manageDisabled}
                        value={s.mode}
                        onChange={(e) => update(s, false, e.target.value as Schedule['mode'])}
                      >
                        <option value="confirmation">{t('confirmation')}</option>
                        <option value="automatic">{t('automatic')}</option>
                      </select>
                    </label>
                    {s.next_date ? (
                      <button
                        type="button"
                        disabled={manageDisabled}
                        onClick={(event) => {
                          editOpener.current = event.currentTarget;
                          setEditing(s);
                        }}
                      >
                        {t('editSchedule')}
                      </button>
                    ) : null}
                    <button disabled={manageDisabled} onClick={() => setStopping(s)}>
                      {t('stop')}
                    </button>
                  </div>
                )}
              </li>
            ))}
        </ul>
      </details>
      {editing ? (
        <OperationDrawerSession>
          {editor.data ? (
            <QuickEntry
              key={editing.id}
              space={space}
              scheduleEdit={editor.data}
              onClose={() => setEditing(undefined)}
              onSaved={async () => {
                await onSaved();
                setSaved(true);
              }}
            />
          ) : (
            <OperationDrawer
              centered
              title={t('editSchedule')}
              onClose={() => setEditing(undefined)}
            >
              {editor.isError ? (
                <>
                  <FormAlert message={problemMessage(problemCodeOf(editor.error))} />
                  <button type="button" onClick={() => void editor.refetch()}>
                    {t('refresh')}
                  </button>
                </>
              ) : (
                <p role="status">{t('loading')}</p>
              )}
            </OperationDrawer>
          )}
        </OperationDrawerSession>
      ) : null}
      {stopping ? (
        <OperationDrawer
          compact
          title={t('stop')}
          canClose={!busy && !attempt.current}
          onClose={() => setStopping(undefined)}
          footer={
            <>
              <button disabled={writeDisabled} onClick={() => setStopping(undefined)}>
                {t('cancel')}
              </button>
              <button disabled={manageDisabled} onClick={() => update(stopping, true)}>
                {t('stop')}
              </button>
            </>
          }
        >
          <p>{t('stopConfirm')}</p>
          <p>
            <FormattedMessage
              {...m.stopPaymentDetails}
              values={{
                title: (
                  <strong>
                    <bdi>{title(stopping)}</bdi>
                  </strong>
                ),
                account: <bdi>{stopping.account_name}</bdi>,
                amount: paymentAmount(stopping),
              }}
            />
          </p>
          <p>
            <FormattedMessage
              {...m.stopNextPayment}
              values={{
                date: stopping.next_date
                  ? displayDate(stopping.next_date, intl.locale)
                  : t('noNextPayment'),
                frequency: t(stopping.frequency),
              }}
            />
          </p>
          {stopping.end_date ? (
            <p>
              <FormattedMessage
                {...m.endDateValue}
                values={{ date: displayDate(stopping.end_date, intl.locale) }}
              />
            </p>
          ) : null}
          {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
          {attempt.current && !busy ? (
            <button onClick={() => void execute()}>{t('refresh')}</button>
          ) : null}
        </OperationDrawer>
      ) : null}
      {adding ? (
        <QuickEntry
          space={space}
          scheduleDate={adding}
          onClose={() => setAdding(undefined)}
          onSaved={onSaved}
        />
      ) : null}
    </section>
  );
}
