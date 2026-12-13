import { useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import type { GetAccountGroupSummary200 } from '../api/generated/valtally.js';
import { formatExactMoney } from '../i18n/money.js';
import { displayDate } from './journal-period.js';
import { itemAtoms, itemAmountFromAtoms } from './transaction-items.js';
import styles from './overview.module.css';
const m = defineMessages({
  maximum: {
    defaultMessage: 'Maximum: {amount}',
    description: 'Maximum value on the capital chart scale.',
  },
  minimum: {
    defaultMessage: 'Minimum: {amount}',
    description: 'Minimum value on the capital chart scale.',
  },
  unavailable: {
    defaultMessage: 'History is not available yet',
    description: 'No reliable capital series.',
  },
  since: {
    defaultMessage: 'Data from {date}',
    description: 'Actual start of reliable capital history.',
  },
  change: {
    defaultMessage: 'Change: {amount} · {from} – {to}',
    description: 'Capital change between actual chart endpoints.',
  },
  percent: {
    defaultMessage: 'Change: {amount} ({percent}) · {from} – {to}',
    description: 'Capital change for a positive initial base.',
  },
  point: {
    defaultMessage: '{date}: {amount}',
    description: 'Capital chart accessible point value.',
  },
  date: {
    defaultMessage: 'Date on capital chart',
    description: 'Keyboard and touch date selector.',
  },
  keyboard: {
    defaultMessage: 'Use arrow keys to choose a date, or Home and End for the first and last date.',
    description: 'Keyboard navigation inside the capital chart.',
  },
});
export function CapitalHistory({
  data,
  requestedFrom,
}: {
  data: GetAccountGroupSummary200;
  requestedFrom: string;
}) {
  const intl = useIntl();
  const [selected, setSelected] = useState<string>();
  const history = data.history;
  const all = history?.points ?? [];
  // Show a continuous reliable range; never join across missing valuations.
  const lastGap = all.findLastIndex((point) => point.value === null);
  const points = all
    .slice(lastGap + 1)
    .filter((point): point is typeof point & { value: string } => point.value !== null);
  const money = (quantity: string) =>
    formatExactMoney(
      quantity,
      {
        code: data.asset.code,
        decimalPlaces: data.asset.decimal_places,
        displayLabel: data.asset.short_designation ?? data.asset.display_name,
      },
      intl.locale,
    );
  if (points.length < 2)
    return (
      <div className={styles['history']}>
        <p>{intl.formatMessage(m.unavailable)}</p>
      </div>
    );
  const first = points[0]!,
    last = points.at(-1)!;
  const amounts = points.map((point) => itemAtoms(point.value, data.asset.decimal_places));
  const minimum = amounts.reduce((a, b) => (a < b ? a : b)),
    maximum = amounts.reduce((a, b) => (a > b ? a : b));
  const spread = maximum - minimum || 1n;
  const x = (date: string) =>
    20 +
    (560 * (Date.parse(date) - Date.parse(first.date))) /
      (Date.parse(last.date) - Date.parse(first.date));
  const y = (amount: bigint) => 180 - Number(((amount - minimum) * 15000n) / spread) / 100;
  const difference = amounts.at(-1)! - amounts[0]!;
  const current = points.find((point) => point.date === selected) ?? last;
  const label = (point: typeof first) =>
    intl.formatMessage(m.point, {
      date: displayDate(point.date, intl.locale),
      amount: money(point.value),
    });
  const change = {
    amount: money(itemAmountFromAtoms(difference, data.asset.decimal_places)),
    from: displayDate(first.date, intl.locale),
    to: displayDate(last.date, intl.locale),
    percent:
      amounts[0]! > 0n
        ? intl.formatNumber(Number((difference * 10000n) / amounts[0]!) / 10000, {
            style: 'percent',
            maximumFractionDigits: 1,
            signDisplay: 'exceptZero',
          })
        : '',
  };
  return (
    <div className={styles['capitalHistory']}>
      <p>{intl.formatMessage(amounts[0]! > 0n ? m.percent : m.change, change)}</p>
      {first.date > requestedFrom ? (
        <small>{intl.formatMessage(m.since, { date: displayDate(first.date, intl.locale) })}</small>
      ) : null}
      <div className={styles['chartScale']}>
        <span>
          {intl.formatMessage(m.maximum, {
            amount: money(itemAmountFromAtoms(maximum, data.asset.decimal_places)),
          })}
        </span>
        <span>
          {intl.formatMessage(m.minimum, {
            amount: money(itemAmountFromAtoms(minimum, data.asset.decimal_places)),
          })}
        </span>
      </div>
      <svg
        viewBox="0 0 600 210"
        role="group"
        aria-label={intl.formatMessage(m.date)}
        aria-description={intl.formatMessage(m.keyboard)}
        className={styles['capitalChart']}
      >
        <path
          d={points
            .map((point, index) => `${index ? 'L' : 'M'} ${x(point.date)} ${y(amounts[index]!)}`)
            .join(' ')}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="3"
        />
        {points.map((point, index) => (
          <circle
            key={point.date}
            cx={x(point.date)}
            cy={y(amounts[index]!)}
            r={current.date === point.date ? 6 : 4}
            fill="var(--accent)"
            stroke="var(--surface)"
            strokeWidth="2"
            tabIndex={current.date === point.date ? 0 : -1}
            data-capital-index={index}
            role="button"
            aria-label={label(point)}
            onFocus={() => setSelected(point.date)}
            onPointerEnter={() => setSelected(point.date)}
            onClick={() => setSelected(point.date)}
            onKeyDown={(event) => {
              const target =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? points.length - 1
                    : ['ArrowLeft', 'ArrowDown'].includes(event.key)
                      ? Math.max(0, index - 1)
                      : ['ArrowRight', 'ArrowUp'].includes(event.key)
                        ? Math.min(points.length - 1, index + 1)
                        : undefined;
              if (target !== undefined) {
                event.preventDefault();
                setSelected(points[target]!.date);
                event.currentTarget.ownerSVGElement
                  ?.querySelector<SVGCircleElement>(`[data-capital-index="${target}"]`)
                  ?.focus();
              }
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                setSelected(point.date);
              }
            }}
          >
            <title>{label(point)}</title>
          </circle>
        ))}
      </svg>
      <div className={styles['chartDates']}>
        <span>{displayDate(first.date, intl.locale)}</span>
        <span>{displayDate(last.date, intl.locale)}</span>
      </div>
      <label>
        {intl.formatMessage(m.date)}
        <select value={current.date} onChange={(event) => setSelected(event.target.value)}>
          {points.map((point) => (
            <option key={point.date} value={point.date}>
              {displayDate(point.date, intl.locale)}
            </option>
          ))}
        </select>
      </label>
      <output aria-live="polite">{label(current)}</output>
    </div>
  );
}
