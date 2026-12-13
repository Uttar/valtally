import { categoryColor } from '../appearance/category-color.js';
import { PluginSlot } from '../plugins/slot.js';
import { bundledApps } from '../plugins/bundled.js';
import { useDemoReadOnly } from '../auth/session.js';
import { useMedia } from '../appearance/provider.js';
import { DateInput } from './date-input.js';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode, type Ref } from 'react';
import { useIntl } from 'react-intl';
import { Link, useSearchParams } from 'react-router';
import {
  getAccountGroupSummary,
  getOverviewPeriod,
  getValuation,
  exportJournal,
  listBankConnections,
  listImportDrafts,
  listSchedules,
  type AccountAsset,
  type ListJournal200OperationsItem,
  type ListJournalParams,
  type ListSchedules200SchedulesItem,
  type Space,
} from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemCodeOf } from '../auth/session.js';
import { problemMessage } from '../auth/problems.js';
import { usePluginEnabled } from '../plugins/provider.js';
import { formatExactMoney } from '../i18n/money.js';
import { PageHeading } from './page-heading.js';
import { displayDate, displayMonth, localToday } from './journal-period.js';
import { itemAtoms, itemAmountFromAtoms } from './transaction-items.js';
import { messages as journalMessages } from './workspace-messages.js';
import { overviewMessages as m } from './overview-messages.js';
import {
  expenseRows,
  nextSixDays,
  rollingStart,
  share,
  shiftOverviewMonth,
  upcomingPayments,
  valueUpcoming,
} from './overview-data.js';
import { SummaryAmount } from './display-money.js';
import { PropertySummaryCard } from './property-summary-card.js';
import { propertyMessages } from './property-presentation.js';
import { CapitalHistory } from './capital-history.js';
import { operationTitle } from './operation-title.js';
import styles from './overview.module.css';

function QueryState({
  query,
  children,
  title,
}: {
  query: { isPending: boolean; isError: boolean; error?: unknown; refetch: () => unknown };
  title?: string;
  children: ReactNode;
}) {
  const intl = useIntl();
  if (query.isError)
    return (
      <div className={styles['state']} role="alert">
        <p>{title ?? intl.formatMessage(m.error)}</p>
        <p>{intl.formatMessage(problemMessage(problemCodeOf(query.error)))}</p>
        <button type="button" onClick={() => void query.refetch()}>
          {intl.formatMessage(m.retry)}
        </button>
      </div>
    );
  if (query.isPending)
    return (
      <div className={styles['skeleton']} role="status" aria-label={intl.formatMessage(m.loading)}>
        <span />
        <span />
        <span />
      </div>
    );
  return children;
}

export function Overview({
  space,
  onAdd,
  addButtonRef,
  onOperation,
  onJournal,
}: {
  space: Space;
  onAdd: (() => void) | undefined;
  addButtonRef?: Ref<HTMLButtonElement>;
  onOperation: (operation: ListJournal200OperationsItem) => void;
  onJournal: (filters: ListJournalParams) => void;
}) {
  const intl = useIntl();
  const readOnly = useDemoReadOnly();
  const t = (key: keyof typeof m) => intl.formatMessage(m[key]);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((value) => value + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const today = localToday(space.timezone);
  const [params, setParams] = useSearchParams();
  const requestedMonth = params.get('overview_month');
  const month =
    requestedMonth && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth)
      ? requestedMonth
      : today.slice(0, 7);
  const setChosenMonth = (value: string) => {
    const next = new URLSearchParams(params);
    next.set('overview_month', value);
    setParams(next);
  };
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyMonths, setHistoryMonths] = useState(6);
  const calendarEnabled = usePluginEnabled('calendar');
  const imports = usePluginEnabled(bundledApps.imports.id) && !readOnly;
  const property = usePluginEnabled(bundledApps.property.id);
  const bankingEnabled = usePluginEnabled('enable-banking');
  const capital = useQuery({
    queryKey: spaceQueryKey(space.id, 'overview-capital', space.base_asset.id, today),
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await getAccountGroupSummary(space.id, undefined, { signal });
      if (result.status !== 200) throw new Error('overview unavailable');
      return result.data;
    },
  });
  const history = useQuery({
    enabled: historyOpen,
    queryKey: spaceQueryKey(
      space.id,
      'overview-history',
      space.base_asset.id,
      today,
      historyMonths,
      space.timezone,
    ),
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await getAccountGroupSummary(
        space.id,
        { history_months: String(historyMonths) as '1' | '6' | '12' },
        { signal },
      );
      if (result.status !== 200) throw new Error('history unavailable');
      return result.data;
    },
  });
  const monthly = useQuery({
    queryKey: spaceQueryKey(space.id, 'overview-month', space.base_asset.id, month, today),
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await getOverviewPeriod(space.id, { month }, { signal });
      if (result.status !== 200) throw new Error('overview unavailable');
      return result.data;
    },
  });
  const recent = useQuery({
    queryKey: spaceQueryKey(space.id, 'overview-recent', space.base_asset.id, today),
    retry: false,
    queryFn: async ({ signal }) => {
      // The selected export is the existing JSON page without journal totals.
      const result = await exportJournal(
        space.id,
        { state: 'posted', order: 'desc', limit: '5', to: today },
        { signal },
      );
      if (result.status !== 200) throw new Error('journal unavailable');
      return result.data;
    },
  });
  const unassigned = useQuery({
    queryKey: spaceQueryKey(space.id, 'overview-unassigned', today),
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await exportJournal(
        space.id,
        { state: 'posted', uncategorized: true, limit: '1' },
        { signal },
      );
      if (result.status !== 200) throw new Error('journal unavailable');
      return result.data.operations.length > 0;
    },
  });
  const planned = useQuery({
    queryKey: spaceQueryKey(space.id, 'overview-payments', space.base_asset.id, today),
    enabled: calendarEnabled,
    retry: false,
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      const schedules = new Map<string, ListSchedules200SchedulesItem>();
      for (const selectedMonth of new Set([today.slice(0, 7), nextSixDays(today).slice(0, 7)])) {
        let cursor: string | undefined;
        do {
          const result = await listSchedules(
            space.id,
            { month: selectedMonth, active_only: true, ...(cursor ? { cursor } : {}) },
            { signal },
          );
          if (result.status !== 200) throw new Error('calendar unavailable');
          for (const schedule of result.data.schedules) {
            const previous = schedules.get(schedule.id);
            schedules.set(schedule.id, {
              ...schedule,
              occurrences: [...(previous?.occurrences ?? []), ...schedule.occurrences],
            });
          }
          cursor = result.data.next_cursor ?? undefined;
        } while (cursor);
      }
      return upcomingPayments([...schedules.values()], today);
    },
  });
  const bankAttention = useQuery({
    queryKey: spaceQueryKey(space.id, 'overview-bank-attention', today),
    enabled: bankingEnabled,
    retry: false,
    queryFn: async ({ signal }) => {
      let cursor: string | undefined;
      do {
        const result = await listBankConnections(space.id, cursor ? { cursor } : undefined, {
          signal,
        });
        if (result.status !== 200) throw new Error('connections unavailable');
        if (result.data.items.some((connection) => connection.status === 'expired')) return true;
        cursor = result.data.next_cursor ?? undefined;
      } while (cursor);
      return false;
    },
  });
  const importAttention = useQuery({
    queryKey: spaceQueryKey(space.id, 'overview-import-attention'),
    enabled: imports,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await listImportDrafts(space.id, { signal });
      if (result.status !== 200) throw new Error('imports unavailable');
      return result.data.drafts.some((draft) => draft.status === 'failed');
    },
  });
  const valuation = useQuery({
    queryKey: spaceQueryKey(space.id, 'valuation', space.base_asset.id, today),
    enabled: calendarEnabled && !!planned.data?.payments.length,
    staleTime: 3600000,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await getValuation(space.id, { signal });
      if (result.status !== 200) throw new Error('valuation unavailable');
      return result.data;
    },
  });
  const paymentTotal =
    planned.data && valuation.data
      ? valueUpcoming(planned.data.payments, valuation.data)
      : undefined;
  const amountText = (
    quantity: string,
    asset: Pick<AccountAsset, 'code' | 'decimal_places'> & Partial<AccountAsset>,
  ) =>
    formatExactMoney(
      quantity,
      {
        code: asset.code,
        decimalPlaces: asset.decimal_places,
        displayLabel: asset.short_designation ?? asset.display_name,
      },
      intl.locale,
    );
  const amount = (
    quantity: string,
    asset: Pick<AccountAsset, 'code' | 'decimal_places'> & Partial<AccountAsset>,
  ) => <bdi>{amountText(quantity, asset)}</bdi>;
  const dateRange = (from: string, to: string) =>
    intl.formatMessage(m.range, {
      from: displayDate(from, intl.locale),
      to: displayDate(to, intl.locale),
    });
  const report = monthly.data;
  const breakdown = report ? expenseRows(report) : undefined;
  const scale = report?.asset.decimal_places ?? 0;
  const income = report ? itemAtoms(report.totals.income, scale) : 0n;
  const expense = report ? itemAtoms(report.totals.expense, scale) : 0n;
  const maximum = income > expense ? income : expense;
  const cash = capital.data?.groups.find((group) => group.account_group === 'money');
  const singleColumn = useMedia('(max-width: 1050px)');
  const noAccounts =
    capital.data?.groups.every((group) => group.account_count === '0') &&
    (capital.data.property?.count ?? '0') === '0';
  const categoryMaximum =
    breakdown?.rows.reduce((maximum, row) => {
      const value = itemAtoms(row.expense, scale);
      return value > maximum ? value : maximum;
    }, expense) ?? expense;
  const oldExpense = report ? itemAtoms(report.previous.expense, scale) : 0n;
  const comparison =
    report && report.previous.complete
      ? intl.formatMessage(oldExpense > 0n ? m.comparisonPercent : m.comparison, {
          change: amountText(itemAmountFromAtoms(expense - oldExpense, scale), report.asset),
          percent:
            oldExpense > 0n
              ? intl.formatNumber(Number(((expense - oldExpense) * 10000n) / oldExpense) / 10000, {
                  style: 'percent',
                  maximumFractionDigits: 1,
                  signDisplay: 'exceptZero',
                })
              : '',
          from: displayDate(report.previous_from, intl.locale),
          to: displayDate(report.previous_to, intl.locale),
        })
      : report
        ? intl.formatMessage(m.comparisonUnavailable, {
            from: displayDate(report.previous_from, intl.locale),
            to: displayDate(report.previous_to, intl.locale),
          })
        : '';
  const openMonth = (filters: ListJournalParams) => {
    if (report)
      onJournal({ ...filters, from: report.from, to: report.to, state: 'posted', order: 'desc' });
  };
  const calendarLink = (date?: string) =>
    date ? `/?view=calendar&date=${encodeURIComponent(date)}` : '/?view=calendar';
  const missingCapital =
    capital.data?.groups.flatMap((group) =>
      group.positions
        .filter(
          (position) =>
            !position.quote && itemAtoms(position.quantity, position.asset.decimal_places) !== 0n,
        )
        .map((position) => position.asset.code),
    ) ?? [];
  const propertyCard = property ? (
    <section className={styles['card']} aria-labelledby="overview-property">
      <div className={styles['cardHeading']}>
        <h2 id="overview-property">{intl.formatMessage(propertyMessages.title)}</h2>
        {readOnly ? null : (
          <Link to="/?view=property&property_create=1">
            {intl.formatMessage(propertyMessages.add)}
          </Link>
        )}
      </div>
      <QueryState query={capital}>
        {capital.data?.property ? <PropertySummaryCard data={capital.data} /> : null}
      </QueryState>
    </section>
  ) : null;
  return (
    <section className={styles['overview']} data-overview>
      <PageHeading
        title={t('overview')}
        description={displayDate(today, intl.locale)}
        actions={
          !readOnly && onAdd ? (
            <button type="button" ref={addButtonRef} className={styles['primary']} onClick={onAdd}>
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path d="M12 4v16M4 12h16" />
              </svg>
              {t('add')}
            </button>
          ) : null
        }
      />
      <PluginSlot
        surface="overview"
        spaceId={space.id}
        openJournal={(search) => onJournal({ search, state: 'posted', order: 'desc' })}
      />
      {noAccounts ? (
        <section className={styles['onboarding']}>
          <h2>{t('noAccounts')}</h2>
          {!readOnly ? (
            <>
              <p>{t('noAccountsHint')}</p>
              <Link to="/?view=setup&panel=create">{t('addAccount')}</Link>
              {imports ? <Link to="/?view=setup&panel=imports">{t('import')}</Link> : null}
            </>
          ) : null}
        </section>
      ) : null}
      <div className={styles['grid']}>
        <div className={styles['column']}>
          <section
            className={`${styles['card']} ${styles['capital']}`}
            aria-labelledby="overview-capital"
          >
            <div className={styles['cardHeading']}>
              <h2 id="overview-capital">{t('capital')}</h2>
              <Link to="/?view=accounts">
                {t('accounts')} <span aria-hidden="true" className={styles['accountArrow']} />
              </Link>
            </div>
            <QueryState query={capital}>
              {capital.data ? (
                <>
                  <div className={styles['heroAmount']}>
                    <SummaryAmount>
                      {amount(capital.data.capital, capital.data.asset)}
                    </SummaryAmount>
                  </div>
                  {!capital.data.valuation_complete ? (
                    <div className={styles['notice']}>
                      <strong>{t('partialAmount')}</strong>
                      <p>
                        {intl.formatMessage(m.missingRates, {
                          currencies: [
                            ...new Set([
                              ...missingCapital,
                              ...(capital.data.property?.missing_assets ?? []),
                            ]),
                          ].join(', '),
                        })}
                      </p>
                    </div>
                  ) : null}
                  {cash && cash.subtotal !== capital.data.capital ? (
                    <p>
                      {intl.formatMessage(m.cash, {
                        amount: amount(cash.subtotal, capital.data.asset),
                      })}
                      {!cash.valuation_complete ? <small>{t('partialAmount')}</small> : null}
                    </p>
                  ) : null}
                  <details
                    open={historyOpen}
                    onToggle={(event) => setHistoryOpen(event.currentTarget.open)}
                  >
                    <summary>{t('historyDetails')}</summary>
                    <div className={styles['periods']} role="group" aria-label={t('period')}>
                      {([1, 6, 12] as const).map((months, index) => (
                        <button
                          type="button"
                          key={months}
                          aria-pressed={historyMonths === months}
                          onClick={() => setHistoryMonths(months)}
                        >
                          {t((['oneMonth', 'sixMonths', 'oneYear'] as const)[index]!)}
                        </button>
                      ))}
                    </div>
                    <QueryState query={history} title={t('historyTitle')}>
                      {history.data ? (
                        <CapitalHistory
                          key={historyMonths}
                          data={history.data}
                          requestedFrom={rollingStart(today, historyMonths)}
                        />
                      ) : null}
                    </QueryState>
                  </details>
                </>
              ) : null}
            </QueryState>
          </section>
          {singleColumn ? propertyCard : null}
          <section
            className={`${styles['card']} ${styles['monthly']}`}
            aria-labelledby="overview-month"
          >
            <div className={styles['cardHeading']}>
              <h2 id="overview-month">{t('month')}</h2>
              <div className={styles['monthPicker']}>
                <button
                  type="button"
                  aria-label={t('previousMonth')}
                  disabled={month <= '0001-02'}
                  onClick={() => setChosenMonth(shiftOverviewMonth(month, -1))}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    aria-hidden="true"
                  >
                    <path d="m15 6-6 6 6 6" />
                  </svg>
                </button>
                <DateInput
                  type="month"
                  required
                  aria-label={t('monthChoice')}
                  value={month}
                  min="0001-02"
                  max={today.slice(0, 7)}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (
                      /^\d{4}-(0[1-9]|1[0-2])$/.test(value) &&
                      value >= '0001-02' &&
                      value <= today.slice(0, 7)
                    )
                      setChosenMonth(value);
                  }}
                />
                <button
                  type="button"
                  aria-label={t('nextMonth')}
                  disabled={month >= today.slice(0, 7)}
                  onClick={() => setChosenMonth(shiftOverviewMonth(month, 1))}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    aria-hidden="true"
                  >
                    <path d="m9 6 6 6-6 6" />
                  </svg>
                </button>
              </div>
            </div>
            <QueryState query={monthly}>
              {report ? (
                <>
                  <p className={styles['muted']}>{dateRange(report.from, report.to)}</p>
                  {report.unvalued_assets.length ? (
                    <div className={styles['notice']}>
                      <strong>{t('partialAmount')}</strong>
                      <p>
                        {intl.formatMessage(m.missingRates, {
                          currencies: report.unvalued_assets.map((asset) => asset.code).join(', '),
                        })}
                      </p>
                    </div>
                  ) : null}
                  {(['income', 'expense'] as const).map((kind) => (
                    <button
                      type="button"
                      className={styles['flow']}
                      key={kind}
                      onClick={() =>
                        openMonth({
                          kind,
                          ...(kind === 'expense' ? { include_transfer_fees: true } : {}),
                        })
                      }
                    >
                      <span>{t(kind)}</span>
                      <strong>{amount(report.totals[kind], report.asset)}</strong>
                      <span className={styles['track']} aria-hidden="true">
                        <span
                          data-kind={kind}
                          style={{
                            inlineSize: `${Math.min(1, share(itemAtoms(report.totals[kind], scale), maximum) ?? 0) * 100}%`,
                          }}
                        />
                      </span>
                    </button>
                  ))}
                  <div className={styles['net']}>
                    <span>{t('net')}</span>
                    <strong>{amount(report.totals.net, report.asset)}</strong>
                  </div>
                  {!report.previous.complete || oldExpense !== 0n || expense !== 0n ? (
                    <p className={styles['muted']}>{comparison}</p>
                  ) : null}
                </>
              ) : null}
            </QueryState>
          </section>
          {singleColumn ? null : propertyCard}
        </div>
        <div className={styles['column']}>
          <section className={styles['card']} aria-labelledby="overview-categories">
            <div className={styles['cardHeading']}>
              <h2 id="overview-categories">{t('categories')}</h2>
              <span className={styles['muted']}>{displayMonth(month, intl.locale)}</span>
            </div>
            <QueryState query={monthly}>
              {report && breakdown ? (
                <>
                  {report.unvalued_assets.length ? (
                    <p className={styles['notice']}>{t('partialAmount')}</p>
                  ) : null}
                  {breakdown.rows.length ? (
                    <ul className={styles['categories']}>
                      {breakdown.rows.map((row) => {
                        const atoms = itemAtoms(row.expense, scale);
                        const fraction = share(atoms, expense);
                        return (
                          <li key={row.id ?? 'uncategorized'}>
                            <button
                              type="button"
                              onClick={() =>
                                openMonth({
                                  kind: 'expense',
                                  include_transfer_fees: true,
                                  ...(row.other
                                    ? {
                                        exclude_category_ids: breakdown.excluded,
                                        uncategorized: false,
                                      }
                                    : row.id === null
                                      ? { uncategorized: true }
                                      : { category_id: row.id }),
                                })
                              }
                            >
                              <span>
                                {row.other ? (
                                  t('other')
                                ) : row.id === null ? (
                                  t('uncategorized')
                                ) : (
                                  <bdi>{row.name}</bdi>
                                )}
                                {atoms < 0n ? <small>{t('refund')}</small> : null}
                              </span>
                              <strong>{amount(row.expense, report.asset)}</strong>
                              <small className={styles['share']}>
                                {fraction === undefined
                                  ? null
                                  : intl.formatNumber(fraction, {
                                      style: 'percent',
                                      maximumFractionDigits: 1,
                                    })}
                              </small>
                              <span className={styles['track']} aria-hidden="true">
                                <span
                                  style={{
                                    background:
                                      row.other || row.id === null
                                        ? 'var(--chart-other)'
                                        : categoryColor(row.id),
                                    inlineSize: `${(share(atoms, categoryMaximum) ?? 0) * 100}%`,
                                  }}
                                />
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : !report.unvalued_assets.length ? (
                    <p className={styles['state']}>{t('noExpense')}</p>
                  ) : null}
                </>
              ) : null}
            </QueryState>
          </section>
          {calendarEnabled ? (
            <section className={styles['card']} aria-labelledby="overview-payments">
              <div className={styles['cardHeading']}>
                <h2 id="overview-payments">{t('upcoming')}</h2>
                <Link to={calendarLink()}>{t('calendar')}</Link>
              </div>
              <p className={styles['muted']}>{dateRange(today, nextSixDays(today))}</p>
              <QueryState query={planned}>
                {planned.data ? (
                  <>
                    {planned.data.payments.length ? (
                      <>
                        <ul className={styles['payments']}>
                          {planned.data.payments.slice(0, 5).map((row) => (
                            <li key={`${row.schedule.id}:${row.effective_date}`}>
                              <Link to={calendarLink(row.effective_date)}>
                                <time dateTime={row.effective_date}>
                                  {displayDate(row.effective_date, intl.locale)}
                                </time>
                                <span>
                                  <strong>
                                    <bdi>
                                      {row.schedule.transaction.merchant ||
                                        row.schedule.category_name ||
                                        row.schedule.transaction.comment ||
                                        t('expense')}
                                    </bdi>
                                  </strong>
                                  <small>
                                    <bdi>{row.schedule.account_name}</bdi>
                                  </small>
                                </span>
                                <strong>
                                  {amount(row.schedule.transaction.amount.quantity, {
                                    code: row.schedule.asset_code,
                                    decimal_places: row.schedule.decimal_places,
                                  })}
                                </strong>
                              </Link>
                            </li>
                          ))}
                        </ul>
                        <QueryState query={valuation}>
                          {paymentTotal && valuation.data ? (
                            <>
                              <div className={styles['net']}>
                                <span>{t('paymentTotal')}</span>
                                <strong>
                                  {amount(paymentTotal.quantity, valuation.data.asset)}
                                </strong>
                              </div>
                              {paymentTotal.missing.length ? (
                                <div className={styles['notice']}>
                                  <strong>{t('partialAmount')}</strong>
                                  <p>
                                    {intl.formatMessage(m.missingRates, {
                                      currencies: paymentTotal.missing.join(', '),
                                    })}
                                  </p>
                                </div>
                              ) : null}
                            </>
                          ) : null}
                        </QueryState>
                        {planned.data.payments.length > 5 ? (
                          <Link to={calendarLink(planned.data.payments[5]!.effective_date)}>
                            {intl.formatMessage(m.morePayments, {
                              count: planned.data.payments.length - 5,
                            })}
                          </Link>
                        ) : null}
                      </>
                    ) : (
                      <p className={styles['state']}>{t('noPayments')}</p>
                    )}
                  </>
                ) : null}
              </QueryState>
            </section>
          ) : null}
        </div>
      </div>
      {unassigned.data ||
      (calendarEnabled && planned.data?.overdue.length) ||
      (bankingEnabled && bankAttention.data) ||
      (imports && importAttention.data) ? (
        <section className={styles['attention']} aria-labelledby="overview-attention">
          <h2 id="overview-attention">{t('attention')}</h2>
          {unassigned.data ? (
            <p>
              <span>{t('uncategorizedNotice')}</span>
              <button
                type="button"
                onClick={() => onJournal({ uncategorized: true, state: 'posted', order: 'desc' })}
              >
                {t('categorize')}
              </button>
            </p>
          ) : null}
          {calendarEnabled && planned.data?.overdue.length ? (
            <p>
              <span>
                {intl.formatMessage(m.overdue, {
                  count: planned.data.overdue.length,
                  date: displayDate(planned.data.overdue[0]!.next_date!, intl.locale),
                })}
              </span>
              <Link to={calendarLink(planned.data.overdue[0]!.next_date!)}>
                {t('reviewPayments')}
              </Link>
            </p>
          ) : null}
          {bankingEnabled && bankAttention.data ? (
            <p>
              <span>{t('bankExpired')}</span>
              <Link to="/settings/bank-connections">{t('bankSettings')}</Link>
            </p>
          ) : null}
          {imports && importAttention.data ? (
            <p>
              <span>{t('importFailed')}</span>
              <Link to="/?view=setup&panel=imports">{t('reviewImport')}</Link>
            </p>
          ) : null}
        </section>
      ) : null}
      {unassigned.isError ? (
        <QueryState query={unassigned} title={t('unassignedError')}>
          {null}
        </QueryState>
      ) : null}
      {bankingEnabled && bankAttention.isError ? (
        <section aria-label={t('bankSettings')}>
          <QueryState query={bankAttention} title={t('bankError')}>
            {null}
          </QueryState>
        </section>
      ) : null}
      {imports && importAttention.isError ? (
        <section aria-label={t('reviewImport')}>
          <QueryState query={importAttention} title={t('importError')}>
            {null}
          </QueryState>
        </section>
      ) : null}
      <section className={styles['card']} aria-labelledby="overview-recent">
        <div className={styles['cardHeading']}>
          <h2 id="overview-recent">{t('recent')}</h2>
          <button
            type="button"
            className={styles['textButton']}
            onClick={() => onJournal({ order: 'desc' })}
          >
            {t('journal')}
          </button>
        </div>
        <QueryState query={recent}>
          {recent.data ? (
            recent.data.operations.length ? (
              <ul className={styles['recent']}>
                {recent.data.operations.map((operation) => (
                  <li key={operation.id}>
                    <button type="button" onClick={() => onOperation(operation)}>
                      <time dateTime={operation.effective_date}>
                        {displayDate(operation.effective_date, intl.locale)}
                      </time>
                      <span>
                        <strong>
                          <bdi>
                            {operationTitle(
                              operation,
                              intl.formatMessage(journalMessages[operation.kind]),
                            )}
                          </bdi>
                        </strong>
                        <small>
                          <bdi>
                            {(!operation.merchant && operation.comment) ||
                              operation.category?.name ||
                              intl.formatMessage(journalMessages[operation.kind])}
                          </bdi>
                        </small>
                      </span>
                      <span>
                        {operation.legs.map((leg) => (
                          <small key={leg.account_id}>
                            <bdi>{leg.account_name}</bdi>
                          </small>
                        ))}
                      </span>
                      <span className={styles['operationAmount']}>
                        {operation.legs.map((leg) => (
                          <strong key={leg.account_id}>{amount(leg.quantity, leg.asset)}</strong>
                        ))}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles['state']}>{t('noOperations')}</p>
            )
          ) : null}
        </QueryState>
      </section>
    </section>
  );
}
