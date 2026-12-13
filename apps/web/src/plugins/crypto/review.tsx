import { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { Link } from 'react-router';
import {
  applyCryptoReview,
  readCryptoReview,
  readCryptoReviewSettings,
  listAccounts,
  listCategories,
  syncCryptoConnection,
  type Space,
  type Account,
  type Category,
  type ReadCryptoReview200,
  type ReadCryptoReviewSettings200,
  type ApplyCryptoReviewBody,
} from '../../api/generated/valtally.js';
import { ApiProblem } from '../../api/http.js';
import { FormAlert } from '../../routes/credential-form.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import { useNavigationGuard } from '../../routes/navigation-guard.js';
import { formatExactDecimal } from '../../i18n/money.js';
import {
  cryptoReviewStatus,
  cryptoReviewAccountIssues,
  cryptoReviewSettingsHref,
  sourceAssetLabel,
} from './review-presentation.js';
import view from '../integrations/review.module.css';
import { IntegrationReview, emptyReviewChoice } from '../integrations/review.js';
import { reviewTagMetadata, type ReviewChoice } from '../integrations/review-choice.js';
import { integrationMessages as m } from '../integrations/messages.js';
import { reviewMessages as common } from '../integrations/review-messages.js';
import { workflowMessages } from '../enable-banking/review-summary.js';
import css from '../enable-banking/view.module.css';

type Choice = ReviewChoice & {
  feeCategory?: string;
  feeBasis?: 'separate' | 'included';
  links?: Record<string, string>;
};
export function CryptoReviewJournal({
  space,
  connectionId,
  onSaved,
  onPendingChange,
}: {
  space: Space;
  connectionId: string;
  onSaved: () => Promise<void>;
  onPendingChange: (value: boolean) => void;
}) {
  const intl = useIntl(),
    f = intl.formatMessage;
  const [snapshot, setSnapshot] = useState<ReadCryptoReview200>(),
    [accounts, setAccounts] = useState<Account[]>([]),
    [categories, setCategories] = useState<Category[]>([]),
    [assets, setAssets] = useState<ReadCryptoReviewSettings200['assets']>([]);
  const [choices, setChoices] = useState<Record<string, Choice>>({}),
    [reviewed, setReviewed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(),
    [notice, setNotice] = useState('');
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]),
    [search, setSearch] = useState(''),
    [uncertain, setUncertain] = useState(false);
  const gate = useRef(false),
    command = useRef<{ body: ApplyCryptoReviewBody; key: string } | null>(null);
  const dirty = Object.keys(choices).length > 0;
  useNavigationGuard(busy || dirty || uncertain);
  useEffect(() => {
    onPendingChange(busy || dirty || uncertain);
    return () => onPendingChange(false);
  }, [busy, dirty, uncertain, onPendingChange]);
  async function action(work: () => Promise<void>) {
    if (gate.current) return;
    gate.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (error) {
      setError(error);
    } finally {
      setBusy(false);
      gate.current = false;
    }
  }
  async function read(cursor: string | undefined) {
    const r = await readCryptoReview(space.id, connectionId, cursor ? { cursor } : {});
    if (r.status !== 200) throw new Error('review_unavailable');
    setSnapshot(r.data);
  }
  async function moreMatches(
    row: ReadCryptoReview200['items'][number],
    component: ReadCryptoReview200['items'][number]['components'][number],
  ) {
    if (!snapshot || component.next_matches_offset === null) return;
    const choice = choiceOf(row.id);
    const r = await readCryptoReview(space.id, connectionId, {
      transaction_id: row.id,
      match_component_id: component.id,
      matches_offset: String(component.next_matches_offset),
      ...(choice.feeBasis ? { fee_basis: choice.feeBasis } : {}),
    });
    if (r.status !== 200) throw new Error('review_unavailable');
    const nextRow = r.data.items.find((item) => item.id === row.id);
    if (
      r.data.ledger_version !== snapshot.ledger_version ||
      r.data.settings_version !== snapshot.settings_version ||
      r.data.timezone !== snapshot.timezone ||
      nextRow?.revision !== row.revision
    )
      throw new ApiProblem(412, 'precondition_failed', '', []);
    const next = nextRow.components.find((item) => item.id === component.id);
    if (!next) throw new Error('review_unavailable');
    setSnapshot({
      ...snapshot,
      items: snapshot.items.map((item) =>
        item.id !== row.id
          ? item
          : {
              ...item,
              components: item.components.map((existing) =>
                existing.id !== component.id
                  ? existing
                  : {
                      ...existing,
                      next_matches_offset: next.next_matches_offset,
                      matches: [
                        ...existing.matches,
                        ...next.matches.filter(
                          (candidate) =>
                            !existing.matches.some(
                              (prior) => prior.journal_entry_id === candidate.journal_entry_id,
                            ),
                        ),
                      ],
                    },
              ),
            },
      ),
    });
  }
  async function metadata() {
    const all: Account[] = [],
      cats: Category[] = [];
    let cursor: string | undefined;
    do {
      const r = await listAccounts(space.id, {
        state: 'active',
        limit: '200',
        ...(cursor ? { cursor } : {}),
      });
      if (r.status !== 200) throw new Error('accounts_unavailable');
      all.push(...r.data.accounts);
      cursor = r.data.next_cursor ?? undefined;
    } while (cursor);
    do {
      const r = await listCategories(space.id, {
        state: 'active',
        limit: '200',
        ...(cursor ? { cursor } : {}),
      });
      if (r.status !== 200) throw new Error('categories_unavailable');
      cats.push(...r.data.categories);
      cursor = r.data.next_cursor ?? undefined;
    } while (cursor);
    const sourceAssets: ReadCryptoReviewSettings200['assets'] = [];
    do {
      const r = await readCryptoReviewSettings(space.id, connectionId, cursor ? { cursor } : {});
      if (r.status !== 200) throw new Error('settings_unavailable');
      sourceAssets.push(...r.data.assets);
      cursor = r.data.next_cursor ?? undefined;
    } while (cursor);
    setAssets(sourceAssets);
    setAccounts(all);
    setCategories(cats);
  }
  useEffect(() => {
    void action(async () => {
      await metadata();
      await read(cursors.at(-1));
    });
  }, [space.id, connectionId]);
  const choiceOf = (id: string): Choice => choices[id] ?? emptyReviewChoice();
  function change(id: string, patch: Partial<Choice>) {
    if (uncertain) return;
    command.current = null;
    setReviewed(false);
    setChoices((old) => ({
      ...old,
      [id]: {
        ...(old[id] ?? emptyReviewChoice()),
        ...(patch.kind !== undefined ? { selected: !!patch.kind } : {}),
        ...patch,
      },
    }));
  }
  function clear() {
    if (uncertain) return;
    command.current = null;
    setChoices({});
    setReviewed(false);
    setNotice('');
    void action(() => read(cursors.at(-1)));
  }
  async function confirm() {
    if (!snapshot) return;
    if (!command.current) {
      const decisions: ApplyCryptoReviewBody['decisions'] = [];
      for (const row of snapshot.items) {
        const choice = choiceOf(row.id);
        if (!choice.selected || !choice.kind) continue;
        const principal = row.components[0];
        if (choice.kind !== 'skip' && (row.reason || row.components.some((c) => !c.mapped)))
          throw new ApiProblem(422, 'validation_failed', '', []);
        if (choice.kind === 'import' && principal?.kind !== 'swap' && !choice.category)
          throw new ApiProblem(422, 'validation_failed', '', []);
        if (
          choice.kind !== 'skip' &&
          row.components.some(
            (c) => c.kind === 'fee' && (choice.kind !== 'link' || !choice.links?.[c.id]),
          ) &&
          !choice.feeCategory
        )
          throw new ApiProblem(422, 'validation_failed', '', []);
        const links =
          choice.kind === 'link'
            ? row.components.flatMap((component) => {
                if (component.kind === 'fee' && !choice.links?.[component.id]) return [];
                const candidate = component.matches.find(
                  (c) => c.journal_entry_id === choice.links?.[component.id],
                );
                if (!candidate) throw new ApiProblem(422, 'validation_failed', '', []);
                return [
                  {
                    component_id: component.id,
                    journal_entry_id: candidate.journal_entry_id,
                    revision_id: candidate.revision_id,
                  },
                ];
              })
            : undefined;
        decisions.push({
          transaction_id: row.id,
          revision: row.revision,
          kind: choice.kind,
          ...(choice.category ? { category_id: choice.category } : {}),
          ...(choice.other ? { other_account_id: choice.other } : {}),
          ...(choice.feeCategory ? { fee_category_id: choice.feeCategory } : {}),
          ...(choice.feeBasis ? { fee_basis: choice.feeBasis } : {}),
          ...(choice.comment !== undefined ? { comment: choice.comment } : {}),
          ...(choice.kind === 'import' || choice.kind === 'transfer'
            ? reviewTagMetadata(choice.tags)
            : { tag_ids: reviewTagMetadata(choice.tags).tag_ids }),
          ...(links ? { links } : {}),
        });
      }
      command.current = {
        body: {
          ledger_version: snapshot.ledger_version,
          settings_version: snapshot.settings_version,
          timezone: snapshot.timezone,
          reviewed: true,
          decisions,
        },
        key: crypto.randomUUID(),
      };
    }
    try {
      const r = await applyCryptoReview(space.id, connectionId, command.current.body, {
        'idempotency-key': command.current.key,
      });
      if (r.status !== 200) throw new Error('review_unavailable');
    } catch (error) {
      if (!(error instanceof ApiProblem) || error.status >= 500) {
        setUncertain(true);
        setNotice(f(m.uncertain));
      } else {
        command.current = null;
        setUncertain(false);
      }
      throw error;
    }
    command.current = null;
    setUncertain(false);
    setChoices({});
    setReviewed(false);
    setNotice(f(m.completed));
    await read(cursors.at(-1));
    await onSaved();
  }
  const assetLabel = (id: string) => sourceAssetLabel(id, assets);
  const issues =
    snapshot?.items
      .filter((row) => row.state === 'unreviewed')
      .map((row) => cryptoReviewAccountIssues(row, accounts, assets)) ?? [];
  const unmappedAssets = [...new Set(issues.flatMap((issue) => issue.missing))];
  const unusableAssets = [...new Set(issues.flatMap((issue) => issue.unusable))];
  const settingsLink = (
    label: string,
    focus: 'mapping' | 'history' = 'mapping',
    assetId?: string,
  ) => (
    <Link
      to={cryptoReviewSettingsHref(connectionId, focus, assetId)}
      aria-disabled={busy || dirty || uncertain}
      onClick={(event) => {
        if (busy || dirty || uncertain) event.preventDefault();
      }}
    >
      {label}
    </Link>
  );
  const amounts = (
    items: readonly {
      kind: string;
      amount: string;
      asset_id: string;
      destination_amount?: string;
      destination_asset_id?: string;
    }[],
    detailed = false,
  ) =>
    items.map((item, index) => (
      <div key={index}>
        {f(m.component, {
          kind: item.kind,
          amount: formatExactDecimal(item.amount, intl.locale),
          asset: assetLabel(item.asset_id),
        })}
        {detailed ? (
          <small>
            <code>{item.asset_id}</code>
          </small>
        ) : null}
        {item.destination_amount && item.destination_asset_id ? (
          <div>
            {f(m.component, {
              kind: 'income',
              amount: formatExactDecimal(item.destination_amount, intl.locale),
              asset: assetLabel(item.destination_asset_id),
            })}
            {detailed ? (
              <small>
                <code>{item.destination_asset_id}</code>
              </small>
            ) : null}
          </div>
        ) : null}
      </div>
    ));
  return (
    <section className={css['workspace'] + ' ' + view['reviewWorkspace']} aria-busy={busy}>
      <div className={css['actions']}>
        <button
          type="button"
          disabled={busy || dirty || uncertain}
          onClick={() => void action(() => read(cursors.at(-1)))}
        >
          {f(m.reloadReview)}
        </button>
        <button
          type="button"
          disabled={busy || dirty || uncertain}
          onClick={() =>
            void action(async () => {
              const r = await syncCryptoConnection(space.id, connectionId, { mode: 'incremental' });
              if (r.status !== 200) throw new Error('sync_unavailable');
              if (r.data.status === 'failed') setNotice(f(workflowMessages.failed));
              await read(cursors.at(-1));
            })
          }
        >
          {f(m.loadSource)}
        </button>
        {settingsLink(f(m.mappings))}
      </div>
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {snapshot?.sync_failed ? <p role="status">{f(workflowMessages.failed)}</p> : null}
      {snapshot?.history_incomplete ? (
        <div className={view['prerequisite']} role="status">
          <p>{f(m.incompleteReview)}</p>
          {settingsLink(f(m.continueHistory), 'history')}
        </div>
      ) : null}
      {unmappedAssets.length || unusableAssets.length ? (
        <div className={view['prerequisite']}>
          <strong>{f(unmappedAssets.length ? m.mappingAction : m.accountReviewRequired)}</strong>
          {unmappedAssets.length ? (
            <p>{f(m.mappingHelp, { assets: intl.formatList(unmappedAssets.map(assetLabel)) })}</p>
          ) : null}
          {unusableAssets.length ? (
            <p>
              {f(m.unusableAccounts, { assets: intl.formatList(unusableAssets.map(assetLabel)) })}
            </p>
          ) : null}
          {unmappedAssets.length ? (
            <ul>
              {unmappedAssets.map((id) => (
                <li key={id}>
                  {settingsLink(f(m.mapAsset, { asset: assetLabel(id) }), 'mapping', id)}
                </li>
              ))}
            </ul>
          ) : (
            settingsLink(f(m.openMapping))
          )}
        </div>
      ) : null}
      {dirty ? <p className={css['reviewHelp']}>{f(m.clearBeforeSetup)}</p> : null}
      <label>
        {f(m.searchReview)}
        <input
          type="search"
          value={search}
          disabled={busy || uncertain}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      {snapshot ? (
        <IntegrationReview
          compact
          spaceId={space.id}
          idPrefix={'crypto-' + connectionId}
          categories={categories}
          choices={choices}
          busy={busy || uncertain}
          submitBusy={busy}
          ready
          reviewed={reviewed}
          onChange={change}
          onReviewedChange={setReviewed}
          onClear={clear}
          onConfirm={() => void action(confirm)}
          visibleIds={snapshot.items
            .filter((row) =>
              [
                row.description,
                row.date,
                ...row.components.flatMap((c) => [
                  assetLabel(c.asset_id),
                  c.destination_asset_id ? assetLabel(c.destination_asset_id) : '',
                ]),
                ...(row.source_amounts ?? []).map((a) => assetLabel(a.asset_id)),
              ]
                .join(' ')
                .toLocaleLowerCase(intl.locale)
                .includes(search.toLocaleLowerCase(intl.locale)),
            )
            .map((row) => row.id)}
          rows={snapshot.items.map((row) => ({
            id: row.id,
            description: f(m.operationType, {
              kind:
                row.components[0]?.kind ??
                ((row.source_amounts ?? []).filter((a) => a.kind !== 'fee').length > 1
                  ? 'swap'
                  : (row.source_amounts?.[0]?.kind ?? 'unknown')),
            }),
            reference: row.description,
            status: cryptoReviewStatus(row),
            date: row.date,
            editable: row.state === 'unreviewed',
            selectByDefault: !row.reason && row.components.every((c) => c.mapped),
            ...(row.components[0]?.kind === 'income' || row.components[0]?.kind === 'expense'
              ? { direction: row.components[0].kind }
              : {}),
            actions:
              row.reason || row.components.some((c) => !c.mapped)
                ? ['skip']
                : row.components[0]?.kind === 'swap'
                  ? ['import', 'skip', 'link']
                  : ['import', 'skip', 'link', 'transfer'],
            amount: row.components.length ? (
              amounts(row.components)
            ) : row.source_amounts?.length ? (
              <>
                <small>{f(m.originalAmounts)}</small>
                {amounts(row.source_amounts)}
              </>
            ) : (
              <span>{f(m.sourceFactsUnavailable)}</span>
            ),
            note: (
              <>
                {row.state !== 'unreviewed' ? <p>{f(m.state, { state: row.state })}</p> : null}
                {row.state !== 'unreviewed' ? (
                  <section className={view['sourceFacts']}>
                    <h3>{f(m.originalAmounts)}</h3>
                    {amounts(
                      row.source_amounts?.length ? row.source_amounts : row.components,
                      true,
                    )}
                  </section>
                ) : null}
                {row.reason ? <p>{f(m.reason, { reason: row.reason })}</p> : null}
                {row.components.some((c) => !c.mapped) ? (
                  <p className={view['actions']}>
                    <span>{f(m.accountReviewRequired)}</span>
                    {settingsLink(
                      f(m.openMapping),
                      'mapping',
                      cryptoReviewAccountIssues(row, accounts, assets).missing[0],
                    )}
                  </p>
                ) : null}
              </>
            ),
          }))}
          renderDetails={(item) => {
            const row = snapshot.items.find((row) => row.id === item.id)!,
              choice = choiceOf(row.id),
              principal = row.components[0];
            return (
              <div className={css['columns']}>
                {row.source_amounts?.length ? (
                  <section className={view['sourceFacts']}>
                    <h3>{f(m.originalAmounts)}</h3>
                    {amounts(row.source_amounts, true)}
                    <p className={css['reviewHelp']}>
                      {f(
                        row.fee_basis_required || choice.feeBasis
                          ? m.originalAmountsHelp
                          : m.sourceFactsHelp,
                      )}
                    </p>
                  </section>
                ) : null}
                {choice.feeBasis && row.components.length ? (
                  <section className={view['sourceFacts']}>
                    <h3>{f(m.reviewAmounts)}</h3>
                    {amounts(row.components, true)}
                  </section>
                ) : null}
                {row.fee_basis_required || choice.feeBasis ? (
                  <label>
                    {f(m.basis)}
                    <select
                      value={choice.feeBasis ?? ''}
                      disabled={busy || uncertain}
                      onChange={(event) => {
                        const feeBasis = event.target.value as Choice['feeBasis'];
                        if (!feeBasis) return;
                        void action(async () => {
                          const r = await readCryptoReview(space.id, connectionId, {
                            transaction_id: row.id,
                            fee_basis: feeBasis,
                          });
                          if (r.status !== 200) throw new Error('review_unavailable');
                          if (
                            r.data.ledger_version !== snapshot.ledger_version ||
                            r.data.settings_version !== snapshot.settings_version ||
                            r.data.timezone !== snapshot.timezone
                          )
                            throw new ApiProblem(412, 'precondition_failed', '', []);
                          const revised = r.data.items.find((item) => item.id === row.id);
                          if (!revised || revised.revision !== row.revision)
                            throw new ApiProblem(412, 'precondition_failed', '', []);
                          setSnapshot({
                            ...snapshot,
                            items: snapshot.items.map((i) => (i.id === row.id ? revised : i)),
                          });
                          change(row.id, { feeBasis });
                        });
                      }}
                    >
                      <option value="">{f(common.choose)}</option>
                      <option value="separate">{f(m.separate)}</option>
                      <option value="included">{f(m.included)}</option>
                    </select>
                  </label>
                ) : null}
                {row.components.map((component) => (
                  <div key={component.id}>
                    <p>
                      {component.account_name
                        ? f(m.account, { account: component.account_name })
                        : f(m.unmappedAsset, { asset: assetLabel(component.asset_id) })}
                    </p>
                    <p>
                      <code>{component.asset_id}</code>
                    </p>
                    {component.kind === 'swap' ? (
                      <p>
                        {component.destination_account_name
                          ? f(m.destination, {
                              amount: formatExactDecimal(
                                component.destination_amount!,
                                intl.locale,
                              ),
                              asset: assetLabel(component.destination_asset_id!),
                              account: component.destination_account_name,
                            })
                          : f(m.unmappedAsset, {
                              asset: assetLabel(component.destination_asset_id!),
                            })}
                        <br />
                        <code>{component.destination_asset_id}</code>
                      </p>
                    ) : null}
                    {choice.kind === 'link' ? (
                      <SearchableSelect
                        name={'crypto-link-' + row.id + '-' + component.id}
                        label={f(common.linkTarget)}
                        value={choice.links?.[component.id] ?? ''}
                        options={[
                          ...(component.kind === 'fee' ? [{ id: '', name: f(m.newFee) }] : []),
                          ...component.matches.map((c) => ({
                            id: c.journal_entry_id,
                            name: f(common.match, {
                              kind: c.kind,
                              comment: c.comment ?? '',
                              id: c.journal_entry_id,
                            }),
                          })),
                        ]}
                        emptyLabel={f(component.kind === 'fee' ? m.newFee : common.choose)}
                        disabled={busy || uncertain}
                        onChange={(id) =>
                          change(row.id, { links: { ...choice.links, [component.id]: id } })
                        }
                      />
                    ) : null}
                    {choice.kind === 'link' && component.next_matches_offset !== null ? (
                      <button
                        type="button"
                        disabled={busy || uncertain}
                        onClick={() => void action(() => moreMatches(row, component))}
                      >
                        {f(common.moreMatches)}
                      </button>
                    ) : null}
                  </div>
                ))}
                {choice.kind === 'transfer' && principal ? (
                  <SearchableSelect
                    name={'crypto-other-' + row.id}
                    label={f(common.counterpart)}
                    value={choice.other}
                    options={accounts
                      .filter(
                        (a) =>
                          a.id !== principal.account_id &&
                          a.asset_policy.asset.id ===
                            accounts.find((a) => a.id === principal.account_id)?.asset_policy.asset
                              .id,
                      )
                      .map((a) => ({ id: a.id, name: a.name }))}
                    emptyLabel={f(common.choose)}
                    disabled={busy || uncertain}
                    onChange={(other) => change(row.id, { other })}
                  />
                ) : null}
                {(choice.kind === 'import' ||
                  choice.kind === 'transfer' ||
                  choice.kind === 'link') &&
                row.components.some(
                  (c) => c.kind === 'fee' && (choice.kind !== 'link' || !choice.links?.[c.id]),
                ) ? (
                  <SearchableSelect
                    name={'crypto-fee-' + row.id}
                    label={f(m.feeCategory)}
                    value={choice.feeCategory ?? ''}
                    options={categories
                      .filter((c) => c.direction === 'expense')
                      .map((c) => ({ id: c.id, name: c.path ?? c.name }))}
                    emptyLabel={f(common.choose)}
                    disabled={busy || uncertain}
                    onChange={(feeCategory) => change(row.id, { feeCategory })}
                  />
                ) : null}
                {row.components.length > 1 ? <p>{f(m.group)}</p> : null}
              </div>
            );
          }}
        />
      ) : null}
      <div className={css['actions']}>
        <button
          type="button"
          disabled={busy || dirty || uncertain || cursors.length < 2}
          onClick={() =>
            void action(async () => {
              const next = cursors.slice(0, -1);
              await read(next.at(-1));
              setCursors(next);
            })
          }
        >
          {f(m.previous)}
        </button>
        <button
          type="button"
          disabled={busy || dirty || uncertain || !snapshot?.next_cursor}
          onClick={() =>
            void action(async () => {
              const next = snapshot!.next_cursor!;
              await read(next);
              setCursors((old) => [...old, next]);
            })
          }
        >
          {f(m.next)}
        </button>
      </div>
    </section>
  );
}
