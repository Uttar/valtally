import { useId, useRef, useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { useQuery } from '@tanstack/react-query';
import {
  getReportTagExpenses,
  type GetReportAnalysis200,
  type GetReportTagExpensesParams,
} from '../../api/generated/valtally.js';
import { spaceQueryKey } from '../../api/space-cache.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { FormAlert } from '../../routes/credential-form.js';
import { SummaryAmount, useDisplayMoney } from '../../routes/display-money.js';
import { displayDate } from '../../routes/journal-period.js';
import { messages as common } from '../../routes/workspace-messages.js';
import {
  CategoryChart,
  TrendChart,
  categoryColor,
  chartAtoms,
  groupedCategoryLimit,
} from './charts.js';
import { CashFlowChart } from './cash-flow.js';
import { ReportTable } from './table.js';
import { TagBreakdown } from './tags.js';
import { reportBuckets } from './period.js';
import { reportMessages } from './messages.js';
import type { ReportSettings } from './settings.js';
import styles from './view.module.css';

export type ReportPeriodData = Pick<
  GetReportAnalysis200,
  'asset' | 'totals' | 'categories' | 'days' | 'months' | 'category_months' | 'unvalued_assets'
>;

export function ReportPeriodView({
  report,
  spaceId,
  tagScope,
  range,
  settings,
  title,
  comparison,
  controls,
  showCategoryControls,
  selectedCategory,
  selectedMonth,
  selectedTag,
  selectedOther,
  onSelect,
  onSelectTag,
  onSelectOther,
  onTagPageChange,
  onTagStale,
  onSort,
  onSearch,
  trendMaximum,
}: {
  readonly report: ReportPeriodData;
  readonly spaceId: string;
  readonly tagScope: GetReportTagExpensesParams;
  readonly range: { from?: string; to?: string };
  readonly settings: ReportSettings;
  readonly title?: string;
  readonly comparison: boolean;
  readonly controls?: ReactNode;
  readonly showCategoryControls: boolean;
  readonly selectedCategory: string | undefined;
  readonly selectedMonth: string | undefined;
  readonly selectedTag: string | null | undefined;
  readonly selectedOther: boolean;
  readonly onSelect: (category: string | undefined, month: string | undefined) => void;
  readonly onSelectTag: (tag: string | null, name: string) => void;
  readonly onSelectOther: () => void;
  readonly onTagPageChange: () => void;
  readonly onTagStale: () => void;
  readonly onSort: (sort: ReportSettings['sort']) => void;
  readonly onSearch: (search: string) => void;
  readonly trendMaximum: bigint | undefined;
}) {
  const intl = useIntl();
  const displayMoney = useDisplayMoney();
  const id = useId();
  const details = useRef<HTMLDivElement>(null);
  const t = (key: keyof typeof reportMessages) => intl.formatMessage(reportMessages[key]);
  const { mode, chart, presentation, interval } = settings;
  const showTags = mode === 'expense' && chart === 'tags' && presentation !== 'matrix';
  const tagScopeKey = JSON.stringify(tagScope);
  const [tagPages, setTagPages] = useState<{ scope: string; cursors: string[]; snapshot?: string }>(
    { scope: '', cursors: [] },
  );
  const tagCursors = tagPages.scope === tagScopeKey ? tagPages.cursors : [];
  const tagCursor = tagCursors.at(-1);
  const tagQuery = useQuery({
    queryKey: spaceQueryKey(
      spaceId,
      'report-tag-expenses',
      tagScope,
      tagCursor,
      tagPages.scope === tagScopeKey ? tagPages.snapshot : undefined,
    ),
    enabled: showTags,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await getReportTagExpenses(
        spaceId,
        {
          ...tagScope,
          ...(tagCursor ? { tag_cursor: tagCursor, tag_snapshot: tagPages.snapshot! } : {}),
        },
        { signal },
      );
      if (result.status !== 200) throw new Error('tag report unavailable');
      return result.data;
    },
  });
  const moveTagPage = (next?: string | null) => {
    const cursors = next ? [...tagCursors, next] : tagCursors.slice(0, -1);
    setTagPages({
      scope: tagScopeKey,
      cursors,
      ...(tagQuery.data?.tag_snapshot ? { snapshot: tagQuery.data.tag_snapshot } : {}),
    });
    onTagPageChange();
  };
  const { from: start, to: end } = range;
  const kind = mode === 'income' ? 'income' : 'expense';
  const format = (value: string) => displayMoney(value, report.asset, intl.locale);
  const income = chartAtoms(report.totals.income, report.asset.decimal_places);
  const net = chartAtoms(report.totals.net, report.asset.decimal_places);
  const ranked =
    report?.categories
      .filter((row) => chartAtoms(row[kind], report.asset.decimal_places) > 0n)
      .sort((a, b) => {
        const av = chartAtoms(a[kind], report.asset.decimal_places),
          bv = chartAtoms(b[kind], report.asset.decimal_places);
        return av === bv ? a.id.localeCompare(b.id) : av > bv ? -1 : 1;
      })
      .map((row) => ({ id: row.id, name: row.name, amount: row[kind] })) ?? [];
  const expense = chartAtoms(report.totals.expense, report.asset.decimal_places);
  const hasChartData =
    ranked.length > 0 || (mode === 'cashflow' && (income !== 0n || expense !== 0n));
  const otherCategories =
    mode !== 'cashflow' &&
    chart === 'breakdown' &&
    presentation === 'chart' &&
    !settings.show_all_categories
      ? ranked.slice(groupedCategoryLimit)
      : [];
  const timeRows = (
    report ? reportBuckets(report.days, interval, report.asset.decimal_places) : []
  ).map((row) => {
    const date = new Date(`${row.from}T00:00:00Z`);
    const label =
      interval === 'week'
        ? intl.formatMessage(reportMessages.dateRange, {
            from: displayDate(row.from, intl.locale),
            to: displayDate(row.to, intl.locale),
          })
        : interval === 'quarter'
          ? intl.formatMessage(reportMessages.quarterLabel, {
              quarter: Math.floor(date.getUTCMonth() / 3) + 1,
              year: String(date.getUTCFullYear()),
            })
          : intl.formatDate(date, {
              year: 'numeric',
              ...(interval !== 'year' ? { month: 'short' as const } : {}),
              ...(interval === 'day' ? { day: 'numeric' as const } : {}),
              timeZone: 'UTC',
            });
    const shortLabel =
      interval === 'day' || interval === 'week'
        ? intl.formatDate(date, { month: 'short', day: 'numeric', timeZone: 'UTC' })
        : label;
    return { ...row, label, shortLabel };
  });
  return (
    <section
      data-report-period={comparison ? 'comparison' : 'current'}
      aria-labelledby={`${id}-title`}
    >
      <h2 id={`${id}-title`} className={title ? styles['periodTitle'] : styles['srOnly']}>
        {title ?? t(mode)}
      </h2>
      {title && start && end ? (
        <p className={styles['periodDates']}>
          {intl.formatMessage(reportMessages.dateRange, {
            from: displayDate(start, intl.locale),
            to: displayDate(end, intl.locale),
          })}
        </p>
      ) : null}
      {report.unvalued_assets.length ? (
        <p className={styles['valuationWarning']} role="status">
          {intl.formatMessage(reportMessages.missing, {
            currencies: intl.formatList(report.unvalued_assets.map((asset) => asset.code)),
          })}
        </p>
      ) : null}
      <dl className={styles['metrics']}>
        {[
          {
            key: 'income',
            label: t('income'),
            value: format(report.totals.income),
            zero: income === 0n,
          },
          {
            key: 'expense',
            label: t('expense'),
            value: format(report.totals.expense),
            zero: expense === 0n,
          },
          { key: 'net', label: t('net'), value: format(report.totals.net) },
          {
            key: 'savings',
            label: t('savings'),
            value:
              income > 0n
                ? intl.formatNumber(Number((net * 10000n) / income) / 10000, {
                    style: 'percent',
                    maximumFractionDigits: 1,
                  })
                : '—',
          },
        ].map((item) => (
          <div key={item.key} data-metric={item.key} data-zero={item.zero}>
            <dt>{item.label}</dt>
            <dd>
              <SummaryAmount>
                <bdi>{item.value}</bdi>
              </SummaryAmount>
            </dd>
          </div>
        ))}
      </dl>
      <div className={styles['chartCard']}>
        <div className={styles['chartHeader']}>
          <div>
            <h3>{t(showTags ? 'tagBreakdown' : mode)}</h3>
            {(showTags ? tagQuery.data?.tag_expenses.length : hasChartData) ? (
              <p>
                {t(
                  showTags
                    ? 'tagHelp'
                    : chart === 'trend' || (mode === 'cashflow' && presentation === 'table')
                      ? 'trendHelp'
                      : mode === 'cashflow'
                        ? 'flowHelp'
                        : 'chartHelp',
                )}
              </p>
            ) : null}
          </div>
          {controls}
        </div>
        {showTags ? (
          tagQuery.isPending ? (
            <p role="status">{intl.formatMessage(common.loading)}</p>
          ) : tagQuery.isError ? (
            <div>
              <FormAlert message={problemMessage(problemCodeOf(tagQuery.error))} />
              <button
                type="button"
                onClick={() => {
                  if (problemCodeOf(tagQuery.error) === 'precondition_failed') {
                    setTagPages({ scope: '', cursors: [] });
                    onTagStale();
                  } else void tagQuery.refetch();
                }}
              >
                {intl.formatMessage(common.retry)}
              </button>
            </div>
          ) : (
            <>
              <TagBreakdown
                rows={tagQuery.data.tag_expenses}
                asset={tagQuery.data.asset}
                selected={selectedTag}
                onSelect={onSelectTag}
              />
              {tagCursors.length || tagQuery.data.tag_next_cursor ? (
                <nav className={styles['viewControls']} aria-label={t('tagBreakdown')}>
                  <button type="button" disabled={!tagCursors.length} onClick={() => moveTagPage()}>
                    {intl.formatMessage(common.previousTags)}
                  </button>
                  <button
                    type="button"
                    disabled={!tagQuery.data.tag_next_cursor}
                    onClick={() => moveTagPage(tagQuery.data.tag_next_cursor)}
                  >
                    {intl.formatMessage(common.nextTags)}
                  </button>
                </nav>
              ) : null}
            </>
          )
        ) : hasChartData ? (
          presentation === 'table' || presentation === 'matrix' ? (
            <ReportTable
              report={report}
              showControls={showCategoryControls}
              timeRows={timeRows}
              mode={mode}
              grouping={
                presentation === 'matrix'
                  ? 'matrix'
                  : mode === 'cashflow'
                    ? 'trend'
                    : chart === 'tags'
                      ? 'breakdown'
                      : chart
              }
              from={start}
              to={end}
              sort={settings.sort}
              search={settings.search}
              onSort={onSort}
              onSearch={onSearch}
              onCell={(category, month) => {
                onSelect(category, `${month}-01`);
              }}
              selectedCategory={selectedCategory}
              selectedMonth={selectedMonth}
              onCategory={(value) => {
                onSelect(value, undefined);
              }}
              onMonth={(value) => {
                onSelect(undefined, value);
              }}
            />
          ) : mode === 'cashflow' && chart === 'breakdown' ? (
            <CashFlowChart
              report={report}
              selected={selectedCategory}
              onSelect={(category) => {
                onSelect(category, undefined);
              }}
            />
          ) : chart === 'trend' ? (
            <TrendChart
              rows={timeRows}
              maximum={trendMaximum}
              mode={mode}
              asset={report.asset}
              incomeLabel={t('income')}
              expenseLabel={t('expense')}
              onSelect={(month) => {
                onSelect(undefined, month);
              }}
            />
          ) : (
            <CategoryChart
              rows={ranked}
              showAllCategories={settings.show_all_categories ?? false}
              total={report.totals[kind]}
              asset={report.asset}
              title={t(kind)}
              otherLabel={t('other')}
              selected={selectedOther ? 'other' : selectedCategory}
              onSelect={(value) => {
                if (value === 'other') {
                  onSelectOther();
                  details.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                } else {
                  onSelect(value, undefined);
                }
              }}
            />
          )
        ) : (
          <div className={styles['empty']}>
            <h4>{t('empty')}</h4>
            <p>{t('emptyHint')}</p>
          </div>
        )}
      </div>
      <div ref={details}>
        {otherCategories.length > 0 &&
        (selectedOther || otherCategories.some((row) => row.id === selectedCategory)) ? (
          <section className={styles['detailCard']} data-report-other-categories>
            <div className={styles['chartHeader']}>
              <h3>{t('other')}</h3>
              <button
                type="button"
                className={styles['quietButton']}
                onClick={() => onSelect(undefined, undefined)}
              >
                {t('clearSelection')}
              </button>
            </div>
            <div className={styles['breakdownList']}>
              {otherCategories.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  aria-pressed={selectedCategory === row.id}
                  onClick={() => {
                    onSelect(row.id, undefined);
                  }}
                >
                  <span
                    className={styles['swatch']}
                    style={{ background: categoryColor(row.id) }}
                  />
                  <bdi>{row.name}</bdi>
                  <strong>
                    <bdi>{format(row.amount)}</bdi>
                  </strong>
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    aria-hidden="true"
                  >
                    <path d="M5 12h14m-6-6 6 6-6 6" />
                  </svg>
                </button>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </section>
  );
}
