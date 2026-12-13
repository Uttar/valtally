import { useMedia } from '../appearance/provider.js';
import { useDemoReadOnly } from '../auth/session.js';
import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import type {
  ListJournal200OperationsItem as Operation,
  ListJournalParams,
} from '../api/generated/valtally.js';
import { useDisplayMoney } from './display-money.js';
import { CategoryDecoration } from './category-appearance.js';
import { ServiceIcon } from './service-icon.js';
import { householdMessages } from './household-fields.js';
import { messages } from './workspace-messages.js';
import { bulkMessages } from './journal-bulk.js';
import { deletionMessages } from './journal-bulk-delete.js';
import { canDeleteOperation } from './journal-deletion.js';
import { dailyMessages as m } from './journal-days-messages.js';
import {
  defaultJournalPreferences,
  journalColumnOrder,
  type JournalTableColumn,
  type JournalColumn,
} from './journal-preferences.js';
import { columnMessages, isColumnFiltered, type FilterColumn } from './journal-column-filters.js';
import styles from './journal-days.module.css';
export function canBulkEdit(o: Operation) {
  return (
    o.state === 'posted' &&
    (o.kind === 'expense' || o.kind === 'income') &&
    !!o.category &&
    o.legs.length === 1
  );
}
export function JournalDays({
  operations,
  columns = defaultJournalPreferences().columns,
  filters,
  columnOrder = journalColumnOrder,
  filterColumn,
  filterPanelId,
  selected,
  onSelect,
  onSelectPage,
  onFilter,
  onOpen,
}: {
  operations: readonly Operation[];
  columns?: readonly JournalColumn[];
  filters: ListJournalParams;
  columnOrder?: readonly JournalTableColumn[] | undefined;
  filterColumn?: FilterColumn | undefined;
  filterPanelId?: string;
  selected: ReadonlySet<string>;
  onSelect: (id: string, selected: boolean) => void;
  onSelectPage: (selected: boolean) => void;
  onFilter: (column: FilterColumn, anchor: HTMLElement) => void;
  onOpen: (operation: Operation) => void;
}) {
  const intl = useIntl(),
    t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  const rowId = useId();
  const [compact, setCompact] = useState(true);
  const showCards = useMedia('(max-width: 600px)') && compact;
  const money = useDisplayMoney('exceptZero');
  const fields = columnOrder.filter((column) => column === 'date' || columns.includes(column));
  const readOnly = useDemoReadOnly();
  const eligible = readOnly ? [] : operations.filter(canDeleteOperation);
  const checked = eligible.filter((operation) => selected.has(operation.id)).length;
  const label = (column: FilterColumn) =>
    column === 'participant'
      ? intl.formatMessage(householdMessages.participant)
      : column === 'category'
        ? intl.formatMessage(columnMessages.operation)
        : t(column);
  const widths: Record<FilterColumn, [number, number]> = {
    date: [86, 70],
    category: [208, 158],
    type: [76, 74],
    merchant: [128, 118],
    participant: [96, 88],
    comment: [150, 128],
    tags: [110, 100],
    accounts: [174, 124],
    amount: [134, 116],
  };
  const tableStyle = {
    '--table-width': `${80 + fields.reduce((sum, column) => sum + widths[column][0], 0)}px`,
    '--table-mobile-width': `${76 + fields.reduce((sum, column) => sum + widths[column][1], 0)}px`,
  } as CSSProperties;
  const columnStyle = (column: FilterColumn) =>
    ({
      '--column-width': `${widths[column][0]}px`,
      '--column-mobile-width': `${widths[column][1]}px`,
    }) as CSSProperties;
  const dateLabel = (date: string) =>
    intl.formatDate(new Date(`${date}T00:00:00Z`), {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });
  const cell = (column: JournalColumn, operation: Operation): ReactNode => {
    const name =
      operation.category?.name ??
      t(
        operation.kind === 'expense' || operation.kind === 'income' ? 'noCategory' : operation.kind,
      );
    switch (column) {
      case 'category':
        return (
          <button
            className={styles['openOperation']}
            onClick={() => onOpen(operation)}
            title={name}
            aria-describedby={`${rowId}-${operation.id}-date`}
          >
            {operation.category?.icon ? (
              <CategoryDecoration {...operation.category} />
            ) : (
              <span className={styles['kindIcon']} aria-hidden="true">
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                >
                  <path
                    d={
                      operation.kind === 'transfer'
                        ? 'M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4'
                        : operation.kind === 'income'
                          ? 'M18 6 6 18M6 7v11h11'
                          : operation.kind === 'expense'
                            ? 'M6 18 18 6M7 6h11v11'
                            : 'M12 4v16M4 12h16'
                    }
                  />
                </svg>
              </span>
            )}
            <bdi className={styles['categoryName']}>{name}</bdi>
          </button>
        );
      case 'type':
        return <span className={styles['kind']}>{t(operation.kind)}</span>;
      case 'merchant':
      case 'comment':
        return (
          <bdi className={styles['ellipsis']} title={operation[column] ?? undefined}>
            {operation[column] || intl.formatMessage(m.emptyCell)}
          </bdi>
        );
      case 'participant':
        return (
          <bdi className={styles['ellipsis']} title={operation.participant?.name}>
            {operation.participant?.name ?? intl.formatMessage(m.emptyCell)}
          </bdi>
        );
      case 'tags':
        return (
          <span className={styles['tags']} title={operation.tags.join(', ')}>
            {operation.tags.length
              ? operation.tags.map((tag, index) => (
                  <bdi className={styles['tag']} key={index}>
                    {tag}
                  </bdi>
                ))
              : intl.formatMessage(m.emptyCell)}
          </span>
        );
      case 'accounts':
        return (
          <span className={styles['accounts']}>
            {operation.legs.map((leg, index) => (
              <span
                className={styles['account']}
                key={`${leg.account_id}/${index}`}
                title={leg.account_name}
              >
                <ServiceIcon name={leg.account_name} url={leg.account_icon_url} compact />
                <bdi className={styles['ellipsis']}>{leg.account_name}</bdi>
              </span>
            ))}
          </span>
        );
      case 'amount':
        return (
          <span className={styles['amount']} data-kind={operation.kind}>
            {operation.legs.map((leg, index) => (
              <bdi key={`${leg.account_id}/${index}`}>
                {money(leg.quantity, leg.asset, intl.locale)}
              </bdi>
            ))}
            {operation.budget_amounts?.length ? (
              <small>
                {intl.formatMessage(m.budgetPortion)}
                {operation.budget_amounts.map((part) => (
                  <bdi key={part.asset.id}>{money(part.quantity, part.asset, intl.locale)}</bdi>
                ))}
              </small>
            ) : null}
          </span>
        );
    }
  };
  return (
    <div className={compact ? styles['compact'] : undefined}>
      <div className={styles['mobileControls']}>
        <button type="button" aria-pressed={compact} onClick={() => setCompact(!compact)}>
          {intl.formatMessage(compact ? m.showTable : m.showCards)}
        </button>
        {!readOnly && compact ? (
          <label
            className={styles['selection']}
            title={intl.formatMessage(deletionMessages.selectPage)}
          >
            <input
              type="checkbox"
              disabled={!eligible.length}
              aria-description={intl.formatMessage(deletionMessages.selectPage)}
              checked={eligible.length > 0 && checked === eligible.length}
              ref={(input) => {
                if (input) input.indeterminate = checked > 0 && checked < eligible.length;
              }}
              onChange={(event) => onSelectPage(event.target.checked)}
            />
            {intl.formatMessage(m.selectPage)}
          </label>
        ) : null}
      </div>
      <ul className={styles['cards']}>
        {showCards &&
          operations.map((operation) => (
            <li
              key={operation.id}
              data-journal-operation={operation.id}
              data-selected={selected.has(operation.id)}
            >
              <div className={styles['cardHeading']}>
                {!readOnly && canDeleteOperation(operation) ? (
                  <label className={styles['selection']}>
                    <input
                      type="checkbox"
                      checked={selected.has(operation.id)}
                      aria-label={intl.formatMessage(bulkMessages.select, {
                        date: dateLabel(operation.effective_date),
                      })}
                      onChange={(event) => onSelect(operation.id, event.target.checked)}
                    />
                  </label>
                ) : null}
                <button
                  type="button"
                  className={styles['cardTitle']}
                  onClick={() => onOpen(operation)}
                >
                  <bdi>{operation.merchant || operation.category?.name || t(operation.kind)}</bdi>
                  <time dateTime={operation.effective_date}>
                    {intl.formatDate(new Date(`${operation.effective_date}T00:00:00Z`), {
                      dateStyle: 'medium',
                      timeZone: 'UTC',
                    })}
                  </time>
                </button>
                <button type="button" onClick={() => onOpen(operation)} aria-label={t('edit')}>
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="m15 5 4 4M4 20l5-1L21 7a2.8 2.8 0 0 0-4-4L5 15z" />
                  </svg>
                </button>
              </div>
              {operation.merchant || operation.category ? (
                <small>
                  {operation.category &&
                  operation.merchant &&
                  operation.category.name !== operation.merchant
                    ? intl.formatMessage(m.kindCategory, {
                        kind: t(operation.kind),
                        category: <bdi>{operation.category.name}</bdi>,
                      })
                    : t(operation.kind)}
                </small>
              ) : null}
              {operation.legs.map((leg, index) => (
                <div className={styles['cardLeg']} key={`${leg.account_id}/${index}`}>
                  <span>
                    <ServiceIcon name={leg.account_name} url={leg.account_icon_url} compact />
                    <bdi>{leg.account_name}</bdi>
                  </span>
                  <strong>
                    <bdi>{money(leg.quantity, leg.asset, intl.locale)}</bdi>
                  </strong>
                </div>
              ))}
              {operation.budget_amounts?.length ? (
                <small>
                  {intl.formatMessage(m.budgetAmounts, {
                    amounts: intl.formatList(
                      operation.budget_amounts.map((part) => (
                        <bdi key={part.asset.id}>
                          {money(part.quantity, part.asset, intl.locale)}
                        </bdi>
                      )),
                      { type: 'unit' },
                    ),
                  })}
                </small>
              ) : null}
              {operation.comment ? (
                <details>
                  <summary>{t('comment')}</summary>
                  <bdi>{operation.comment}</bdi>
                </details>
              ) : null}
            </li>
          ))}
      </ul>
      <p className={styles['scrollHint']}>{intl.formatMessage(columnMessages.scroll)}</p>
      <div className={styles['viewport']} tabIndex={0} role="region" aria-label={t('journal')}>
        <table className={styles['table']} style={tableStyle}>
          <colgroup>
            <col className={styles['selectionColumn']} />
            {fields.map((column) => (
              <col key={column} style={columnStyle(column)} />
            ))}
            <col className={styles['selectionColumn']} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">
                <label className={styles['selection']}>
                  <input
                    type="checkbox"
                    aria-label={intl.formatMessage(deletionMessages.selectPage)}
                    disabled={!eligible.length}
                    ref={(input) => {
                      if (input) input.indeterminate = checked > 0 && checked < eligible.length;
                    }}
                    checked={eligible.length > 0 && checked === eligible.length}
                    onChange={(e) => onSelectPage(e.target.checked)}
                  />
                </label>
              </th>
              {fields.map((column) => (
                <th
                  key={column}
                  scope="col"
                  data-journal-column={column}
                  aria-sort={
                    column === 'date'
                      ? filters.order === 'asc'
                        ? 'ascending'
                        : 'descending'
                      : undefined
                  }
                >
                  <button
                    className={styles['columnFilter']}
                    data-active={isColumnFiltered(column, filters)}
                    onClick={(event) => onFilter(column, event.currentTarget)}
                    aria-label={intl.formatMessage(columnMessages.filter, {
                      column: label(column),
                    })}
                    aria-description={
                      isColumnFiltered(column, filters)
                        ? intl.formatMessage(columnMessages.active)
                        : undefined
                    }
                    aria-expanded={filterColumn === column}
                    aria-controls={filterColumn === column ? filterPanelId : undefined}
                  >
                    <span>{label(column)}</span>
                    {column === 'date' ? (
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        aria-hidden="true"
                        data-sort-indicator
                      >
                        <path
                          d={
                            filters.order === 'asc'
                              ? 'M12 20V4m-6 6 6-6 6 6'
                              : 'M12 4v16m-6-6 6 6 6-6'
                          }
                        />
                      </svg>
                    ) : null}
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      aria-hidden="true"
                      data-filter-indicator
                    >
                      <path d="M3 4h18l-7 8v7l-4 2v-9L3 4Z" />
                    </svg>
                  </button>
                </th>
              ))}
              <th scope="col">
                <span className={styles['srOnly']}>{t('edit')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {!showCards &&
              operations.map((operation) => (
                <tr
                  key={operation.id}
                  data-journal-operation={operation.id}
                  data-kind={operation.kind}
                  data-selected={selected.has(operation.id)}
                >
                  <td>
                    <label className={styles['selection']}>
                      {!readOnly && canDeleteOperation(operation) ? (
                        <input
                          type="checkbox"
                          aria-label={intl.formatMessage(bulkMessages.select, {
                            date: dateLabel(operation.effective_date),
                          })}
                          checked={selected.has(operation.id)}
                          onChange={(e) => onSelect(operation.id, e.target.checked)}
                        />
                      ) : null}
                    </label>
                  </td>
                  {fields.map((column) =>
                    column === 'date' ? (
                      <td
                        key={column}
                        data-journal-column={column}
                        className={styles['date']}
                        id={`${rowId}-${operation.id}-date`}
                      >
                        <time dateTime={operation.effective_date}>
                          {dateLabel(operation.effective_date)}
                          <small>
                            {intl.formatDate(new Date(`${operation.effective_date}T00:00:00Z`), {
                              year: 'numeric',
                              timeZone: 'UTC',
                            })}
                          </small>
                        </time>
                      </td>
                    ) : (
                      <td key={column} data-journal-column={column}>
                        {cell(column, operation)}
                      </td>
                    ),
                  )}
                  <td>
                    <button
                      className={styles['rowAction']}
                      onClick={() => onOpen(operation)}
                      aria-label={t('edit')}
                    >
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="currentColor"
                        aria-hidden="true"
                      >
                        <circle cx="12" cy="5" r="1.5" />
                        <circle cx="12" cy="12" r="1.5" />
                        <circle cx="12" cy="19" r="1.5" />
                      </svg>
                    </button>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
