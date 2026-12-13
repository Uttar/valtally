import { DraftPluginBoundary } from '../plugins/draft-boundary.js';
import { PluginSlot } from '../plugins/slot.js';
import { useDemoReadOnly } from '../auth/session.js';
import { useSearchParams } from 'react-router';
import { JournalDays, canBulkEdit } from './journal-days.js';
import {
  JournalColumnFilter,
  isColumnFiltered,
  type FilterColumn,
} from './journal-column-filters.js';
import { journalColumns } from './journal-preferences.js';
import { householdMessages } from './household-fields.js';
import { dailyMessages as dm } from './journal-days-messages.js';
import { Overview } from './overview.js';
import { overviewMessages } from './overview-messages.js';
import { JournalBulkEdit, bulkMessages } from './journal-bulk.js';
import { JournalBulkDelete, deletionMessages } from './journal-bulk-delete.js';
import { canDeleteOperation } from './journal-deletion.js';
import { workflowMessages } from '../plugins/enable-banking/review-summary.js';
import { IntegrationJournal } from '../plugins/integrations/journal.js';
import { integrationMessages } from '../plugins/integrations/messages.js';
import { usePluginEnabled } from '../plugins/provider.js';
import { bundledApps, type WorkspaceView } from '../plugins/bundled.js';
import { JournalDisplayControls } from './journal-filters.js';
import { JournalActiveFilters } from './journal-active-filters.js';
import { JournalExport, journalExportMessages } from './journal-export.js';
import { PluginBoundary } from '../plugins/provider.js';

import { HouseholdManagement } from './household-management.js';
import { HouseholdFilters } from './household-fields.js';

import { ReferenceManagement } from './reference-management.js';
import { ManagementNavigation } from './management-page.js';
import { AccountsWorkspace } from './accounts-workspace.js';
import { WorkspaceNavigation } from './workspace-navigation.js';
import { accountReturnReducer, returningAccountContext, setupMessages } from './personal-setup.js';
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { FormAlert } from './credential-form.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { SignedInPanel } from './signed-in.js';
import { SummaryAmount } from './display-money.js';
import { PageHeading } from './page-heading.js';
import { JournalDetails } from './journal-details.js';
import { QuickEntry } from './quick-entry.js';
import { displayDate } from './journal-period.js';
import { messages } from './workspace-messages.js';
import {
  useJournalWorkspace,
  money as summaryMoney,
  type JournalWorkspaceProps,
} from './use-journal-workspace.js';
import { accountGroupMessages } from './account-groups.js';
import styles from './workspace.module.css';

export function JournalWorkspace(props: JournalWorkspaceProps): ReactNode {
  const model = useJournalWorkspace(props);

  const {
    controlId,
    t,
    filters,
    accountLabel,
    intl,
    update,
    accountsQuery,
    space,
    navigateManagement,
    categoryOptions,
    tagOptions,
    setEntry,
    home,
    filterToggleRef,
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
    management,
    managementLocation,
    navigateView,
    refresh,
    pluginView,
    managementLauncher,
    showHome,
    setHome,
    setFilters,
    reportMemory,
    selectedCategory,
    selectedTag,
    layout,
    entry,
    detail,
  } = model;

  const addButtonRef = useRef<HTMLButtonElement>(null);
  const entryWasOpen = useRef(entry);
  useLayoutEffect(() => {
    // Switching between the header and mobile navigation replaces the dialog opener.
    if (entryWasOpen.current && !entry && document.activeElement === document.body) {
      addButtonRef.current?.focus();
    }
    entryWasOpen.current = entry;
  }, [entry]);

  const summaryRegion = useRef<HTMLDivElement>(null);
  const [summaryHeight, setSummaryHeight] = useState<number>();
  useEffect(() => {
    const region = summaryRegion.current;
    if (!region || !journal) return;
    const measure = () => setSummaryHeight(region.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(region);
    return () => observer.disconnect();
  }, [journal, layout]);
  const summaryPanel = (content: ReactNode) => (
    <div
      ref={summaryRegion}
      className={styles['summaryRegion']}
      data-workspace-region="summary"
      style={
        !journal && query.isFetching && summaryHeight ? { minBlockSize: summaryHeight } : undefined
      }
    >
      {content}
    </div>
  );

  const [bulkSelection, setBulkSelection] = useState(new Set<string>());
  const [accountReturn, dispatchAccountReturn] = useReducer(accountReturnReducer, undefined);
  const accountContext = accountReturn?.spaceId === space.id ? accountReturn.context : undefined;
  const restoredAccountContext = returningAccountContext(accountReturn, space.id);
  useEffect(() => {
    if (management === 'accounts' && restoredAccountContext)
      dispatchAccountReturn({ type: 'clear' });
  }, [management, restoredAccountContext]);
  const [bulkOperations, setBulkOperations] = useState<typeof visibleOperations>();
  const [deleteOperations, setDeleteOperations] = useState<typeof visibleOperations>();
  const readOnly = useDemoReadOnly();
  const eligibleBulk = readOnly ? [] : visibleOperations.filter(canDeleteOperation);
  const selectedBulk = eligibleBulk.filter((o) => bulkSelection.has(o.id));
  const pageIdentity = visibleOperations.map((o) => o.id + ':' + o.revision_id).join(',');

  const toggleBulk = (id: string, selected: boolean) =>
    setBulkSelection((old) => {
      const next = new Set(old);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });
  const banking = usePluginEnabled('enable-banking');
  const cryptoEnabled = usePluginEnabled('crypto');
  const integrations = !readOnly && (banking || cryptoEnabled);
  const [params, setParams] = useSearchParams();
  const reviewBank = !readOnly && ['bank', 'crypto', 'all'].includes(params.get('review') ?? '');
  const setReviewBank = (value: boolean) => {
    const next = new URLSearchParams(params);
    if (value) next.set('review', 'all');
    else next.delete('review');
    setParams(next);
  };
  const selectionIdentity = JSON.stringify([space.id, filters, cursors, reviewBank, pageIdentity]);
  useEffect(() => setBulkSelection(new Set()), [selectionIdentity]);
  const { columnFilter, setColumnFilter } = model;
  const filterColumn = columnFilter?.column;
  const filterPanelId = `${controlId}-column-filter`;
  const openColumnFilter = (column: FilterColumn, anchor: HTMLElement) => {
    setColumnFilter((current) => (current?.anchor === anchor ? undefined : { column, anchor }));
  };
  const filterControls = (
    <>
      <div className={styles['columnFilterShortcuts']}>
        {journalColumns.map((column) => (
          <button
            key={column}
            type="button"
            aria-pressed={isColumnFiltered(column, filters)}
            onClick={(event) => openColumnFilter(column, event.currentTarget)}
            aria-expanded={filterColumn === column}
            aria-controls={filterColumn === column ? filterPanelId : undefined}
          >
            {column === 'participant'
              ? intl.formatMessage(householdMessages.participant)
              : t(column)}
          </button>
        ))}
      </div>
      <div className={styles['filters']}>
        <label className={styles['field']}>
          {t('state')}
          <select
            value={filters.state ?? 'posted'}
            onChange={(event) => update({ state: event.target.value as 'posted' | 'deleted' })}
          >
            <option value="posted">{t('posted')}</option>
            <option value="deleted">{t('deleted')}</option>
          </select>
        </label>
        <HouseholdFilters spaceId={space.id} value={filters} onChange={update} />
      </div>
    </>
  );
  const addOperationButton = readOnly ? null : (
    <button
      ref={addButtonRef}
      className={`${styles['primary']} ${styles['addOperation']}`}
      onClick={() => setEntry(true)}
      aria-label={t('add')}
    >
      <span className={styles['addLabel']}>{t('add')}</span>
      <span className={styles['addIcon']} aria-hidden="true">
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M12 4v16 M4 12h16" />
        </svg>
      </span>
    </button>
  );
  const headingAdd = model.mobile ? null : addOperationButton;
  const dailyView = !management && !pluginView;
  const regions = {
    filters: (
      <div className={styles['filterGroup']}>
        <div className={styles['journalToolbar']}>
          <label className={styles['field']}>
            <span className={styles['searchLabel']}> {t('search')}</span>
            <input
              type="search"
              placeholder={t('search')}
              maxLength={200}
              value={filters.search ?? ''}
              onChange={(event) => {
                update({ search: event.target.value || undefined });
              }}
            />
          </label>
          <button
            type="button"
            className={styles['periodButton']}
            onClick={(event) => openColumnFilter('date', event.currentTarget)}
            aria-expanded={filterColumn === 'date'}
            aria-controls={filterColumn === 'date' ? filterPanelId : undefined}
            aria-label={t('period')}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <path d="M4 5h16v16H4V5Zm3-3v6m10-6v6M4 10h16" />
            </svg>
            <span>
              {filters.from && filters.to && !model.invalidPeriod
                ? intl.formatDateTimeRange(
                    new Date(`${filters.from}T00:00:00Z`),
                    new Date(`${filters.to}T00:00:00Z`),
                    { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' },
                  )
                : t(model.period)}
            </span>
          </button>
          {!home ? (
            <button
              type="button"
              className={styles['filterToggle']}
              ref={filterToggleRef}
              aria-expanded={filtersOpen}
              aria-controls={`${controlId}-advanced-filters`}
              onClick={() => setFiltersOpen(!filtersOpen)}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <path d="M4 7h16M4 17h16" />
                <circle cx="9" cy="7" r="2" />
                <circle cx="15" cy="17" r="2" />
              </svg>
              {at('filters')}
              <svg
                className={styles['filterChevron']}
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          ) : null}
          <JournalDisplayControls model={model} mode="columns" />
        </div>
        {activeFilterCount > 0 ? <JournalActiveFilters model={model} /> : null}
        {accountContext && filters.account_id === accountContext.detailId ? (
          <button
            type="button"
            onClick={() => {
              dispatchAccountReturn({ type: 'return' });
              navigateManagement('accounts');
            }}
          >
            {intl.formatMessage(setupMessages.returnAccount)}
          </button>
        ) : null}
        <details>
          <summary>{intl.formatMessage(journalExportMessages.title)}</summary>
          <JournalExport
            spaceId={space.id}
            selection={{ ...filters, include_subcategories: !!filters.category_id }}
          />
        </details>
        <div
          id={`${controlId}-advanced-filters`}
          className={styles['journalAdvanced']}
          hidden={home || !filtersOpen}
        >
          {filtersOpen && !home ? filterControls : null}
        </div>
      </div>
    ),
    summary: (
      <>
        {journal && selectedSummary ? (
          <section className={styles['periodTotals']}>
            <div className={styles['summaryDisclosure']}>
              <div className={styles['summaryCards']}>
                {(['closing', 'income', 'expense'] as const).map((metric) => (
                  <section className={styles['summaryCard']} key={metric} data-metric={metric}>
                    <h3>{intl.formatMessage(dm[metric])}</h3>
                    {(selectedSummary ? [selectedSummary] : []).map((total) => (
                      <div
                        className={styles['summaryAmount']}
                        key={total.asset.id}
                        data-asset-id={total.asset.id}
                      >
                        <SummaryAmount>
                          <bdi>{summaryMoney(total[metric], total.asset, intl.locale)}</bdi>
                        </SummaryAmount>
                      </div>
                    ))}
                    {metric === 'closing' && filters.account_id
                      ? journal.summary
                          .filter((total) => total.asset.id !== selectedSummary.asset.id)
                          .map((total) => (
                            <div
                              className={styles['summaryNativeAmount']}
                              key={total.asset.id}
                              data-account-currency-balance={total.asset.id}
                            >
                              <SummaryAmount>
                                <bdi>{summaryMoney(total.closing, total.asset, intl.locale)}</bdi>
                              </SummaryAmount>
                              <span>{intl.formatMessage(dm.accountCurrency)}</span>
                            </div>
                          ))
                      : null}
                    <small>
                      {intl.formatMessage(
                        metric === 'closing'
                          ? filters.account_id
                            ? dm.accountsScope
                            : accountGroupMessages.cashScope
                          : filters.budget_id || filters.budget_category_id
                            ? dm.fullOperations
                            : dm.filtersScope,
                      )}
                    </small>
                  </section>
                ))}
              </div>
              {!selectedSummary.valuation_complete ? (
                <p role="status" className={styles['muted']}>
                  {intl.formatMessage(accountGroupMessages.partial)}
                </p>
              ) : null}
              <p className={styles['muted']}>
                {intl.formatMessage(dm.summaryScope, {
                  account: filters.account_id ? accountLabel : t('allAccounts'),
                  accountLabel: (chunks) => <bdi>{chunks}</bdi>,
                  from: filters.from ? displayDate(filters.from, intl.locale) : t('all'),
                  to: filters.to ? displayDate(filters.to, intl.locale) : '',
                  hasEnd: String(!!filters.to),
                })}
              </p>
            </div>
          </section>
        ) : journal ? (
          <section className={styles['periodTotals']}>
            <p>{t('noAccounts')}</p>
            <button type="button" onClick={() => navigateManagement('accounts')}>
              {t('accounts')}
            </button>
          </section>
        ) : query.isFetching ? (
          <p role="status">{t('loading')}</p>
        ) : null}
      </>
    ),
    journal: (
      <>
        {selectedBulk.length ? (
          <div
            className={styles['selectionBar']}
            role="region"
            aria-label={intl.formatMessage(dm.selected, { count: selectedBulk.length })}
          >
            <span>{intl.formatMessage(dm.selected, { count: selectedBulk.length })}</span>
            <button
              disabled={!selectedBulk.every(canBulkEdit)}
              onClick={() => setBulkOperations([...selectedBulk])}
            >
              {intl.formatMessage(bulkMessages.edit, { count: selectedBulk.length })}
            </button>
            <button
              className={styles['dangerAction']}
              onClick={() => setDeleteOperations([...selectedBulk])}
            >
              {intl.formatMessage(deletionMessages.selected, { count: selectedBulk.length })}
            </button>
            <button onClick={() => setBulkSelection(new Set())}>
              {intl.formatMessage(bulkMessages.clear)}
            </button>
          </div>
        ) : null}
        {query.isFetching ? (
          <p role="status" className={styles['journalLoading']}>
            {t('loading')}
          </p>
        ) : null}
        {query.isError ? (
          <>
            <FormAlert
              message={
                ['internal_error', 'unexpected'].includes(problemCodeOf(query.error))
                  ? dm.loadFailed
                  : problemMessage(problemCodeOf(query.error))
              }
            />
            <button
              onClick={() => {
                if (problemCodeOf(query.error) === 'precondition_failed')
                  void refresh().catch(() => undefined);
                else void query.refetch();
              }}
            >
              {t('retry')}
            </button>
          </>
        ) : null}
        <JournalDays
          operations={visibleOperations}
          columns={model.displayPreferences.columns}
          columnOrder={model.displayPreferences.columnOrder}
          filterColumn={filterColumn}
          filterPanelId={filterPanelId}
          filters={filters}
          onFilter={openColumnFilter}
          onSelectPage={(selected) =>
            setBulkSelection(new Set(selected ? eligibleBulk.map((o) => o.id) : []))
          }
          selected={bulkSelection}
          onSelect={toggleBulk}
          onOpen={setDetail}
        />
        {journal?.operations.length === 0 ? (
          <div className={styles['journalEmpty']}>
            <p>{activeFilterCount ? intl.formatMessage(dm.noMatches) : t('empty')}</p>
            {activeFilterCount ? <button onClick={clearFilters}>{t('clearFilters')}</button> : null}
          </div>
        ) : null}
        <nav
          className={`${styles['pagination']} ${styles['journalFooter']}`}
          aria-label={t('journal')}
        >
          <JournalDisplayControls model={model} mode="pageSize" />
          <span
            className={styles['shownCount']}
            role="status"
            aria-atomic="true"
            aria-busy={query.isFetching}
          >
            {intl.formatMessage(dm.shown, { count: visibleOperations.length })}
          </span>
          <div className={styles['journalPaging']}>
            <button
              aria-label={t('previous')}
              disabled={cursors.length === 0 || query.isFetching}
              onClick={() => setCursors(cursors.slice(0, -1))}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <path d="m15 5-7 7 7 7" />
              </svg>
            </button>
            <span>{intl.formatMessage(messages.page, { number: cursors.length + 1 })}</span>
            <button
              aria-label={t('next')}
              disabled={!journal?.next_cursor || query.isFetching}
              onClick={() => {
                if (journal?.next_cursor) setCursors([...cursors, journal.next_cursor]);
              }}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <path d="m9 5 7 7-7 7" />
              </svg>
            </button>
          </div>
        </nav>
      </>
    ),
  };
  const mainPanel = home ? (
    <Overview
      key={space.id}
      space={space}
      addButtonRef={addButtonRef}
      onAdd={model.mobile ? undefined : () => setEntry(true)}
      onOperation={setDetail}
      onJournal={(selection) =>
        setFilters(selection, selection.from || selection.to ? 'custom' : 'all')
      }
    />
  ) : (
    <>
      <section
        className={`${styles['main']} ${styles['journalPage']}`}
        data-daily-journal
        aria-labelledby="journal-title"
      >
        <PageHeading id="journal-title" title={t('journal')} actions={headingAdd} />
        {filters.uncategorized !== undefined ||
        filters.exclude_category_ids ||
        filters.include_transfer_fees ? (
          <p className={styles['activeFilters']}>
            <span>{intl.formatMessage(overviewMessages.journalSelection)}</span>
            {filters.uncategorized === true ? (
              <span>{intl.formatMessage(overviewMessages.uncategorized)}</span>
            ) : null}
            {filters.exclude_category_ids ? (
              <span>{intl.formatMessage(overviewMessages.otherSelection)}</span>
            ) : null}
            {filters.include_transfer_fees ? (
              <span>{intl.formatMessage(overviewMessages.feesIncluded)}</span>
            ) : null}
          </p>
        ) : null}
        {!home && integrations ? (
          <div className={styles['journalTabs']} role="group" aria-label={t('state')}>
            <button type="button" aria-pressed={!reviewBank} onClick={() => setReviewBank(false)}>
              {intl.formatMessage(workflowMessages.posted)}
            </button>
            <button type="button" aria-pressed={reviewBank} onClick={() => setReviewBank(true)}>
              {intl.formatMessage(integrationMessages.review)}
            </button>
          </div>
        ) : null}
        {integrations && reviewBank ? (
          <p className={styles['muted']}>{intl.formatMessage(dm.reviewScope)}</p>
        ) : null}
        {!home && integrations && reviewBank ? (
          <IntegrationJournal space={space} onSaved={refresh} />
        ) : (
          <>
            <PluginSlot
              spaceId={space.id}
              surface="journal"
              openJournal={(search) => model.searchPosted(search)}
            />
            {layout.id === 'summary-first' ? summaryPanel(regions.summary) : null}
            <div className={styles['journalSurface']}>
              {filters.budget_id || filters.budget_category_id ? (
                <p className={styles['budgetScope']}>{intl.formatMessage(dm.budgetScope)}</p>
              ) : null}
              <div data-workspace-region="filters">{regions.filters}</div>
              <div data-workspace-region="journal">{regions.journal}</div>
              {layout.id !== 'summary-first' ? summaryPanel(regions.summary) : null}
            </div>
          </>
        )}
      </section>
    </>
  );
  // The host adapts only the selected workspace to the journal's navigation and draft owners.
  const workspaces = {
    debts: () => (
      <bundledApps.debts.Workspace
        key={space.id}
        space={space}
        onSaved={refresh}
        onOperation={setDetail}
        onHistory={(id) => {
          setFilters({ account_id: id, order: 'desc' }, 'all');
        }}
      />
    ),
    calendar: () => (
      <bundledApps.calendar.Workspace
        key={space.id + managementLocation.search}
        space={space}
        onSaved={refresh}
        onJournal={(date, accountId) => {
          setFilters({ account_id: accountId, from: date, to: date, order: 'desc' }, 'day');
        }}
      />
    ),
    budgets: () => (
      <bundledApps.budgets.Workspace
        key={space.id}
        space={space}
        onSaved={refresh}
        onJournal={(scope, from, to) =>
          setFilters(
            {
              ...scope,
              from,
              to,
              state: 'posted',
              ...(scope.kind === 'expense' ? { include_transfer_fees: true } : {}),
              order: 'desc',
            },
            'custom',
          )
        }
      />
    ),
    reports: () => (
      <bundledApps.reports.Workspace
        key={space.id}
        memory={reportMemory}
        space={space}
        selection={filters}
        onOperation={setDetail}
        initialReferences={{
          account: filters.account_id
            ? {
                id: filters.account_id,
                name:
                  accountLabel ??
                  accountsQuery.data?.accounts.find((row) => row.account.id === filters.account_id)
                    ?.account.name ??
                  t('accounts'),
              }
            : undefined,
          category:
            selectedCategory ?? categoryOptions.find((row) => row.id === filters.category_id),
          tag: selectedTag ?? tagOptions.find((row) => row.id === filters.tag_id),
        }}
      />
    ),
  } satisfies Record<WorkspaceView, () => ReactNode>;
  const renderWorkspace = pluginView ? workspaces[pluginView] : undefined;
  const managementContent = management ? (
    <ManagementNavigation
      key={managementLocation.key}
      value={{
        section: management,
        navigate: navigateManagement,
      }}
    >
      {management === 'household' || management === 'fields' ? (
        <HouseholdManagement
          key={management}
          mode={management === 'fields' ? 'fields' : 'family'}
          space={space}
          onClose={() => navigateView()}
          onSaved={refresh}
        />
      ) : management === 'property' ? (
        <DraftPluginBoundary id={bundledApps.property.id}>
          {(active) => (
            <bundledApps.property.Workspace
              active={active}
              space={space}
              onClose={() => navigateView()}
            />
          )}
        </DraftPluginBoundary>
      ) : management === 'references' ? (
        <ReferenceManagement space={space} onClose={() => navigateView()} onSaved={refresh} />
      ) : (
        <AccountsWorkspace
          space={space}
          initialGrouping={management === 'services' ? 'wallets' : 'groups'}
          onClose={() => navigateView()}
          onSaved={refresh}
          initialContext={restoredAccountContext}
          onJournal={(accountId, context) => {
            dispatchAccountReturn({ type: 'remember', spaceId: space.id, context });
            setFilters({ account_id: accountId, order: 'desc' }, 'all');
          }}
        />
      )}
    </ManagementNavigation>
  ) : null;
  return (
    <div className={styles['workspace']}>
      <SignedInPanel
        heading="Valtally"
        destination="settings"
        mobileAction={model.mobile && dailyView ? addOperationButton : null}
        wide
        navigation={
          <WorkspaceNavigation
            active={management ? 'accounts' : (pluginView ?? (home ? 'home' : 'journal'))}
            accountsRef={managementLauncher}
            onNavigate={(section) => {
              dispatchAccountReturn({ type: 'clear' });
              if (section === 'accounts') navigateManagement('accounts');
              else if (section === 'home') showHome();
              else if (section === 'journal') setHome(false);
              else navigateView(section);
            }}
          />
        }
      >
        {managementContent}
        {dailyView ? (
          <div className={`${styles['layout']} ${styles['toolbarLayout']}`}>{mainPanel}</div>
        ) : null}
        {pluginView && renderWorkspace ? (
          <PluginBoundary
            id={bundledApps[pluginView].id}
            fallbackShell={(content) => (
              <>
                <PageHeading title={intl.formatMessage(bundledApps[pluginView].title)} />
                {content}
              </>
            )}
          >
            {renderWorkspace()}
          </PluginBoundary>
        ) : null}
        {bulkOperations ? (
          <JournalBulkEdit
            spaceId={space.id}
            operations={bulkOperations}
            onSaved={refresh}
            onClose={() => {
              setBulkOperations(undefined);
              setBulkSelection(new Set());
              void refresh();
            }}
          />
        ) : null}
        {deleteOperations ? (
          <JournalBulkDelete
            spaceId={space.id}
            operations={deleteOperations}
            onSaved={refresh}
            onClose={() => {
              setDeleteOperations(undefined);
              setBulkSelection(new Set());
              void refresh().catch(() => undefined);
            }}
          />
        ) : null}
        {columnFilter ? (
          <JournalColumnFilter
            key={filterColumn}
            model={model}
            column={columnFilter.column}
            anchor={columnFilter.anchor}
            id={filterPanelId}
            onClose={(restoreFocus = true) => {
              if (restoreFocus && columnFilter.anchor.isConnected)
                columnFilter.anchor.focus({ preventScroll: true });
              setColumnFilter(undefined);
            }}
          />
        ) : null}
        {!readOnly && entry ? (
          <QuickEntry
            space={space}
            initialAccountId={filters.account_id}
            onClose={() => setEntry(false)}
            onSaved={refresh}
          />
        ) : null}
        {detail ? (
          <JournalDetails
            key={detail.id}
            openInEditor
            space={space}
            entry={detail}
            onClose={() => setDetail(undefined)}
            onSaved={refresh}
          />
        ) : null}
      </SignedInPanel>
    </div>
  );
}
export { money } from './use-journal-workspace.js';
