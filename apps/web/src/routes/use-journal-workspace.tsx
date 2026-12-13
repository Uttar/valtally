import { workspaceViews } from '../plugins/bundled.js';
import type { FilterColumn } from './journal-column-filters.js';
import { useJournalPreferences } from './use-journal-preferences.js';
import { hasJournalUrlSelection, resolveJournalSelection } from './journal-preferences.js';
import { useJournalSelection, type JournalSelection } from './journal-selection.js';
import { entryChoicesQueryOptions } from '../api/entry-choices.js';
import { belongsToSpace } from '../api/space-cache.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { useOptionalFeature } from './feature-preferences.js';
import { readJournalUrl, writeJournalUrl } from './journal-url.js';
import { activeJournalFilters } from './journal-filter-state.js';
import { useDisplayMoney } from './display-money.js';
import type { ReportWorkspaceState } from '../plugins/reports/view.js';
import { useCallback, useEffect } from 'react';
import { type ManagementSection } from './management-page.js';
import { useAppearance } from '../appearance/provider.js';
import { appearanceMessages } from '../appearance/controls.js';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useLocation, useSearchParams } from 'react-router';
import {
  getAccountBalances,
  getListCategoriesQueryOptions,
  getListJournalQueryKey,
  getListJournalQueryOptions,
  listAccounts,
  useGetAccount,
  useGetCategory,
  useGetTag,
  listCategories,
  useListJournal,
  listTags,
  type AccountAsset,
  type ListJournal200OperationsItem,
  type ListJournalParams,
  type Space,
} from '../api/generated/valtally.js';
import { formatExactMoney } from '../i18n/money.js';
import { localToday, periodRange, shiftPeriod, type Period } from './journal-period.js';
import { messages } from './workspace-messages.js';

export function money(quantity: string, asset: AccountAsset, locale: string): string {
  return formatExactMoney(
    quantity,
    {
      code: asset.code,
      displayLabel: asset.short_designation ?? asset.display_name,
      decimalPlaces: asset.decimal_places,
    },
    locale,
  );
}
export type JournalWorkspaceProps = { readonly space: Space };
export function useJournalWorkspace({ space }: JournalWorkspaceProps) {
  const intl = useIntl();
  const money = useDisplayMoney();
  const controlId = useId();
  const { layout, mobile } = useAppearance();
  const [params, setParams] = useSearchParams();
  const home = params.get('view') === 'home';
  const rememberFilters = useOptionalFeature('journal_url_state');
  const savedSelection = useJournalSelection(space.id);
  const display = useJournalPreferences(space.id);
  const defaultSelection = resolveJournalSelection(
    new URLSearchParams(),
    display.preferences,
    localToday(space.timezone),
  );
  // A default may arrive from MCP after the first render. Explicit navigation or
  // an active search keeps its own selection while saved display settings load.
  const [selectionOverride, setSelectionOverride] = useState<{
    key: string | undefined;
    value: JournalSelection;
  }>();
  const setLocalSelection = (value: JournalSelection) =>
    setSelectionOverride({ key: display.key, value });
  const remembered = savedSelection.data?.usesDisplayDefault ? undefined : savedSelection.data;
  const localSelection =
    selectionOverride?.key === display.key && selectionOverride
      ? selectionOverride.value
      : hasJournalUrlSelection(params)
        ? readJournalUrl(new URLSearchParams([...params].filter(([key]) => key !== 'view')))
        : (remembered ?? defaultSelection);
  const navigateView = useCallback(
    (view?: string) => {
      const selection =
        home && view !== 'home'
          ? (remembered ?? defaultSelection)
          : { filters: { order: 'desc' as const }, period: 'all' as const };
      const next =
        view === 'home' || home
          ? writeJournalUrl(params, selection.filters, selection.period, rememberFilters)
          : new URLSearchParams(params);
      // Home derives its unfiltered view independently. Clearing the local journal
      // here can render before the router commits and overwrite session memory.
      if (home && view !== 'home') setLocalSelection(selection);
      next.delete('property_category');
      next.delete('property_create');
      if (view) next.set('view', view);
      else next.delete('view');
      setParams(next);
    },
    [params, setParams, home, remembered, defaultSelection, rememberFilters],
  );
  const setHome = (open: boolean) => navigateView(open ? 'home' : undefined);
  useEffect(() => {
    if (!rememberFilters && !home && hasJournalUrlSelection(params))
      setLocalSelection(readJournalUrl(params));
  }, [rememberFilters, home, params]);

  useEffect(() => {
    if (
      home &&
      ['account_id', 'asset_id', 'from', 'to', 'category_id', 'search'].some((key) =>
        params.has(key),
      )
    ) {
      const next = new URLSearchParams(params);
      next.delete('view');
      setLocalSelection(readJournalUrl(next));
      setParams(next, { replace: true });
    }
  }, [home, params, setParams]);

  const at = (key: keyof typeof appearanceMessages) => intl.formatMessage(appearanceMessages[key]);
  const queryClient = useQueryClient();
  useEffect(() => {
    if (home) return;
    // Give the initial screen reads a head start; warm only the first category pages.
    const timer = setTimeout(() => {
      for (const kind of ['expense', 'income'] as const)
        void queryClient.prefetchInfiniteQuery({
          ...entryChoicesQueryOptions(space.id, { kind }),
          pages: 1,
        });
      void queryClient.prefetchQuery(
        getListCategoriesQueryOptions(
          space.id,
          { limit: '50' },
          {
            query: { staleTime: 30_000 },
          },
        ),
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [home, queryClient, space.id]);
  const t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  const { filters, period } = home
    ? { filters: { order: 'desc' as const }, period: 'all' as const }
    : rememberFilters
      ? resolveJournalSelection(params, display.preferences, localToday(space.timezone))
      : localSelection;
  const selectJournal = (value: ListJournalParams, nextPeriod: Period) => {
    setLocalSelection({ filters: value, period: nextPeriod });
    const next = writeJournalUrl(params, value, nextPeriod, rememberFilters);
    next.delete('view');
    next.delete('review');
    if (rememberFilters) setParams(next);
    else if (next.toString() !== params.toString())
      setParams(next, { replace: !params.has('view') });
  };
  // A package shortcut changes the current selection without saving a new default period.
  const searchPosted = (search: string) =>
    selectJournal({ search, state: 'posted', order: 'desc' }, 'all');
  const setFilters = (value: ListJournalParams, nextPeriod: Period = period) => {
    selectJournal(value, nextPeriod);
    if (nextPeriod !== period || value.from !== filters.from || value.to !== filters.to)
      display.update({ period: nextPeriod, from: value.from, to: value.to });
  };
  const [columnFilter, setColumnFilter] = useState<{ column: FilterColumn; anchor: HTMLElement }>();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterToggleRef = useRef<HTMLButtonElement>(null);
  const activeFilterCount = activeJournalFilters(filters).length;
  const clearFilters = () => {
    filterToggleRef.current?.focus({ preventScroll: true });
    setFilters({ order: filters.order ?? 'desc' }, 'all');
    setCursors([]);

    setSelectedCategory(undefined);
    setSelectedTag(undefined);
    setCategorySearch('');
    setCategorySearchQuery('');
    setTagSearch('');
    setTagSearchQuery('');
  };
  const { from: filterFrom, to: filterTo } = filters;
  const invalidPeriod = !!filterFrom && !!filterTo && filterFrom > filterTo;
  const scope = JSON.stringify([
    space.id,
    space.base_asset.id,
    filters,
    period,
    display.preferences.pageSize,
  ]);
  const [pagination, setPagination] = useState<{
    scope: string;
    cursors: string[];
    versions?: { ledger_version: string; selection_version: string } | undefined;
  }>({ scope, cursors: [] });
  const cursors = pagination.scope === scope ? pagination.cursors : [];
  const setCursors = (value: string[]) =>
    setPagination((prior) => ({
      ...(prior.scope === scope ? prior : {}),
      scope,
      cursors: value,
      versions: journal
        ? { ledger_version: journal.ledger_version, selection_version: journal.selection_version }
        : prior.versions,
    }));
  useEffect(() => {
    setPagination({ scope, cursors: [] });
  }, [scope]);
  const [accountPages, setAccountPages] = useState<string[]>([]);
  const [accountSearch, setAccountSearch] = useState('');
  const [accountSearchQuery, setAccountSearchQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setAccountSearchQuery(accountSearch), 200);
    return () => clearTimeout(timer);
  }, [accountSearch]);
  const accountPickerRef = useRef<HTMLDetailsElement>(null);
  const accountSearchRef = useRef<HTMLInputElement>(null);
  function closeAccountPicker(restoreFocus = false) {
    const picker = accountPickerRef.current;
    if (!picker?.open) return;
    picker.open = false;
    if (restoreFocus) picker.querySelector('summary')?.focus({ preventScroll: true });
  }
  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !accountPickerRef.current?.contains(event.target))
        closeAccountPicker();
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  const [accountGroup, setAccountGroup] = useState('');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [tagSearch, setTagSearch] = useState('');
  const [tagSearchQuery, setTagSearchQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState<{ id: string; name: string }>();
  const [selectedCategory, setSelectedCategory] = useState<{ id: string; name: string }>();
  const [categorySearch, setCategorySearch] = useState('');
  const [categorySearchQuery, setCategorySearchQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setCategorySearchQuery(categorySearch), 200);
    return () => clearTimeout(timer);
  }, [categorySearch]);
  useEffect(() => {
    const timer = setTimeout(() => setTagSearchQuery(tagSearch), 200);
    return () => clearTimeout(timer);
  }, [tagSearch]);
  const [entry, setEntry] = useState(false);
  const requested = params.get('view');
  const managementLocation = useLocation();
  const requestedManagement = (
    ['accounts', 'services', 'property', 'references', 'household', 'fields'] as const
  ).find((value) => value === requested);
  const management = requestedManagement;
  const navigateManagement = useCallback(
    (section: ManagementSection) => navigateView(section),
    [navigateView],
  );
  const managementLauncher = useRef<HTMLButtonElement>(null);
  const wasManaging = useRef(!!management);
  useEffect(() => {
    if (!management && wasManaging.current && document.activeElement === document.body)
      managementLauncher.current?.focus();
    wasManaging.current = !!management;
  }, [management]);
  const reportMemory = useRef<ReportWorkspaceState | undefined>(undefined);
  const pluginView = workspaceViews.find((view) => view === params.get('view'));
  const journalActive = !home && !management && !pluginView;
  const usesDisplayDefault =
    !hasJournalUrlSelection(params) &&
    (rememberFilters ||
      ((!selectionOverride || selectionOverride.key !== display.key) && !remembered));
  useEffect(() => {
    if (journalActive)
      queryClient.setQueryData(spaceQueryKey(space.id, 'journal-selection'), {
        filters,
        period,
        usesDisplayDefault,
      });
  }, [queryClient, space.id, journalActive, scope, usesDisplayDefault]);
  const [detail, setDetail] = useState<ListJournal200OperationsItem>();
  const update = (
    values: {
      [K in keyof ListJournalParams]?: ListJournalParams[K] | undefined;
    },
    nextPeriod: Period = period,
  ) => {
    setFilters(
      Object.fromEntries(
        Object.entries({ ...filters, ...values }).filter(([, value]) => value !== undefined),
      ),
      nextPeriod,
    );
    setCursors([]);
  };
  const journalParams = {
    ...filters,
    include_subcategories: !!filters.category_id,
    limit: String(display.preferences.pageSize),
    value_summary: true,
    ...(cursors.at(-1) ? { cursor: cursors.at(-1) ?? '' } : {}),
    ...(cursors.length && pagination.scope === scope ? pagination.versions : {}),
  };
  const query = useListJournal(space.id, journalParams, {
    query: {
      retry: false,
      enabled: journalActive && !invalidPeriod,
      queryKey: [...getListJournalQueryKey(space.id, journalParams), space.base_asset.id],
    },
  });
  const journal = !invalidPeriod && query.data?.status === 200 ? query.data.data : undefined;
  const accountsQuery = useQuery({
    queryKey: spaceQueryKey(
      space.id,
      'workspace-accounts',
      accountPages.at(-1),
      accountSearchQuery,
      accountGroup,
      favoritesOnly,
    ),
    enabled: journalActive && columnFilter?.column === 'accounts',
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await listAccounts(
        space.id,
        {
          limit: '50',
          state: 'active',
          order: 'usage',
          ...(accountSearchQuery ? { search: accountSearchQuery } : {}),
          ...(accountGroup ? { group_name: accountGroup } : {}),
          ...(favoritesOnly ? { favorite: 'true' as const } : {}),
          ...(accountPages.at(-1) ? { cursor: accountPages.at(-1) ?? '' } : {}),
        },
        { signal },
      );
      if (result.status !== 200) throw new Error('accounts unavailable');
      const balanceResponse = result.data.accounts.length
        ? await getAccountBalances(
            space.id,
            { account_ids: result.data.accounts.map((account) => account.id).join(',') },
            { signal },
          )
        : undefined;
      if (balanceResponse && balanceResponse.status !== 200)
        throw new Error('balances unavailable');
      const balances = new Map(
        balanceResponse?.data.balances.map((balance) => [balance.account_id, balance]),
      );
      const accounts = result.data.accounts.map((account) => {
        const balance = balances.get(account.id);
        if (!balance) throw new Error('account balance unavailable');
        return { account, balance };
      });
      return { accounts, next_cursor: result.data.next_cursor };
    },
  });
  const categoryQuery = useInfiniteQuery({
    queryKey: spaceQueryKey(space.id, 'journal-categories', 'infinite', categorySearchQuery),
    initialPageParam: undefined as string | undefined,
    retry: false,
    enabled:
      journalActive &&
      (columnFilter?.column === 'category' ||
        !!filters.exclude_category_ids ||
        !!filters.budget_category_id),
    staleTime: 30_000,
    queryFn: async ({ pageParam, signal }) => {
      const result = await listCategories(
        space.id,
        {
          order: 'alphabetical',
          limit: '50',
          search: categorySearchQuery,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal },
      );
      if (result.status !== 200) throw new Error('categories unavailable');
      return result.data;
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const categories = {
    categories: categoryQuery.data?.pages.flatMap((page) => page.categories) ?? [],
  };
  const tagsQuery = useInfiniteQuery({
    queryKey: spaceQueryKey(space.id, 'journal-tags', 'infinite', tagSearchQuery),
    initialPageParam: undefined as string | undefined,
    retry: false,
    enabled: journalActive && columnFilter?.column === 'tags',
    queryFn: async ({ pageParam, signal }) => {
      const result = await listTags(
        space.id,
        {
          limit: '50',
          search: tagSearchQuery,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal },
      );
      if (result.status !== 200) throw new Error('tags unavailable');
      return result.data;
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const tagsPage = { tags: tagsQuery.data?.pages.flatMap((page) => page.tags) ?? [] };
  const restoredAccount = useGetAccount(space.id, filters.account_id ?? '', {
    query: { enabled: journalActive && !!filters.account_id, retry: false },
  });
  const restoredCategory = useGetCategory(space.id, filters.category_id ?? '', {
    query: { enabled: journalActive && !!filters.category_id, retry: false },
  });
  const restoredTag = useGetTag(space.id, filters.tag_id ?? '', {
    query: { enabled: journalActive && !!filters.tag_id, retry: false },
  });
  const accountLabel =
    restoredAccount.data?.status === 200 ? restoredAccount.data.data.name : undefined;
  const categoryOptions = [
    ...new Map(
      [
        ...(filters.category_id ? [{ id: filters.category_id, name: filters.category_id }] : []),
        ...(categories?.categories.map((c) => ({ ...c, name: c.path ?? c.name })) ?? []),
        ...(selectedCategory && selectedCategory.id === filters.category_id
          ? [selectedCategory]
          : []),
        ...(restoredCategory.data?.status === 200
          ? [
              {
                ...restoredCategory.data.data,
                name: restoredCategory.data.data.name,
              },
            ]
          : []),
      ].map((value) => [value.id, value]),
    ).values(),
  ];
  const tagOptions = [
    ...new Map(
      [
        ...(filters.tag_id ? [{ id: filters.tag_id, name: filters.tag_id }] : []),
        ...(tagsPage?.tags ?? []),
        ...(selectedTag && selectedTag.id === filters.tag_id ? [selectedTag] : []),
        ...(restoredTag.data?.status === 200 ? [restoredTag.data.data] : []),
      ].map((value) => [value.id, value]),
    ).values(),
  ];
  const refresh = async () => {
    const firstPage = {
      ...filters,
      include_subcategories: !!filters.category_id,
      limit: String(display.preferences.pageSize),
      value_summary: true,
    };
    await queryClient.cancelQueries({ predicate: belongsToSpace(space.id) });
    await queryClient.invalidateQueries({
      queryKey: getListJournalQueryKey(space.id),
      refetchType: 'none',
    });
    const fresh =
      !journalActive || invalidPeriod
        ? undefined
        : await queryClient.fetchQuery({
            ...getListJournalQueryOptions(space.id, firstPage),
            queryKey: [...getListJournalQueryKey(space.id, firstPage), space.base_asset.id],
            staleTime: 0,
            retry: false,
          });
    if (fresh && fresh.status !== 200) throw new Error('journal refresh unavailable');
    // The freshly fetched first page remains authoritative; all other active views
    // (including wallets, household, calendar and group summaries) refresh together.
    const journalKey = getListJournalQueryKey(space.id)[0];
    const ownsSpace = belongsToSpace(space.id);
    await queryClient.invalidateQueries(
      {
        predicate: (query) => ownsSpace(query) && query.queryKey[0] !== journalKey,
      },
      { throwOnError: true },
    );
    // fetchQuery owns this generation; an aborted older same-key fetch cannot publish.
    setCursors([]);
  };
  function movePeriod(direction: number) {
    if (!filterFrom || !filterTo) return;
    const anchor = shiftPeriod(period, filterFrom, filterTo, direction);
    if (period === 'custom') {
      const days = Math.round((Date.parse(filterTo) - Date.parse(filterFrom)) / 86400000);
      update({
        from: anchor,
        to: new Date(Date.parse(anchor) + days * 86400000).toISOString().slice(0, 10),
      });
    } else update(periodRange(period, anchor));
  }
  // Reset the overview only after navigation succeeds; an editor may block it.
  useEffect(() => {
    if (!home) return;
    setCursors([]);

    setSelectedCategory(undefined);
    setSelectedTag(undefined);
  }, [home]);
  const showHome = () => setHome(true);
  const selectedSummary = journal?.valued_summary;
  const visibleOperations = journal?.operations ?? [];
  return {
    displayPreferences: display.preferences,
    displayError: display.error,
    displayPending: !display.ready || display.pending,
    setDisplayPreferences: display.update,
    accountPickerRef,
    setAccountSearch,
    setAccountPages,
    accountSearchRef,
    closeAccountPicker,
    controlId,
    t,
    filters,
    accountLabel,
    intl,
    accountSearch,
    update,
    accountsQuery,
    space,
    favoritesOnly,
    money,
    accountPages,
    navigateManagement,
    accountGroup,
    setAccountGroup,
    setFavoritesOnly,
    setSelectedCategory,
    categoryOptions,
    categories,
    categorySearch,
    categorySearchQuery,
    setCategorySearch,
    setCategorySearchQuery,
    period,
    filterFrom,
    filterTo,
    movePeriod,
    invalidPeriod,
    mobile,
    setSelectedTag,
    tagOptions,
    tagsPage,
    tagSearch,
    tagSearchQuery,
    setTagSearch,
    setTagSearchQuery,
    tagsQuery,
    categoryQuery,
    setEntry,
    home,
    filterToggleRef,
    columnFilter,
    setColumnFilter,
    filtersOpen,
    setFiltersOpen,
    at,
    activeFilterCount,
    clearFilters,
    journal,
    selectedSummary,
    query,
    visibleOperations,
    setDetail,
    cursors,
    setCursors,
    layout,
    management,
    managementLocation,
    navigateView,
    refresh,
    pluginView,
    managementLauncher,
    showHome,
    setHome,
    setFilters,
    searchPosted,
    reportMemory,
    selectedCategory,
    selectedTag,
    entry,
    detail,
  };
}
