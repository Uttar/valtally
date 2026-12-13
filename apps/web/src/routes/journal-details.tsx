import { useDemoReadOnly } from '../auth/session.js';
import { TransferFeeView } from './transfer-fee.js';
import { useOptionalFeature } from './feature-preferences.js';
import { calendarMessages } from '../plugins/calendar/messages.js';
import { usePluginEnabled } from '../plugins/provider.js';
import { TransactionItemsView, useItemization } from './transaction-items.js';
import { householdMessages } from './household-fields.js';
import { Fragment } from 'react';
import { useDisplayMoney } from './display-money.js';
import { setupMessages } from './personal-setup.js';
import { Link } from 'react-router';
import { useEffect, useState, useRef, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import {
  useListJournalHistory,
  previewJournalCorrection,
  commitJournalCorrection,
  type PreviewJournalCorrectionBody,
  type PreviewJournalCorrection200,
  type ListJournal200OperationsItem,
  type ListJournalHistory200RevisionsItem,
  type Space,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { formatExactDecimal } from '../i18n/money.js';
import { FormAlert } from './credential-form.js';
import { OperationDrawer, OperationDrawerSession } from './operation-drawer.js';
import { QuickEntry } from './quick-entry.js';
import { duplicateEntrySeed, type DuplicateEntrySeed } from './duplicate-entry.js';
import { displayDate } from './journal-period.js';
import { messages } from './workspace-messages.js';
import styles from './workspace.module.css';

export function JournalDetails(props: Parameters<typeof JournalDetailsContent>[0]): ReactNode {
  return (
    <OperationDrawerSession>
      <JournalDetailsContent {...props} />
    </OperationDrawerSession>
  );
}

function JournalDetailsContent({
  space,
  entry,
  openInEditor = false,
  onClose,
  onSaved,
}: {
  readonly space: Space;
  readonly entry: ListJournal200OperationsItem;
  readonly openInEditor?: boolean;
  readonly onClose: () => void;
  readonly onSaved: () => Promise<void>;
}): ReactNode {
  const readOnly = useDemoReadOnly();
  const intl = useIntl();
  const calendarEnabled = usePluginEnabled('calendar');
  const [recurring, setRecurring] = useState(false);
  const [showDetails, setShowDetails] = useState(
    readOnly || !openInEditor || entry.kind === 'opening' || entry.state !== 'posted',
  );
  const itemization = useItemization();
  const undoEnabled = useOptionalFeature('quick_undo');
  const money = useDisplayMoney();
  const t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  const [pages, setPages] = useState<number[]>([]);
  const history = useListJournalHistory(
    space.id,
    entry.id,
    { limit: '10', ...(pages.at(-1) ? { cursor: String(pages.at(-1)) } : {}) },
    { query: { retry: false, refetchOnWindowFocus: true } },
  );
  const data = history.data?.status === 200 ? history.data.data : undefined;
  const current = data?.revisions.find((r) => r.revision_id === data.current_revision_id);
  const [edit, setEdit] = useState<ListJournalHistory200RevisionsItem | undefined>(() =>
    !showDetails && current?.state === 'posted' && current.kind !== 'opening' ? current : undefined,
  );
  const [selected, setSelected] = useState<ListJournalHistory200RevisionsItem>();
  const [duplicate, setDuplicate] = useState<DuplicateEntrySeed>();
  // Capture once: background history changes must not replace an open draft or
  // unmount an editor holding an unresolved commit/idempotency key.
  useEffect(() => {
    if (showDetails || edit || !current) return;
    if (current.state === 'posted' && current.kind !== 'opening') setEdit(current);
    else setShowDetails(true);
  }, [showDetails, edit, current]);
  const shown = selected ?? current;
  const [error, setError] = useState<unknown>();
  const [undo, setUndo] = useState<{ source: string; deleted: string }>();
  const [preview, setPreview] = useState<{
    command: PreviewJournalCorrectionBody;
    value: PreviewJournalCorrection200;
  }>();
  const [phase, setPhase] = useState<
    'editing' | 'previewing' | 'saving' | 'unknown' | 'refreshing' | 'refresh_failed' | 'saved'
  >('editing');
  const restoreRevisionId =
    preview?.command.action === 'restore' ? preview.command.restore_revision_id : undefined;
  const previewRevision = restoreRevisionId
    ? (data?.revisions.find((revision) => revision.revision_id === restoreRevisionId) ?? shown)
    : shown;
  const feeAsset = (feeId: string | undefined) => {
    if (!feeId) return undefined;
    return (
      [
        shown?.fee_asset,
        previewRevision?.fee_asset,
        ...[
          ...(shown?.legs ?? []),
          ...entry.legs,
          ...(data?.revisions.flatMap((revision) => revision.legs) ?? []),
        ].map((leg) => leg.asset),
      ].find((asset) => asset?.id === feeId) ?? undefined
    );
  };
  const busy = useRef(false);
  const attempt = useRef<
    | { command: PreviewJournalCorrectionBody; value: PreviewJournalCorrection200; key: string }
    | undefined
  >(undefined);
  const canAct = phase === 'editing' && !history.isFetching;
  async function review(
    action: 'delete' | 'restore',
    revision?: string,
    expectedRevision?: string,
  ) {
    const expected = expectedRevision ?? data?.current_revision_id;
    if (busy.current || !expected) return;
    busy.current = true;
    if (action === 'delete') setSelected(current);
    setPhase('previewing');
    setError(undefined);
    setPreview(undefined);
    attempt.current = undefined;
    const identity = { entry_id: entry.id, expected_revision_id: expected };
    const command: PreviewJournalCorrectionBody =
      action === 'delete'
        ? { ...identity, action }
        : { ...identity, action, restore_revision_id: revision! };
    try {
      const result = await previewJournalCorrection(space.id, command);
      if (result.status !== 200) throw new Error('correction preview unavailable');
      setPreview({ command, value: result.data });
    } catch (failure) {
      setError(failure);
    } finally {
      busy.current = false;
      setPhase('editing');
    }
  }
  async function refresh() {
    setPhase('refreshing');
    try {
      await onSaved();
      await history.refetch({ throwOnError: true });
      setPhase('saved');
    } catch {
      setPhase('refresh_failed');
    }
  }
  async function save() {
    if (busy.current || !preview) return;
    busy.current = true;
    setPhase('saving');
    setError(undefined);
    attempt.current ??= { ...preview, key: crypto.randomUUID() };
    try {
      const a = attempt.current;
      const result = await commitJournalCorrection(
        space.id,
        { command: a.command, receipt: a.value.receipt },
        { 'idempotency-key': a.key },
      );
      if (result.status !== 201) throw new Error('correction outcome unavailable');
      setUndo(
        a.command.action === 'delete'
          ? {
              source: a.command.expected_revision_id,
              deleted: result.data.journal_entry_revision_id,
            }
          : undefined,
      );
      setPreview(undefined);
      attempt.current = undefined;
      await refresh();
    } catch (failure) {
      setError(failure);
      if (
        failure instanceof ApiProblem &&
        [
          'journal_revision_conflict',
          'journal_entry_deleted',
          'preview_receipt_invalid',
          'preview_receipt_expired',
          'preview_receipt_stale',
          'validation_failed',
          'not_found',
        ].includes(failure.code)
      ) {
        setPreview(undefined);
        attempt.current = undefined;
        setPhase('editing');
      } else setPhase('unknown');
    } finally {
      busy.current = false;
    }
  }
  if (duplicate)
    return (
      <QuickEntry
        key="duplicate"
        space={space}
        duplicateSource={duplicate}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
  if (recurring && current)
    return (
      <QuickEntry space={space} scheduleSource={current} onClose={onClose} onSaved={onSaved} />
    );
  if (edit)
    return (
      <QuickEntry
        space={space}
        correction={{
          revision: edit,
          categoryName: edit.category_name ?? undefined,
        }}
        onDuplicate={(revision) => setDuplicate(duplicateEntrySeed(revision))}
        onDetails={() => {
          setEdit(undefined);
          setShowDetails(true);
        }}
        onDelete={(revision) => {
          setEdit(undefined);
          setShowDetails(true);
          void review('delete', undefined, revision.revision_id);
        }}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
  if (
    !showDetails &&
    entry.kind !== 'opening' &&
    entry.state === 'posted' &&
    (!current || (current.state === 'posted' && current.kind !== 'opening'))
  )
    return (
      <OperationDrawer centered title={t('edit')} onClose={onClose}>
        {history.isError ? (
          <>
            <FormAlert message={problemMessage(problemCodeOf(history.error))} />
            <button type="button" onClick={() => void history.refetch()}>
              {t('retry')}
            </button>
          </>
        ) : (
          <p role="status">{t('loading')}</p>
        )}
      </OperationDrawer>
    );
  return (
    <OperationDrawer
      title={t('details')}
      onClose={onClose}
      canClose={phase === 'editing' || phase === 'saved'}
      footer={
        preview && (canAct || phase === 'saving' || phase === 'unknown') ? (
          <button
            type="button"
            className={
              preview.command.action === 'delete' ? styles['dangerAction'] : styles['primary']
            }
            disabled={phase === 'saving'}
            onClick={() => void save()}
          >
            {t(
              phase === 'unknown'
                ? 'retrySave'
                : preview.command.action === 'delete'
                  ? 'confirmDelete'
                  : 'confirmRestore',
            )}
          </button>
        ) : undefined
      }
    >
      {history.isPending ? <p role="status">{t('loading')}</p> : null}
      {history.isError || error ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(error ?? history.error))} />
          {canAct ? (
            <button
              type="button"
              onClick={() => {
                setPages([]);
                setSelected(undefined);
                setPreview(undefined);
                attempt.current = undefined;
                setError(undefined);
                void history.refetch();
              }}
            >
              {t('loadCurrent')}
            </button>
          ) : null}
        </>
      ) : null}
      {!readOnly &&
      calendarEnabled &&
      current &&
      current.action !== 'delete' &&
      (current.kind === 'expense' || current.kind === 'income' || current.kind === 'transfer') &&
      !current.items?.length ? (
        <button type="button" disabled={!canAct} onClick={() => setRecurring(true)}>
          {intl.formatMessage(calendarMessages.repeat)}
        </button>
      ) : null}
      {preview && (canAct || phase === 'saving' || phase === 'unknown') ? (
        <section>
          <h3>{t('confirmation')}</h3>
          <p>{t(preview.command.action === 'delete' ? 'deleteWarning' : 'restoreWarning')}</p>
          <h4>{t('projected')}</h4>
          <TransferFeeView
            destinationAsset={
              previewRevision?.legs.find((leg) => !leg.quantity.startsWith('-'))?.asset
            }
            categoryName={preview.value.fee_category_name}
            exchange={preview.value.source_exchange_quantity}
            debit={preview.value.source_debit_quantity}
            rate={preview.value.execution_rate}
            fee={preview.value.fee}
            asset={feeAsset(preview.value.fee?.asset_id)}
          />
          {preview.value.balance_changes.map((balance) => (
            <p key={balance.account_id}>
              <bdi>
                {entry.legs.find((l) => l.account_id === balance.account_id)?.account_name ??
                  balance.account_id}
              </bdi>
              <br />
              <bdi>
                {intl.formatMessage(messages.balanceChange, {
                  before: formatExactDecimal(balance.before, intl.locale),
                  after: formatExactDecimal(balance.after, intl.locale),
                  asset: balance.asset_display_label ?? balance.asset_code,
                })}
              </bdi>
            </p>
          ))}
        </section>
      ) : null}
      <dl className={styles['detail']}>
        <dt>{t('date')}</dt>
        <dd>{displayDate(shown?.effective_date ?? entry.effective_date, intl.locale)}</dd>
        <dt>{t('type')}</dt>
        <dd>{t(shown?.kind ?? entry.kind)}</dd>
        <dt>{t('accounts')}</dt>
        <dd>
          {(shown?.legs ?? entry.legs).map((leg, index) => (
            <p key={index}>
              <bdi>{leg.account_name}</bdi>
              <br />
              <bdi>{money(leg.quantity, leg.asset, intl.locale)}</bdi>
            </p>
          ))}
        </dd>
        <dt>{intl.formatMessage(setupMessages.identity)}</dt>
        <dd>
          <details>
            <summary>{intl.formatMessage(setupMessages.currencies)}</summary>
            {[
              ...new Map(
                (shown?.legs ?? entry.legs).map((leg) => [leg.asset.id, leg.asset]),
              ).values(),
            ].map((asset) => (
              <p key={asset.id}>
                {asset.display_name ? (
                  <>
                    <bdi>{asset.display_name}</bdi>
                    <br />
                  </>
                ) : null}
                <bdi>{asset.code}</bdi>
                <br />
                <bdi>{asset.id}</bdi>
              </p>
            ))}
          </details>
        </dd>
        <dt>{t('category')}</dt>
        <dd>
          <bdi>{shown ? shown.category_name : entry.category?.name}</bdi>
        </dd>
        <dt>{intl.formatMessage(householdMessages.participant)}</dt>
        <dd>
          <bdi>
            {(shown ? shown.participant : entry.participant)?.name ??
              intl.formatMessage(householdMessages.everyone)}
          </bdi>
        </dd>
        <dt>{t('tags')}</dt>
        <dd>
          {(shown?.tags.map((tag) => tag.name) ?? entry.tags).length === 0
            ? intl.formatMessage(householdMessages.unspecified)
            : (shown?.tags.map((tag) => tag.name) ?? entry.tags).map((tag, index) => (
                <p key={index}>
                  <bdi>{tag}</bdi>
                </p>
              ))}
        </dd>
        {(shown?.custom_fields ?? entry.custom_fields ?? []).map((f) => (
          <Fragment key={f.field_id}>
            <dt>
              <bdi>{f.field_name}</bdi>
            </dt>
            <dd>
              <bdi>{f.option_name}</bdi>
            </dd>
          </Fragment>
        ))}
        <dt>{t('merchant')}</dt>
        <dd>
          <bdi>{shown ? shown.merchant : entry.merchant}</bdi>
        </dd>
        <dt>{t('comment')}</dt>
        <dd className={styles['comment']}>
          <bdi>
            {(shown ? shown.comment : entry.comment) ||
              intl.formatMessage(householdMessages.unspecified)}
          </bdi>
        </dd>
        <dt>{t('identity')}</dt>
        <dd>
          <bdi>{entry.id}</bdi>
        </dd>
        <dt>{t('revision')}</dt>
        <dd>
          <bdi>{shown?.revision_id ?? entry.revision_id}</bdi>
        </dd>
      </dl>
      {itemization ? (
        <TransactionItemsView
          asset={(shown?.legs ?? entry.legs)[0]?.asset}
          spaceId={space.id}
          items={shown?.items ?? entry.items ?? []}
        />
      ) : null}
      {readOnly ? null : (current?.kind ?? entry.kind) === 'opening' ? (
        <div>
          <p>{t('openingCorrection')}</p>
          <Link to="/?view=setup">{t('setup')}</Link>
        </div>
      ) : (
        <div className={styles['filters']}>
          {current?.state === 'posted' ? (
            <>
              <button type="button" disabled={!canAct} onClick={() => setEdit(current)}>
                {t('edit')}
              </button>
              <button
                type="button"
                className={styles['dangerAction']}
                disabled={!canAct}
                onClick={() => {
                  void review('delete');
                }}
              >
                {t('deleteEntry')}
              </button>
            </>
          ) : null}
        </div>
      )}
      {data ? (
        <section>
          <h3>{t('history')}</h3>
          <ol>
            {data.revisions.map((revision) => (
              <li key={revision.revision_id}>
                <button
                  type="button"
                  disabled={!canAct}
                  aria-pressed={shown?.revision_id === revision.revision_id}
                  onClick={() => {
                    setSelected(revision);
                    setPreview(undefined);
                    attempt.current = undefined;
                  }}
                >
                  {intl.formatMessage(messages.historyRevision, {
                    number: revision.revision_number,
                    action: t(
                      revision.action === 'create'
                        ? 'created'
                        : revision.action === 'edit'
                          ? 'edited'
                          : revision.action === 'delete'
                            ? 'deleted'
                            : 'restored',
                    ),
                    date: intl.formatDate(revision.committed_at, {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: space.timezone,
                    }),
                  })}
                </button>
                {!readOnly &&
                revision.state === 'posted' &&
                revision.kind !== 'opening' &&
                revision.revision_id !== data.current_revision_id ? (
                  <button
                    type="button"
                    disabled={!canAct}
                    onClick={() => {
                      setSelected(revision);
                      void review('restore', revision.revision_id);
                    }}
                  >
                    {t('restore')}
                  </button>
                ) : null}
              </li>
            ))}
          </ol>
          <div className={styles['pagination']}>
            <button
              type="button"
              disabled={!canAct || !pages.length}
              onClick={() => {
                setPreview(undefined);
                attempt.current = undefined;
                setSelected(undefined);
                setPages(pages.slice(0, -1));
              }}
            >
              {t('previous')}
            </button>
            <button
              type="button"
              disabled={!canAct || !data.next_cursor}
              onClick={() => {
                if (data.next_cursor) {
                  setPreview(undefined);
                  attempt.current = undefined;
                  setSelected(undefined);
                  setPages([...pages, data.next_cursor]);
                }
              }}
            >
              {t('next')}
            </button>
          </div>
        </section>
      ) : null}
      <TransferFeeView
        categoryName={shown?.fee_category_name}
        fee={shown ? shown.fee : entry.fee}
        asset={feeAsset((shown ? shown.fee : entry.fee)?.asset_id)}
      />
      {phase === 'unknown' ? <p role="alert">{t('unknown')}</p> : null}
      {phase === 'saved' ? <p role="status">{t('saved')}</p> : null}
      {undoEnabled && undo && (phase === 'saved' || phase === 'refresh_failed') ? (
        <div>
          <p role="status">
            {intl.formatMessage({
              defaultMessage: 'Entry deleted.',
              description: 'Acknowledged transaction deletion before offering immediate Undo.',
            })}
          </p>
          <button type="button" onClick={() => void review('restore', undo.source, undo.deleted)}>
            {intl.formatMessage({
              defaultMessage: 'Undo deletion…',
              description:
                'Preview restoring the exact snapshot immediately preceding the acknowledged deletion.',
            })}
          </button>
        </div>
      ) : null}
      {phase === 'refreshing' ? <p role="status">{t('refreshing')}</p> : null}
      {phase === 'refresh_failed' ? (
        <>
          <p role="alert">{t('refreshFailed')}</p>
          <button
            type="button"
            onClick={() => {
              void refresh();
            }}
          >
            {t('retryRefresh')}
          </button>
        </>
      ) : null}
    </OperationDrawer>
  );
}
