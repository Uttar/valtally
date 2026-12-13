import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { listAssets, type ListJournalParams } from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { MoneyField, formatExactDecimal, parseExactMoneyInput } from '../i18n/money.js';
import { FormAlert } from './credential-form.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { JournalFilterPanel } from './journal-filter-panel.js';
import { SearchableSelect } from './searchable-select.js';
import { householdMessages, useHousehold } from './household-fields.js';
import {
  JournalAccountPicker,
  JournalCategoryFilter,
  JournalPeriodControls,
  JournalTagFilter,
} from './journal-filters.js';
import { type JournalColumn } from './journal-preferences.js';
import { type useJournalWorkspace } from './use-journal-workspace.js';
import { assetDesignation } from './personal-setup.js';
import styles from './workspace.module.css';

export type FilterColumn = JournalColumn | 'date';
export const columnMessages = defineMessages({
  filter: { defaultMessage: 'Filter: {column}', description: 'Open a journal column filter.' },
  operation: {
    defaultMessage: 'Transaction',
    description: 'Journal category and operation title column.',
  },
  apply: {
    defaultMessage: 'Apply filter',
    description: 'Apply the drafted journal column restriction.',
  },
  clear: {
    defaultMessage: 'Clear this filter',
    description: 'Remove only the open column restriction.',
  },
  immediate: {
    defaultMessage: 'Changes apply immediately.',
    description: 'Journal choices update the table without an Apply action.',
  },
  active: {
    defaultMessage: 'Filter applied',
    description: 'Accessible description of a journal header with an active restriction.',
  },
  contains: {
    defaultMessage: 'Contains text',
    description: 'Case-insensitive literal substring filter.',
  },
  minimum: {
    defaultMessage: 'Minimum amount',
    description: 'Inclusive minimum absolute original amount.',
  },
  maximum: {
    defaultMessage: 'Maximum amount',
    description: 'Inclusive maximum absolute original amount.',
  },
  currency: {
    defaultMessage: 'Currency',
    description: 'Original asset used by an exact amount filter.',
  },
  allCurrencies: {
    defaultMessage: 'All currencies',
    description: 'No restriction on operation asset.',
  },
  amountHint: {
    defaultMessage:
      'Use positive amounts in the selected currency. For transfers, any matching account amount is included.',
    description: 'Explain absolute original net account-leg filtering without currency conversion.',
  },
  rangeError: {
    defaultMessage: 'Enter positive amounts with the minimum no greater than the maximum.',
    description: 'Invalid journal amount interval.',
  },
  scroll: {
    defaultMessage: 'Swipe to see more columns',
    description: 'Phone hint for the contained journal table scroll region.',
  },
});
const columnKeys: Record<FilterColumn, readonly (keyof ListJournalParams)[]> = {
  date: ['from', 'to'],
  category: ['category_id', 'uncategorized', 'exclude_category_ids'],
  type: ['kind'],
  merchant: ['merchant'],
  comment: ['comment'],
  participant: ['participant_id'],
  tags: ['tag', 'tag_id'],
  accounts: ['account_id'],
  amount: ['asset_id', 'amount_min', 'amount_max'],
};
export function isColumnFiltered(column: FilterColumn, filters: ListJournalParams): boolean {
  return columnKeys[column].some((key) => filters[key] !== undefined && filters[key] !== '');
}
export function JournalColumnFilter({
  model,
  column,
  anchor,
  id,
  onClose,
}: {
  model: ReturnType<typeof useJournalWorkspace>;
  column: FilterColumn;
  anchor: HTMLElement;
  id: string;
  onClose: (restoreFocus?: boolean) => void;
}) {
  const { intl, t, filters, update } = model;
  const label =
    column === 'participant'
      ? intl.formatMessage(householdMessages.participant)
      : column === 'date'
        ? t('date')
        : column === 'category'
          ? intl.formatMessage(columnMessages.operation)
          : t(column);
  return (
    <JournalFilterPanel
      anchor={anchor}
      id={id}
      title={label}
      compact={
        column === 'type' ||
        column === 'participant' ||
        column === 'merchant' ||
        column === 'comment'
      }
      onClose={onClose}
    >
      <div className={styles['columnFilterBody']}>
        {column === 'date' ? (
          <>
            <JournalPeriodControls model={model} />
            <label className={styles['field']}>
              <span id={`${id}-order`}>{t('order')}</span>
              <select
                aria-labelledby={`${id}-order`}
                value={filters.order ?? 'desc'}
                onChange={(e) => update({ order: e.target.value as 'asc' | 'desc' })}
              >
                <option value="desc">{t('desc')}</option>
                <option value="asc">{t('asc')}</option>
              </select>
            </label>
          </>
        ) : null}
        {column === 'category' ? <JournalCategoryFilter model={model} /> : null}
        {column === 'tags' ? <JournalTagFilter model={model} /> : null}
        {column === 'accounts' ? <JournalAccountPicker model={model} embedded /> : null}
        {column === 'participant' ? <ParticipantFilter model={model} /> : null}
        {column === 'type' ? (
          <label className={styles['field']}>
            <span className={styles['srOnly']}>{t('type')}</span>
            <select
              value={filters.kind ?? ''}
              onChange={(e) =>
                update({ kind: (e.target.value || undefined) as ListJournalParams['kind'] })
              }
            >
              <option value="">{t('allTypes')}</option>
              {(['opening', 'expense', 'income', 'transfer'] as const).map((kind) => (
                <option key={kind} value={kind}>
                  {t(kind)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {column === 'merchant' || column === 'comment' ? (
          <TextFilter key={column} model={model} column={column} onClose={onClose} />
        ) : null}
        {column === 'amount' ? <AmountFilter model={model} onClose={onClose} /> : null}
        {column !== 'amount' && column !== 'merchant' && column !== 'comment' ? (
          <p className={styles['filterApplyHint']}>
            {intl.formatMessage(columnMessages.immediate)}
          </p>
        ) : null}
        <button
          type="button"
          className={styles['filterClear']}
          onClick={() => {
            update(
              Object.fromEntries(columnKeys[column].map((key) => [key, undefined])),
              column === 'date' ? 'all' : model.period,
            );
            onClose();
          }}
        >
          {intl.formatMessage(columnMessages.clear)}
        </button>
      </div>
    </JournalFilterPanel>
  );
}
function ParticipantFilter({ model }: { model: ReturnType<typeof useJournalWorkspace> }) {
  const query = useHousehold(model.space.id);
  return (
    <>
      <SearchableSelect
        name="journal-participant"
        label={model.intl.formatMessage(householdMessages.participant)}
        showLabel={false}
        value={model.filters.participant_id ?? ''}
        options={query.data?.people ?? []}
        emptyLabel={model.intl.formatMessage(householdMessages.allPeople)}
        loading={query.isFetching}
        onChange={(id) => model.update({ participant_id: id || undefined })}
      />
      {query.isError ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(query.error))} />
          <button type="button" onClick={() => void query.refetch()}>
            {model.t('retry')}
          </button>
        </>
      ) : null}
    </>
  );
}
function TextFilter({
  model,
  column,
  onClose,
}: {
  model: ReturnType<typeof useJournalWorkspace>;
  column: 'merchant' | 'comment';
  onClose: () => void;
}) {
  const [value, setValue] = useState(model.filters[column] ?? '');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        model.update({ [column]: value || undefined });
        onClose();
      }}
    >
      <label className={styles['field']}>
        {model.intl.formatMessage(columnMessages.contains)}
        <input
          autoFocus
          type="search"
          maxLength={200}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <button className={styles['primary']} type="submit">
        {model.intl.formatMessage(columnMessages.apply)}
      </button>
    </form>
  );
}
export function useJournalFilterAssets(
  model: ReturnType<typeof useJournalWorkspace>,
  enabled = true,
) {
  const { space } = model;
  const query = useInfiniteQuery({
    queryKey: spaceQueryKey(space.id, 'journal-filter-assets'),
    initialPageParam: undefined as string | undefined,
    retry: false,
    enabled,
    queryFn: async ({ pageParam, signal }) => {
      const result = await listAssets(
        space.id,
        { limit: '50', ...(pageParam ? { cursor: pageParam } : {}) },
        { signal },
      );
      if (result.status !== 200) throw new Error('assets unavailable');
      return result.data;
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const assets = [
    ...new Map(
      [
        space.base_asset,
        ...(model.journal?.summary.map((s) => s.asset) ?? []),
        ...(query.data?.pages.flatMap((page) => page.assets) ?? []),
      ].map((asset) => [asset.id, asset]),
    ).values(),
  ];
  return { query, assets };
}

function AmountFilter({
  model,
  onClose,
}: {
  model: ReturnType<typeof useJournalWorkspace>;
  onClose: () => void;
}) {
  const { filters } = model;
  const intl = useIntl();
  const [assetId, setAssetId] = useState(filters.asset_id ?? '');
  const [minimum, setMinimum] = useState(
    filters.amount_min === undefined ? '' : formatExactDecimal(filters.amount_min, intl.locale),
  );
  const [maximum, setMaximum] = useState(
    filters.amount_max === undefined ? '' : formatExactDecimal(filters.amount_max, intl.locale),
  );
  const { query, assets } = useJournalFilterAssets(model);
  const asset = assets.find((asset) => asset.id === assetId);
  const min = minimum
    ? parseExactMoneyInput(minimum, intl.locale, asset?.decimal_places ?? 0)
    : undefined;
  const max = maximum
    ? parseExactMoneyInput(maximum, intl.locale, asset?.decimal_places ?? 0)
    : undefined;
  const atoms = (value: string) => {
    const [integer = '0', fraction = ''] = value.split('.');
    return BigInt(integer + fraction.padEnd(asset?.decimal_places ?? 0, '0'));
  };
  const invalid =
    !!((minimum || maximum) && !asset) ||
    !!(minimum && (min === undefined || min.startsWith('-'))) ||
    !!(maximum && (max === undefined || max.startsWith('-'))) ||
    (min !== undefined && max !== undefined && atoms(min) > atoms(max));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (invalid) return;
        model.update({ asset_id: assetId || undefined, amount_min: min, amount_max: max });
        onClose();
      }}
    >
      <SearchableSelect
        name="journal-amount-asset"
        label={intl.formatMessage(columnMessages.currency)}
        value={assetId}
        options={assets.map((asset) => ({ id: asset.id, name: assetDesignation(asset) }))}
        emptyLabel={intl.formatMessage(columnMessages.allCurrencies)}
        selectedLabel={asset ? assetDesignation(asset) : assetId}
        onChange={(id) => {
          setAssetId(id);
          setMinimum('');
          setMaximum('');
        }}
        loading={query.isFetching}
        onEndReached={
          query.hasNextPage
            ? () => {
                void query.fetchNextPage({ cancelRefetch: false });
              }
            : undefined
        }
      />
      {query.isError ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(query.error))} />
          <button type="button" onClick={() => void query.refetch()}>
            {model.t('retry')}
          </button>
        </>
      ) : null}
      <div className={styles['dateRange']}>
        <MoneyField
          name="journal-amount-min"
          label={intl.formatMessage(columnMessages.minimum)}
          value={minimum}
          decimalPlaces={asset?.decimal_places ?? 0}
          onChange={setMinimum}
          disabled={!asset}
          required={false}
        />
        <MoneyField
          name="journal-amount-max"
          label={intl.formatMessage(columnMessages.maximum)}
          value={maximum}
          decimalPlaces={asset?.decimal_places ?? 0}
          onChange={setMaximum}
          disabled={!asset}
          required={false}
        />
      </div>
      <p className={styles['muted']}>{intl.formatMessage(columnMessages.amountHint)}</p>
      {invalid ? <p role="alert">{intl.formatMessage(columnMessages.rangeError)}</p> : null}
      <button className={styles['primary']} type="submit" disabled={invalid}>
        {intl.formatMessage(columnMessages.apply)}
      </button>
    </form>
  );
}
