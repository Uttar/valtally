import { useState } from 'react';
import { useIntl } from 'react-intl';
import type { GetBudgetOverview200 } from '../../api/generated/valtally.js';
import { formatExactMoney } from '../../i18n/money.js';
import { displayDate, displayMonth } from '../../routes/journal-period.js';
import { itemAtoms, itemAmountFromAtoms } from '../../routes/transaction-items.js';
import { calendarCutoff, monthlyPoints, monthlyGuide, pace } from './pace.js';
import { budgetNet, budgetTotals } from './totals.js';
import { budgetMessages } from './messages.js';
import { dashboardMessages as m } from './dashboard-messages.js';
import styles from './view.module.css';
export type BudgetAllocation = GetBudgetOverview200['allocations'][number];
export type BudgetDirection = 'income' | 'expense';
export type BudgetCategory = { id: string; name: string };
export type BudgetScope = {
  kind: BudgetDirection;
  budget_id?: string;
  budget_category_id?: string;
  budget_year?: string;
};
type Period = GetBudgetOverview200['months'][number];
const bounded = (value: number) => Math.max(0, Math.min(100, value));
export function BudgetDashboard({
  data,
  mode,
  editing,
  month,
  selectedMonth,
  onSelectMonth,
  baseline,
  onBaseline,
  baselineDisabled,
  onMonth,
  onEdit,
  onCreate,
  onJournal,
  onRetry,
}: {
  data: GetBudgetOverview200;
  mode: 'month' | 'year';
  editing: boolean;
  month: string;
  selectedMonth: string;
  onSelectMonth: (month: string) => void;
  baseline: 'even' | 'payments';
  baselineDisabled?: boolean;
  onBaseline: (value: 'even' | 'payments') => void;
  onMonth: (month: string) => void;
  onEdit?: ((direction: BudgetDirection, budget: BudgetAllocation) => void) | undefined;
  onCreate?: ((direction: BudgetDirection, category: BudgetCategory) => void) | undefined;
  onJournal: (scope: BudgetScope, from: string, to: string) => void;
  onRetry: () => void;
}) {
  const intl = useIntl(),
    t = (key: keyof typeof m) => intl.formatMessage(m[key]);
  const scale = data.asset.decimal_places;
  const atoms = (value: string) => itemAtoms(value, scale);
  const money = (value: bigint) =>
    formatExactMoney(
      itemAmountFromAtoms(value, scale),
      {
        code: data.asset.code,
        decimalPlaces: scale,
        displayLabel: data.asset.short_designation ?? data.asset.display_name,
      },
      intl.locale,
    );
  const percent = (value: number) =>
    intl.formatNumber(value, { style: 'percent', maximumFractionDigits: 1 });
  const sum = (values: (string | null)[]) =>
    values.reduce<bigint>((total, value) => total + (value === null ? 0n : atoms(value)), 0n);
  const income = data.income;
  const hasIncome = !!income.groups.length;
  const hasExpenses = !!data.groups.length;
  if (!hasExpenses && !hasIncome)
    return editing ? null : (
      <p className={styles['panel']}>{intl.formatMessage(budgetMessages.empty)}</p>
    );
  const overall = budgetTotals(data.months, scale);
  const receipts = hasIncome ? budgetTotals(income.months, scale) : null;
  const remaining =
    overall.plan !== null && overall.actual !== null ? overall.plan - overall.actual : null;
  const selected = data.months.find((p) => p.month === selectedMonth) ?? data.months[0]!;
  const selectedIncome = income.months.find((p) => p.month === selected.month);
  const uncovered = sum(data.months.map((p) => p.uncovered_actual));
  const uncoveredIncome = sum(income.months.map((p) => p.uncovered_actual));
  const time = calendarCutoff(month, data.timezone, data.cutoff);
  const dates = (p: Period) =>
    p.payments.map((event) => ({ date: event.date, amount: atoms(event.amount) }));
  const summaryPeriod = data.months[0]!;
  const progress =
    overall.plan !== null && overall.actual !== null
      ? pace(overall.plan, overall.actual, time, baseline, dates(summaryPeriod))
      : null;
  const coverage = data.months.filter((p) => p.plan !== null).length;
  const openScope = (scope: BudgetScope) => {
    const from = mode === 'year' ? `${month.slice(0, 4)}-01-01` : `${month}-01`;
    const last = new Date(`${mode === 'year' ? month.slice(0, 4) + '-12' : month}-01T00:00:00Z`);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    onJournal(scope, from, last.toISOString().slice(0, 10));
  };
  const usedLabel = (p: bigint | null, a: bigint | null, isIncome = false) =>
    p === null
      ? t('missingPlan')
      : a === null
        ? t('future')
        : isIncome
          ? t(a > p ? 'aboveTarget' : a === p ? 'met' : 'toReceive')
          : a > p
            ? t('over')
            : a === p
              ? t('used')
              : t('remaining');
  const valueLabel = (value: bigint | null, fallback: keyof typeof m) =>
    value === null ? t(fallback) : money(value);
  const categoryList = (side: typeof income, direction: BudgetDirection) => {
    const isIncome = direction === 'income';
    const heading = intl.formatMessage(budgetMessages[direction]);
    const actualLabel = isIncome ? intl.formatMessage(budgetMessages.received) : t('spent');
    return (
      <section className={styles['budgetList']} aria-label={heading}>
        {hasIncome ? <h2>{heading}</h2> : null}
        <div className={styles['listHead']} aria-hidden="true">
          <span>{t('budget')}</span>
          <span>{actualLabel}</span>
          <span>{t(isIncome ? 'progress' : mode === 'month' ? 'pace' : 'share')}</span>
          <span>{t(isIncome ? 'targetDifference' : 'remaining')}</span>
        </div>
        {side.groups.map((group) => {
          const total = budgetTotals(group.periods, scale),
            balance =
              total.plan !== null && total.actual !== null ? total.plan - total.actual : null;
          const p = group.periods[0]!;
          const rowPace =
            !isIncome && mode === 'month' && total.plan !== null && total.actual !== null
              ? pace(
                  total.plan,
                  total.actual,
                  time,
                  baseline,
                  p.payments.map((payment) => ({
                    date: payment.date,
                    amount: atoms(payment.amount),
                  })),
                )
              : null;
          const usage =
            total.plan !== null && total.plan > 0n && total.actual !== null
              ? Number((total.actual * 10000n) / total.plan) / 10000
              : null;
          const expected =
            mode === 'month' && rowPace && total.plan !== null && total.plan > 0n
              ? Number((rowPace.expected * 10000n) / total.plan) / 10000
              : null;
          return (
            <details key={group.id} className={styles['budgetRow']}>
              <summary>
                <span className={styles['budgetName']}>
                  <bdi>{group.name}</bdi>
                  {mode === 'year' ? (
                    <small>
                      {intl.formatMessage(m.coverage, {
                        count: group.periods.filter((p) => p.plan !== null).length,
                      })}
                    </small>
                  ) : null}
                </span>
                <span className={styles['listMoney']}>
                  <span className={styles['mobileLabel']}>{actualLabel}</span>
                  <strong>{valueLabel(total.actual, 'future')}</strong>
                  <small>
                    {total.plan === null
                      ? t('missingPlan')
                      : intl.formatMessage(m.outOf, { amount: money(total.plan) })}
                  </small>
                </span>
                <span>
                  <span className={styles['track']} aria-hidden="true">
                    <span
                      data-over={!isIncome && balance !== null && balance < 0n}
                      style={{ inlineSize: `${bounded((usage ?? 0) * 100)}%` }}
                    />
                    {expected !== null ? (
                      <i style={{ insetInlineStart: `${bounded(expected * 100)}%` }} />
                    ) : null}
                  </span>
                  <small>
                    {usage === null
                      ? t(
                          total.plan === null
                            ? 'missingPlan'
                            : total.actual === null
                              ? 'future'
                              : isIncome
                                ? 'zeroTarget'
                                : 'zeroPlan',
                        )
                      : intl.formatMessage(isIncome ? m.receivedPercent : m.consumed, {
                          percent: percent(usage),
                        })}
                  </small>
                  {mode === 'month' && rowPace ? (
                    <small>
                      {rowPace.over
                        ? t('over')
                        : intl.formatMessage(rowPace.deviation > 0n ? m.ahead : m.reserve, {
                            amount: money(
                              rowPace.deviation > 0n ? rowPace.deviation : -rowPace.deviation,
                            ),
                          })}
                    </small>
                  ) : null}
                  {expected !== null ? (
                    <small>
                      {intl.formatMessage(m.marker, { amount: money(rowPace!.expected) })}
                    </small>
                  ) : null}
                </span>
                <span
                  className={styles['listMoney']}
                  data-over={!isIncome && balance !== null && balance < 0n}
                >
                  <strong>
                    {balance === null
                      ? t(total.plan === null ? 'missingPlan' : 'future')
                      : money(balance < 0n ? -balance : balance)}
                  </strong>
                  {balance !== null ? (
                    <small>{usedLabel(total.plan, total.actual, isIncome)}</small>
                  ) : null}
                </span>
              </summary>
              <div className={styles['rowDetails']}>
                <p>{t('categories')}</p>
                <ul>
                  {group.members.map((member) => (
                    <li key={member.id}>
                      <bdi>{member.name}</bdi>
                    </li>
                  ))}
                </ul>
                {mode === 'month'
                  ? p.payments.map((payment) => (
                      <p key={payment.id}>
                        {intl.formatMessage(isIncome ? m.scheduledIncome : m.paymentDate, {
                          date: displayDate(payment.date, intl.locale),
                          amount: money(atoms(payment.amount)),
                        })}
                      </p>
                    ))
                  : null}
                <div className={styles['toolbar']}>
                  {onEdit && mode === 'year' ? <span>{t('monthEdit')}</span> : null}
                  {onEdit &&
                    group.periods
                      .flatMap((period) => period.allocation_ids)
                      .map((id) => {
                        const allocation = side.allocations.find((b) => b.id === id)!;
                        return (
                          <button
                            key={id}
                            disabled={editing}
                            onClick={() => onEdit(direction, allocation)}
                          >
                            {mode === 'year'
                              ? displayMonth(allocation.month, intl.locale)
                              : isIncome
                                ? intl.formatMessage(budgetMessages.editIncome)
                                : t('edit')}
                          </button>
                        );
                      })}
                  <button
                    disabled={editing}
                    onClick={() =>
                      openScope({
                        kind: direction,
                        budget_category_id: group.id,
                        budget_year: month.slice(0, 4),
                      })
                    }
                  >
                    {isIncome ? intl.formatMessage(budgetMessages.viewIncome) : t('expenses')}
                  </button>
                  {onCreate && !p.allocation_ids.length && mode === 'month' ? (
                    <button disabled={editing} onClick={() => onCreate(direction, group)}>
                      {t('setPlan')}
                    </button>
                  ) : null}
                </div>
              </div>
            </details>
          );
        })}
      </section>
    );
  };
  const missingRates = (side: typeof income, direction: BudgetDirection) => (
    <div className={styles['panel']} role="alert">
      <h2>{intl.formatMessage(budgetMessages[direction])}</h2>
      <p>{intl.formatMessage(m.error, { assets: side.missing_assets.join(', ') })}</p>
      <button onClick={onRetry}>{t('retry')}</button>
      {onEdit &&
        side.allocations
          .filter((b) => !b.archived)
          .map((b) => (
            <button key={b.id} disabled={editing} onClick={() => onEdit(direction, b)}>
              <bdi>{b.name}</bdi> · {displayMonth(b.month, intl.locale)}
            </button>
          ))}
    </div>
  );
  const metric = (
    label: string,
    totals: ReturnType<typeof budgetTotals>,
    direction: BudgetDirection | 'net',
    periods: Period[],
  ) => {
    const delta =
      totals.plan !== null && totals.actual !== null ? totals.plan - totals.actual : null;
    return (
      <div>
        <span>{label}</span>
        <strong data-over={direction === 'net' && totals.plan !== null && totals.plan < 0n}>
          {valueLabel(totals.plan, 'missingPlan')}
        </strong>
        <span>
          {totals.actual === null
            ? t('future')
            : intl.formatMessage(
                direction === 'net'
                  ? m.actualNet
                  : direction === 'income'
                    ? m.receivedTotal
                    : m.spentTotal,
                { amount: money(totals.actual) },
              )}
        </span>
        {direction !== 'net' && delta !== null ? (
          <small data-over={direction === 'expense' && delta < 0n}>
            {intl.formatMessage(m.difference, {
              label: usedLabel(totals.plan, totals.actual, direction === 'income'),
              amount: money(delta < 0n ? -delta : delta),
            })}
          </small>
        ) : null}
        {mode === 'year' && direction !== 'net' ? (
          <small>
            {intl.formatMessage(m.coverage, {
              count: periods.filter((p) => p.plan !== null).length,
            })}
          </small>
        ) : null}
      </div>
    );
  };
  return (
    <>
      {!data.complete ? missingRates(data, 'expense') : null}
      {!income.complete ? missingRates(income, 'income') : null}
      {hasIncome && income.complete && receipts ? (
        <section className={styles['summary']} aria-label={t('summary')}>
          {metric(t('plannedIncome'), receipts, 'income', income.months)}
          {hasExpenses && data.complete ? (
            <>
              {metric(t('plannedExpenses'), overall, 'expense', data.months)}
              {metric(t('plannedNet'), budgetNet(receipts, overall), 'net', [])}
            </>
          ) : null}
        </section>
      ) : hasExpenses && data.complete ? (
        <section className={styles['summary']} aria-label={t('summary')}>
          <div>
            <span>{t(mode === 'month' ? 'plannedMonth' : 'plannedYear')}</span>
            <strong>{valueLabel(overall.plan, 'missingPlan')}</strong>
            <small>
              {mode === 'year'
                ? intl.formatMessage(m.coverage, { count: coverage })
                : intl.formatMessage(m.count, { count: summaryPeriod.budget_count })}
            </small>
          </div>
          <div>
            <span>{t('spent')}</span>
            <strong>{valueLabel(overall.actual, 'future')}</strong>
            <small>
              {overall.plan !== null && overall.plan > 0n && overall.actual !== null
                ? intl.formatMessage(m.consumed, {
                    percent: percent(Number((overall.actual * 10000n) / overall.plan) / 10000),
                  })
                : ''}
            </small>
          </div>
          {overall.plan !== null ? (
            <div data-over={remaining !== null && remaining < 0n}>
              <span>{usedLabel(overall.plan, overall.actual)}</span>
              <strong>
                {remaining === null
                  ? valueLabel(overall.plan, 'missingPlan')
                  : money(remaining < 0n ? -remaining : remaining)}
              </strong>
              <small>
                {mode === 'year' && month.slice(0, 4) === data.today.slice(0, 4)
                  ? t('futureIncluded')
                  : mode === 'month'
                    ? intl.formatMessage(m.remainingTime, {
                        percent: percent(
                          1 - Number((time.numerator * 10000n) / time.denominator) / 10000,
                        ),
                      })
                    : ''}
              </small>
            </div>
          ) : null}
        </section>
      ) : null}
      <p className={styles['muted']}>
        {intl.formatMessage(m.cutoff, {
          date: intl.formatDate(new Date(data.cutoff), {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: data.timezone,
          }),
        })}
      </p>
      {hasIncome && income.complete && hasExpenses && data.complete ? (
        <small>{t('netHint')}</small>
      ) : null}
      {income.complete && uncoveredIncome !== 0n ? (
        <p>{intl.formatMessage(m.uncoveredIncome, { amount: money(uncoveredIncome) })}</p>
      ) : null}
      {data.complete && uncovered !== 0n ? (
        <p>{intl.formatMessage(m.uncovered, { amount: money(uncovered) })}</p>
      ) : null}
      <details hidden={!data.complete || overall.plan === null}>
        <summary>{t(hasIncome ? 'expenseCharts' : 'chartDetails')}</summary>
        {!data.complete || overall.plan === null ? null : mode === 'month' ? (
          <section className={styles['panel']}>
            <div className={styles['chartHeading']}>
              <div>
                <h2>{t('chart')}</h2>
                <p className={styles['muted']}>{t('chartHint')}</p>
              </div>
              <label>
                {t('baseline')}
                <select
                  disabled={baselineDisabled}
                  value={baseline}
                  onChange={(event) => onBaseline(event.target.value as 'even' | 'payments')}
                >
                  <option value="even">{t('even')}</option>
                  <option value="payments">{t('payments')}</option>
                </select>
              </label>
            </div>
            <p className={styles['muted']}>
              {t(
                baseline === 'even'
                  ? 'evenHint'
                  : !data.calendar_available
                    ? 'calendarUnavailable'
                    : summaryPeriod.payments.length
                      ? 'paymentHint'
                      : 'noPayments',
              )}
            </p>
            <div className={styles['monthChartLayout']}>
              <MonthChart period={summaryPeriod} data={data} baseline={baseline} />
              <aside className={styles['paceSummary']}>
                <p>
                  {intl.formatMessage(m.time, {
                    percent: percent(Number((time.numerator * 10000n) / time.denominator) / 10000),
                  })}
                </p>
                <div className={styles['track']} aria-hidden="true">
                  <span
                    style={{
                      inlineSize: `${Number((time.numerator * 10000n) / time.denominator) / 100}%`,
                    }}
                  />
                </div>
                {progress?.used !== null && progress?.used !== undefined ? (
                  <>
                    <p>{intl.formatMessage(m.consumed, { percent: percent(progress.used) })}</p>
                    <div className={styles['track']} aria-hidden="true">
                      <span style={{ inlineSize: `${bounded(progress.used * 100)}%` }} />
                    </div>
                  </>
                ) : null}
                {progress ? (
                  <p data-over={progress.over}>
                    {progress.over
                      ? t('over')
                      : intl.formatMessage(progress.deviation > 0n ? m.ahead : m.reserve, {
                          amount: money(
                            progress.deviation > 0n ? progress.deviation : -progress.deviation,
                          ),
                        })}
                  </p>
                ) : (
                  <p>{t('future')}</p>
                )}
                {progress && overall.plan !== null && overall.plan > 0n ? (
                  <p>
                    {intl.formatMessage(m.paceDifference, {
                      points: intl.formatNumber(
                        Number((progress.deviation * 10000n) / overall.plan) / 100,
                        { maximumFractionDigits: 1, signDisplay: 'exceptZero' },
                      ),
                    })}
                  </p>
                ) : null}
                {overall.plan !== null &&
                dates(summaryPeriod).reduce((n, p) => n + p.amount, 0n) > overall.plan ? (
                  <p role="status">{t('conflict')}</p>
                ) : null}
              </aside>
            </div>
          </section>
        ) : (
          <section className={styles['panel']}>
            <h2>{t('yearChart')}</h2>
            <div className={styles['legend']}>
              <span data-kind="plan">{t('plannedYear')}</span>
              <span data-kind="actual">{t('spent')}</span>
              <span data-kind="over">{t('over')}</span>
            </div>
            <YearChart
              periods={data.months}
              scale={scale}
              today={data.today}
              selected={selected.month}
              onSelect={onSelectMonth}
            />
            <p>
              {intl.formatMessage(m.selected, {
                month: displayMonth(selected.month, intl.locale),
                plan: selected.plan === null ? t('missingPlan') : money(atoms(selected.plan)),
                actual: selected.actual === null ? t('future') : money(atoms(selected.actual)),
                remainderLabel:
                  selected.plan !== null &&
                  selected.actual !== null &&
                  atoms(selected.actual) > atoms(selected.plan)
                    ? t('over')
                    : t('remaining'),
                remaining:
                  selected.plan === null
                    ? t('missingPlan')
                    : selected.actual === null
                      ? t('future')
                      : money(
                          atoms(selected.plan) >= atoms(selected.actual)
                            ? atoms(selected.plan) - atoms(selected.actual)
                            : atoms(selected.actual) - atoms(selected.plan),
                        ),
              })}
            </p>
            {selected.month === data.today.slice(0, 7) ? (
              <p>{intl.formatMessage(m.cutoff, { date: displayDate(data.today, intl.locale) })}</p>
            ) : null}
            <button disabled={editing} onClick={() => onMonth(selected.month)}>
              {t('openMonth')}
            </button>
          </section>
        )}
      </details>
      {mode === 'year' && hasIncome && income.complete && selectedIncome ? (
        <details>
          <summary>{t('incomeChart')}</summary>
          <div className={styles['legend']}>
            <span data-kind="plan">{t('plannedIncome')}</span>
            <span data-kind="actual">{intl.formatMessage(budgetMessages.received)}</span>
          </div>
          <YearChart
            periods={income.months}
            scale={scale}
            today={data.today}
            selected={selected.month}
            onSelect={onSelectMonth}
            income
          />
          <p>
            {intl.formatMessage(m.selectedIncome, {
              month: displayMonth(selected.month, intl.locale),
              plan:
                selectedIncome.plan === null ? t('missingPlan') : money(atoms(selectedIncome.plan)),
              actual:
                selectedIncome.actual === null ? t('future') : money(atoms(selectedIncome.actual)),
            })}
          </p>
          <button disabled={editing} onClick={() => onMonth(selected.month)}>
            {t('openMonth')}
          </button>
        </details>
      ) : null}
      {hasIncome && income.complete ? categoryList(income, 'income') : null}
      {hasExpenses && data.complete ? categoryList(data, 'expense') : null}
    </>
  );
}
function MonthChart({
  period,
  data,
  baseline,
}: {
  period: Period;
  data: GetBudgetOverview200;
  baseline: 'even' | 'payments';
}) {
  const intl = useIntl();
  const t = (key: keyof typeof m) => intl.formatMessage(m[key]);
  const scale = data.asset.decimal_places,
    atoms = (value: string) => itemAtoms(value, scale);
  const money = (value: bigint) =>
    formatExactMoney(
      itemAmountFromAtoms(value, scale),
      { code: data.asset.code, decimalPlaces: scale },
      intl.locale,
    );
  const time = calendarCutoff(period.month, data.timezone, data.cutoff);
  const points = monthlyPoints(
    atoms(period.plan!),
    period.daily.map((row) => ({ date: row.date, amount: atoms(row.amount) })),
    time,
    baseline,
    period.payments.map((row) => ({ date: row.date, amount: atoms(row.amount) })),
  );
  const [selected, setSelected] = useState<number>();
  const index = Math.min(
    time.days,
    Math.max(
      0,
      selected ??
        (period.month < data.today.slice(0, 7)
          ? time.days
          : time.future
            ? 0
            : Number(data.today.slice(8))),
    ),
  );
  const selectedPoint = points[index] ?? points[0]!;
  const values = points.flatMap((p) => (p.actual === null ? [p.expected] : [p.actual, p.expected]));
  const minimum = values.reduce((a, b) => (a < b ? a : b), 0n),
    maximum = values.reduce((a, b) => (a > b ? a : b), 0n),
    spread = maximum - minimum || 1n;
  const x = (day: number) => 20 + (600 * day) / time.days,
    y = (value: bigint) => 195 - Number(((value - minimum) * 17000n) / spread) / 100;
  const guide = monthlyGuide(
    atoms(period.plan!),
    time,
    baseline,
    period.payments.map((row) => ({ date: row.date, amount: atoms(row.amount) })),
  );
  const guidePath = guide.map((p, i) => `${i ? 'L' : 'M'} ${x(p.day)} ${y(p.expected)}`).join(' ');
  const actualPath = points
    .filter((p) => p.actual !== null)
    .map((p, i) => `${i ? 'H' : 'M'} ${x(p.day)}${i ? ' V' : ''} ${y(p.actual!)}`)
    .join(' ');
  const label = intl.formatMessage(m.chartValue, {
    date: displayDate(selectedPoint.date, intl.locale),
    actual: selectedPoint.actual === null ? t('noActual') : money(selectedPoint.actual),
    guide: money(selectedPoint.expected),
  });
  return (
    <div className={styles['monthChart']}>
      <p className={styles['muted']}>
        {intl.formatMessage(m.scale, { minimum: money(minimum), maximum: money(maximum) })}
      </p>
      <svg
        viewBox="0 0 640 220"
        role="img"
        aria-label={t('chartHint')}
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          setSelected(
            Math.max(
              1,
              Math.min(
                time.days,
                Math.round(
                  ((((event.clientX - bounds.left) / bounds.width) * 640 - 20) / 600) * time.days,
                ),
              ),
            ),
          );
        }}
      >
        <rect
          x={x(Number(time.numerator) / 86400000)}
          y="10"
          width={600 * (1 - Number(time.numerator) / Number(time.denominator))}
          height="190"
          fill="var(--surface-subtle)"
        />
        <line x1="20" x2="620" y1={y(0n)} y2={y(0n)} stroke="var(--line)" />
        <path
          d={guidePath}
          fill="none"
          stroke="var(--ink-muted)"
          strokeDasharray="5 5"
          strokeWidth="2"
        />
        {!time.future ? (
          <path d={actualPath} fill="none" stroke="var(--accent)" strokeWidth="3" />
        ) : null}
        {period.month === data.today.slice(0, 7) ? (
          <>
            <line
              x1={x(Number(time.numerator) / 86400000)}
              x2={x(Number(time.numerator) / 86400000)}
              y1="10"
              y2="200"
              stroke="var(--accent)"
              strokeDasharray="3 3"
            />
            <circle
              cx={x(Number(time.numerator) / 86400000)}
              cy={y(points[Number(data.today.slice(8))]!.actual!)}
              r="4"
              fill="var(--accent)"
            />
          </>
        ) : null}
        <line
          x1={x(selectedPoint.day)}
          x2={x(selectedPoint.day)}
          y1="10"
          y2="200"
          stroke="var(--line)"
        />
      </svg>
      <div className={styles['chartDates']}>
        <span>{displayDate(`${period.month}-01`, intl.locale)}</span>
        <span>{displayDate(`${period.month}-${time.days}`, intl.locale)}</span>
      </div>
      <div className={styles['legend']}>
        <span>{t('actualLegend')}</span>
        <span>{t('guideLegend')}</span>
      </div>
      <label>
        {t('day')}
        <select value={index} onChange={(event) => setSelected(Number(event.target.value))}>
          {points.map((point, i) => (
            <option key={i} value={i}>
              {i === 0 ? t('startOfMonth') : displayDate(point.date, intl.locale)}
            </option>
          ))}
        </select>
      </label>
      <output aria-live="polite">{label}</output>
    </div>
  );
}
function YearChart({
  income = false,
  periods,
  scale,
  selected,
  onSelect,
  today,
}: {
  income?: boolean;
  today: string;
  periods: Period[];
  scale: number;
  selected: string;
  onSelect: (month: string) => void;
}) {
  const intl = useIntl();
  const values = periods.flatMap((p) =>
    [p.plan, p.actual].filter((v): v is string => v !== null).map((v) => itemAtoms(v, scale)),
  );
  const minimum = values.reduce((a, b) => (a < b ? a : b), 0n),
    maximum = values.reduce((a, b) => (a > b ? a : b), 0n),
    spread = maximum - minimum || 1n;
  const y = (value: bigint) => Number(((maximum - value) * 10000n) / spread) / 100;
  return (
    <div className={styles['chartScroll']}>
      <div className={styles['yearChart']}>
        {periods.map((period) => (
          <button
            key={period.month}
            aria-pressed={selected === period.month}
            onClick={() => onSelect(period.month)}
          >
            <span className={styles['yearBars']} aria-hidden="true">
              <i className={styles['zeroLine']} style={{ insetBlockStart: `${y(0n)}%` }} />
              {(['plan', 'actual'] as const).map((kind) => {
                const value = period[kind] === null ? null : itemAtoms(period[kind], scale);
                return value === null ? null : (
                  <span
                    key={kind}
                    data-kind={kind}
                    data-over={
                      !income &&
                      kind === 'actual' &&
                      period.plan !== null &&
                      value > itemAtoms(period.plan, scale)
                    }
                    style={{
                      insetBlockStart: `${y(value > 0n ? value : 0n)}%`,
                      blockSize: `${Number(((value < 0n ? -value : value) * 10000n) / spread) / 100}%`,
                    }}
                  />
                );
              })}
            </span>
            <span>
              {intl.formatDate(new Date(`${period.month}-01T00:00:00Z`), {
                month: 'short',
                timeZone: 'UTC',
              })}
              {period.month === today.slice(0, 7) ? (
                <small>
                  {intl.formatMessage(m.partial, { date: displayDate(today, intl.locale) })}
                </small>
              ) : null}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
