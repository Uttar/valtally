import { categoryColor } from '../../appearance/category-color.js';
export { categoryColor } from '../../appearance/category-color.js';
import { useDisplayMoney } from '../../routes/display-money.js';
import { useId, useState, type CSSProperties } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import type { AccountAsset } from '../../api/generated/valtally.js';
import styles from './view.module.css';

const messages = defineMessages({
  trendLabel: {
    defaultMessage: '{month}: {incomeLabel} {income}, {expenseLabel} {expense}',
    description: 'Accessible time chart income and expense values.',
  },
  seriesLabel: {
    defaultMessage: '{month}: {series} {amount}',
    description: 'Time chart value for the single visible income or spending series.',
  },
});

export interface ChartCategory {
  id: string;
  name: string;
  amount: string;
}
export const groupedCategoryLimit = 8;
export const chartAtoms = (value: string, scale: number): bigint => {
  const [integer, fraction = ''] = value.split('.');
  return BigInt(integer! + fraction.padEnd(scale, '0'));
};
export function chartQuantity(value: bigint, scale: number): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(scale + 1, '0');
  const quantity = scale
    ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/0+$/, '').replace(/\.$/, '')
    : digits;
  return negative ? `-${quantity}` : quantity;
}
const otherColor = 'var(--chart-other)';
const point = (angle: number, radius: number) => [
  160 + radius * Math.sin(angle),
  160 - radius * Math.cos(angle),
];
function arc(start: number, end: number): string {
  const gap = Math.min(0.012, (end - start) / 5);
  start += gap;
  end -= gap;
  const a = point(start, 140),
    b = point(end, 140),
    c = point(end, 105),
    d = point(start, 105);
  const large = end - start > Math.PI ? 1 : 0;
  return `M ${a.join(' ')} A 140 140 0 ${large} 1 ${b.join(' ')} L ${c.join(' ')} A 105 105 0 ${large} 0 ${d.join(' ')} Z`;
}

export function CategoryChart({
  rows,
  showAllCategories = false,
  total,
  asset,
  title,
  otherLabel,
  selected,
  onSelect,
}: {
  readonly rows: readonly ChartCategory[];
  readonly showAllCategories?: boolean;
  readonly total: string;
  readonly asset: AccountAsset;
  readonly title: string;
  readonly otherLabel: string;
  readonly selected: string | undefined;
  readonly onSelect: (id: string) => void;
}) {
  const intl = useIntl();
  const displayMoney = useDisplayMoney();
  const id = useId();
  const [hover, setHover] = useState<string>();
  const denominator = chartAtoms(total, asset.decimal_places);
  const visible = showAllCategories ? rows : rows.slice(0, groupedCategoryLimit);
  const remaining = rows
    .slice(visible.length)
    .reduce((sum, row) => sum + chartAtoms(row.amount, asset.decimal_places), 0n);
  const slices = [
    ...visible.map((row) => ({ ...row, atoms: chartAtoms(row.amount, asset.decimal_places) })),
    ...(remaining ? [{ id: 'other', name: otherLabel, amount: '', atoms: remaining }] : []),
  ];
  const ratio = (value: bigint) =>
    denominator > 0n ? Number((value * 1000000n) / denominator) / 1000000 : 0;
  const active = slices.find((row) => row.id === (hover ?? selected));
  const amount = (value: bigint) => chartQuantity(value, asset.decimal_places);
  let start = 0;
  return (
    <div className={styles['categoryChart']}>
      <div className={styles['ringArea']} onPointerLeave={() => setHover(undefined)}>
        <svg viewBox="0 0 320 320" className={styles['ring']} aria-label={title}>
          <circle cx="160" cy="160" r="122" fill="none" stroke="var(--line)" strokeWidth="35" />
          {slices.map((row) => {
            const angle = ratio(row.atoms) * Math.PI * 2;
            const path = arc(start, Math.min(start + angle, Math.PI * 2 - 0.000001));
            start += angle;
            const label = `${row.name}: ${displayMoney(amount(row.atoms), asset, intl.locale, true)} · ${intl.formatNumber(ratio(row.atoms), { style: 'percent', maximumFractionDigits: 1 })}`;
            return (
              <path
                key={row.id}
                d={path}
                fill={row.id === 'other' ? otherColor : categoryColor(row.id)}
                role="button"
                tabIndex={0}
                aria-label={label}
                aria-describedby={active?.id === row.id ? `${id}-tooltip` : undefined}
                data-active={active?.id === row.id}
                data-dimmed={active !== undefined && active.id !== row.id}
                onPointerEnter={() => setHover(row.id)}
                onFocus={() => setHover(row.id)}
                onBlur={() => setHover(undefined)}
                onClick={() => onSelect(row.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onSelect(row.id);
                  }
                  if (event.key === 'Escape') setHover(undefined);
                }}
              />
            );
          })}
        </svg>
        <div className={styles['ringCenter']}>
          <span>{title}</span>
          <strong>
            <bdi>{displayMoney(total, asset, intl.locale)}</bdi>
          </strong>
        </div>
        {active ? (
          <div className={styles['chartTooltip']} role="tooltip" id={`${id}-tooltip`}>
            <span
              className={styles['swatch']}
              style={{ background: active.id === 'other' ? otherColor : categoryColor(active.id) }}
            />
            <span>
              <bdi>{active.name}</bdi>
              <strong>
                {displayMoney(amount(active.atoms), asset, intl.locale)}
                <small>
                  {intl.formatNumber(ratio(active.atoms), {
                    style: 'percent',
                    maximumFractionDigits: 1,
                  })}
                </small>
              </strong>
            </span>
          </div>
        ) : null}
      </div>
      <div
        className={styles['rankedCategories']}
        data-expanded={visible.length > groupedCategoryLimit}
      >
        {slices.map((row) => (
          <button
            type="button"
            key={row.id}
            data-active={active?.id === row.id}
            aria-pressed={selected === row.id}
            onPointerEnter={() => setHover(row.id)}
            onPointerLeave={() => setHover(undefined)}
            onFocus={() => setHover(row.id)}
            onBlur={() => setHover(undefined)}
            onClick={() => onSelect(row.id)}
          >
            <span
              className={styles['swatch']}
              style={{ background: row.id === 'other' ? otherColor : categoryColor(row.id) }}
            />
            <span className={styles['categoryName']}>
              <bdi>{row.name}</bdi>
              <span className={styles['categoryTrack']}>
                <span
                  style={{
                    width: `${ratio(row.atoms) * 100}%`,
                    background: row.id === 'other' ? otherColor : categoryColor(row.id),
                  }}
                />
              </span>
            </span>
            <strong>
              <bdi>{displayMoney(amount(row.atoms), asset, intl.locale)}</bdi>
            </strong>
            <small>
              {intl.formatNumber(ratio(row.atoms), { style: 'percent', maximumFractionDigits: 1 })}
            </small>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Exact, evenly spaced nice ticks; only bounded bar geometry becomes a Number. */
export function chartScale(maximum: bigint): bigint[] {
  const minimumStep = ((maximum > 0n ? maximum : 1n) + 3n) / 4n;
  const magnitude = 10n ** BigInt(minimumStep.toString().length - 1);
  const step = [1n, 2n, 5n, 10n]
    .map((value) => value * magnitude)
    .find((value) => value >= minimumStep)!;
  return [4n, 3n, 2n, 1n, 0n].map((value) => value * step);
}

export function reportTrendMaximum(
  rows: readonly { income: string; expense: string }[],
  mode: 'expense' | 'income' | 'cashflow',
  places: number,
): bigint {
  return rows.reduce(
    (max, row) =>
      (mode === 'expense'
        ? [row.expense]
        : mode === 'income'
          ? [row.income]
          : [row.income, row.expense]
      ).reduce((m, value) => {
        const atoms = chartAtoms(value, places);
        return atoms > m ? atoms : m;
      }, max),
    1n,
  );
}

export function TrendChart({
  rows,
  maximum: suppliedMaximum,
  asset,
  mode = 'cashflow',
  incomeLabel,
  expenseLabel,
  onSelect,
}: {
  readonly rows: readonly {
    key: string;
    label: string;
    shortLabel: string;
    income: string;
    expense: string;
  }[];
  readonly asset: AccountAsset;
  readonly mode?: 'expense' | 'income' | 'cashflow';
  readonly maximum?: bigint | undefined;
  readonly incomeLabel: string;
  readonly expenseLabel: string;
  readonly onSelect: (key: string) => void;
}) {
  const intl = useIntl();
  const displayMoney = useDisplayMoney();
  const [active, setActive] = useState<string>();
  const id = useId();
  const maximum = suppliedMaximum ?? reportTrendMaximum(rows, mode, asset.decimal_places);
  const ticks = chartScale(maximum);
  const height = (value: string) =>
    Number((chartAtoms(value, asset.decimal_places) * 10000n) / ticks[0]!) / 100;
  const selected = rows.find((row) => row.key === active);
  const labelIndexes = [
    ...new Set(
      Array.from({ length: Math.min(5, rows.length) }, (_, i) =>
        Math.round((i * (rows.length - 1)) / Math.max(1, Math.min(5, rows.length) - 1)),
      ),
    ),
  ];
  const description = (row: (typeof rows)[number]) =>
    mode !== 'cashflow'
      ? intl.formatMessage(messages.seriesLabel, {
          month: row.label,
          series: mode === 'expense' ? expenseLabel : incomeLabel,
          amount: displayMoney(row[mode], asset, intl.locale, true),
        })
      : intl.formatMessage(messages.trendLabel, {
          month: row.label,
          incomeLabel,
          income: displayMoney(row.income, asset, intl.locale, true),
          expenseLabel,
          expense: displayMoney(row.expense, asset, intl.locale, true),
        });
  return (
    <div className={styles['trendWrap']}>
      <div className={styles['chartLegend']}>
        {mode !== 'expense' ? <span data-income>{incomeLabel}</span> : null}
        {mode !== 'income' ? <span data-expense>{expenseLabel}</span> : null}
      </div>
      <div className={styles['trendPlot']}>
        <div className={styles['trendAxis']} aria-hidden="true">
          {ticks.map((tick) => (
            <span key={String(tick)}>
              {displayMoney(chartQuantity(tick, asset.decimal_places), asset, intl.locale)}
            </span>
          ))}
        </div>
        <div className={styles['trendViewport']}>
          <div
            className={styles['trendSeries']}
            style={{ '--trend-count': rows.length } as CSSProperties}
          >
            <div className={styles['trend']}>
              {rows.map((row) => (
                <button
                  className={styles['trendColumn']}
                  type="button"
                  key={row.key}
                  data-active={active === row.key}
                  onPointerEnter={() => setActive(row.key)}
                  onPointerLeave={() => setActive(undefined)}
                  onFocus={() => setActive(row.key)}
                  onBlur={() => setActive(undefined)}
                  onClick={() => onSelect(row.key)}
                  aria-label={description(row)}
                  aria-describedby={active === row.key ? `${id}-tooltip` : undefined}
                >
                  <span className={styles['trendBars']}>
                    {mode !== 'expense' ? (
                      <span data-income style={{ height: `${height(row.income)}%` }} />
                    ) : null}
                    {mode !== 'income' ? (
                      <span data-expense style={{ height: `${height(row.expense)}%` }} />
                    ) : null}
                  </span>
                </button>
              ))}
            </div>
            <div className={styles['trendLabels']} aria-hidden="true">
              {labelIndexes.map((index) => (
                <span key={rows[index]!.key} style={{ gridColumn: index + 1 }}>
                  {rows[index]!.shortLabel}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
      <p className={styles['trendTooltip']} role="tooltip" id={`${id}-tooltip`}>
        {selected ? description(selected) : <>&nbsp;</>}
      </p>
    </div>
  );
}
