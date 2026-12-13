import { Fragment, useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import type { Category } from '../../api/generated/valtally.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import { EntryPicker } from '../../routes/entry-picker.js';
import { EntryCommentField } from '../../routes/entry-edit-fields.js';
import { reviewMessages as m } from './review-messages.js';
import type { ReviewChoice } from './review-choice.js';
import css from '../enable-banking/view.module.css';
import view from './review.module.css';

export type ReviewStatus = 'ready' | 'mapping' | 'attention' | 'excluded' | 'processed';

export interface ReviewRow {
  id: string;
  description: string;
  reference?: string;
  status?: ReviewStatus;
  date: string | null;
  amount: ReactNode;
  direction?: 'income' | 'expense';
  editable: boolean;
  selectByDefault?: boolean;
  actions: readonly ReviewChoice['kind'][];
  suggestion?: { category_id: string; source: string } | null;
  note?: ReactNode;
  defaultComment?: string;
}
export function emptyReviewChoice(): ReviewChoice {
  return { selected: false, kind: '', entry: '', category: '', other: '', quantity: '', tags: [] };
}
function ReviewTags({
  spaceId,
  value,
  disabled,
  label,
  onChange,
}: {
  spaceId: string;
  value: ReviewChoice['tags'];
  disabled: boolean;
  label: string;
  onChange: (tags: ReviewChoice['tags']) => void;
}) {
  const intl = useIntl();
  return (
    <div className={css['tags']}>
      <EntryPicker
        spaceId={spaceId}
        kind="tag"
        label={label}
        keepOpen
        excluded={value.flatMap((t) => (t.id === undefined ? [] : [t.id]))}
        excludedNames={value.map((t) => t.name)}
        disabled={disabled || value.length >= 16}
        onSelect={(tag) => onChange([...value, tag])}
        onCreate={(name) => onChange([...value, { name }])}
      />
      <ul className={css['selectedTags']}>
        {value.map((tag) => (
          <li key={tag.id ?? tag.name}>
            <bdi>{tag.name}</bdi>
            <button
              type="button"
              disabled={disabled}
              aria-label={intl.formatMessage(m.removeTag, { name: tag.name })}
              onClick={() => onChange(value.filter((t) => t !== tag))}
            >
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14">
                <path d="M3 3L11 11M11 3L3 11" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One review interaction owner; provider controllers supply facts and submit commands. */
export function IntegrationReview({
  spaceId,
  idPrefix,
  rows,
  visibleIds,
  choices,
  categories,
  busy,
  submitBusy = busy,
  ready,
  reviewed,
  onChange,
  onReviewedChange,
  onClear,
  onConfirm,
  renderDetails,
  compact = false,
}: {
  spaceId: string;
  idPrefix: string;
  rows: readonly ReviewRow[];
  visibleIds?: readonly string[];
  choices: Record<string, ReviewChoice>;
  categories: readonly Category[];
  busy: boolean;
  submitBusy?: boolean;
  ready: boolean;
  reviewed: boolean;
  onChange: (id: string, patch: Partial<ReviewChoice>) => void;
  onReviewedChange: (value: boolean) => void;
  onClear: () => void;
  onConfirm: () => void;
  renderDetails?: (row: ReviewRow, choice: ReviewChoice) => ReactNode;
  compact?: boolean;
}) {
  const intl = useIntl(),
    f = intl.formatMessage;
  const [expense, setExpense] = useState(''),
    [income, setIncome] = useState(''),
    [tags, setTags] = useState<ReviewChoice['tags']>([]),
    [status, setStatus] = useState<'pending' | 'all' | ReviewStatus>('pending'),
    [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const choiceOf = (row: ReviewRow) =>
    choices[row.id] ?? { ...emptyReviewChoice(), category: row.suggestion?.category_id ?? '' };
  const pending = (row: ReviewRow) =>
    !row.status || ['ready', 'mapping', 'attention'].includes(row.status);
  const inStatus = (row: ReviewRow) =>
    !compact || status === 'all' || (status === 'pending' ? pending(row) : row.status === status);
  const visible = rows.filter(
    (row) => (!visibleIds || visibleIds.includes(row.id)) && inStatus(row),
  );
  const selectable = visible.filter((row) => row.editable && row.selectByDefault !== false);
  const selected = rows.filter((row) => choiceOf(row).selected);
  const allSelected = selectable.length > 0 && selectable.every((row) => choiceOf(row).selected);
  const imports = selected.filter((row) => ['import', 'transfer'].includes(choiceOf(row).kind));
  const allSkipped = selected.length > 0 && selected.every((row) => choiceOf(row).kind === 'skip');
  const options = (['import', 'skip', 'link', 'transfer'] as const).map((kind) => ({
    id: kind,
    name: f(m[kind]),
  }));
  const categoryOptions = (direction: string) =>
    categories
      .filter((c) => c.direction === direction)
      .map((c) => ({
        id: c.id,
        name: c.path ?? c.name,
        category_name: c.name,
        ...(c.depth ? { depth: c.depth } : {}),
      }));
  function clear() {
    setTags([]);
    onClear();
  }
  function renderControls(row: ReviewRow, choice: ReviewChoice) {
    return (
      <>
        {' '}
        <div className={css['rowControls']}>
          <SearchableSelect
            name={idPrefix + '-action-' + row.id}
            label={f(m.rowAction)}
            value={choice.kind}
            options={options.filter((option) => row.actions.includes(option.id))}
            emptyLabel={f(m.choose)}
            disabled={busy || !ready}
            onChange={(kind) => onChange(row.id, { kind: kind as ReviewChoice['kind'] })}
          />
          {row.direction &&
          row.actions.includes('import') &&
          (!choice.kind || choice.kind === 'import') ? (
            <div className={css['rowCategory']}>
              <SearchableSelect
                name={idPrefix + '-category-' + row.id}
                label={f(m.category)}
                showLabel
                value={choice.category}
                options={categoryOptions(row.direction)}
                emptyLabel={f(m.chooseCategory)}
                disabled={busy || !choice.selected || !ready}
                onChange={(category) => onChange(row.id, { category })}
              />
            </div>
          ) : null}
        </div>
        {renderDetails?.(row, choice)}
        {choice.kind === 'import' || choice.kind === 'transfer' ? (
          <details className={css['rowReview']}>
            <summary>{f(m.inspectTags)}</summary>
            <ReviewTags
              spaceId={spaceId}
              value={choice.tags}
              label={f(m.tags)}
              disabled={busy || !choice.selected}
              onChange={(tags) => onChange(row.id, { tags })}
            />
            <EntryCommentField
              value={choice.comment ?? row.defaultComment ?? ''}
              maxLength={12000}
              disabled={busy || !choice.selected}
              onChange={(comment) => onChange(row.id, { comment })}
            />
          </details>
        ) : null}
      </>
    );
  }
  const summary = f(m.confirmationSummary, {
    imports: imports.length,
    links: selected.filter((row) => choiceOf(row).kind === 'link').length,
    excluded: selected.filter((row) => choiceOf(row).kind === 'skip').length,
  });
  const hiddenSelected = selected.filter(
    (row) => !visible.some((item) => item.id === row.id),
  ).length;
  return (
    <>
      {compact ? (
        <div className={view['queueToolbar']}>
          <label>
            {f(m.statusFilter)}
            <select
              value={status}
              disabled={busy}
              onChange={(event) => setStatus(event.target.value as typeof status)}
            >
              {(
                [
                  'pending',
                  'ready',
                  'mapping',
                  'attention',
                  'excluded',
                  'processed',
                  'all',
                ] as const
              ).map((kind) => (
                <option value={kind} key={kind}>
                  {f(m.queueFilter, {
                    kind,
                    count: rows.filter(
                      (row) =>
                        kind === 'all' || (kind === 'pending' ? pending(row) : row.status === kind),
                    ).length,
                  })}
                </option>
              ))}
            </select>
          </label>
          <div>
            <p>
              {f(m.queueSummary, {
                ready: rows.filter((row) => row.status === 'ready').length,
                mapping: rows.filter((row) => row.status === 'mapping').length,
                attention: rows.filter((row) => row.status === 'attention').length,
              })}
            </p>
            <p className={css['reviewHelp']}>{f(m.pageScope, { count: rows.length })}</p>
          </div>
        </div>
      ) : null}
      <div className={css['selectionBar']}>
        <label className={css['selectLabel']}>
          <input
            type="checkbox"
            checked={allSelected}
            ref={(input) => {
              if (input)
                input.indeterminate =
                  !allSelected && selectable.some((row) => choiceOf(row).selected);
            }}
            disabled={busy || !ready || !selectable.length}
            onChange={(e) => {
              for (const row of selectable)
                onChange(row.id, {
                  selected: e.target.checked,
                  kind: choiceOf(row).kind || row.actions[0] || '',
                });
            }}
          />
          {f(m.selectVisible)}
        </label>
        <strong aria-live="polite">{f(m.selected, { count: selected.length })}</strong>
        {selected.length ? <a href={'#' + idPrefix + '-confirm'}>{f(m.reviewSelection)}</a> : null}
        <button type="button" disabled={busy || !Object.keys(choices).length} onClick={clear}>
          {f(m.clear)}
        </button>
      </div>
      {compact ? (
        <p className={css['reviewHelp']}>
          {f(m.selectionEligibility, { count: selectable.length })}
        </p>
      ) : null}
      {hiddenSelected ? (
        <p role="status" className={css['reviewHelp']}>
          {f(m.hiddenSelected, { count: hiddenSelected })}
        </p>
      ) : null}
      {selected.length ? (
        <div className={css['batch']}>
          <div className={css['batchChoice']}>
            <SearchableSelect
              name={idPrefix + '-batch-action'}
              label={f(m.batchAction)}
              value={
                selected.every((row) => choiceOf(row).kind === choiceOf(selected[0]!).kind)
                  ? choiceOf(selected[0]!).kind
                  : ''
              }
              options={options.filter((option) =>
                selected.every((row) => row.actions.includes(option.id)),
              )}
              emptyLabel={f(m.choose)}
              disabled={busy || !ready}
              onChange={(kind) => {
                if (kind)
                  for (const row of selected)
                    onChange(row.id, { kind: kind as ReviewChoice['kind'] });
              }}
            />
            <p className={css['reviewHelp']}>{f(m.batchActionHelp)}</p>
          </div>
          {(['expense', 'income'] as const).map((direction) => {
            const targets = selected.filter(
              (row) => row.direction === direction && choiceOf(row).kind === 'import',
            );
            const category = direction === 'expense' ? expense : income;
            return targets.length ? (
              <div className={css['batchChoice']} key={direction}>
                <SearchableSelect
                  name={idPrefix + '-batch-' + direction}
                  label={f(m[direction])}
                  value={category}
                  options={categoryOptions(direction)}
                  emptyLabel={f(m.choose)}
                  disabled={busy}
                  onChange={direction === 'expense' ? setExpense : setIncome}
                />
                <button
                  type="button"
                  disabled={busy || !category}
                  onClick={() => {
                    for (const row of targets) onChange(row.id, { category });
                  }}
                >
                  {f(m.applyCategory, { count: targets.length })}
                </button>
              </div>
            ) : null;
          })}
          {imports.length ? (
            <div className={css['batchChoice']}>
              <ReviewTags
                spaceId={spaceId}
                value={tags}
                label={f(m.batchTags)}
                disabled={busy}
                onChange={setTags}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  for (const row of imports) onChange(row.id, { tags });
                }}
              >
                {f(m.applyTags)}
              </button>
              <p className={css['reviewHelp']}>{f(m.tagsHelp)}</p>
            </div>
          ) : null}
        </div>
      ) : null}
      {!rows.length ? <p>{f(m.empty)}</p> : !visible.length ? <p>{f(m.noMatches)}</p> : null}
      {compact ? (
        <div
          className={view['tableViewport']}
          role="region"
          aria-label={f(m.transactions)}
          tabIndex={0}
        >
          <table className={view['table']}>
            <caption className={view['visuallyHidden']}>{f(m.transactions)}</caption>
            <thead>
              <tr>
                <th scope="col">
                  <span className={view['visuallyHidden']}>{f(m.selectionColumn)}</span>
                </th>
                <th scope="col">{f(m.dateColumn)}</th>
                <th scope="col">{f(m.transactionColumn)}</th>
                <th scope="col">{f(m.amountColumn)}</th>
                <th scope="col">{f(m.statusFilter)}</th>
                <th scope="col">{f(m.detailsColumn)}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row, index) => {
                const choice = choiceOf(row),
                  open = expanded[row.id] ?? choice.selected;
                const descriptionId = idPrefix + '-description-' + row.id;
                const detailsId = idPrefix + '-details-' + row.id;
                const reference =
                  row.reference && row.reference.length > 24
                    ? row.reference.slice(0, 12) + '…' + row.reference.slice(-8)
                    : row.reference;
                return (
                  <Fragment key={row.id}>
                    <tr data-selected={choice.selected}>
                      <td>
                        <label className={view['checkTarget']}>
                          <span className={view['visuallyHidden']}>
                            {f(m.selectRow, { number: index + 1 })}
                          </span>
                          <input
                            type="checkbox"
                            aria-describedby={descriptionId}
                            checked={choice.selected}
                            disabled={busy || !ready || !row.editable}
                            onChange={(event) =>
                              onChange(row.id, {
                                selected: event.target.checked,
                                kind: choice.kind || row.actions[0] || '',
                              })
                            }
                          />
                        </label>
                      </td>
                      <td>
                        <time dateTime={row.date ?? undefined}>
                          {row.date
                            ? intl.formatDate(row.date + 'T12:00:00Z', {
                                dateStyle: 'medium',
                                timeZone: 'UTC',
                              })
                            : f(m.unknown)}
                        </time>
                      </td>
                      <td id={descriptionId}>
                        <strong>
                          <bdi>{row.description}</bdi>
                        </strong>
                        {row.reference ? (
                          <small>
                            <code>{reference}</code>
                          </small>
                        ) : null}
                      </td>
                      <td className={view['amount']} data-direction={row.direction}>
                        {row.amount}
                      </td>
                      <td>
                        <span className={view['status']} data-status={row.status}>
                          {f(m.queueStatus, { kind: row.status ?? 'ready' })}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-controls={detailsId}
                          aria-describedby={descriptionId}
                          onClick={() => setExpanded((old) => ({ ...old, [row.id]: !open }))}
                        >
                          {f(row.editable ? m.reviewRow : m.detailsColumn)}
                        </button>
                      </td>
                    </tr>
                    <tr hidden={!open} id={detailsId} className={view['expandedRow']}>
                      <td colSpan={6}>
                        {row.reference ? (
                          <p>
                            <span>{f(m.reference)}</span> <code>{row.reference}</code>
                          </p>
                        ) : null}
                        {row.note}
                        {row.editable ? renderControls(row, choice) : null}
                      </td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={css['rows']}>
          {visible.map((row, index) => {
            const choice = choiceOf(row);
            return (
              <article
                key={row.id}
                className={css['row']}
                data-selected={choice.selected}
                data-readonly={!row.editable}
              >
                <div className={css['rowSummary']}>
                  <input
                    type="checkbox"
                    aria-label={f(m.selectRow, { number: index + 1 })}
                    aria-describedby={idPrefix + '-description-' + row.id}
                    checked={choice.selected}
                    disabled={busy || !ready || !row.editable}
                    onChange={(e) =>
                      onChange(row.id, {
                        selected: e.target.checked,
                        kind: choice.kind || row.actions[0] || '',
                      })
                    }
                  />
                  <div className={css['rowDescription']}>
                    <p id={idPrefix + '-description-' + row.id}>
                      <bdi>{row.description}</bdi>
                    </p>
                    <time dateTime={row.date ?? undefined}>
                      {row.date
                        ? intl.formatDate(row.date + 'T12:00:00Z', {
                            dateStyle: 'medium',
                            timeZone: 'UTC',
                          })
                        : f(m.unknown)}
                    </time>
                    {row.suggestion && choice.category === row.suggestion.category_id ? (
                      <small>{f(m.suggested, { source: row.suggestion.source })}</small>
                    ) : null}
                  </div>
                  <div className={css['rowAmount']} data-direction={row.direction}>
                    {row.amount}
                  </div>
                </div>
                {row.note}
                {row.editable ? <>{renderControls(row, choice)}</> : null}
              </article>
            );
          })}
        </div>
      )}
      {compact && selected.length ? (
        <div className={view['stickySummary']} role="region" aria-label={f(m.reviewSelection)}>
          <strong>{f(m.selected, { count: selected.length })}</strong>
          <span>{summary}</span>
          <a href={'#' + idPrefix + '-confirm'}>{f(m.reviewSelection)}</a>
        </div>
      ) : null}
      <div className={css['confirmation']} id={idPrefix + '-confirm'}>
        <strong>{f(m.selected, { count: selected.length })}</strong>
        <p>{summary}</p>
        {!allSkipped ? (
          <label className={css['confirmLabel']}>
            <input
              type="checkbox"
              checked={reviewed}
              disabled={busy}
              onChange={(e) => onReviewedChange(e.target.checked)}
            />
            {f(m.reviewed)}
          </label>
        ) : (
          <p className={css['reviewHelp']}>{f(m.rejectHelp)}</p>
        )}
        {!allSkipped ? <p className={css['reviewHelp']}>{f(m.balanceHelp)}</p> : null}
        <button
          type="button"
          disabled={submitBusy || !ready || !selected.length || (!reviewed && !allSkipped)}
          onClick={onConfirm}
        >
          {f(m.apply)}
        </button>
      </div>
    </>
  );
}
