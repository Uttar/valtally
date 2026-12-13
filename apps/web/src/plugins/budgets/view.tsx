import { spaceAssets } from '../../api/space-assets.js';
import { useDemoReadOnly } from '../../auth/session.js';
import { DateInput } from '../../routes/date-input.js';
import { useNavigationGuard } from '../../routes/navigation-guard.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useSearchParams } from 'react-router';
import { useSession } from '../../auth/session.js';
import {
  BudgetDashboard,
  type BudgetScope,
  type BudgetDirection,
  type BudgetCategory,
} from './dashboard.js';
import { dashboardMessages as dm } from './dashboard-messages.js';
import {
  getGetPreferencesQueryKey,
  useGetPreferences,
  useUpdatePreferences,
  getBudgetActivity,
  getBudgetOverview,
  listBudgets,
  setBudget,
  type AccountAsset,
  type Space,
} from '../../api/generated/valtally.js';
import { ApiProblem } from '../../api/http.js';
import { spaceQueryKey } from '../../api/space-cache.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import {
  MoneyField,
  formatExactDecimal,
  formatExactMoney,
  parseExactMoneyInput,
} from '../../i18n/money.js';
import { FormAlert } from '../../routes/credential-form.js';
import { PageHeading } from '../../routes/page-heading.js';
import { EntryPicker } from '../../routes/entry-picker.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import { displayDate, displayMonth, localToday } from '../../routes/journal-period.js';
import { budgetMessages } from './messages.js';
import styles from './view.module.css';
type Budget = Extract<
  Awaited<ReturnType<typeof listBudgets>>,
  { status: 200 }
>['data']['budgets'][number];
type EditableBudget = Pick<
  Budget,
  'id' | 'version' | 'category_id' | 'name' | 'asset' | 'archived' | 'limit' | 'month'
>;
function shift(month: string, step: number) {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + step);
  return d.toISOString().slice(0, 7);
}
export function Budgets({
  space,
  onSaved,
  onJournal,
}: {
  space: Space;
  onSaved: () => Promise<void>;
  onJournal: (scope: BudgetScope, from: string, to: string) => void;
}) {
  const intl = useIntl();
  const t = (k: keyof typeof budgetMessages) => intl.formatMessage(budgetMessages[k]);
  const [params, setParams] = useSearchParams();
  const today = localToday(space.timezone);
  const requested = params.get('budget_month');
  const month =
    requested && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : today.slice(0, 7);
  const mode = params.get('budget_mode') === 'year' ? 'year' : 'month';
  const selectedMonth = params.get('budget_selected_month');
  const selected =
    selectedMonth &&
    /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(selectedMonth) &&
    selectedMonth.slice(0, 4) === month.slice(0, 4)
      ? selectedMonth
      : month;
  function setPeriod(nextMonth: string, nextMode: 'month' | 'year' = mode) {
    const next = new URLSearchParams(params);
    next.set('budget_month', nextMonth);
    next.set('budget_mode', nextMode);
    setParams(next);
    setCopy(false);
    setActivity(undefined);
  }
  const setMonth = (value: string) => setPeriod(value);
  const session = useSession();
  const preferenceKey = `valtally.budget.baseline.${session.data?.data.user?.id ?? ''}`;
  const legacyBaseline = useMemo(() => {
    try {
      const value = localStorage.getItem(preferenceKey);
      return value === 'payments' || value === 'even' ? value : undefined;
    } catch {
      return undefined;
    }
  }, [preferenceKey]);
  const [preference, setPreference] = useState<{
    key: string;
    value: 'even' | 'payments' | undefined;
  }>({ key: preferenceKey, value: legacyBaseline });
  const client = useQueryClient();
  const isDemo = session.data?.data.read_only === true;
  const storedBaseline = useGetPreferences({
    query: { enabled: !!session.data?.data.user && !isDemo },
  });
  const writeBaseline = useUpdatePreferences();
  const currentPreferences = storedBaseline.data?.status === 200 ? storedBaseline.data : undefined;
  const baseline =
    currentPreferences?.data.budget_baseline ??
    (isDemo && preference.key === preferenceKey ? preference.value : legacyBaseline) ??
    'even';
  function setBaseline(value: 'even' | 'payments') {
    if (isDemo) {
      setPreference({ key: preferenceKey, value });
      return;
    }
    const tag = currentPreferences?.headers.get('etag');
    if (!tag || !currentPreferences) return;
    writeBaseline.mutate(
      {
        data: { ui_locale: currentPreferences.data.ui_locale, budget_baseline: value },
        headers: { 'if-match': tag },
      },
      {
        onSuccess: (result) => {
          if (result.status === 200) client.setQueryData(getGetPreferencesQueryKey(), result);
        },
        onSettled: () => {
          void client.invalidateQueries({ queryKey: getGetPreferencesQueryKey() });
        },
      },
    );
  }

  const importedBaseline = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      isDemo ||
      !session.data?.data.user ||
      !currentPreferences ||
      !legacyBaseline ||
      currentPreferences.data.budget_baseline != null ||
      importedBaseline.current === preferenceKey
    )
      return;
    importedBaseline.current = preferenceKey;
    setBaseline(legacyBaseline);
  }, [isDemo, preferenceKey, session.data, currentPreferences, legacyBaseline]);

  const [editor, setEditor] = useState<{
    direction: BudgetDirection;
    id: string;
    version: number;
    category_id: string;
    name: string;
    asset_id: string;
    archived: boolean;
    month: string;
  } | null>(null);
  const [amount, setAmount] = useState('');
  const [amountLocale, setAmountLocale] = useState(intl.locale);
  const [showArchived, setShowArchived] = useState(false);
  const [copy, setCopy] = useState(false);
  const readOnly = useDemoReadOnly();
  const canCopy = !readOnly && mode === 'month' && month > '0001-01';
  const showCopy = canCopy && copy && !editor;
  const editing = editor !== null;
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (editing) {
      editorHeading.current?.focus();
    } else if (opener.current) {
      const previous = opener.current;
      opener.current = null;
      if (document.activeElement === document.body) {
        const target =
          previous.isConnected && previous !== document.body ? previous : addButton.current;
        target?.focus();
      }
    }
  }, [editing]);
  const [activity, setActivity] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const lock = useRef(false);
  const attempt = useRef<{ run: () => Promise<void>; committed: boolean } | undefined>(undefined);
  const query = useQuery({
    queryKey: spaceQueryKey(
      space.id,
      'budget-overview',
      space.base_asset.id,
      space.timezone,
      month,
      mode,
      today,
    ),
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      const r = await getBudgetOverview(space.id, { month, mode }, { signal });
      if (r.status !== 200) throw new Error('budgets unavailable');
      return r.data;
    },
  });
  const prior = useQuery({
    queryKey: spaceQueryKey(space.id, 'budgets', month > '0001-01' ? shift(month, -1) : month),
    enabled: showCopy,
    queryFn: async ({ signal }) => {
      const r = await listBudgets(space.id, { month: shift(month, -1) }, { signal });
      if (r.status !== 200) throw new Error('budgets unavailable');
      return r.data;
    },
  });
  const reusable = [
    ...(prior.data?.budgets ?? []).map((b) => ({ ...b, direction: 'expense' as const })),
    ...(prior.data?.income_budgets ?? []).map((b) => ({ ...b, direction: 'income' as const })),
  ].filter((b) => !b.archived);
  const assets = useQuery({ ...spaceAssets(space.id), enabled: !!editor });
  const asset = assets.data?.find((a) => a.id === editor?.asset_id);
  const parsedAmount = asset
    ? parseExactMoneyInput(amount, amountLocale, asset.decimal_places)
    : undefined;
  const displayedAmount =
    amountLocale !== intl.locale && parsedAmount !== undefined
      ? formatExactDecimal(parsedAmount, intl.locale)
      : amount;
  const money = (value: string, a: AccountAsset) =>
    formatExactMoney(
      value,
      {
        code: a.code,
        decimalPlaces: a.decimal_places,
        displayLabel: a.short_designation ?? a.display_name,
      },
      intl.locale,
    );
  function open(
    direction: BudgetDirection = 'expense',
    b?: EditableBudget,
    reuse = false,
    category?: BudgetCategory,
  ) {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setError(undefined);
    setSaved(false);
    setEditor(
      b
        ? {
            direction,
            id: reuse ? crypto.randomUUID() : b.id,
            version: reuse ? 0 : b.version,
            category_id: b.category_id,
            name: b.name,
            asset_id: b.asset.id,
            archived: reuse ? false : b.archived,
            month: reuse ? month : b.month,
          }
        : {
            direction,
            id: crypto.randomUUID(),
            version: 0,
            category_id: category?.id ?? '',
            name: category?.name ?? '',
            asset_id: space.base_asset.id,
            archived: false,
            month,
          },
    );
    setAmount(b ? formatExactDecimal(b.limit, intl.locale) : '');
    setAmountLocale(intl.locale);
  }
  async function perform(run?: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    if (!attempt.current && run) attempt.current = { run, committed: false };
    try {
      const a = attempt.current;
      if (!a) return;
      if (!a.committed) {
        await a.run();
        a.committed = true;
      }
      await onSaved();
      attempt.current = undefined;
      setEditor(null);
      setSaved(true);
    } catch (e) {
      if (
        e instanceof ApiProblem &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 408 &&
        e.status !== 429 &&
        e.code !== 'idempotency_in_progress'
      )
        attempt.current = undefined;
      if (e instanceof ApiProblem && e.status === 412) void query.refetch();
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function save(archived: boolean) {
    if (!editor?.category_id || !asset) return;
    const limit = parsedAmount;
    if (limit === undefined || limit.startsWith('-')) return;
    const key = crypto.randomUUID();
    const id = editor.id;
    const body = {
      month: editor.month,
      category_id: editor.category_id,
      asset_id: asset.id,
      expected_version: editor.version,
      limit,
      archived,
    };
    void perform(async () => {
      const r = await setBudget(space.id, id, body, { 'idempotency-key': key });
      if (r.status !== 200) throw new Error('budget save unavailable');
    });
  }
  const disabled = busy || !!attempt.current;
  useNavigationGuard(disabled);
  const rows = showArchived
    ? [
        ...(query.data?.allocations ?? [])
          .filter((b) => b.archived)
          .map((b) => ({ ...b, direction: 'expense' as const })),
        ...(query.data?.income.allocations ?? [])
          .filter((b) => b.archived)
          .map((b) => ({ ...b, direction: 'income' as const })),
      ]
    : [];
  return (
    <section data-budget-dashboard className={styles['workspace']} aria-labelledby="budgets-title">
      <PageHeading
        id="budgets-title"
        title={t('title')}
        actions={
          readOnly || editing ? null : (
            <button
              ref={addButton}
              className={styles['primary']}
              disabled={disabled}
              onClick={() => open()}
            >
              {t('add')}
            </button>
          )
        }
      />
      <div className={`${styles['toolbar']} ${styles['periodToolbar']}`}>
        <div role="group" aria-label={t('month')}>
          {(['month', 'year'] as const).map((value) => (
            <button
              key={value}
              disabled={disabled || !!editor}
              aria-pressed={mode === value}
              onClick={() => setPeriod(month, value)}
            >
              {intl.formatMessage(dm[value])}
            </button>
          ))}
        </div>
        <button
          disabled={disabled || !!editor || month <= (mode === 'year' ? '0001-12' : '0001-01')}
          aria-label={t('previous')}
          onClick={() => setMonth(shift(month, mode === 'year' ? -12 : -1))}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <path d="m15 6-6 6 6 6" />
          </svg>
        </button>
        <div>
          {mode === 'month' ? (
            <DateInput
              aria-label={intl.formatMessage(dm[mode])}
              type="month"
              min="0001-01"
              max="9998-12"
              required
              value={month}
              disabled={disabled || !!editor}
              onChange={(event) => {
                if (/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value))
                  setMonth(event.target.value);
              }}
            />
          ) : (
            <input
              aria-label={intl.formatMessage(dm[mode])}
              type="number"
              min="1"
              max="9998"
              value={Number(month.slice(0, 4))}
              disabled={disabled || !!editor}
              onChange={(event) => {
                if (/^[1-9]\d{0,3}$/.test(event.target.value) && Number(event.target.value) < 9999)
                  setMonth(`${event.target.value.padStart(4, '0')}-${month.slice(5)}`);
              }}
            />
          )}
        </div>
        <button
          disabled={disabled || !!editor || month >= (mode === 'year' ? '9998-01' : '9998-12')}
          aria-label={t('next')}
          onClick={() => setMonth(shift(month, mode === 'year' ? 12 : 1))}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <path d="m9 6 6 6-6 6" />
          </svg>
        </button>
        <span className={styles['muted']}>
          {intl.formatMessage(dm.currency, {
            currency: space.base_asset.short_designation ?? space.base_asset.code,
          })}
        </span>
      </div>
      {showCopy ? (
        <aside className={styles['panel']}>
          <h2>{displayMonth(shift(month, -1), intl.locale)}</h2>
          {prior.isSuccess ? <p>{t(reusable.length ? 'copyHint' : 'nothingToCopy')}</p> : null}
          {prior.isPending ? <p role="status">{t('loading')}</p> : null}
          {prior.isError ? (
            <FormAlert message={problemMessage(problemCodeOf(prior.error))} />
          ) : null}
          {reusable.map((b) => (
            <div className={styles['copyRow']} key={b.id}>
              <span>{t(b.direction)}</span>
              <bdi>{b.name}</bdi>
              <span>{money(b.limit, b.asset)}</span>
              <button onClick={() => open(b.direction, b, true)}>{t('reuse')}</button>
            </div>
          ))}
        </aside>
      ) : null}
      {editor ? (
        <form
          className={styles['panel']}
          aria-labelledby="budget-editor-title"
          onSubmit={(e) => {
            e.preventDefault();
            save(editor.archived);
          }}
        >
          <fieldset disabled={disabled}>
            <h2 ref={editorHeading} id="budget-editor-title" tabIndex={-1}>
              {editor.version ? t(editor.direction === 'income' ? 'editIncome' : 'edit') : t('add')}
            </h2>
            {assets.isPending ? <p role="status">{t('loading')}</p> : null}
            {assets.error ? (
              <>
                <FormAlert message={problemMessage(problemCodeOf(assets.error))} />
                <button type="button" onClick={() => void assets.refetch()}>
                  {t('retry')}
                </button>
              </>
            ) : null}
            {editor.version ? (
              <p>{displayMonth(editor.month, intl.locale)}</p>
            ) : (
              <DateInput
                label={t('month')}
                type="month"
                min="0001-01"
                max="9998-12"
                required
                value={editor.month}
                onChange={(event) => {
                  if (/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value))
                    setEditor({ ...editor, month: event.target.value });
                }}
              />
            )}
            {editor.version ? (
              <strong>{t(editor.direction)}</strong>
            ) : (
              <div role="group" aria-label={t('direction')} className={styles['toolbar']}>
                {(['expense', 'income'] as const).map((direction) => (
                  <button
                    type="button"
                    key={direction}
                    aria-pressed={editor.direction === direction}
                    onClick={() => {
                      if (editor.direction !== direction)
                        setEditor({ ...editor, direction, category_id: '', name: '' });
                    }}
                  >
                    {t(direction)}
                  </button>
                ))}
              </div>
            )}
            <EntryPicker
              key={editor.direction}
              spaceId={space.id}
              kind={editor.direction}
              label={t('category')}
              disabled={editor.version > 0}
              selected={
                editor.category_id ? { id: editor.category_id, name: editor.name } : undefined
              }
              onSelect={(c) => setEditor({ ...editor, category_id: c.id, name: c.name })}
            />
            {!editor.version ? <p>{t('membershipHint')}</p> : null}
            <SearchableSelect
              name="budget-currency"
              label={t('currency')}
              value={editor.asset_id}
              options={
                assets.data?.map((a) => ({ id: a.id, name: a.display_name ?? a.code })) ?? []
              }
              disabled={editor.version > 0}
              onChange={(id) => {
                setEditor({ ...editor, asset_id: id });
                setAmount('');
              }}
            />
            {asset ? (
              <MoneyField
                name="budget-limit"
                label={t(editor.direction === 'income' ? 'target' : 'limit')}
                value={displayedAmount}
                decimalPlaces={asset.decimal_places}
                onChange={(value) => {
                  setAmount(value);
                  setAmountLocale(intl.locale);
                }}
              />
            ) : null}
            <div className={styles['toolbar']}>
              <button
                type="submit"
                disabled={
                  !asset ||
                  !editor.category_id ||
                  parsedAmount === undefined ||
                  parsedAmount.startsWith('-')
                }
              >
                {t('save')}
              </button>
              {editor.version ? (
                <button type="button" disabled={!asset} onClick={() => save(!editor.archived)}>
                  {t(editor.archived ? 'restore' : 'archive')}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setEditor(null);
                  setError(undefined);
                }}
              >
                {t('cancel')}
              </button>
            </div>
          </fieldset>
        </form>
      ) : null}
      {error ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(error))} />
          {error instanceof ApiProblem && error.status === 412 ? (
            <p role="alert">{t('conflict')}</p>
          ) : error instanceof ApiProblem && error.status === 422 ? (
            <p role="alert">{t('invalid')}</p>
          ) : null}
        </>
      ) : null}
      {attempt.current && !busy ? (
        <button onClick={() => void perform()}>{t('retry')}</button>
      ) : null}
      {saved ? <p role="status">{t('saved')}</p> : null}
      {query.isPending ? (
        <div className={styles['loading']} role="status">
          {t('loading')}
        </div>
      ) : null}
      {query.isError ? (
        <div role="alert">
          <FormAlert message={problemMessage(problemCodeOf(query.error))} />
          <button onClick={() => void query.refetch()}>{t('retry')}</button>
        </div>
      ) : null}
      {query.isSuccess ? (
        <>
          {writeBaseline.error || storedBaseline.error ? (
            <FormAlert
              message={problemMessage(problemCodeOf(writeBaseline.error ?? storedBaseline.error))}
            />
          ) : null}
          <BudgetDashboard
            key={`${mode}/${month}/${space.base_asset.id}`}
            data={query.data}
            mode={mode}
            editing={editing}
            month={month}
            selectedMonth={selected}
            onSelectMonth={(value) => {
              const next = new URLSearchParams(params);
              next.set('budget_selected_month', value);
              setParams(next, { replace: true });
            }}
            baselineDisabled={!isDemo && (!currentPreferences || writeBaseline.isPending)}
            baseline={baseline}
            onBaseline={setBaseline}
            onMonth={(value) => setPeriod(value, 'month')}
            onEdit={
              readOnly
                ? undefined
                : (direction, b) => {
                    if (!disabled && !editor) open(direction, b);
                  }
            }
            onCreate={
              readOnly
                ? undefined
                : (direction, category) => {
                    if (!disabled && !editor) open(direction, undefined, false, category);
                  }
            }
            onJournal={onJournal}
            onRetry={() => void query.refetch()}
          />
        </>
      ) : null}
      <div className={styles['toolbar']}>
        <label>
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(event) => setShowArchived(event.target.checked)}
          />
          {t('archived')}
        </label>
        {canCopy ? (
          <button
            disabled={disabled || editing}
            onClick={() => setCopy(!copy)}
            aria-expanded={showCopy}
          >
            {t('copy')}
          </button>
        ) : null}
        <button disabled={disabled} onClick={() => void query.refetch()}>
          {t('refresh')}
        </button>
      </div>
      {showArchived ? <p>{intl.formatMessage(dm.archiveHint)}</p> : null}
      {rows.map((b) => (
        <details className={styles['panel']} key={b.id}>
          <summary>
            {intl.formatMessage(
              {
                defaultMessage: '{direction} · <name>{budget}</name> · {month}',
                description: 'Budget name and its localized month in the budget summary.',
              },
              {
                name: (chunks) => <bdi>{chunks}</bdi>,
                direction: t(b.direction),
                budget: b.name,
                month: displayMonth(b.month, intl.locale),
              },
            )}
          </summary>
          <p>
            {b.complete
              ? money(b.plan, query.data!.asset)
              : intl.formatMessage(dm.error, { assets: b.missing_assets.join(', ') })}
          </p>
          <div className={styles['toolbar']}>
            {!readOnly ? (
              <button disabled={disabled || !!editor} onClick={() => open(b.direction, b)}>
                {t(b.direction === 'income' ? 'editIncome' : 'edit')}
              </button>
            ) : null}
            <button
              onClick={() => setActivity(activity === b.id ? undefined : b.id)}
              aria-expanded={activity === b.id}
            >
              {t(b.direction === 'income' ? 'viewIncome' : 'activity')}
            </button>
          </div>
          {activity === b.id ? (
            <BudgetActivity key={b.id} spaceId={space.id} id={b.id} direction={b.direction} />
          ) : null}
        </details>
      ))}
    </section>
  );
}
function BudgetActivity({
  spaceId,
  id,
  direction,
}: {
  spaceId: string;
  id: string;
  direction: BudgetDirection;
}) {
  const intl = useIntl();
  const t = (k: keyof typeof budgetMessages) => intl.formatMessage(budgetMessages[k]);
  const [pages, setPages] = useState<{ cursor: string; version: string }[]>([]);
  const page = pages.at(-1);
  const query = useQuery({
    queryKey: spaceQueryKey(spaceId, 'budget-activity', id, page),
    queryFn: async ({ signal }) => {
      const r = await getBudgetActivity(
        spaceId,
        id,
        page ? { cursor: page.cursor, ledger_version: page.version } : {},
        { signal },
      );
      if (r.status !== 200) throw new Error('activity unavailable');
      return r.data;
    },
  });
  return (
    <div>
      <p>{t('activityHint')}</p>
      {query.isPending ? <p role="status">{t('loading')}</p> : null}
      {query.isError ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(query.error))} />
          <button
            onClick={() => {
              setPages([]);
              void query.refetch();
            }}
          >
            {t('refresh')}
          </button>
        </>
      ) : null}
      {query.data ? (
        <>
          <table>
            <thead>
              <tr>
                <th>{t('date')}</th>
                <th>{t(direction === 'income' ? 'received' : 'actual')}</th>
              </tr>
            </thead>
            <tbody>
              {query.data.operations.map((r) => (
                <tr key={`${r.id}:${r.asset.id}`}>
                  <td>{displayDate(r.effective_date, intl.locale)}</td>
                  <td>
                    {formatExactMoney(
                      r.quantity,
                      { code: r.asset.code, decimalPlaces: r.asset.decimal_places },
                      intl.locale,
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!query.data.operations.length ? (
            <p>{t(direction === 'income' ? 'noIncome' : 'noActivity')}</p>
          ) : null}
          <div className={styles['toolbar']}>
            <button disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))}>
              {t('previous')}
            </button>
            <button
              disabled={!query.data.next_cursor}
              onClick={() => {
                if (query.data?.next_cursor)
                  setPages([
                    ...pages,
                    { cursor: query.data.next_cursor, version: query.data.ledger_version },
                  ]);
              }}
            >
              {t('next')}
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
