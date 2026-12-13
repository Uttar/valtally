import { useId, useState } from 'react';
import { useIntl } from 'react-intl';
import type { ReportPeriodData } from './period-view.js';
import { useDisplayMoney } from '../../routes/display-money.js';
import { categoryColor, chartAtoms, chartQuantity } from './charts.js';
import { reportMessages } from './messages.js';
import styles from './view.module.css';

interface FlowNode {
  id: string;
  name: string;
  atoms: bigint;
  color: string;
  category?: string;
}

/** Keep both sides balanced in atomic units, including aggregated minor categories. */
export function cashFlowNodes(
  report: Pick<ReportPeriodData, 'asset' | 'totals' | 'categories'>,
  labels: {
    savings: string;
    deficit: string;
    other: string;
  },
): { sources: FlowNode[]; targets: FlowNode[]; total: bigint } {
  const places = report.asset.decimal_places;
  const income = chartAtoms(report.totals.income, places);
  const expense = chartAtoms(report.totals.expense, places);
  const net = chartAtoms(report.totals.net, places);
  const categories = (kind: 'income' | 'expense'): FlowNode[] => {
    const ranked = report.categories
      .map((row) => ({
        id: `${kind}-${row.id}`,
        category: row.id,
        name: row.name,
        atoms: chartAtoms(row[kind], places),
        color: kind === 'income' ? 'var(--chart-1)' : categoryColor(row.id),
      }))
      .filter((row) => row.atoms > 0n)
      .sort((a, b) =>
        a.atoms === b.atoms ? a.id.localeCompare(b.id) : a.atoms > b.atoms ? -1 : 1,
      );
    const remaining = ranked.slice(8).reduce((sum, row) => sum + row.atoms, 0n);
    return [
      ...ranked.slice(0, 8),
      ...(remaining > 0n
        ? [
            {
              id: `${kind}-other`,
              name: labels.other,
              atoms: remaining,
              color: 'var(--chart-other)',
            },
          ]
        : []),
    ];
  };
  return {
    sources: [
      ...categories('income'),
      ...(net < 0n
        ? [{ id: 'deficit', name: labels.deficit, atoms: -net, color: 'var(--danger)' }]
        : []),
    ],
    targets: [
      ...(net > 0n
        ? [{ id: 'savings', name: labels.savings, atoms: net, color: 'var(--income)' }]
        : []),
      ...categories('expense'),
    ],
    total: income > expense ? income : expense,
  };
}

export function CashFlowChart({
  report,
  selected,
  onSelect,
}: {
  readonly report: Pick<ReportPeriodData, 'asset' | 'totals' | 'categories'>;
  readonly selected: string | undefined;
  readonly onSelect: (category: string) => void;
}) {
  const intl = useIntl();
  const money = useDisplayMoney();
  const id = useId();
  const [hover, setHover] = useState<string>();
  const t = (key: keyof typeof reportMessages) => intl.formatMessage(reportMessages[key]);
  const { sources, targets, total } = cashFlowNodes(report, {
    savings: t('saved'),
    deficit: t('deficit'),
    other: t('other'),
  });
  const ratio = (value: bigint) => (total > 0n ? Number((value * 1000000n) / total) / 1000000 : 0);
  const quantity = (value: bigint) => chartQuantity(value, report.asset.decimal_places);
  const layout = (nodes: FlowNode[]) => {
    let y = 24;
    let offset = 0;
    return nodes.map((node) => {
      const height = ratio(node.atoms) * 400;
      const slot = Math.max(height, 88);
      const result = { ...node, y: y + (slot - height) / 2, height, offset };
      y += slot + 18;
      offset += height;
      return result;
    });
  };
  const left = layout(sources);
  const right = layout(targets);
  const columnHeight = (nodes: typeof left) =>
    nodes.reduce((sum, node) => sum + Math.max(node.height, 88) + 18, -18);
  const height = Math.max(480, columnHeight(left) + 48, columnHeight(right) + 48);
  for (const column of [left, right]) {
    const shift = (height - columnHeight(column)) / 2 - 24;
    for (const node of column) node.y += shift;
  }
  const centerY = (height - 400) / 2;
  const nodes = [...left, ...right];
  const active = nodes.find((node) => node.id === hover);
  const highlighted = (node: FlowNode) =>
    hover ? node.id === hover : !!node.category && node.category === selected;
  const hasSelection = !!hover || !!selected;
  const description = (node: FlowNode) =>
    intl.formatMessage(reportMessages.flowValue, {
      name: node.name,
      amount: money(quantity(node.atoms), report.asset, intl.locale, true),
      share: intl.formatNumber(ratio(node.atoms), { style: 'percent', maximumFractionDigits: 1 }),
    });
  const ribbon = (x1: number, y1: number, x2: number, y2: number, thickness: number) => {
    const middle = (x1 + x2) / 2;
    return `M ${x1} ${y1} C ${middle} ${y1}, ${middle} ${y2}, ${x2} ${y2} L ${x2} ${y2 + thickness} C ${middle} ${y2 + thickness}, ${middle} ${y1 + thickness}, ${x1} ${y1 + thickness} Z`;
  };
  return (
    <div className={styles['cashFlow']}>
      <div className={styles['flowHeadings']} aria-hidden="true">
        <span>{t('income')}</span>
        <span>{t('cashflow')}</span>
        <span>{t('expense')}</span>
      </div>
      <div className={styles['flowScroll']} role="region" aria-label={t('cashflow')} tabIndex={0}>
        <div className={styles['flowCanvas']} style={{ aspectRatio: `1060 / ${height}` }}>
          <svg viewBox={`0 0 1060 ${height}`} aria-hidden="true" className={styles['flowSvg']}>
            <defs>
              {nodes.map((node, index) => (
                <linearGradient key={node.id} id={`${id}-${index}`} x1="0" x2="1" y1="0" y2="0">
                  <stop offset="0" stopColor={left.includes(node) ? node.color : 'var(--income)'} />
                  <stop offset="1" stopColor={left.includes(node) ? 'var(--income)' : node.color} />
                </linearGradient>
              ))}
            </defs>
            {nodes.map((node, index) => {
              const source = left.includes(node);
              return (
                <g key={node.id} opacity={hasSelection && !highlighted(node) ? 0.18 : 1}>
                  <path
                    d={
                      source
                        ? ribbon(24, node.y, 510, centerY + node.offset, node.height)
                        : ribbon(522, centerY + node.offset, 1036, node.y, node.height)
                    }
                    fill={`url(#${id}-${index})`}
                    fillOpacity="0.3"
                  />
                  <rect
                    x={source ? 12 : 1036}
                    y={node.y}
                    width="12"
                    height={Math.max(node.height, 1)}
                    fill={node.color}
                  />
                </g>
              );
            })}
            <rect x="510" y={centerY} width="12" height="400" fill="var(--income)" />
          </svg>
          <div className={styles['flowTotal']} style={{ top: `${(centerY / height) * 100}%` }}>
            <span>{t('flowTotal')}</span>
            <strong>{money(quantity(total), report.asset, intl.locale)}</strong>
          </div>
        </div>
        <div className={styles['flowLabels']}>
          {nodes.map((node) => {
            const source = left.includes(node);
            const props = {
              className: styles['flowLabel'],
              style: {
                top: `${((node.y + node.height / 2) / height) * 100}%`,
                gridColumn: source ? 1 : 2,
                gridRow: (source ? left : right).indexOf(node) + 1,
              },
              'data-source': source,
              'data-active': highlighted(node),
              onPointerEnter: () => setHover(node.id),
              onPointerLeave: () => setHover(undefined),
            };
            const content = (
              <>
                <bdi className={styles['flowName']}>{node.name}</bdi>
                <strong>{money(quantity(node.atoms), report.asset, intl.locale)}</strong>
                <small>
                  {intl.formatNumber(ratio(node.atoms), {
                    style: 'percent',
                    maximumFractionDigits: 1,
                  })}
                </small>
              </>
            );
            return node.category ? (
              <button
                {...props}
                key={node.id}
                type="button"
                aria-label={description(node)}
                aria-pressed={selected === node.category}
                aria-describedby={hover === node.id ? `${id}-tooltip` : undefined}
                onFocus={() => setHover(node.id)}
                onBlur={() => setHover(undefined)}
                onClick={() => onSelect(node.category!)}
              >
                {content}
              </button>
            ) : (
              <div {...props} key={node.id}>
                {content}
              </div>
            );
          })}
        </div>
      </div>
      <p className={styles['flowTooltip']} role="tooltip" id={`${id}-tooltip`}>
        {active ? description(active) : <>&nbsp;</>}
      </p>
      {sources.some((node) => node.id === 'deficit') ? (
        <p className={styles['flowNote']}>{t('deficitHint')}</p>
      ) : null}
    </div>
  );
}
