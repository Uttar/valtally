import { DateInput } from './date-input.js';
import { defineMessages } from 'react-intl';
import {
  defaultJournalPreferences,
  journalColumnOrder,
  journalPageSizes,
} from './journal-preferences.js';
import { householdMessages } from './household-fields.js';
import { useEffect, type ReactNode } from 'react';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { AccountGroupContext } from './account-groups.js';
import { FormAlert } from './credential-form.js';
import { entryMessages } from './entry-picker.js';
import { localToday, periodRange, type Period } from './journal-period.js';
import { setupMessages } from './personal-setup.js';
import { referenceMessages } from './reference-management.js';
import { ServiceIcon } from './service-icon.js';
import { SearchableSelect } from './searchable-select.js';
import { useJournalWorkspace } from './use-journal-workspace.js';
import styles from './workspace.module.css';
export function JournalAccountPicker({
  model,
  embedded = false,
}: {
  readonly embedded?: boolean;
  readonly model: ReturnType<typeof useJournalWorkspace>;
}): ReactNode {
  const {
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
    favoritesOnly,
    money,
    accountPages,
    navigateManagement,
    accountGroup,
    setAccountGroup,
    setFavoritesOnly,
  } = model;
  useEffect(() => {
    if (embedded) {
      setAccountSearch('');
      setAccountPages([]);
    }
  }, [embedded, setAccountSearch, setAccountPages]);
  const choices = (
    <div
      className={styles[embedded ? 'accountFilterList' : 'accountDropdown']}
      data-account-picker={embedded ? '' : undefined}
      id={`${controlId}-account-choices`}
    >
      <label className={styles['field']}>
        <span className={styles['searchLabel']}>
          {
            // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Language-neutral layout spacing or separator.
            ' '
          }
          {intl.formatMessage(setupMessages.searchAccounts)}
        </span>
        <input
          ref={accountSearchRef}
          autoFocus={embedded}
          type="search"
          placeholder={intl.formatMessage(setupMessages.searchAccounts)}
          value={accountSearch}
          maxLength={120}
          onChange={(event) => {
            setAccountSearch(event.target.value);
            setAccountPages([]);
          }}
        />
      </label>
      <p className={styles['muted']}>{t('balanceScope')}</p>
      <button
        className={styles['accountButton']}
        aria-pressed={!filters.account_id}
        onClick={() => {
          update({ account_id: undefined });
          closeAccountPicker(true);
        }}
      >
        {t('allAccounts')}
      </button>
      <div className={styles['accountList']}>
        {accountsQuery.data?.accounts.map(({ account, balance }) => (
          <button
            className={styles['accountButton']}
            key={account.id}
            aria-pressed={filters.account_id === account.id}
            onClick={() => {
              update({ account_id: account.id });
              closeAccountPicker(true);
            }}
          >
            <ServiceIcon name={account.name} url={account.icon_url} />
            <bdi className={styles['accountName']} title={account.name}>
              {account.name}
            </bdi>
            <strong>
              <bdi>
                {money(
                  balance.presentation === 'amount_owed'
                    ? balance.natural_quantity
                    : balance.quantity,
                  balance.asset,
                  intl.locale,
                )}
              </bdi>
            </strong>
            {
              <span className={styles['accountMeta']}>
                {account.group_name ? <bdi>{account.group_name}</bdi> : null}
                {account.favorite ? (
                  <span>{intl.formatMessage(setupMessages.favorite)}</span>
                ) : null}
                <AccountGroupContext account={account} quantity={balance.quantity} />
              </span>
            }
          </button>
        ))}
      </div>
      {accountsQuery.data?.accounts.length === 0 ? (
        <p role="status">{intl.formatMessage(entryMessages.noMatches)}</p>
      ) : null}
      {accountsQuery.isPending ? <p role="status">{t('loading')}</p> : null}
      {accountsQuery.isError ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(accountsQuery.error))} />
          <button
            onClick={() => {
              void accountsQuery.refetch();
            }}
          >
            {t('retry')}
          </button>
        </>
      ) : null}
      {accountsQuery.data?.next_cursor || accountPages.length > 0 ? (
        <div className={styles['pagination']}>
          <button
            disabled={accountPages.length === 0}
            onClick={() => setAccountPages(accountPages.slice(0, -1))}
          >
            {t('previous')}
          </button>
          <button
            disabled={!accountsQuery.data?.next_cursor}
            onClick={() => {
              if (accountsQuery.data?.next_cursor)
                setAccountPages([...accountPages, accountsQuery.data.next_cursor]);
            }}
          >
            {t('next')}
          </button>
        </div>
      ) : null}
      <div className={styles['accountTools']}>
        <button type="button" onClick={() => navigateManagement('accounts')}>
          {intl.formatMessage(setupMessages.manage)}
        </button>
        <button type="button" onClick={() => navigateManagement('references')}>
          {intl.formatMessage(referenceMessages.manage)}
        </button>
      </div>
      <p className={styles['muted']}>{intl.formatMessage(setupMessages.allScope)}</p>
      <label className={styles['field']}>
        {intl.formatMessage(setupMessages.filterGroup)}
        <input
          value={accountGroup}
          maxLength={80}
          onChange={(event) => {
            setAccountGroup(event.target.value);
            setAccountPages([]);
          }}
        />
      </label>
      <label className={styles['checkboxField']}>
        <input
          type="checkbox"
          checked={favoritesOnly}
          onChange={(event) => {
            setFavoritesOnly(event.target.checked);
            setAccountPages([]);
          }}
        />
        {intl.formatMessage(setupMessages.favorites)}
      </label>
    </div>
  );
  if (embedded) return choices;
  return (
    <details
      className={styles['accountPicker']}
      ref={accountPickerRef}
      data-account-picker
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.currentTarget.open) {
          setAccountSearch('');
          setAccountPages([]);
          accountSearchRef.current?.focus({ preventScroll: true });
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.preventDefault();
          event.stopPropagation();
          closeAccountPicker(true);
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) closeAccountPicker();
      }}
    >
      <summary aria-controls={`${controlId}-account-choices`}>
        <span className={styles['searchLabel']}>{t('account')}</span>
        <bdi>{filters.account_id ? (accountLabel ?? filters.account_id) : t('allAccounts')}</bdi>
        <svg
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
      </summary>
      {choices}
    </details>
  );
}

export function JournalCategoryFilter({
  model,
}: {
  readonly model: ReturnType<typeof useJournalWorkspace>;
}): ReactNode {
  return <JournalReferencePicker model={model} kind="category" />;
}

export function JournalTagFilter({
  model,
}: {
  readonly model: ReturnType<typeof useJournalWorkspace>;
}): ReactNode {
  return <JournalReferencePicker model={model} kind="tag" />;
}

function JournalReferencePicker({
  model,
  kind,
}: {
  readonly model: ReturnType<typeof useJournalWorkspace>;
  readonly kind: 'category' | 'tag';
}): ReactNode {
  const category = kind === 'category';
  const { t, filters, update } = model;
  const selectedId = category ? filters.category_id : filters.tag_id;
  const options = category
    ? (model.categories?.categories.map((value) => ({
        id: value.id,
        name: value.path ?? value.name,
        category_name: value.name,
        ...(value.depth ? { depth: value.depth } : {}),
      })) ?? [])
    : (model.tagsPage?.tags ?? []);
  const selectedLabel = (category ? model.categoryOptions : model.tagOptions).find(
    (value) => value.id === selectedId,
  )?.name;
  const query = category ? model.categoryQuery : model.tagsQuery;
  return (
    <SearchableSelect
      name={category ? 'journal-category' : 'journal-tag'}
      label={t(category ? 'category' : 'tags')}
      showLabel={false}
      value={selectedId ?? ''}
      selectedLabel={selectedLabel}
      options={options}
      emptyLabel={t(category ? 'allCategories' : 'allTags')}
      search={category ? model.categorySearch : model.tagSearch}
      onSearch={(value) => {
        if (category) model.setCategorySearch(value);
        else model.setTagSearch(value);
      }}
      onChange={(id) => {
        if (category) {
          model.setSelectedCategory(model.categoryOptions.find((value) => value.id === id));
          update({ category_id: id || undefined });
          model.setCategorySearchQuery('');
        } else {
          model.setSelectedTag(model.tagOptions.find((value) => value.id === id));
          update({ tag_id: id || undefined });
          model.setTagSearchQuery('');
        }
      }}
      onEndReached={
        query.hasNextPage
          ? () => {
              void query.fetchNextPage({ cancelRefetch: false });
            }
          : undefined
      }
      loading={
        query.isFetching ||
        (category
          ? model.categorySearch !== model.categorySearchQuery
          : model.tagSearch !== model.tagSearchQuery)
      }
      error={
        query.isError ? (
          <>
            <FormAlert message={problemMessage(problemCodeOf(query.error))} />
            <button
              type="button"
              onClick={() => {
                if (query.isFetchNextPageError) void query.fetchNextPage({ cancelRefetch: false });
                else void query.refetch();
              }}
            >
              {t('retry')}
            </button>
          </>
        ) : undefined
      }
    />
  );
}

export function JournalPeriodControls({
  model,
}: {
  readonly model: ReturnType<typeof useJournalWorkspace>;
}): ReactNode {
  const {
    controlId,
    t,
    period,
    update,
    space,
    filterFrom,
    filterTo,
    movePeriod,
    invalidPeriod,
    intl,
  } = model;
  return (
    <div className={styles['periodControls']}>
      <div className={styles['periodSelection']}>
        <label className={styles['field']}>
          <span id={`${controlId}-period`}>{t('period')}</span>
          <select
            aria-labelledby={`${controlId}-period`}
            value={period}
            onChange={(event) => {
              const next = event.target.value as Period;
              update(
                {
                  from: undefined,
                  to: undefined,
                  ...periodRange(next, localToday(space.timezone)),
                },
                next,
              );
            }}
          >
            {(['all', 'day', 'week', 'month', 'quarter', 'year', 'custom'] as const).map(
              (value) => (
                <option key={value} value={value}>
                  {t(value)}
                </option>
              ),
            )}
          </select>
        </label>
        <button
          hidden={period === 'all'}
          className={styles['periodArrow']}
          aria-label={t('previousPeriod')}
          title={t('previousPeriod')}
          disabled={period === 'all' || !filterFrom || !filterTo}
          onClick={() => movePeriod(-1)}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            <path d="M15 5 8 12l7 7" />
          </svg>
        </button>
        <button
          hidden={period === 'all'}
          className={styles['periodArrow']}
          aria-label={t('nextPeriod')}
          title={t('nextPeriod')}
          disabled={period === 'all' || !filterFrom || !filterTo}
          onClick={() => movePeriod(1)}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            <path d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>
      {invalidPeriod ? (
        <p role="alert" id={`${controlId}-period-error`}>
          {intl.formatMessage({
            defaultMessage: 'The start date must be on or before the end date.',
            description: 'Journal date range validation while retaining both entered bounds.',
          })}
        </p>
      ) : null}
      {period !== 'all' ? (
        <div className={styles['dateRange']}>
          <DateInput
            fieldClassName={styles['field']}
            label={t('from')}
            type="date"
            aria-describedby={invalidPeriod ? `${controlId}-period-error` : undefined}
            aria-invalid={invalidPeriod || undefined}
            value={filterFrom ?? ''}
            onChange={(event) => {
              update({ from: event.target.value || undefined }, 'custom');
            }}
          />
          <DateInput
            fieldClassName={styles['field']}
            label={t('to')}
            type="date"
            aria-describedby={invalidPeriod ? `${controlId}-period-error` : undefined}
            aria-invalid={invalidPeriod || undefined}
            value={filterTo ?? ''}
            onChange={(event) => {
              update({ to: event.target.value || undefined }, 'custom');
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

export const journalDisplayMessages = defineMessages({
  orderHint: {
    defaultMessage: 'Columns from left to right',
    description: 'Ordered list of journal columns; arrows move one position.',
  },
  earlier: {
    defaultMessage: 'Move {column} earlier',
    description: 'Move the named column one position toward the start of the journal table.',
  },
  later: {
    defaultMessage: 'Move {column} later',
    description: 'Move the named column one position toward the end of the journal table.',
  },
  columns: { defaultMessage: 'Columns', description: 'Open the visible journal fields settings.' },
  pageSize: {
    defaultMessage: 'Transactions per page',
    description: 'Number of operations to request on each journal page.',
  },
  pageSizeCompact: {
    defaultMessage: 'Per page',
    description: 'Compact mobile caption for the number of journal operations per page.',
  },
  restore: {
    defaultMessage: 'Restore default columns',
    description: 'Reset journal field visibility and order without resetting filters or page size.',
  },
});
export function JournalDisplayControls({
  model,
  mode,
}: {
  readonly model: ReturnType<typeof useJournalWorkspace>;
  readonly mode?: 'columns' | 'pageSize';
}): ReactNode {
  const { intl, t, displayPreferences, setDisplayPreferences } = model;
  const order = displayPreferences.columnOrder ?? journalColumnOrder;
  return (
    <div className={styles['journalDisplayControls']}>
      {model.displayError ? (
        <FormAlert message={problemMessage(problemCodeOf(model.displayError))} />
      ) : null}
      {mode !== 'columns' ? (
        <label className={styles['pageSize']}>
          <span className={styles['pageSizeLabel']}>
            {intl.formatMessage(journalDisplayMessages.pageSize)}
          </span>
          <span className={styles['pageSizeCompact']} aria-hidden="true">
            {intl.formatMessage(journalDisplayMessages.pageSizeCompact)}
          </span>
          <select
            aria-label={intl.formatMessage(journalDisplayMessages.pageSize)}
            disabled={model.displayPending}
            value={displayPreferences.pageSize}
            onChange={(event) => setDisplayPreferences({ pageSize: Number(event.target.value) })}
          >
            {journalPageSizes.map((size) => (
              <option key={size} value={size}>
                {intl.formatNumber(size)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {mode !== 'pageSize' ? (
        <details
          className={styles['columnPicker']}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              event.currentTarget.open = false;
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus({ preventScroll: true });
            }
          }}
        >
          <summary>{intl.formatMessage(journalDisplayMessages.columns)}</summary>
          <div className={styles['columnChoices']}>
            <p className={styles['muted']}>
              {intl.formatMessage(journalDisplayMessages.orderHint)}
            </p>
            {order.map((column, index) => {
              const label =
                column === 'participant'
                  ? intl.formatMessage(householdMessages.participant)
                  : t(column);
              return (
                <div
                  key={column}
                  className={styles['columnChoice']}
                  data-column-choice={column}
                  tabIndex={-1}
                >
                  <label className={styles['checkboxField']}>
                    <input
                      type="checkbox"
                      checked={column === 'date' || displayPreferences.columns.includes(column)}
                      disabled={
                        model.displayPending ||
                        column === 'date' ||
                        (displayPreferences.columns.length === 1 &&
                          displayPreferences.columns.includes(column))
                      }
                      onChange={(event) => {
                        if (column === 'date') return;
                        event.currentTarget
                          .closest<HTMLElement>('[data-column-choice]')
                          ?.focus({ preventScroll: true });
                        setDisplayPreferences({
                          columns: event.target.checked
                            ? [...displayPreferences.columns, column]
                            : displayPreferences.columns.filter((value) => value !== column),
                        });
                      }}
                    />
                    {label}
                  </label>
                  {([-1, 1] as const).map((direction) => (
                    <button
                      key={direction}
                      type="button"
                      disabled={
                        model.displayPending ||
                        index + direction < 0 ||
                        index + direction >= order.length
                      }
                      aria-label={intl.formatMessage(
                        journalDisplayMessages[direction < 0 ? 'earlier' : 'later'],
                        { column: label },
                      )}
                      title={intl.formatMessage(
                        journalDisplayMessages[direction < 0 ? 'earlier' : 'later'],
                        { column: label },
                      )}
                      onClick={(event) => {
                        const next = index + direction;
                        if (next < 0 || next >= order.length) return;
                        // Keep keyboard focus visible even when this move disables an endpoint button.
                        event.currentTarget
                          .closest<HTMLElement>('[data-column-choice]')
                          ?.focus({ preventScroll: true });
                        const reordered = [...order];
                        [reordered[index], reordered[next]] = [order[next]!, column];
                        setDisplayPreferences({ columnOrder: reordered });
                      }}
                    >
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        aria-hidden="true"
                      >
                        <path d={direction < 0 ? 'm6 14 6-6 6 6' : 'm6 10 6 6 6-6'} />
                      </svg>
                    </button>
                  ))}
                </div>
              );
            })}
            <button
              type="button"
              aria-disabled={model.displayPending}
              onClick={() => {
                if (!model.displayPending)
                  setDisplayPreferences({
                    columns: defaultJournalPreferences().columns,
                    columnOrder: [...journalColumnOrder],
                  });
              }}
            >
              {intl.formatMessage(journalDisplayMessages.restore)}
            </button>
          </div>
        </details>
      ) : null}
    </div>
  );
}
