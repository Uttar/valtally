import { useDemoReadOnly } from '../../auth/session.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import { useSearchParams } from 'react-router';
import {
  listDebts,
  type AccountAsset,
  type ListJournal200OperationsItem,
  type Space,
} from '../../api/generated/valtally.js';
import { spaceQueryKey } from '../../api/space-cache.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { formatExactMoney } from '../../i18n/money.js';
import { FormAlert } from '../../routes/credential-form.js';
import { PageHeading } from '../../routes/page-heading.js';
import { EntryPicker } from '../../routes/entry-picker.js';
import { displayDate } from '../../routes/journal-period.js';
import ui from '../../routes/workspace.module.css';
import { DebtActivity } from './activity.js';
import { DebtDeletion } from './deletion.js';
import { DebtEditor } from './editor.js';
import { debtMessages } from './messages.js';
import { DebtPayment } from './payment.js';
import type { Debt } from './shared.js';
import styles from './view.module.css';
export function Debts({
  space,
  onHistory,
  onSaved,
  onOperation,
}: {
  space: Space;
  onHistory: (id: string, name: string) => void;
  onSaved: () => Promise<void>;
  onOperation: (operation: ListJournal200OperationsItem) => void;
}) {
  const intl = useIntl();
  const readOnly = useDemoReadOnly();
  const t = (k: keyof typeof debtMessages) => intl.formatMessage(debtMessages[k]);
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const direction = params.get('debtDirection') ?? '';
  const partyId = params.get('debtParty') ?? '';
  const state = params.get('debtState') ?? '';
  const activity = params.get('debtTab') === 'operations';
  function filter(key: string, value: string) {
    if (key === 'counterparty') {
      key = 'debtParty';
      value = query.data?.debts.find((d) => d.counterparty === value)?.id ?? '';
    }
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  }
  const [editor, setEditor] = useState<{ debt: Debt | undefined; counterparty?: string }>();
  const [payment, setPayment] = useState<{ debt: Debt; repayment: boolean }>();
  const [deletion, setDeletion] = useState<{ debt: Debt; ledgerVersion: string }>();
  const [deleted, setDeleted] = useState(false);
  const [saved, setSaved] = useState(false);
  const query = useQuery({
    queryKey: spaceQueryKey(space.id, 'debts'),
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      const r = await listDebts(space.id, { signal });
      if (r.status !== 200) throw new Error('debts unavailable');
      return r.data;
    },
  });
  const counterparty = query.data?.debts.find((d) => d.id === partyId)?.counterparty ?? '';
  const counterparties = [...new Set(query.data?.debts.map((d) => d.counterparty) ?? [])].sort(
    (a, b) => a.localeCompare(b, intl.locale),
  );
  const rows = query.data?.debts.filter(
    (d) =>
      (!direction || d.direction === direction) &&
      (!state || d.state === state) &&
      (!counterparty || d.counterparty === counterparty),
  );
  const money = (value: string, asset: AccountAsset) =>
    formatExactMoney(
      value,
      {
        code: asset.code,
        decimalPlaces: asset.decimal_places,
        displayLabel: asset.short_designation ?? asset.display_name,
      },
      intl.locale,
    );
  async function refresh() {
    await onSaved();
    await client.invalidateQueries({ queryKey: spaceQueryKey(space.id, 'debt-accounts') });
    await client.invalidateQueries({ queryKey: spaceQueryKey(space.id, 'debt-activity') });
    await query.refetch({ throwOnError: true });
  }
  return (
    <section className={`${ui['workspace']} ${styles['workspace']}`}>
      <PageHeading
        title={t('title')}
        description={t('hint')}
        actions={
          readOnly ? null : (
            <button
              className={ui['primary']}
              onClick={() => {
                setSaved(false);
                setEditor({ debt: undefined, counterparty });
              }}
            >
              {t('add')}
            </button>
          )
        }
      />
      {query.error ? <FormAlert message={problemMessage(problemCodeOf(query.error))} /> : null}
      {query.isPending ? <p role="status">{t('loading')}</p> : null}
      {saved ? <p role="status">{t('saved')}</p> : null}
      {deleted ? <p role="status">{t('deleted')}</p> : null}
      {query.data?.totals.length ? (
        <section aria-label={t('totals')}>
          <h2>{t('totals')}</h2>
          <div className={styles['grid']}>
            {query.data.totals.map((total) => (
              <div className={styles['panel']} key={total.asset.id}>
                <dl className={styles['metrics']}>
                  <div>
                    <dt>{t('lent')}</dt>
                    <dd>{money(total.owed_to_me, total.asset)}</dd>
                  </div>
                  <div>
                    <dt>{t('borrowed')}</dt>
                    <dd>{money(total.i_owe, total.asset)}</dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>
        </section>
      ) : null}
      <div className={`${styles['toolbar']} ${styles['filters']}`}>
        <label className={ui['field']}>
          {t('direction')}
          <select value={direction} onChange={(e) => filter('debtDirection', e.target.value)}>
            <option value="">{t('all')}</option>
            <option value="lent">{t('lent')}</option>
            <option value="borrowed">{t('borrowed')}</option>
          </select>
        </label>
        <label className={ui['field']}>
          {t('state')}
          <select value={state} onChange={(e) => filter('debtState', e.target.value)}>
            <option value="">{t('all')}</option>
            {(['draft', 'open', 'overdue', 'settled', 'review'] as const).map((s) => (
              <option value={s} key={s}>
                {t(s)}
              </option>
            ))}
          </select>
        </label>
        <EntryPicker
          spaceId={space.id}
          kind="tag"
          label={t('counterparty')}
          localChoices={[
            { id: '', name: t('allCounterparties') },
            ...counterparties.map((name) => ({ id: `counterparty:${name}`, name })),
          ]}
          selected={{
            id: counterparty ? `counterparty:${counterparty}` : '',
            name: counterparty || t('allCounterparties'),
          }}
          onSelect={(choice) => filter('counterparty', choice.id ? choice.name : '')}
        />
        {direction || state || counterparty || params.get('debtFrom') || params.get('debtTo') ? (
          <button
            onClick={() =>
              setParams(
                { view: 'debts', ...(activity ? { debtTab: 'operations' } : {}) },
                { replace: true },
              )
            }
          >
            {t('resetFilters')}
          </button>
        ) : null}
        <button
          onClick={() => {
            void query.refetch();
            void client.invalidateQueries({ queryKey: spaceQueryKey(space.id, 'debt-activity') });
          }}
        >
          {t('refresh')}
        </button>
      </div>
      <div className={styles['toolbar']}>
        <div
          className={`${ui['entryModes']} ${styles['viewModes']}`}
          role="group"
          aria-label={t('title')}
        >
          <button aria-pressed={!activity} onClick={() => filter('debtTab', '')}>
            {t('debtCards')}
          </button>
          <button aria-pressed={activity} onClick={() => filter('debtTab', 'operations')}>
            {t('operations')}
          </button>
        </div>
        {rows?.length ? (
          <p className={ui['muted']}>
            {intl.formatMessage(debtMessages.filteredDebts, { count: rows.length })}
          </p>
        ) : null}
        {counterparty ? (
          <strong>
            <bdi>{counterparty}</bdi>
          </strong>
        ) : null}
      </div>
      {activity ? (
        <DebtActivity
          space={space}
          debts={rows ?? []}
          ready={query.isSuccess}
          from={params.get('debtFrom') ?? ''}
          to={params.get('debtTo') ?? ''}
          onFrom={(value) => filter('debtFrom', value)}
          onTo={(value) => filter('debtTo', value)}
          onOperation={onOperation}
        />
      ) : (
        <>
          {query.isSuccess && rows?.length === 0 ? (
            <p>{t(direction || state || counterparty ? 'empty' : 'noDebts')}</p>
          ) : null}
          <div className={styles['grid']}>
            {rows?.map((d) => (
              <article key={d.id} className={styles['panel']} data-state={d.state}>
                <header>
                  <h2>
                    <button
                      className={styles['personLink']}
                      title={t('counterpartyDebts')}
                      onClick={() => filter('counterparty', d.counterparty)}
                    >
                      <bdi>{d.counterparty}</bdi>
                    </button>
                  </h2>
                  <span>{t(d.direction)}</span>
                </header>
                <p className={styles['state']}>{t(d.state)}</p>
                <dl className={styles['metrics']}>
                  <div>
                    <dt>{t('principal')}</dt>
                    <dd>{money(d.principal, d.asset)}</dd>
                  </div>
                  <div>
                    <dt>{t('repaid')}</dt>
                    <dd>{money(d.repaid, d.asset)}</dd>
                  </div>
                  <div>
                    <dt>{t('remaining')}</dt>
                    <dd>{money(d.remaining, d.asset)}</dd>
                  </div>
                </dl>
                <p>
                  {intl.formatMessage(debtMessages.mapping, { name: <bdi>{d.account_name}</bdi> })}
                </p>
                {d.first_date ? (
                  <p>
                    {intl.formatMessage(debtMessages.started, {
                      date: displayDate(d.first_date, intl.locale),
                    })}
                  </p>
                ) : null}
                {d.due_date ? (
                  <p>
                    {intl.formatMessage(debtMessages.dueValue, {
                      date: displayDate(d.due_date, intl.locale),
                    })}
                  </p>
                ) : null}
                {d.note ? (
                  <p className={styles['note']}>
                    <bdi>{d.note}</bdi>
                  </p>
                ) : null}
                {d.archived ? <p>{t('archived')}</p> : null}
                {d.state === 'review' ? <p role="status">{t('reviewHint')}</p> : null}
                {d.state === 'draft' ? <p>{t('createdHint')}</p> : null}
                <div className={styles['toolbar']}>
                  {!readOnly ? (
                    <>
                      <button
                        disabled={d.archived || d.state === 'review'}
                        onClick={() => setPayment({ debt: d, repayment: false })}
                      >
                        {t('fund')}
                      </button>
                      <button
                        disabled={d.archived || !['open', 'overdue'].includes(d.state)}
                        onClick={() => setPayment({ debt: d, repayment: true })}
                      >
                        {t('repay')}
                      </button>
                    </>
                  ) : null}
                  <button
                    onClick={() => {
                      setParams(
                        { view: 'debts', debtParty: d.id, debtTab: 'operations' },
                        { replace: true },
                      );
                    }}
                  >
                    {t('counterpartyActivity')}
                  </button>
                  {!readOnly ? (
                    <>
                      <button onClick={() => setEditor({ debt: d })}>{t('edit')}</button>
                      <button
                        onClick={() => {
                          setDeleted(false);
                          setSaved(false);
                          setDeletion({ debt: d, ledgerVersion: query.data!.ledger_version });
                        }}
                      >
                        {t('delete')}
                      </button>
                    </>
                  ) : null}
                  <button onClick={() => onHistory(d.account_id, d.account_name)}>
                    {t('history')}
                  </button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
      {deletion ? (
        <DebtDeletion
          spaceId={space.id}
          {...deletion}
          onClose={() => setDeletion(undefined)}
          onReload={refresh}
          onDeleted={async () => {
            await refresh();
            setDeleted(true);
          }}
        />
      ) : null}
      {editor ? (
        <DebtEditor
          space={space}
          debt={editor.debt}
          counterparties={counterparties}
          initialCounterparty={editor.counterparty ?? ''}
          usedAccounts={query.data?.debts.map((d) => d.account_id) ?? []}
          onClose={() => setEditor(undefined)}
          onReload={async () => {
            const fresh = await query.refetch({ throwOnError: true });
            const current = fresh.data?.debts.find((d) => d.id === editor.debt?.id);
            if (current) setEditor({ debt: current });
          }}
          key={editor.debt ? `${editor.debt.id}:${editor.debt.version}` : 'new'}
          onSaved={async () => {
            await refresh();
            setSaved(true);
          }}
        />
      ) : null}
      {payment ? (
        <DebtPayment
          space={space}
          {...payment}
          onClose={() => setPayment(undefined)}
          onSaved={refresh}
        />
      ) : null}
    </section>
  );
}
