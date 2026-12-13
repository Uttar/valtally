import { defineMessages, useIntl } from 'react-intl';
import type { GetReportAnalysis200 } from '../../api/generated/valtally.js';
import { useDisplayMoney } from '../../routes/display-money.js';
import { chartAtoms, chartQuantity } from './charts.js';
import { ReportCategoryControls } from './table.js';
import type { ReportSettings } from './settings.js';
import styles from './view.module.css';

const messages = defineMessages({
  title: {
    defaultMessage: 'What changed',
    description: 'Income/spending comparison section heading.',
  },
  category: { defaultMessage: 'Category', description: 'Comparison category column.' },
  current: { defaultMessage: 'Selected period', description: 'Current comparison column.' },
  previous: { defaultMessage: 'Comparison period', description: 'Previous comparison column.' },
  change: {
    defaultMessage: 'Change',
    description: 'Exact signed change in the selected report metric.',
  },
  percent: {
    defaultMessage: 'Change (%)',
    description: 'Change relative to the absolute comparison baseline.',
  },
  total: {
    defaultMessage: 'Period total',
    description: 'Comparison total unaffected by the table search.',
  },
  unknown: {
    defaultMessage: 'Unavailable',
    description: 'No percentage with a zero baseline or missing valuation.',
  },
  incomplete: {
    defaultMessage:
      'Changes are unavailable because one period has missing exchange rates. Amounts are known subtotals.',
    description: 'Do not compare incompletely valued periods.',
  },
  help: {
    defaultMessage:
      'Select an amount to see that period’s source transactions. Changes reflect recorded transactions, including categories present in only one period.',
    description: 'Explain comparison drilldown and available-history limits.',
  },
});

export function ReportComparison({
  report,
  mode,
  sort,
  search,
  onSort,
  onSearch,
  onSelect,
  showControls = true,
}: {
  readonly showControls?: boolean;
  readonly report: GetReportAnalysis200;
  readonly mode: ReportSettings['mode'];
  readonly sort: ReportSettings['sort'];
  readonly search: string;
  readonly onSort: (value: ReportSettings['sort']) => void;
  readonly onSearch: (value: string) => void;
  readonly onSelect: (category: string | undefined, previous: boolean) => void;
}) {
  const intl = useIntl(),
    money = useDisplayMoney();
  const previous = report.comparison;
  if (!previous) return null;
  const t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  const atoms = (value: string) => chartAtoms(value, report.asset.decimal_places);
  const amount = (row: { income: string; expense: string } | undefined) =>
    !row ? 0n : mode === 'cashflow' ? atoms(row.income) - atoms(row.expense) : atoms(row[mode]);
  const complete = !report.unvalued_assets.length && !previous.unvalued_assets.length;
  const format = (value: bigint) =>
    money(chartQuantity(value, report.asset.decimal_places), report.asset, intl.locale);
  const absolute = (value: bigint) => (value < 0n ? -value : value);
  const currentById = new Map(report.categories.map((row) => [row.id, row]));
  const previousById = new Map(previous.categories.map((row) => [row.id, row]));
  const rows = [
    ...new Map([...previous.categories, ...report.categories].map((row) => [row.id, row])).values(),
  ]
    .map((row) => ({
      id: row.id,
      name: row.name,
      current: amount(currentById.get(row.id)),
      previous: amount(previousById.get(row.id)),
    }))
    .filter(
      (row) =>
        (row.current !== 0n || row.previous !== 0n) &&
        row.name
          .toLocaleLowerCase(intl.locale)
          .includes(search.trim().toLocaleLowerCase(intl.locale)),
    )
    .sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name, intl.locale);
      const difference = absolute(a.current - a.previous) - absolute(b.current - b.previous);
      return difference === 0n
        ? a.name.localeCompare(b.name, intl.locale)
        : (difference > 0n ? 1 : -1) * (sort === 'largest' ? -1 : 1);
    });
  function cells(current: bigint, baseline: bigint, id?: string) {
    const delta = current - baseline;
    return (
      <>
        <td>
          <button type="button" onClick={() => onSelect(id, false)}>
            <bdi>{format(current)}</bdi>
          </button>
        </td>
        <td>
          <button type="button" onClick={() => onSelect(id, true)}>
            <bdi>{format(baseline)}</bdi>
          </button>
        </td>
        <td>
          <bdi>{complete ? format(delta) : t('unknown')}</bdi>
        </td>
        <td>
          {complete && baseline !== 0n
            ? intl.formatNumber(Number((delta * 10000n) / absolute(baseline)) / 10000, {
                style: 'percent',
                maximumFractionDigits: 1,
                signDisplay: 'exceptZero',
              })
            : t('unknown')}
        </td>
      </>
    );
  }
  return (
    <details className={`${styles['chartCard']} ${styles['reportTable']}`}>
      <summary>{t('title')}</summary>
      <p>{t('help')}</p>
      {showControls ? (
        <ReportCategoryControls sort={sort} search={search} onSort={onSort} onSearch={onSearch} />
      ) : null}
      {!complete ? (
        <p role="status" className={styles['valuationWarning']}>
          {t('incomplete')}
        </p>
      ) : null}
      <div className={styles['tableScroll']} role="region" tabIndex={0} aria-label={t('title')}>
        <table aria-label={t('title')}>
          <thead>
            <tr>
              {(['category', 'current', 'previous', 'change', 'percent'] as const).map((key) => (
                <th scope="col" key={key}>
                  {t(key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row">
                  <bdi>{row.name}</bdi>
                </th>
                {cells(row.current, row.previous, row.id)}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{t('total')}</th>
              {cells(amount(report.totals), amount(previous.totals))}
            </tr>
          </tfoot>
        </table>
      </div>
    </details>
  );
}
