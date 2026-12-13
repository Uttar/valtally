import { useId, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import type { ReportPeriodData } from './period-view.js';
import { chartAtoms, chartQuantity } from './charts.js';
import { useDisplayMoney } from '../../routes/display-money.js';
import { reportMatrixMonths, type ReportBucket } from './period.js';
import type { ReportSettings } from './settings.js';
import styles from './view.module.css';

const messages = defineMessages({
  matrix: {
    defaultMessage: 'Categories by month',
    description: 'Accessible matrix report table name.',
  },
  average: {
    defaultMessage: 'Monthly average',
    description:
      'Exact rounded monthly average across all selected calendar months, including empty months.',
  },
  matrixPage: {
    defaultMessage:
      'Months {first}–{last} of {count}. Totals and averages cover the whole selected period.',
    description: 'Explain bounded matrix columns versus whole-period totals.',
  },
  previousPage: {
    defaultMessage: 'Earlier months',
    description: 'Show previous twelve matrix months.',
  },
  nextPage: { defaultMessage: 'Later months', description: 'Show next twelve matrix months.' },
  categories: {
    defaultMessage: 'Category totals',
    description: 'Accessible category report table name.',
  },
  months: {
    defaultMessage: 'Period totals',
    description: 'Accessible monthly report table name.',
  },
  category: { defaultMessage: 'Category', description: 'Report table category column.' },
  month: { defaultMessage: 'Period', description: 'Report table month column.' },
  income: { defaultMessage: 'Income', description: 'Report table income column.' },
  expense: { defaultMessage: 'Spending', description: 'Report table expense column.' },
  net: {
    defaultMessage: 'Net cash flow',
    description: 'Report table income minus spending column.',
  },
  share: { defaultMessage: 'Share', description: 'Category share of the complete selected total.' },
  search: {
    defaultMessage: 'Find a category in this report',
    description: 'Search the complete category report without changing financial filters.',
  },
  sort: {
    defaultMessage: 'Sort categories',
    description: 'Choose the order of category report rows.',
  },
  largest: {
    defaultMessage: 'Largest first',
    description: 'Sort report categories by descending amount.',
  },
  smallest: {
    defaultMessage: 'Smallest first',
    description: 'Sort report categories by ascending amount.',
  },
  name: {
    defaultMessage: 'Category name',
    description: 'Sort report categories by localized name.',
  },
  noMatches: {
    defaultMessage: 'No categories match your search.',
    description: 'Category table search has no results; report totals remain unchanged.',
  },
  total: {
    defaultMessage: 'Period total',
    description: 'Full filtered report total, unaffected by category table search.',
  },
  searchHint: {
    defaultMessage: 'Search changes the rows shown, not the period total.',
    description: 'Clarify category search versus financial filters.',
  },
});

export function ReportCategoryControls({
  sort,
  search,
  onSort,
  onSearch,
}: {
  readonly sort: ReportSettings['sort'];
  readonly search: string;
  readonly onSort: (value: ReportSettings['sort']) => void;
  readonly onSearch: (value: string) => void;
}) {
  const intl = useIntl(),
    id = useId();
  const t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  return (
    <>
      <div className={styles['tableControls']}>
        <label>
          <span className={styles['srOnly']}>{t('search')}</span>
          <input
            type="search"
            value={search}
            placeholder={t('search')}
            maxLength={120}
            onChange={(event) => onSearch(event.target.value)}
          />
        </label>
        <label>
          <span id={`${id}-sort`} className={styles['srOnly']}>
            {t('sort')}
          </span>
          <select
            aria-labelledby={`${id}-sort`}
            value={sort}
            onChange={(event) => onSort(event.target.value as ReportSettings['sort'])}
          >
            {(['largest', 'smallest', 'name'] as const).map((value) => (
              <option key={value} value={value}>
                {t(value)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {search ? <p role="status">{t('searchHint')}</p> : null}
    </>
  );
}

/** Displays complete server aggregates; table search never recomputes financial totals. */
export function ReportTable({
  report,
  timeRows,
  mode,
  grouping,
  selectedCategory,
  selectedMonth,
  onCategory,
  onMonth,
  onCell,
  from,
  to,
  sort,
  search,
  onSort,
  onSearch,
  showControls = true,
}: {
  readonly showControls?: boolean;
  readonly report: ReportPeriodData;
  readonly timeRows: readonly (ReportBucket & { label: string })[];
  readonly mode: 'expense' | 'income' | 'cashflow';
  readonly grouping: 'breakdown' | 'trend' | 'matrix';
  readonly from: string | undefined;
  readonly to: string | undefined;
  readonly sort: ReportSettings['sort'];
  readonly search: string;
  readonly onSort: (value: ReportSettings['sort']) => void;
  readonly onSearch: (value: string) => void;
  readonly onCell: (category: string, month: string) => void;
  readonly selectedCategory: string | undefined;
  readonly selectedMonth: string | undefined;
  readonly onCategory: (id: string) => void;
  readonly onMonth: (month: string) => void;
}) {
  const intl = useIntl();
  const money = useDisplayMoney();
  const t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  const [matrixPage, setMatrixPage] = useState(0);
  const matrix = reportMatrixMonths(
    report.months,
    { ...(from ? { from } : {}), ...(to ? { to } : {}) },
    matrixPage,
  );
  const matrixCells = new Map(
    (report.category_months ?? []).map((cell) => [`${cell.category_id}:${cell.month}`, cell]),
  );
  const kind = mode === 'income' ? 'income' : 'expense';
  const columns: readonly ('income' | 'expense' | 'net')[] =
    mode === 'cashflow' ? ['income', 'expense', 'net'] : [kind];
  const format = (value: string) => money(value, report.asset, intl.locale);
  const atoms = (value: string) => chartAtoms(value, report.asset.decimal_places);
  const denominator = atoms(report.totals[kind]);
  const value = (row: { income: string; expense: string }) =>
    mode === 'cashflow' ? atoms(row.income) - atoms(row.expense) : atoms(row[kind]);
  const rows = report.categories
    .filter(
      (row) =>
        (grouping === 'matrix' && mode === 'cashflow'
          ? atoms(row.income) !== 0n || atoms(row.expense) !== 0n
          : atoms(row[kind]) > 0n) &&
        row.name
          .toLocaleLowerCase(intl.locale)
          .includes(search.trim().toLocaleLowerCase(intl.locale)),
    )
    .sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name, intl.locale);
      const difference = value(a) - value(b);
      return difference === 0n
        ? a.name.localeCompare(b.name, intl.locale)
        : (difference > 0n ? 1 : -1) * (sort === 'largest' ? -1 : 1);
    });
  return (
    <div className={styles['reportTable']}>
      {grouping !== 'trend' && showControls ? (
        <ReportCategoryControls sort={sort} search={search} onSort={onSort} onSearch={onSearch} />
      ) : null}
      {grouping === 'matrix' ? (
        <>
          {matrix.count > 12 ? (
            <nav className={styles['viewControls']} aria-label={t('matrix')}>
              <button
                type="button"
                disabled={matrix.page === 0}
                onClick={() => setMatrixPage(matrix.page - 1)}
              >
                {t('previousPage')}
              </button>
              <button
                type="button"
                disabled={(matrix.page + 1) * 12 >= matrix.count}
                onClick={() => setMatrixPage(matrix.page + 1)}
              >
                {t('nextPage')}
              </button>
            </nav>
          ) : null}
          <p>
            {intl.formatMessage(messages.matrixPage, {
              first: matrix.count ? matrix.page * 12 + 1 : 0,
              last: matrix.page * 12 + matrix.months.length,
              count: matrix.count,
            })}
          </p>
          <div
            className={styles['tableScroll']}
            role="region"
            tabIndex={0}
            aria-label={t('matrix')}
          >
            <table aria-label={t('matrix')}>
              <thead>
                <tr>
                  <th scope="col">{t('category')}</th>
                  {matrix.months.map((month) => (
                    <th scope="col" key={month}>
                      {intl.formatDate(new Date(`${month}-01T00:00:00Z`), {
                        month: 'short',
                        year: 'numeric',
                        timeZone: 'UTC',
                      })}
                    </th>
                  ))}
                  <th scope="col">{t('total')}</th>
                  <th scope="col">{t('average')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <th scope="row">
                      <button type="button" onClick={() => onCategory(row.id)}>
                        <bdi>{row.name}</bdi>
                      </button>
                    </th>
                    {matrix.months.map((month) => {
                      const cell = matrixCells.get(`${row.id}:${month}`);
                      return (
                        <td key={month}>
                          <button
                            type="button"
                            aria-pressed={
                              selectedCategory === row.id && selectedMonth === `${month}-01`
                            }
                            onClick={() => onCell(row.id, month)}
                          >
                            <bdi>
                              {format(
                                chartQuantity(cell ? value(cell) : 0n, report.asset.decimal_places),
                              )}
                            </bdi>
                          </button>
                        </td>
                      );
                    })}
                    <td>
                      <bdi>{format(chartQuantity(value(row), report.asset.decimal_places))}</bdi>
                    </td>
                    <td>
                      <bdi>
                        {format(
                          chartQuantity(
                            matrix.count ? roundedAverage(value(row), matrix.count) : 0n,
                            report.asset.decimal_places,
                          ),
                        )}
                      </bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{t('total')}</th>
                  {matrix.months.map((month) => {
                    const cell = report.months.find((item) => item.month === month);
                    return (
                      <td key={month}>
                        <bdi>
                          {format(
                            chartQuantity(cell ? value(cell) : 0n, report.asset.decimal_places),
                          )}
                        </bdi>
                      </td>
                    );
                  })}
                  <td>
                    <bdi>
                      {format(chartQuantity(value(report.totals), report.asset.decimal_places))}
                    </bdi>
                  </td>
                  <td>
                    <bdi>
                      {format(
                        chartQuantity(
                          matrix.count ? roundedAverage(value(report.totals), matrix.count) : 0n,
                          report.asset.decimal_places,
                        ),
                      )}
                    </bdi>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      ) : (
        <>
          <div
            className={styles['tableScroll']}
            tabIndex={0}
            role="region"
            aria-label={t(grouping === 'breakdown' ? 'categories' : 'months')}
          >
            <table aria-label={t(grouping === 'breakdown' ? 'categories' : 'months')}>
              <thead>
                <tr>
                  <th scope="col">{t(grouping === 'breakdown' ? 'category' : 'month')}</th>
                  {columns.map((column) => (
                    <th scope="col" key={column}>
                      {t(column)}
                    </th>
                  ))}
                  {grouping === 'breakdown' ? <th scope="col">{t('share')}</th> : null}
                </tr>
              </thead>
              <tbody>
                {grouping === 'breakdown'
                  ? rows.map((row) => (
                      <tr key={row.id}>
                        <th scope="row">
                          <button
                            type="button"
                            aria-pressed={selectedCategory === row.id}
                            onClick={() => onCategory(row.id)}
                          >
                            <bdi>{row.name}</bdi>
                          </button>
                        </th>
                        <td>
                          <bdi>{format(row[kind])}</bdi>
                        </td>
                        <td>
                          {intl.formatNumber(
                            denominator > 0n
                              ? Number((atoms(row[kind]) * 10000n) / denominator) / 10000
                              : 0,
                            { style: 'percent', maximumFractionDigits: 1 },
                          )}
                        </td>
                      </tr>
                    ))
                  : timeRows.map((row) => (
                      <tr key={row.key}>
                        <th scope="row">
                          <button
                            type="button"
                            aria-pressed={selectedMonth === row.key}
                            onClick={() => onMonth(row.key)}
                          >
                            {row.label}
                          </button>
                        </th>
                        {columns.map((column) => (
                          <td key={column}>
                            <bdi>
                              {format(
                                column === 'net'
                                  ? chartQuantity(
                                      atoms(row.income) - atoms(row.expense),
                                      report.asset.decimal_places,
                                    )
                                  : row[column],
                              )}
                            </bdi>
                          </td>
                        ))}
                      </tr>
                    ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{t('total')}</th>
                  {columns.map((column) => (
                    <td key={column}>
                      <bdi>{format(report.totals[column])}</bdi>
                    </td>
                  ))}
                  {grouping === 'breakdown' ? (
                    <td>{intl.formatNumber(1, { style: 'percent' })}</td>
                  ) : null}
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
      {grouping !== 'trend' && !rows.length ? <p role="status">{t('noMatches')}</p> : null}
    </div>
  );
}

/** Half-even rounding only for the displayed average; source totals remain exact. */
function roundedAverage(atoms: bigint, months: number) {
  const divisor = BigInt(months),
    sign = atoms < 0n ? -1n : 1n,
    absolute = atoms < 0n ? -atoms : atoms;
  const quotient = absolute / divisor,
    remainder = absolute % divisor;
  return (
    sign *
    (quotient +
      (remainder * 2n > divisor || (remainder * 2n === divisor && quotient % 2n !== 0n) ? 1n : 0n))
  );
}
