import { useEffect, useRef, useState, type ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useQueryClient } from '@tanstack/react-query';
import {
  previewImportPromotion,
  commitImportPromotion,
  listAccounts,
  listTransactions,
  getOverview,
  type ImportDraft,
  type PreviewImportPromotion200,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { formatExactDecimal } from '../i18n/money.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import styles from '../styles/form.module.css';
import { FormAlert } from './credential-form.js';

const messages = defineMessages({
  preview: {
    defaultMessage: 'Review changes before importing',
    description:
      'Validate all resolved mappings and financial consequences before explicit import confirmation.',
  },
  title: {
    defaultMessage: 'Confirm import',
    description: 'Heading for the complete import confirmation section.',
  },
  summary: {
    defaultMessage:
      '{records} source records; {entries} new journal entries; {warnings} advisory warnings.',
    description: 'Full import preview aggregate counts, including zero new entries for replay.',
  },
  repeat: {
    defaultMessage:
      'This source set already has a saved result. Confirmation will return it without changing finances.',
    description: 'Truthful exact source-set replay preview.',
  },
  page: {
    defaultMessage: 'Consequences {start}–{end} of {total}',
    description: 'Bounded navigation through all import posting consequences.',
  },
  previous: {
    defaultMessage: 'Previous consequences',
    description: 'Read the preceding complete posting consequence page.',
  },
  next: {
    defaultMessage: 'Next consequences',
    description: 'Read the next complete posting consequence page.',
  },
  leg: {
    defaultMessage: '{account}: {quantity} {asset}',
    description: 'One exact debit-positive import posting, including its balancing leg.',
  },
  system: {
    defaultMessage: 'Balancing account',
    description: 'Ledger-owned hidden balancing account in import preview.',
  },
  confirm: {
    defaultMessage: 'Confirm and import {count} transactions',
    description:
      'Fresh explicit confirmation that commits all approved current history atomically.',
  },
  cancel: {
    defaultMessage: 'Back to mappings',
    description: 'Discard the preview and preserve mapping edits.',
  },
  busy: {
    defaultMessage: 'Checking the import and refreshing current finances…',
    description: 'Controls remain frozen until promotion and every authoritative refresh finish.',
  },
  unknown: {
    defaultMessage:
      'The import result is not yet known. Retry the same request to check its saved result.',
    description: 'A lost or timed-out transport does not prove rollback.',
  },
  retry: {
    defaultMessage: 'Recover this import',
    description: 'Exact retry with the same command, version, receipt and idempotency identity.',
  },
  refresh: {
    defaultMessage: 'Import complete. Try refreshing balances and transactions again.',
    description: 'Known committed result with a failed authoritative refresh.',
  },
  success: {
    defaultMessage: 'Import complete. Balances and transactions are up to date.',
    description: 'Success after all authoritative current-data reads and mounted query refreshes.',
  },
  current: {
    defaultMessage: 'View current finances',
    description: 'Navigate to refreshed exact finance controls.',
  },
});
type Preview = Extract<PreviewImportPromotion200, { receipt: string }>;

export type PromotionPhase = 'idle' | 'preview' | 'commit' | 'refresh';

export function ImportPromotion({
  spaceId,
  draft,
  onPhaseChange,
  onSuccess,
  onResetFinance,
  onViewFinances,
}: {
  readonly spaceId: string;
  readonly draft: ImportDraft;
  readonly onPhaseChange: (phase: PromotionPhase) => void;
  readonly onSuccess: () => void;
  readonly onResetFinance: () => Promise<void>;
  readonly onViewFinances: () => void;
}): ReactNode {
  const intl = useIntl(),
    f = intl.formatMessage,
    queries = useQueryClient();
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  const [recovery, setRecovery] = useState(false),
    [committed, setCommitted] = useState(false),
    [complete, setComplete] = useState(false);
  const attempt = useRef<{ key: string; etag: string; receipt?: string } | undefined>(undefined);
  const generation = useRef(0);
  const previousOffsets = useRef<number[]>([]);
  useEffect(
    () => () => {
      generation.current++;
      onPhaseChange('idle');
    },
    [],
  );
  const options = () => {
    const deadline = Date.now() + 30000;
    return {
      signal: AbortSignal.timeout(30000),
      headers: { 'x-valtally-promotion-deadline': String(deadline) },
    };
  };
  const load = async (offset: number) => {
    if (busy) return;
    const active = ++generation.current;
    onPhaseChange('preview');
    setBusy(true);
    setError(undefined);
    const state =
      attempt.current?.etag === draft.etag
        ? attempt.current
        : { key: attempt.current?.key ?? crypto.randomUUID(), etag: draft.etag };
    attempt.current = state;
    try {
      const result = await previewImportPromotion(
        spaceId,
        draft.id,
        { offset },
        { 'idempotency-key': state.key, 'if-match': state.etag },
        options(),
      );
      if (active !== generation.current || result.status !== 200 || !('receipt' in result.data))
        return;
      if (
        preview !== undefined &&
        (preview.plan_digest !== result.data.plan_digest ||
          preview.resource_digest !== result.data.resource_digest)
      )
        throw new ApiProblem(409, 'preview_receipt_stale', '', []);
      if (preview !== undefined && offset > preview.offset)
        previousOffsets.current.push(preview.offset);
      else if (preview !== undefined && offset < preview.offset) previousOffsets.current.pop();
      state.receipt = result.data.receipt;
      setPreview(result.data);
    } catch (caught) {
      if (active === generation.current) {
        setError(caught);
        if (preview === undefined) onPhaseChange('idle');
      }
    } finally {
      if (active === generation.current) setBusy(false);
    }
  };
  const refresh = async () => {
    // Await all reads and mounted query refreshes before releasing command controls.
    const pendingOldPages = onResetFinance();
    const outcomes = await Promise.allSettled([
      pendingOldPages,
      listAccounts(spaceId, { limit: '200' }),
      listTransactions(spaceId, { limit: '200' }),
      getOverview(spaceId),
      queries.refetchQueries({ type: 'active' }),
    ]);
    const failure = outcomes.find((item) => item.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    if (
      queries
        .getQueryCache()
        .findAll({ type: 'active' })
        .some((query) => query.state.status === 'error')
    )
      throw new Error('authoritative_refresh_failed');
  };
  const commit = async () => {
    const state = attempt.current;
    if (busy || state?.receipt === undefined) return;
    const active = ++generation.current;
    onPhaseChange(committed ? 'refresh' : 'commit');
    setBusy(true);
    setError(undefined);
    setRecovery(false);
    let durable = committed;
    try {
      if (!committed) {
        const result = await commitImportPromotion(
          spaceId,
          draft.id,
          { receipt: state.receipt },
          { 'idempotency-key': state.key, 'if-match': state.etag },
          options(),
        );
        if (active !== generation.current || result.status !== 200 || !('result_id' in result.data))
          return;
        durable = true;
        setCommitted(true);
        onPhaseChange('refresh');
      }
      await refresh();
      if (active === generation.current) {
        setComplete(true);
        onPhaseChange('idle');
        onSuccess();
      }
    } catch (caught) {
      if (active === generation.current) {
        setError(caught);
        if (
          !durable &&
          caught instanceof ApiProblem &&
          caught.status < 500 &&
          ![408, 429].includes(caught.status) &&
          !(recovery && [401, 403, 404].includes(caught.status)) &&
          caught.code !== 'idempotency_in_progress'
        ) {
          setPreview(undefined);
          delete state.receipt;
          onPhaseChange('idle');
        } else setRecovery(true);
      }
    } finally {
      if (active === generation.current) setBusy(false);
    }
  };
  return (
    <section aria-label={f(messages.title)}>
      {error === undefined ? null : <FormAlert message={problemMessage(problemCodeOf(error))} />}
      {busy ? <p role="status">{f(messages.busy)}</p> : null}
      {complete ? (
        <>
          <p role="status">{f(messages.success)}</p>
          <a
            href="#accounts-title"
            onClick={(event) => {
              event.preventDefault();
              onViewFinances();
            }}
          >
            {f(messages.current)}
          </a>
        </>
      ) : null}
      {recovery ? (
        <>
          <p role="alert">{f(committed ? messages.refresh : messages.unknown)}</p>
          <button type="button" disabled={busy} onClick={() => void commit()}>
            {f(messages.retry)}
          </button>
        </>
      ) : null}
      {preview === undefined && !complete ? (
        <button
          className={styles['importPrimary']}
          name="import-preview"
          type="button"
          disabled={busy || draft.status !== 'ready'}
          onClick={() => void load(0)}
        >
          {f(messages.preview)}
        </button>
      ) : null}
      {preview === undefined || complete ? null : (
        <>
          <h3>{f(messages.title)}</h3>
          <p>
            {f(messages.summary, {
              records: preview.candidate_count,
              entries: preview.entry_count,
              warnings: preview.warning_count,
            })}
          </p>
          {preview.replay ? <p>{f(messages.repeat)}</p> : null}
          <p>
            {f(messages.page, {
              start: preview.consequences.length === 0 ? 0 : preview.offset + 1,
              end: preview.offset + preview.consequences.length,
              total: preview.entry_count,
            })}
          </p>
          <ol className={styles['importConsequences']} start={preview.offset + 1}>
            {preview.consequences.map((item) => (
              <li key={item.index}>
                {item.comment ? (
                  <blockquote>
                    <bdi>{item.comment}</bdi>
                  </blockquote>
                ) : null}
                <time dateTime={item.effective_date}>
                  {intl.formatDate(new Date(`${item.effective_date}T00:00:00Z`), {
                    timeZone: 'UTC',
                  })}
                </time>
                <ul>
                  {item.postings.map((leg, index) => (
                    <li key={index}>
                      <bdi>
                        {f(messages.leg, {
                          account: leg.account_name ?? f(messages.system),
                          quantity: formatExactDecimal(leg.quantity, intl.locale),
                          asset: leg.asset_code,
                        })}
                      </bdi>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
          <button
            type="button"
            disabled={busy || recovery || preview.offset === 0}
            onClick={() => void load(previousOffsets.current.at(-1) ?? 0)}
          >
            {f(messages.previous)}
          </button>
          <button
            type="button"
            disabled={busy || recovery || preview.next_offset === null}
            onClick={() => void load(preview.next_offset ?? 0)}
          >
            {f(messages.next)}
          </button>
          <button
            className={styles['importPrimary']}
            name="import-promote"
            type="button"
            disabled={busy || recovery}
            onClick={() => void commit()}
          >
            {f(messages.confirm, { count: preview.entry_count })}
          </button>
          <button
            type="button"
            disabled={busy || recovery}
            onClick={() => {
              generation.current++;
              attempt.current = undefined;
              previousOffsets.current = [];
              setPreview(undefined);
              setError(undefined);
              onPhaseChange('idle');
            }}
          >
            {f(messages.cancel)}
          </button>
        </>
      )}
    </section>
  );
}
