import { DateInput } from '../../routes/date-input.js';
import { reviewMessages as m } from '../integrations/review-messages.js';
import { integrationMessages } from '../integrations/messages.js';
import { IntegrationReview } from '../integrations/review.js';
import { reviewTagMetadata } from '../integrations/review-choice.js';
import { useNavigationGuard } from '../../routes/navigation-guard.js';
import { assetDesignation } from '../../routes/personal-setup.js';
import { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { Link } from 'react-router';
import {
  listBankHistory,
  createBankHistory,
  fetchBankHistoryPage,
  readBankHistory,
  applyBankHistory,
  listAccounts,
  listCategories,
  type ReadBankHistory200,
  type ListBankHistory200ItemsItem,
  type Account,
  type Category,
  type ApplyBankHistoryBodyDecisionsItem,
  type ApplyBankHistoryBody,
} from '../../api/generated/valtally.js';
import { ApiProblem } from '../../api/http.js';
import { problemCodeOf } from '../../auth/session.js';
import { problemMessage } from '../../auth/problems.js';
import { FormAlert } from '../../routes/credential-form.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import { pendingHistoryRuns, type HistoryChoice } from './history-review.js';
import { formatExactDecimal, MoneyField, parseExactMoneyInput } from '../../i18n/money.js';
import styles from '../../styles/form.module.css';
import bankStyles from './view.module.css';

type Choice = HistoryChoice;
const empty = (): Choice => ({
  selected: false,
  kind: '',
  entry: '',
  category: '',
  other: '',
  quantity: '',
  tags: [],
});
export function formatBankHistoryAmount(
  amount: string,
  direction: 'expense' | 'income',
  locale: string,
): string {
  const quantity = direction === 'expense' && amount !== '0' ? `-${amount}` : amount;
  return formatExactDecimal(quantity, locale);
}

export function BankHistory({
  spaceId,
  sourceId,
  currency,
  targetId,
  onSaved,
  onPendingChange,
}: {
  spaceId: string;
  sourceId: string;
  currency: string;
  targetId?: string;
  onSaved?: () => Promise<void>;
  onPendingChange?: (pending: boolean) => void;
}) {
  const intl = useIntl();
  const f = intl.formatMessage;
  const [open, setOpen] = useState(!!targetId),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(),
    [notice, setNotice] = useState('');
  const [runs, setRuns] = useState<ListBankHistory200ItemsItem[]>([]),
    [snapshot, setSnapshot] = useState<ReadBankHistory200>(),
    [offset, setOffset] = useState(0),
    [since, setSince] = useState(''),
    [search, setSearch] = useState('');
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [accounts, setAccounts] = useState<Account[]>([]),
    [categories, setCategories] = useState<Category[]>([]),
    [target, setTarget] = useState(targetId ?? '');
  const [choices, setChoices] = useState<Record<string, Choice>>({}),
    [reviewed, setReviewed] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const pendingCommand = useRef<{ body: ApplyBankHistoryBody; key: string } | null>(null);
  const locked = busy || uncertain;
  const stop = useRef(false),
    gate = useRef(false),
    applyKey = useRef<string | null>(null),
    createKey = useRef<string | null>(null);
  const date = (value: string | null) =>
    value
      ? intl.formatDate(value + 'T12:00:00Z', { dateStyle: 'medium', timeZone: 'UTC' })
      : f(m.unknown);
  async function action(work: () => Promise<void>) {
    if (gate.current) return;
    gate.current = true;
    setBusy(true);
    setError(undefined);
    setNotice('');
    try {
      await work();
    } catch (e) {
      setError(e);
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  function reset(force = false) {
    if (uncertain && !force) return;
    pendingCommand.current = null;
    setSearch('');
    setChoices({});
    setReviewed(false);
    applyKey.current = null;
  }
  async function loadRuns(older = false) {
    const loaded: ListBankHistory200ItemsItem[] = [];
    const end = older ? runs.length + 20 : Math.max(20, runs.length);
    for (let start = older ? runs.length : 0; start < end; start += 20) {
      const r = await listBankHistory(spaceId, {
        account_link_id: sourceId,
        offset: String(start),
      });
      if (r.status !== 200) throw new Error('history_list_failed');
      loaded.push(...r.data.items);
      if (r.data.items.length < 20) break;
    }
    setRuns((old) => (older ? [...old, ...loaded] : loaded));
    return targetId ? pendingHistoryRuns(loaded) : loaded;
  }
  useEffect(() => {
    if (targetId)
      void action(async () => {
        await metadata();
        const loaded = await loadRuns();
        const next = loaded.find((r) => r.pending_count && r.pending_count !== '0') ?? loaded[0];
        if (next) await read(next.id, 0, targetId);
      });
  }, [sourceId]);
  const defaultChoice = (row: ReadBankHistory200['rows'][number] | undefined): Choice => ({
    ...empty(),
    category: row?.suggestion?.category_id ?? '',
  });

  async function metadata() {
    setAccountsLoaded(false);
    const allAccounts: Account[] = [];
    let cursor: string | undefined;
    do {
      const r = await listAccounts(spaceId, {
        limit: '200',
        state: 'active',
        ...(cursor ? { cursor } : {}),
      });
      if (r.status !== 200) return;
      allAccounts.push(...r.data.accounts);
      cursor = r.data.next_cursor ?? undefined;
    } while (cursor);
    setAccounts(allAccounts);
    setAccountsLoaded(true);
    const allCategories: Category[] = [];
    cursor = undefined;
    do {
      const r = await listCategories(spaceId, {
        order: 'alphabetical',
        limit: '200',
        state: 'active',
        ...(cursor ? { cursor } : {}),
      });
      if (r.status !== 200) return;
      allCategories.push(...r.data.categories);
      cursor = r.data.next_cursor ?? undefined;
    } while (cursor);
    setCategories(allCategories);
  }
  async function read(id: string, start = offset, account = target): Promise<ReadBankHistory200> {
    const r = await readBankHistory(spaceId, id, {
      offset: String(start),
      ...(targetId ? { pending_only: 'true' as const } : {}),
      ...(account ? { account_id: account } : {}),
    });
    if (r.status !== 200) throw new Error('history_read_failed');
    if (r.data.account_id && account !== r.data.account_id) {
      const mapped = await read(id, start, r.data.account_id);
      setTarget(r.data.account_id);
      return mapped;
    }
    setSnapshot(r.data);
    setOffset(start);
    return r.data;
  }
  async function moreMatches(row: ReadBankHistory200['rows'][number]) {
    if (!snapshot || row.next_matches_offset == null) return;
    const response = await readBankHistory(spaceId, snapshot.id, {
      offset: String(offset),
      account_id: target,
      ...(targetId ? { pending_only: 'true' as const } : {}),
      match_row_id: row.id,
      matches_offset: String(row.next_matches_offset),
    });
    if (response.status !== 200) return;
    if (response.data.ledger_version !== snapshot.ledger_version) {
      reset();
      await read(snapshot.id, offset);
      setNotice(f(m.changedMatches));
      return;
    }
    const next = response.data.rows.find((r) => r.id === row.id);
    if (!next) return;
    setSnapshot({
      ...snapshot,
      rows: snapshot.rows.map((r) =>
        r.id !== row.id
          ? r
          : {
              ...next,
              matches: [
                ...(r.matches ?? []),
                ...next.matches.filter(
                  (candidate) =>
                    !r.matches?.some(
                      (existing) => existing.journal_entry_id === candidate.journal_entry_id,
                    ),
                ),
              ],
            },
      ),
    });
  }
  async function fetchAll(id: string) {
    let current = await read(id, 0);
    while (!stop.current && (current.state === 'loading' || current.state === 'error')) {
      await fetchBankHistoryPage(
        spaceId,
        id,
        { page: current.page },
        { 'idempotency-key': crypto.randomUUID() },
      );
      current = await read(id, 0);
    }
    await loadRuns();
  }
  function change(id: string, patch: Partial<Choice>) {
    if (uncertain) return;
    setChoices((old) => ({
      ...old,
      [id]: {
        ...(old[id] ?? defaultChoice(snapshot?.rows.find((r) => r.id === id))),
        ...(patch.kind !== undefined ? { selected: !!patch.kind } : {}),
        ...patch,
      },
    }));
    setReviewed(false);
    applyKey.current = null;
    pendingCommand.current = null;
  }
  async function confirm() {
    if (!snapshot) return;
    const decisions: ApplyBankHistoryBodyDecisionsItem[] = [];
    for (const row of snapshot.rows) {
      const choice = choices[row.id];
      if (!choice?.selected) continue;
      if (choice.kind === 'skip') {
        decisions.push({ row_id: row.id, kind: 'skip' });
        continue;
      }
      if (!choice.kind) continue;
      if (choice.kind === 'link') {
        const match = row.matches?.find((candidate) => candidate.journal_entry_id === choice.entry);
        if (!match) {
          setNotice(f(m.required));
          return;
        }
        decisions.push({
          row_id: row.id,
          kind: 'link',
          journal_entry_id: match.journal_entry_id,
          revision_id: match.revision_id,
        });
        continue;
      }
      if (choice.kind === 'import') {
        const category = choice.category;
        if (!category) {
          setNotice(f(m.required));
          return;
        }
        decisions.push({
          row_id: row.id,
          kind: row.direction,
          category_id: category,
          ...(choice.tags.length ? reviewTagMetadata(choice.tags) : {}),
          ...(choice.comment === undefined ? {} : { comment: choice.comment }),
        });
        continue;
      }
      const other = accounts.find((a) => a.id === choice.other);
      const quantity = other
        ? parseExactMoneyInput(
            choice.quantity,
            intl.locale,
            other.asset_policy.asset.decimal_places,
          )
        : undefined;
      if (!other || quantity === undefined) {
        setNotice(f(m.required));
        return;
      }
      decisions.push({
        row_id: row.id,
        kind: 'transfer',
        destination_id: other.id,
        destination_quantity: quantity,
        ...(choice.tags.length ? reviewTagMetadata(choice.tags) : {}),
        ...(choice.comment === undefined ? {} : { comment: choice.comment }),
      });
    }
    if (decisions.length === 0) {
      setNotice(f(m.required));
      return;
    }
    applyKey.current ??= crypto.randomUUID();
    pendingCommand.current ??= {
      body: {
        account_id: target,
        ledger_version: snapshot.ledger_version,
        reviewed: true,
        opening: 'unchanged',
        decisions,
      },
      key: applyKey.current,
    };
    try {
      const result = await applyBankHistory(spaceId, snapshot.id, pendingCommand.current.body, {
        'idempotency-key': pendingCommand.current.key,
      });
      if (result.status !== 200) throw new Error('review_unavailable');
    } catch (error) {
      if (!(error instanceof ApiProblem) || error.status >= 500) {
        setUncertain(true);
        setNotice(f(integrationMessages.uncertain));
      } else {
        pendingCommand.current = null;
        applyKey.current = null;
        setUncertain(false);
      }
      throw error;
    }
    setUncertain(false);
    reset(true);
    const loaded = await loadRuns();
    const next = loaded.find((run) => run.id === snapshot.id) ?? loaded[0];
    if (next) await read(next.id, 0);
    else setSnapshot(undefined);
    setNotice(
      f(m.done, {
        created: decisions.filter((d) => d.kind !== 'link' && d.kind !== 'skip').length,
        linked: decisions.filter((d) => d.kind === 'link').length,
        excluded: decisions.filter((d) => d.kind === 'skip').length,
      }),
    );
    await onSaved?.();
  }
  const eligibleAccounts = accounts.filter(
    (a) => a.asset_policy.asset.kind === 'fiat' && a.asset_policy.asset.code === currency,
  );
  const selectedCount = Object.values(choices).filter((c) => c.selected).length;
  const dirty = Object.keys(choices).length > 0;
  useNavigationGuard(busy || dirty);
  useEffect(() => {
    onPendingChange?.(busy || dirty);
    return () => onPendingChange?.(false);
  }, [busy, dirty, onPendingChange]);
  useEffect(() => {
    if (!open || busy || dirty) return;
    const timer = setInterval(
      () =>
        void action(async () => {
          const loaded = await loadRuns();
          const next =
            loaded.find((run) => run.id === snapshot?.id)?.id ??
            loaded.find((r) => r.pending_count && r.pending_count !== '0')?.id ??
            loaded[0]?.id;
          if (next) await read(next, next === snapshot?.id ? offset : 0);
          else setSnapshot(undefined);
        }),
      60_000,
    );
    return () => clearInterval(timer);
  }, [open, busy, dirty, snapshot?.id, target]);
  const visibleRows = (snapshot?.rows ?? []).filter((row) =>
    row.description
      .toLocaleLowerCase(intl.locale)
      .includes(search.trim().toLocaleLowerCase(intl.locale)),
  );
  const reviewRuns = targetId ? pendingHistoryRuns(runs) : runs;

  return (
    <div className={bankStyles['history']}>
      <button
        type="button"
        aria-expanded={open}
        disabled={locked}
        onClick={() => {
          setOpen(!open);
          if (!open)
            void action(async () => {
              await Promise.all([loadRuns(), metadata()]);
            });
        }}
      >
        {f(m.title)}
      </button>
      {open ? (
        <section aria-label={f(m.title)} className={bankStyles['import']}>
          <p>{f(m.help)}</p>
          {error !== undefined ? (
            <FormAlert message={problemMessage(problemCodeOf(error))} />
          ) : null}
          {error instanceof ApiProblem && /^[0-9a-f-]{36}$/i.test(error.correlationId) ? (
            <p>{f(m.error, { id: error.correlationId })}</p>
          ) : null}
          <p role="status">{notice}</p>
          <section className={bankStyles['step']}>
            <h3>{f(m.loadStep)}</h3>
            <div className={bankStyles['loadControls']}>
              <DateInput
                fieldClassName={styles['field']}
                label={f(m.since)}
                type="date"
                value={since}
                disabled={locked}
                onChange={(e) => {
                  setSince(e.target.value);
                  createKey.current = null;
                }}
              />
              <button
                type="button"
                disabled={locked || dirty}
                onClick={() =>
                  void action(async () => {
                    stop.current = false;
                    const r = await createBankHistory(
                      spaceId,
                      { account_link_id: sourceId, date_from: since || null },
                      {
                        'idempotency-key':
                          createKey.current ?? (createKey.current = crypto.randomUUID()),
                      },
                    );
                    if (r.status === 200) {
                      reset();
                      await loadRuns();
                      await fetchAll(r.data.id);
                      createKey.current = null;
                    }
                  })
                }
              >
                {f(m.fetch)}
              </button>
            </div>
            {busy ? (
              <button
                type="button"
                onClick={() => {
                  stop.current = true;
                }}
              >
                {f(m.stop)}
              </button>
            ) : null}
            <SearchableSelect
              name="bank-history-run"
              label={f(m.runs)}
              value={snapshot?.id ?? ''}
              options={reviewRuns.map((r) => ({
                id: r.id,
                name: f(m.run, {
                  number: intl.formatNumber(runs.length - runs.indexOf(r)),
                  count:
                    targetId && r.pending_count !== undefined
                      ? Number(r.pending_count)
                      : r.row_count,
                }),
              }))}
              emptyLabel={f(m.choose)}
              disabled={locked || dirty}
              onChange={(id) => {
                if (id)
                  void action(async () => {
                    reset();
                    await read(id, 0);
                  });
              }}
            />
            <button
              type="button"
              disabled={locked || dirty || runs.length === 0 || runs.length % 20 !== 0}
              onClick={() =>
                void action(async () => {
                  await loadRuns(true);
                })
              }
            >
              {f(m.older)}
            </button>
          </section>
          {!snapshot && targetId ? <p role="status">{f(m.noPending)}</p> : null}
          {snapshot ? (
            <>
              <div className={bankStyles['coverage']}>
                <p role="status">{f(m.state, { state: snapshot.state })}</p>
                <p>
                  {f(m.coverage, {
                    count: snapshot.row_count,
                    pages: snapshot.page,
                    from: date(snapshot.earliest_date),
                    to: date(snapshot.latest_date),
                  })}
                </p>
                {snapshot.state === 'loading' || snapshot.state === 'error' ? (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() =>
                      void action(() => {
                        stop.current = false;
                        return fetchAll(snapshot.id);
                      })
                    }
                  >
                    {f(m.resume)}
                  </button>
                ) : null}
              </div>
              {!targetId ? (
                <section className={bankStyles['step']}>
                  <h3>{f(m.accountStep)}</h3>
                  <SearchableSelect
                    name="bank-history-account"
                    label={f(m.account)}
                    value={target}
                    options={eligibleAccounts.map((a) => ({
                      id: a.id,
                      name: `${a.name} · ${assetDesignation(a.asset_policy.asset)}`,
                    }))}
                    emptyLabel={f(m.choose)}
                    disabled={
                      busy ||
                      !accountsLoaded ||
                      eligibleAccounts.length === 0 ||
                      selectedCount > 0 ||
                      snapshot.account_id !== null
                    }
                    onChange={(next) => {
                      void action(async () => {
                        const loaded = await read(snapshot.id, offset, next);
                        setTarget(loaded.account_id ?? next);
                        reset();
                      });
                    }}
                  />
                  {accountsLoaded && eligibleAccounts.length === 0 ? (
                    <p role="status" className={bankStyles['coverage']}>
                      {f(m.noMatchingAccount, { currency })}
                    </p>
                  ) : (
                    <p>{f(m.setupHelp)}</p>
                  )}
                  <div className={bankStyles['actions']}>
                    <Link to="/?view=accounts" target="_blank" rel="noreferrer">
                      {f(m.setup)}
                    </Link>
                    <button type="button" disabled={locked} onClick={() => void action(metadata)}>
                      {f(m.reload)}
                    </button>
                    <Link to="/?view=journal" target="_blank" rel="noreferrer">
                      {f(m.journal)}
                    </Link>
                  </div>
                </section>
              ) : null}
              {target ? (
                <>
                  <section className={bankStyles['step']}>
                    <h3>{f(targetId ? m.reviewStepMapped : m.reviewStep)}</h3>
                    <p className={bankStyles['reviewHelp']}>{f(m.batchHelp)}</p>
                    <div className={bankStyles['reviewToolbar']}>
                      <label className={styles['field']}>
                        {f(m.search)}
                        <input
                          type="search"
                          value={search}
                          disabled={locked}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                      </label>
                      <p>
                        {f(m.page, {
                          from: snapshot.rows.length ? offset + 1 : 0,
                          to: offset + snapshot.rows.length,
                          total: snapshot.row_count,
                        })}
                      </p>
                    </div>
                    <IntegrationReview
                      spaceId={spaceId}
                      idPrefix={'bank-' + snapshot.id}
                      rows={snapshot.rows.map((row) => {
                        const amount = `${formatBankHistoryAmount(row.amount, row.direction, intl.locale)} ${row.currency}`;
                        return {
                          id: row.id,
                          description: row.description,
                          date: row.date,
                          direction: row.direction,
                          amount: <bdi>{amount}</bdi>,
                          editable: row.decision === 'unreviewed' && row.status === 'BOOK',
                          selectByDefault: row.amount !== '0',
                          actions:
                            row.amount === '0' ? ['skip'] : ['import', 'skip', 'link', 'transfer'],
                          suggestion: row.suggestion,
                          defaultComment: row.description,
                          note: (
                            <>
                              {row.amount === '0' ? <p>{f(m.zero)}</p> : null}
                              {row.overlap ? <p>{f(m.overlap)}</p> : null}
                              {row.fallback_identity ? <p>{f(m.fallback)}</p> : null}
                              {row.decision !== 'unreviewed' ? (
                                <p>
                                  {f(m.handled, {
                                    decision:
                                      row.linked && row.decision === 'imported'
                                        ? 'linked'
                                        : row.decision,
                                  })}
                                </p>
                              ) : row.status !== 'BOOK' ? (
                                <p>{f(m.pending, { status: row.status })}</p>
                              ) : null}
                            </>
                          ),
                        };
                      })}
                      visibleIds={visibleRows.map((row) => row.id)}
                      choices={choices}
                      categories={categories}
                      busy={locked}
                      submitBusy={busy}
                      ready={snapshot.state === 'ready' && !!target}
                      reviewed={reviewed}
                      onChange={change}
                      onReviewedChange={setReviewed}
                      onClear={() => reset()}
                      onConfirm={() => void action(confirm)}
                      renderDetails={(item, choice) => {
                        const row = snapshot.rows.find((row) => row.id === item.id)!;
                        const other = accounts.find((a) => a.id === choice.other);
                        return (
                          <div className={bankStyles['columns']}>
                            {choice.kind === 'link' ? (
                              <div>
                                <p>{f(m.linkHelp)}</p>
                                <SearchableSelect
                                  name={'bank-link-' + row.id}
                                  label={f(m.linkTarget)}
                                  value={choice.entry}
                                  options={(row.matches ?? []).map((candidate) => ({
                                    id: candidate.journal_entry_id,
                                    name: f(m.match, {
                                      kind: candidate.kind,
                                      comment: candidate.comment ?? '',
                                      id: candidate.journal_entry_id,
                                    }),
                                  }))}
                                  emptyLabel={f(m.choose)}
                                  disabled={locked}
                                  onChange={(entry) => change(row.id, { entry })}
                                />
                                {!row.matches?.length ? <p>{f(m.noCandidates)}</p> : null}
                                {row.next_matches_offset != null ? (
                                  <button
                                    type="button"
                                    disabled={locked}
                                    onClick={() => void action(() => moreMatches(row))}
                                  >
                                    {f(m.moreMatches)}
                                  </button>
                                ) : null}
                              </div>
                            ) : null}
                            {choice.kind === 'transfer' ? (
                              <>
                                <SearchableSelect
                                  name={'bank-counterpart-' + row.id}
                                  label={f(m.counterpart)}
                                  value={choice.other}
                                  options={accounts
                                    .filter(
                                      (a) =>
                                        a.id !== target && a.asset_policy.asset.kind === 'fiat',
                                    )
                                    .map((a) => ({
                                      id: a.id,
                                      name: `${a.name} · ${assetDesignation(a.asset_policy.asset)}`,
                                    }))}
                                  emptyLabel={f(m.choose)}
                                  disabled={locked}
                                  onChange={(other) => change(row.id, { other, quantity: '' })}
                                />
                                {other ? (
                                  <MoneyField
                                    name={'counterpart-' + row.id}
                                    label={f(m.counterpartAmount)}
                                    value={choice.quantity}
                                    decimalPlaces={other.asset_policy.asset.decimal_places}
                                    disabled={locked}
                                    onChange={(quantity) => change(row.id, { quantity })}
                                  />
                                ) : null}
                              </>
                            ) : null}
                          </div>
                        );
                      }}
                    />
                  </section>
                  <div className={bankStyles['actions']}>
                    <button
                      type="button"
                      disabled={locked || dirty || offset === 0}
                      onClick={() =>
                        void action(async () => {
                          reset();
                          await read(snapshot.id, Math.max(0, offset - 50));
                        })
                      }
                    >
                      {f(m.prev)}
                    </button>
                    <button
                      type="button"
                      disabled={locked || dirty || offset + 50 >= snapshot.row_count}
                      onClick={() =>
                        void action(async () => {
                          reset();
                          await read(snapshot.id, offset + 50);
                        })
                      }
                    >
                      {f(m.next)}
                    </button>
                  </div>
                  {selectedCount > 0 ? <p>{f(m.pagingHelp)}</p> : null}
                </>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
