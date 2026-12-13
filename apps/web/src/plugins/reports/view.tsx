import { DateInput } from '../../routes/date-input.js';
import { operationTitle } from '../../routes/operation-title.js';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useIntl } from 'react-intl';
import {
  getReportAnalysis,
  getReportOperations,
  getValuation,
  listJournal,
  useGetCategory,
  type ListJournal200OperationsItem,
  type ListJournalParams,
  type Space,
} from '../../api/generated/valtally.js';
import { spaceQueryKey } from '../../api/space-cache.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { FormAlert } from '../../routes/credential-form.js';
import { PageHeading } from '../../routes/page-heading.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import { useDisplayMoney } from '../../routes/display-money.js';
import {
  HouseholdFilters,
  useHousehold,
  householdMessages,
} from '../../routes/household-fields.js';
import { displayDate, localToday, periodRange } from '../../routes/journal-period.js';
import { messages as common } from '../../routes/workspace-messages.js';
import { categoryColor, reportTrendMaximum } from './charts.js';
import { ReportPeriodView } from './period-view.js';
import { ReportReferenceFilter, type ReportSelection } from './filters.js';
import { reportMessages } from './messages.js';
import { ReportPresets } from './presets.js';
import {
  reportBuckets,
  reportDrilldownRange,
  reportPeriodRange,
  reportComparisonRanges,
  type ReportInterval,
  type ReportPeriod,
} from './period.js';
import { ReportCategoryControls } from './table.js';
import { ReportComparison } from './comparison.js';
import { defaultReportSettings, type ReportSettings } from './settings.js';
import styles from './view.module.css';

export interface ReportReferences {
  readonly account?: { id: string; name: string } | undefined;
  readonly category?: { id: string; name: string } | undefined;
  readonly tag?: { id: string; name: string } | undefined;
}
export interface ReportWorkspaceState {
  spaceId: string;
  filters: ReportSelection;
  references: ReportReferences;
  period: ReportPeriod;
  mode: 'expense' | 'income' | 'cashflow';
  chart: 'breakdown' | 'trend' | 'tags';
  presentation: 'chart' | 'table' | 'matrix';
  settings?: ReportSettings;
  detailComparison?: boolean;
  assetId: string;
  selectedCategory: string | undefined;
  selectedMonth: string | undefined;
  selectedTag?: string | null | undefined;
  selectedTagLabel?: string | undefined;
  selectedOther?: boolean;
  operationSort?: 'date' | 'amount_desc' | 'amount_asc';
  interval?: ReportInterval;
}
function ReportFeeCategory({
  spaceId,
  categoryId,
  name,
  fallback,
}: {
  spaceId: string;
  categoryId: string;
  name: string | undefined;
  fallback: string;
}) {
  // A fee in an unvalued asset may have no row in the period's category totals.
  const category = useGetCategory(spaceId, categoryId, {
    query: { enabled: name === undefined, retry: false },
  });
  return name ?? (category.data?.status === 200 ? category.data.data.name : fallback);
}

export function PeriodReports({
  space,
  selection,
  initialReferences,
  memory,
  onOperation,
}: {
  readonly space: Space;
  readonly selection: ListJournalParams;
  readonly initialReferences: ReportReferences;
  readonly memory: RefObject<ReportWorkspaceState | undefined>;
  readonly onOperation: (operation: ListJournal200OperationsItem) => void;
}) {
  const intl = useIntl();
  const displayMoney = useDisplayMoney();
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const t = (key: keyof typeof reportMessages) => intl.formatMessage(reportMessages[key]);
  const c = (key: keyof typeof common) => intl.formatMessage(common[key]);
  const today = localToday(space.timezone);
  const { from: initialFrom, to: initialTo } = selection;
  const restored = memory.current?.spaceId === space.id ? memory.current : undefined;
  const [filters, setFilters] = useState<ReportSelection>(
    restored?.filters ?? {
      ...periodRange('month', today),
      ...Object.fromEntries(
        Object.entries(selection).filter(([key]) =>
          [
            'account_ids',
            'exclude_account_ids',
            'category_ids',
            'exclude_category_ids',
            'tag_ids',
            'exclude_tag_ids',
            'account_id',
            'category_id',
            'tag_id',
            'person_id',
            'field_id',
            'option_id',
            'from',
            'to',
          ].includes(key),
        ),
      ),
    },
  );
  const [references, setReferences] = useState(restored?.references ?? initialReferences);
  const [period, setPeriod] = useState<ReportPeriod>(
    restored?.period ?? (initialFrom || initialTo ? 'custom' : 'month'),
  );
  const [mode, setMode] = useState<'expense' | 'income' | 'cashflow'>(restored?.mode ?? 'expense');
  const [chart, setChart] = useState<'breakdown' | 'trend' | 'tags'>(
    restored?.chart ?? 'breakdown',
  );
  const [presentation, setPresentation] = useState<'chart' | 'table' | 'matrix'>(
    restored?.presentation ?? 'chart',
  );
  const [assetId, setAssetId] = useState(restored?.assetId ?? selection.asset_id ?? '');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [interval, setReportInterval] = useState<ReportInterval>(restored?.interval ?? 'month');
  const [options, setOptions] = useState<ReportSettings>(
    restored?.settings ?? defaultReportSettings,
  );
  const [detailComparison, setDetailComparison] = useState(restored?.detailComparison ?? false);
  const settings: ReportSettings = { ...options, mode, chart, presentation, interval };
  const household = useHousehold(space.id);
  const [selectedCategory, setSelectedCategory] = useState<string | undefined>(
    restored?.selectedCategory,
  );
  const [selectedMonth, setSelectedMonth] = useState<string | undefined>(restored?.selectedMonth);
  const [selectedTag, setSelectedTag] = useState<string | null | undefined>(restored?.selectedTag);
  const [selectedTagLabel, setSelectedTagLabel] = useState(restored?.selectedTagLabel);
  const [selectedOther, setSelectedOther] = useState(restored?.selectedOther ?? false);
  const [operationSort, setOperationSort] = useState<'date' | 'amount_desc' | 'amount_asc'>(
    restored?.operationSort ?? 'date',
  );
  const [operationPages, setOperationPages] = useState<{
    scope: string;
    cursors: string[];
    snapshot?: { ledger_version: string; selection_version: string };
  }>({
    scope: '',
    cursors: [],
  });
  useEffect(() => {
    memory.current = {
      spaceId: space.id,
      filters,
      references,
      period,
      mode,
      chart,
      presentation,
      assetId,
      selectedCategory,
      selectedMonth,
      selectedTag,
      selectedTagLabel,
      selectedOther,
      operationSort,
      interval,
      settings,
      detailComparison,
    };
  }, [
    memory,
    space.id,
    filters,
    references,
    period,
    mode,
    chart,
    presentation,
    assetId,
    selectedCategory,
    selectedMonth,
    selectedTag,
    selectedTagLabel,
    selectedOther,
    operationSort,
    interval,
    options,
    detailComparison,
  ]);
  const ranges = reportComparisonRanges(filters, settings, today);
  const { from: start, to: end } = ranges.current;
  const invalidDates = Boolean(start && end && start > end) || ranges.invalid;
  const clearSelection = () => {
    setDetailComparison(false);
    setSelectedCategory(undefined);
    setSelectedMonth(undefined);
    setSelectedTag(undefined);
    setSelectedTagLabel(undefined);
    setSelectedOther(false);
  };
  const update = (patch: { [K in keyof ReportSelection]?: string | undefined }) => {
    setFilters(
      Object.fromEntries(
        Object.entries({ ...filters, ...patch }).filter(([, value]) => value !== undefined),
      ),
    );
    clearSelection();
  };
  useEffect(() => {
    heading.current?.focus();
    window.scrollTo({ top: 0 });
  }, []);
  const scope = {
    ...filters,
    ...ranges.current,
    include_subcategories: !!filters.category_id,
    ...(assetId ? { asset_id: assetId } : {}),
  };
  const valuation = useQuery({
    queryKey: spaceQueryKey(space.id, 'valuation', space.base_asset.id, today),
    staleTime: 3600000,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await getValuation(space.id, { signal });
      if (result.status !== 200) throw new Error('valuation unavailable');
      return result.data;
    },
  });
  const tagView = mode === 'expense' && chart === 'tags' && presentation !== 'matrix';
  const analysisScope = {
    ...scope,
    ...(ranges.comparison
      ? { compare_from: ranges.comparison.from, compare_to: ranges.comparison.to }
      : {}),
  };
  const query = useQuery({
    queryKey: spaceQueryKey(space.id, 'report-analysis', space.base_asset.id, analysisScope, today),
    enabled: !invalidDates,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await getReportAnalysis(space.id, analysisScope, { signal });
      if (result.status !== 200) throw new Error('analysis unavailable');
      return result.data;
    },
  });
  const report = query.data;
  const kind: 'income' | 'expense' = mode === 'income' ? 'income' : 'expense';
  const comparisonReport = report?.comparison
    ? { ...report.comparison, asset: report.asset }
    : undefined;
  const detailRange = detailComparison && ranges.comparison ? ranges.comparison : ranges.current;
  const otherSnapshot = detailComparison
    ? report?.comparison?.grouping_snapshot
    : report?.grouping_snapshot;
  const valuationSnapshot = detailComparison
    ? report?.comparison?.valuation_snapshot
    : report?.valuation_snapshot;
  const selectedRange = reportDrilldownRange(
    detailRange,
    selectedMonth,
    presentation === 'matrix' ? 'month' : interval,
  );
  const selectedBucket = selectedMonth
    ? {
        ...selectedRange,
        label: intl.formatMessage(reportMessages.dateRange, {
          from: displayDate(selectedRange.from!, intl.locale),
          to: displayDate(selectedRange.to!, intl.locale),
        }),
      }
    : undefined;
  const sharedCategoryControls =
    !!comparisonReport &&
    (presentation === 'matrix' ||
      (presentation === 'table' && mode !== 'cashflow' && chart === 'breakdown'));
  const trendMaximum =
    comparisonReport && report
      ? reportTrendMaximum(
          [
            ...reportBuckets(report.days, interval, report.asset.decimal_places),
            ...reportBuckets(comparisonReport.days, interval, report.asset.decimal_places),
          ],
          mode,
          report.asset.decimal_places,
        )
      : undefined;
  const selectDetail = (
    comparison: boolean,
    category: string | undefined,
    month: string | undefined,
  ) => {
    setDetailComparison(comparison);
    setSelectedCategory(category);
    setSelectedMonth(month);
    setSelectedTag(undefined);
    setSelectedTagLabel(undefined);
    setSelectedOther(false);
  };
  const selectTag = (comparison: boolean, tag: string | null, name: string) => {
    setDetailComparison(comparison);
    setSelectedCategory(undefined);
    setSelectedMonth(undefined);
    setSelectedTag(tag);
    setSelectedTagLabel(name);
    setSelectedOther(false);
  };
  const selectOther = (comparison: boolean) => {
    setDetailComparison(comparison);
    setSelectedCategory(undefined);
    setSelectedMonth(undefined);
    setSelectedTag(undefined);
    setSelectedTagLabel(undefined);
    setSelectedOther(true);
  };
  const detailCategories = detailComparison ? report?.comparison?.categories : report?.categories;
  const selected = detailCategories?.find((row) => row.id === selectedCategory);
  const detailScope = {
    ...scope,
    ...(report ? { ledger_version: report.ledger_version } : {}),
    report_flows: true,
    include_transfer_fees: true,
    ...selectedRange,
    ...(mode !== 'cashflow' ? { kind } : {}),
    ...(selectedCategory ? { category_id: selectedCategory, include_subcategories: false } : {}),
    ...(selectedTag === null
      ? { report_untagged: true }
      : selectedTag
        ? { report_tag_id: selectedTag }
        : {}),
  };
  const operationScope = JSON.stringify({
    detailScope,
    operationSort,
    selectedOther,
    otherSnapshot,
    valuationSnapshot,
  });
  const cursors = operationPages.scope === operationScope ? operationPages.cursors : [];
  const operationCursor = cursors.at(-1);
  const operationSnapshot =
    operationPages.scope === operationScope ? operationPages.snapshot : undefined;
  const operations = useQuery({
    queryKey: spaceQueryKey(
      space.id,
      'report-operations',
      detailScope,
      operationSort,
      selectedOther,
      otherSnapshot,
      valuationSnapshot,
      operationCursor,
      operationSnapshot,
    ),
    enabled:
      !!report &&
      !invalidDates &&
      (!selectedOther || !!otherSnapshot) &&
      (operationSort === 'date' || !!valuationSnapshot),
    retry: false,
    queryFn: async ({ signal }) => {
      const page = {
        limit: '8',
        ...operationSnapshot,
        ...(operationCursor ? { cursor: operationCursor } : {}),
      };
      if (operationSort === 'date' && !selectedOther) {
        const result = await listJournal(
          space.id,
          { ...detailScope, ...page, order: 'desc' },
          { signal },
        );
        if (result.status !== 200) throw new Error('report operations unavailable');
        return { ...result.data, amounts: [] as { id: string; amount: string | null }[] };
      }
      const { report_flows: _flows, include_transfer_fees: _fees, ...reportScope } = detailScope;
      void _flows;
      void _fees;
      const result = await getReportOperations(
        space.id,
        {
          ...reportScope,
          ...page,
          order: operationSort === 'amount_asc' ? 'asc' : 'desc',
          order_by: operationSort === 'date' ? 'date' : 'amount',
          ...(valuationSnapshot ? { report_valuation_snapshot: valuationSnapshot } : {}),
          ...(selectedOther && otherSnapshot
            ? { report_other: true, report_other_snapshot: otherSnapshot }
            : {}),
        },
        { signal },
      );
      if (result.status !== 200) throw new Error('report operations unavailable');
      return result.data;
    },
  });
  const activeFilters = (['account', 'category', 'tag'] as const).filter(
    (key) => filters[`${key}_id`] || filters[`${key}_ids`] || filters[`exclude_${key}_ids`],
  );
  const filterCount =
    activeFilters.length +
    Number(Boolean(filters.person_id)) +
    Number(Boolean(filters.field_id)) +
    Number(Boolean(assetId));
  return (
    <section className={styles['page']} data-reports-page>
      <PageHeading
        title={t('title')}
        headingRef={heading}
        actions={
          <div className={styles['toolbar']}>
            <label className={styles['periodControl']}>
              <span className={styles['srOnly']} id={`${id}-period`}>
                {t('period')}
              </span>
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <rect x="3" y="5" width="18" height="16" rx="3" />
                <path d="M7 3v4m10-4v4M3 11h18" />
              </svg>
              <select
                aria-labelledby={`${id}-period`}
                value={period}
                onChange={(event) => {
                  const value = event.target.value as ReportPeriod;
                  setPeriod(value);
                  if (value === 'custom') setFiltersOpen(true);
                  if (value !== 'custom')
                    update({ from: undefined, to: undefined, ...reportPeriodRange(value, today) });
                }}
              >
                {(
                  [
                    'month',
                    'lastMonth',
                    'quarter',
                    'year',
                    'lastYear',
                    'last12',
                    'all',
                    'custom',
                  ] as const
                ).map((value) => (
                  <option key={value} value={value}>
                    {t(value)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={styles['filterButton']}
              aria-expanded={filtersOpen}
              aria-controls={`${id}-filters`}
              onClick={() => setFiltersOpen(!filtersOpen)}
            >
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path d="M4 6h16M7 12h10m-7 6h4" />
              </svg>
              {t('filters')}
              {filterCount ? <span>{filterCount}</span> : null}
            </button>
          </div>
        }
      />
      <ReportPresets
        spaceId={space.id}
        filters={filters}
        period={period}
        assetId={assetId}
        settings={settings}
        valid={!invalidDates}
        onApply={(preset) => {
          const rest = { ...preset.filters };
          delete rest.from;
          delete rest.to;
          setFilters(
            preset.period === 'custom'
              ? preset.filters
              : { ...rest, ...reportPeriodRange(preset.period, today) },
          );
          setPeriod(preset.period);
          setAssetId(preset.asset_id ?? '');
          const saved = preset.settings ?? defaultReportSettings;
          setOptions(saved);
          setMode(saved.mode);
          setChart(
            saved.chart === 'tags' && (saved.mode !== 'expense' || saved.presentation === 'matrix')
              ? 'breakdown'
              : saved.chart,
          );
          setPresentation(saved.presentation);
          setReportInterval(saved.interval);
          setReferences({});
          clearSelection();
        }}
      />
      <div className={styles['navigation']}>
        <div className={styles['tabs']}>
          {(['expense', 'income', 'cashflow'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => {
                setMode(value);
                if (value !== 'expense' && chart === 'tags') setChart('breakdown');
                clearSelection();
              }}
            >
              {t(value)}
            </button>
          ))}
        </div>
      </div>
      <div className={styles['contextLine']}>
        <span>
          {start && end
            ? intl.formatMessage(reportMessages.dateRange, {
                from: displayDate(start, intl.locale),
                to: displayDate(end, intl.locale),
              })
            : start
              ? intl.formatMessage(reportMessages.since, { date: displayDate(start, intl.locale) })
              : end
                ? intl.formatMessage(reportMessages.until, { date: displayDate(end, intl.locale) })
                : t('all')}
        </span>
        <span>
          {assetId
            ? t('original')
            : intl.formatMessage(reportMessages.converted, {
                currency: report?.asset.code ?? space.base_asset.code,
              })}
        </span>
      </div>
      <div id={`${id}-filters`} className={styles['filterPanel']} hidden={!filtersOpen}>
        {(['account', 'category', 'tag'] as const).map((key) => {
          const kind = key === 'account' ? 'accounts' : key === 'category' ? 'category' : 'tags';
          const dimension = c(kind);
          const included = [
            ...new Set([
              ...(filters[`${key}_ids`]?.split(',') ?? []),
              ...(filters[`${key}_id`] ? [filters[`${key}_id`]!] : []),
            ]),
          ];
          const excluded = filters[`exclude_${key}_ids`]?.split(',') ?? [];
          return (
            <div key={key} className={styles['selectionGroup']}>
              <ReportReferenceFilter
                enabled={filtersOpen}
                spaceId={space.id}
                kind={kind}
                values={included}
                label={intl.formatMessage(reportMessages.include, { dimension })}
                onChange={(ids) =>
                  update({
                    [`${key}_id`]: undefined,
                    [`${key}_ids`]: ids.length ? ids.join(',') : undefined,
                  })
                }
              />
              <details open={excluded.length ? true : undefined}>
                <summary>
                  {intl.formatMessage(reportMessages.excluded, { count: excluded.length })}
                </summary>
                <ReportReferenceFilter
                  enabled={filtersOpen}
                  spaceId={space.id}
                  kind={kind}
                  values={excluded}
                  excluded
                  label={intl.formatMessage(reportMessages.exclude, { dimension })}
                  onChange={(ids) =>
                    update({ [`exclude_${key}_ids`]: ids.length ? ids.join(',') : undefined })
                  }
                />
              </details>
            </div>
          );
        })}
        <DateInput
          label={
            <>
              <span>{c('from')}</span>
            </>
          }
          type="date"
          value={filters.from ?? ''}
          onChange={(event) => {
            setPeriod('custom');
            update({ from: event.target.value || undefined });
          }}
        />
        <DateInput
          label={
            <>
              <span>{c('to')}</span>
            </>
          }
          type="date"
          value={filters.to ?? ''}
          onChange={(event) => {
            setPeriod('custom');
            update({ to: event.target.value || undefined });
          }}
        />
        <SearchableSelect
          name="report-currency"
          label={t('currency')}
          value={assetId}
          options={
            valuation.data?.rates.map(({ asset }) => ({
              id: asset.id,
              name: asset.short_designation ?? asset.display_name ?? asset.code,
            })) ?? []
          }
          emptyLabel={t('allCurrencies')}
          onChange={(value) => {
            setAssetId(value);
            clearSelection();
          }}
        />
        <HouseholdFilters spaceId={space.id} value={filters} onChange={update} />
        <div className={styles['comparisonControls']}>
          <label>
            <span id={`${id}-compare`}>{t('compare')}</span>
            <select
              aria-labelledby={`${id}-compare`}
              value={options.comparison}
              onChange={(event) => {
                setOptions({
                  ...options,
                  comparison: event.target.value as ReportSettings['comparison'],
                });
                clearSelection();
              }}
            >
              {(['off', 'previous', 'year', 'custom'] as const).map((value) => (
                <option key={value} value={value}>
                  {t(value === 'year' ? 'compareYear' : value)}
                </option>
              ))}
            </select>
          </label>
          {options.comparison !== 'off' ? (
            <label className={styles['checkControl']}>
              <input
                type="checkbox"
                checked={options.elapsed}
                onChange={(event) => {
                  setOptions({ ...options, elapsed: event.target.checked });
                  clearSelection();
                }}
              />
              {t('elapsed')}
            </label>
          ) : null}
          {options.comparison === 'custom' ? (
            <>
              {(['compare_from', 'compare_to'] as const).map((key) => (
                <DateInput
                  key={key}
                  label={
                    <>
                      <span>{t(key === 'compare_from' ? 'compareFrom' : 'compareTo')}</span>
                    </>
                  }
                  type="date"
                  value={options[key] ?? ''}
                  onChange={(event) => {
                    const next = { ...options };
                    if (event.target.value) next[key] = event.target.value;
                    else delete next[key];
                    setOptions(next);
                    clearSelection();
                  }}
                />
              ))}
            </>
          ) : null}
          {mode !== 'cashflow' && chart === 'breakdown' && presentation === 'chart' ? (
            <label className={styles['checkControl']}>
              <input
                type="checkbox"
                checked={options.show_all_categories ?? false}
                onChange={(event) => {
                  setOptions({ ...options, show_all_categories: event.target.checked });
                  if (selectedOther) clearSelection();
                }}
              />
              {t('showAllCategories')}
            </label>
          ) : null}
        </div>
      </div>
      {filterCount ? (
        <div className={styles['filterChips']}>
          {activeFilters.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() =>
                update({
                  [`${key}_id`]: undefined,
                  [`${key}_ids`]: undefined,
                  [`exclude_${key}_ids`]: undefined,
                })
              }
            >
              {intl.formatMessage(reportMessages.selectedFilters, {
                dimension: c(
                  key === 'account' ? 'accounts' : key === 'category' ? 'category' : 'tags',
                ),
                included: new Set([
                  ...(filters[`${key}_ids`]?.split(',') ?? []),
                  ...(filters[`${key}_id`] ? [filters[`${key}_id`]!] : []),
                ]).size,
                excluded: filters[`exclude_${key}_ids`]?.split(',').length ?? 0,
              })}
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path d="M6 6l12 12M6 18 18 6" />
              </svg>
            </button>
          ))}

          {filters.person_id ? (
            <button type="button" onClick={() => update({ person_id: undefined })}>
              <bdi>
                {household.data?.people.find((person) => person.id === filters.person_id)?.name ??
                  intl.formatMessage(householdMessages.owner)}
              </bdi>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path d="M6 6l12 12M6 18 18 6" />
              </svg>
            </button>
          ) : null}
          {filters.field_id ? (
            <button
              type="button"
              onClick={() => update({ field_id: undefined, option_id: undefined })}
            >
              <bdi>
                {(() => {
                  const field = household.data?.fields.find((row) => row.id === filters.field_id);
                  const option = field?.options.find((row) => row.id === filters.option_id);
                  return option
                    ? intl.formatMessage(reportMessages.filterValue, {
                        field: field!.name,
                        value: option.name,
                      })
                    : (field?.name ?? intl.formatMessage(householdMessages.fields));
                })()}
              </bdi>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path d="M6 6l12 12M6 18 18 6" />
              </svg>
            </button>
          ) : null}
          {assetId ? (
            <button
              type="button"
              onClick={() => {
                setAssetId('');
                clearSelection();
              }}
            >
              <bdi>
                {valuation.data?.rates.find(({ asset }) => asset.id === assetId)?.asset.code ??
                  t('currency')}
              </bdi>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path d="M6 6l12 12M6 18 18 6" />
              </svg>
            </button>
          ) : null}
          <button
            type="button"
            className={styles['quietButton']}
            onClick={() => {
              setAssetId('');
              update({
                account_ids: undefined,
                exclude_account_ids: undefined,
                category_ids: undefined,
                exclude_category_ids: undefined,
                tag_ids: undefined,
                exclude_tag_ids: undefined,
                account_id: undefined,
                category_id: undefined,
                tag_id: undefined,
                person_id: undefined,
                field_id: undefined,
                option_id: undefined,
              });
            }}
          >
            {t('clear')}
          </button>
        </div>
      ) : null}
      {ranges.comparison ? (
        <p>
          {intl.formatMessage(reportMessages.comparisonDates, {
            from: displayDate(ranges.comparison.from!, intl.locale),
            to: displayDate(ranges.comparison.to!, intl.locale),
          })}
        </p>
      ) : null}
      {invalidDates ? (
        <p role="alert">{t(ranges.invalid ? 'invalidComparison' : 'invalidDates')}</p>
      ) : query.isError ? (
        <div className={styles['empty']}>
          <FormAlert message={problemMessage(problemCodeOf(query.error))} />
          <button
            type="button"
            onClick={() => {
              void query.refetch();
            }}
          >
            {c('retry')}
          </button>
        </div>
      ) : query.isPending ? (
        <div className={styles['loading']} role="status">
          {c('loading')}
        </div>
      ) : report ? (
        <>
          {sharedCategoryControls ? (
            <ReportCategoryControls
              sort={options.sort}
              search={options.search}
              onSort={(sort) => setOptions({ ...options, sort })}
              onSearch={(search) => setOptions({ ...options, search })}
            />
          ) : null}
          <ReportPeriodView
            report={report}
            spaceId={space.id}
            tagScope={{
              ...scope,
              ...(report.valuation_snapshot
                ? { report_valuation_snapshot: report.valuation_snapshot }
                : {}),
            }}
            range={ranges.current}
            settings={settings}
            comparison={false}
            {...(comparisonReport ? { title: t('selectedPeriod') } : {})}
            showCategoryControls={!sharedCategoryControls}
            selectedCategory={detailComparison ? undefined : selectedCategory}
            selectedMonth={detailComparison ? undefined : selectedMonth}
            selectedTag={detailComparison ? undefined : selectedTag}
            selectedOther={!detailComparison && selectedOther}
            onSelect={(category, month) => selectDetail(false, category, month)}
            onSelectTag={(tag, name) => selectTag(false, tag, name)}
            onSelectOther={() => selectOther(false)}
            onTagPageChange={clearSelection}
            onTagStale={() => {
              clearSelection();
              void query.refetch();
            }}
            onSort={(sort) => setOptions({ ...options, sort })}
            onSearch={(search) => setOptions({ ...options, search })}
            trendMaximum={trendMaximum}
            controls={
              <div className={styles['viewControls']}>
                {presentation !== 'matrix' &&
                (chart === 'trend' || (mode === 'cashflow' && presentation === 'table')) ? (
                  <label>
                    <span>{t('interval')}</span>
                    <select
                      value={interval}
                      onChange={(event) => {
                        setReportInterval(event.target.value as ReportInterval);
                        clearSelection();
                      }}
                    >
                      {(['day', 'week', 'month', 'quarter', 'year'] as const).map((value) => (
                        <option key={value} value={value}>
                          {t(
                            value === 'month'
                              ? 'intervalMonth'
                              : value === 'quarter'
                                ? 'intervalQuarter'
                                : value === 'year'
                                  ? 'intervalYear'
                                  : value,
                          )}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                <label>
                  <span id={`${id}-display`} className={styles['srOnly']}>
                    {t('visualization')}
                  </span>
                  <select
                    aria-labelledby={`${id}-display`}
                    value={presentation}
                    onChange={(event) => {
                      const next = event.target.value as 'chart' | 'table' | 'matrix';
                      setPresentation(next);
                      if (next === 'matrix' && chart === 'tags') setChart('breakdown');
                      clearSelection();
                    }}
                  >
                    <option value="chart">{t('chart')}</option>
                    <option value="table">{t('table')}</option>
                    <option value="matrix">{t('matrix')}</option>
                  </select>
                </label>
                {presentation !== 'matrix' && (mode !== 'cashflow' || presentation === 'chart') ? (
                  <div className={styles['segmented']}>
                    {(mode === 'expense'
                      ? (['breakdown', 'tags', 'trend'] as const)
                      : (['breakdown', 'trend'] as const)
                    ).map((value) => (
                      <button
                        type="button"
                        key={value}
                        aria-pressed={chart === value}
                        onClick={() => {
                          setChart(value);
                          clearSelection();
                        }}
                      >
                        {t(
                          value === 'tags'
                            ? 'byTag'
                            : value === 'breakdown' && mode === 'cashflow'
                              ? 'flow'
                              : value,
                        )}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            }
          />
          {comparisonReport && ranges.comparison ? (
            <ReportPeriodView
              report={comparisonReport}
              spaceId={space.id}
              tagScope={{
                ...scope,
                ...ranges.comparison,
                ...(report.comparison?.valuation_snapshot
                  ? { report_valuation_snapshot: report.comparison.valuation_snapshot }
                  : {}),
              }}
              range={ranges.comparison}
              settings={settings}
              comparison
              title={t('comparisonPeriod')}
              showCategoryControls={false}
              selectedCategory={detailComparison ? selectedCategory : undefined}
              selectedMonth={detailComparison ? selectedMonth : undefined}
              selectedTag={detailComparison ? selectedTag : undefined}
              selectedOther={detailComparison && selectedOther}
              onSelect={(category, month) => selectDetail(true, category, month)}
              onSelectTag={(tag, name) => selectTag(true, tag, name)}
              onSelectOther={() => selectOther(true)}
              onTagPageChange={clearSelection}
              onTagStale={() => {
                clearSelection();
                void query.refetch();
              }}
              onSort={(sort) => setOptions({ ...options, sort })}
              onSearch={(search) => setOptions({ ...options, search })}
              trendMaximum={trendMaximum}
            />
          ) : null}
          {report.comparison && !tagView ? (
            <ReportComparison
              report={report}
              mode={mode}
              sort={options.sort}
              search={options.search}
              showControls={!sharedCategoryControls}
              onSort={(sort) => setOptions({ ...options, sort })}
              onSearch={(search) => setOptions({ ...options, search })}
              onSelect={(category, previous) => selectDetail(previous, category, undefined)}
            />
          ) : null}
          <div className={styles['detailsGrid']} data-expanded={false}>
            <section className={styles['detailCard']}>
              <div className={styles['chartHeader']}>
                <h3>
                  {selectedOther
                    ? t('other')
                    : selectedTag === null
                      ? t('untagged')
                      : selectedTag !== undefined
                        ? (selectedTagLabel ?? t('transactions'))
                        : (selected?.name ??
                          (selectedBucket ? selectedBucket.label : t('transactions')))}
                </h3>
                <div className={styles['viewControls']}>
                  <label>
                    <span className={styles['srOnly']} id={`${id}-operation-sort`}>
                      {t('operationSort')}
                    </span>
                    <select
                      aria-labelledby={`${id}-operation-sort`}
                      value={operationSort}
                      onChange={(event) =>
                        setOperationSort(event.target.value as typeof operationSort)
                      }
                    >
                      <option value="date">{t('sortDate')}</option>
                      <option value="amount_desc">{t('sortAmountDescending')}</option>
                      <option value="amount_asc">{t('sortAmountAscending')}</option>
                    </select>
                  </label>
                  {selectedCategory ||
                  selectedMonth ||
                  selectedTag !== undefined ||
                  selectedOther ||
                  detailComparison ? (
                    <button
                      type="button"
                      className={styles['quietButton']}
                      onClick={clearSelection}
                    >
                      {t('clearSelection')}
                    </button>
                  ) : null}
                </div>
              </div>
              {detailComparison && ranges.comparison ? (
                <p>
                  {intl.formatMessage(reportMessages.comparisonDates, {
                    from: displayDate(ranges.comparison.from!, intl.locale),
                    to: displayDate(ranges.comparison.to!, intl.locale),
                  })}
                </p>
              ) : null}
              {operations.isPending ? (
                <p role="status">{c('loading')}</p>
              ) : operations.isError ? (
                <>
                  <FormAlert message={problemMessage(problemCodeOf(operations.error))} />
                  <button
                    type="button"
                    onClick={() => {
                      if (problemCodeOf(operations.error) === 'precondition_failed') {
                        setOperationPages({ scope: '', cursors: [] });
                        void query.refetch();
                      } else void operations.refetch();
                    }}
                  >
                    {c('retry')}
                  </button>
                </>
              ) : (
                <>
                  <div className={styles['operations']}>
                    {operations.data?.operations.map((operation) => (
                      <button
                        type="button"
                        key={operation.id}
                        className={styles['operationRow']}
                        onClick={() => onOperation(operation)}
                      >
                        <span
                          className={styles['swatch']}
                          aria-hidden="true"
                          style={{
                            background: categoryColor(
                              operation.fee?.category_id ??
                                operation.category?.id ??
                                operation.kind,
                            ),
                          }}
                        />
                        <span className={styles['operationDetails']}>
                          <bdi>
                            {operation.fee ? (
                              <ReportFeeCategory
                                spaceId={space.id}
                                categoryId={operation.fee.category_id}
                                name={
                                  detailCategories?.find(
                                    (row) => row.id === operation.fee?.category_id,
                                  )?.name
                                }
                                fallback={c('transfer')}
                              />
                            ) : (
                              (operation.category?.name ??
                              operationTitle({ ...operation, comment: null }, c(operation.kind)))
                            )}
                          </bdi>
                          {operation.fee ||
                          (operation.category &&
                            operation.merchant?.trim() &&
                            operation.category.name !== operation.merchant.trim()) ? (
                            <small>
                              <bdi>{operationTitle(operation, c(operation.kind))}</bdi>
                            </small>
                          ) : null}
                          {operation.comment ? (
                            <small>
                              <bdi>
                                {intl.formatMessage(reportMessages.operationComment, {
                                  comment: operation.comment,
                                })}
                              </bdi>
                            </small>
                          ) : null}
                          {operation.tags.length ? (
                            <small>
                              {t('operationTags')} ·{' '}
                              {intl.formatList(
                                operation.tags.map((tag) => <bdi key={tag}>{tag}</bdi>),
                                { type: 'unit' },
                              )}
                            </small>
                          ) : null}
                          <small>
                            {intl.formatMessage(reportMessages.metadata, {
                              date: displayDate(operation.effective_date, intl.locale),
                              accounts: intl.formatList(
                                operation.legs.map((leg) => leg.account_name),
                              ),
                            })}
                          </small>
                        </span>
                        <strong>
                          {operation.legs.map((leg) => (
                            <bdi key={leg.account_id}>
                              {displayMoney(leg.quantity, leg.asset, intl.locale)}
                            </bdi>
                          ))}
                          {operationSort !== 'date' ? (
                            <small>
                              {(() => {
                                const value = operations.data?.amounts.find(
                                  (amount) => amount.id === operation.id,
                                )?.amount;
                                return value == null
                                  ? t('reportAmountMissing')
                                  : intl.formatMessage(reportMessages.reportAmount, {
                                      amount: displayMoney(value, report.asset, intl.locale, true),
                                    });
                              })()}
                            </small>
                          ) : null}
                        </strong>
                      </button>
                    ))}
                    {!operations.data?.operations.length ? <p>{c('empty')}</p> : null}
                  </div>
                  {cursors.length || operations.data?.next_cursor ? (
                    <nav className={styles['viewControls']} aria-label={t('transactions')}>
                      <button
                        type="button"
                        disabled={!cursors.length}
                        onClick={() =>
                          setOperationPages({
                            ...operationPages,
                            scope: operationScope,
                            cursors: cursors.slice(0, -1),
                          })
                        }
                      >
                        {c('previous')}
                      </button>
                      <button
                        type="button"
                        disabled={!operations.data?.next_cursor}
                        onClick={() => {
                          if (operations.data?.next_cursor)
                            setOperationPages({
                              scope: operationScope,
                              cursors: [...cursors, operations.data.next_cursor],
                              snapshot: {
                                ledger_version: operations.data.ledger_version,
                                selection_version: operations.data.selection_version,
                              },
                            });
                        }}
                      >
                        {c('next')}
                      </button>
                    </nav>
                  ) : null}
                </>
              )}
            </section>
          </div>
        </>
      ) : null}
    </section>
  );
}
