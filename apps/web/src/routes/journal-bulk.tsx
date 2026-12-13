import { EntryCategoryField, EntryCommentField } from './entry-edit-fields.js';
import { messages } from './workspace-messages.js';
import styles from './workspace.module.css';
import { useId, useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import {
  listJournalHistory,
  previewJournalCorrection,
  commitJournalCorrection,
  type ListJournal200OperationsItem,
  type PreviewJournalCorrectionBody,
  type ListJournalHistory200RevisionsItem,
} from '../api/generated/valtally.js';
import { OperationDrawer } from './operation-drawer.js';
import { FormAlert } from './credential-form.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { ApiProblem } from '../api/http.js';
import { EntryPicker } from './entry-picker.js';
import { TransactionParticipant, householdMessages, useHousehold } from './household-fields.js';
export const bulkMessages = defineMessages({
  categoryPreview: {
    defaultMessage: 'Change category: {category}',
    description: 'Selected replacement category in the bulk edit preview.',
  },
  commentPreview: {
    defaultMessage: 'Change comment: {comment}',
    description: 'Selected replacement or cleared comment in the bulk edit preview.',
  },
  participantPreview: {
    defaultMessage: 'Change participant: {participant}',
    description: 'Selected replacement participant in the bulk edit preview.',
  },
  select: {
    defaultMessage: 'Select transaction dated {date}',
    description: 'Journal row selection checkbox.',
  },
  edit: {
    defaultMessage: 'Edit selected ({count})',
    description: 'Open bulk journal property editor.',
  },
  title: {
    defaultMessage: 'Edit selected transactions',
    description: 'Bulk journal dialog title.',
  },
  changeCategory: {
    defaultMessage: 'Change category',
    description: 'Opt in to replacing category on every selected operation.',
  },
  changeComment: {
    defaultMessage: 'Change comment',
    description: 'Opt in to replacing or clearing comment on every selected operation.',
  },
  clearComment: {
    defaultMessage: 'Clear comment',
    description: 'Bulk preview of an explicitly emptied comment.',
  },
  unchanged: {
    defaultMessage: 'Unchanged',
    description: 'Disabled bulk field retains each operation’s own value.',
  },
  hint: {
    defaultMessage:
      'Updates {count} selected expenses or income entries, one at a time. Amounts, dates, item details and properties you do not select stay unchanged. If a transaction fails, completed updates remain saved; retry continues with the remaining transactions.',
    description: 'Explain bounded bulk edit and partial failure semantics.',
  },
  apply: {
    defaultMessage: 'Apply to selected',
    description: 'Explicit bulk property change confirmation.',
  },
  retry: {
    defaultMessage: 'Retry remaining updates',
    description: 'Replay uncertain bulk command and continue.',
  },
  progress: {
    defaultMessage: 'Updated {done} of {total}.',
    description: 'Bulk operation progress and partial completion.',
  },
  clear: { defaultMessage: 'Clear selection', description: 'Clear journal bulk selection.' },
  conflict: {
    defaultMessage:
      'A transaction has changed since selection. Close this window and select the current transactions again.',
    description: 'Bulk optimistic concurrency conflict.',
  },
  mixed: {
    defaultMessage: 'Select only expenses or only income to change their category.',
    description: 'Directional category validation in bulk editor.',
  },
  addTags: {
    defaultMessage: 'Add tags',
    description: 'Add existing tags without replacing other tags.',
  },
  removeTags: {
    defaultMessage: 'Remove tags',
    description: 'Remove only the selected existing tag identities.',
  },
  participant: {
    defaultMessage: 'Change participant',
    description: 'Opt in to participant replacement or clearing.',
  },
  preview: {
    defaultMessage: 'Review changes to {count} transactions',
    description: 'Bulk metadata preview before applying writes.',
  },
  tagPreview: {
    defaultMessage: '{mode, select, add {Add tags: {names}} other {Remove tags: {names}}}',
    description: 'List the tags that will be added or removed.',
  },
  tagLimit: {
    defaultMessage:
      'A transaction would have more than 16 tags. Remove tags or reduce the tags to add before retrying.',
    description: 'Exact tag limit checked from each current revision before preview.',
  },
});
export type BulkChanges = {
  categoryId?: string;
  comment?: string;
  addTagIds?: readonly string[];
  removeTagIds?: readonly string[];
  participantId?: string | null;
};
export function bulkCorrection(
  revision: ListJournalHistory200RevisionsItem,
  changes: BulkChanges,
): Extract<PreviewJournalCorrectionBody, { transaction: unknown }> {
  if (
    (revision.kind !== 'expense' && revision.kind !== 'income') ||
    !revision.category_id ||
    revision.state !== 'posted' ||
    revision.legs.length !== 1
  )
    throw new Error('unsupported_bulk_entry');
  const leg = revision.legs[0]!;
  const tags = [
    ...new Set([...revision.tags.map((tag) => tag.id), ...(changes.addTagIds ?? [])]),
  ].filter((id) => !changes.removeTagIds?.includes(id));
  if ((changes.addTagIds?.length || changes.removeTagIds?.length) && tags.length > 16)
    throw new Error('bulk_tag_limit');
  return {
    entry_id: revision.id,
    expected_revision_id: revision.revision_id,
    action: 'edit',
    transaction: {
      direction: revision.kind,
      account_id: leg.account_id,
      category_id: changes.categoryId ?? revision.category_id,
      amount: { asset_id: leg.asset.id, quantity: leg.quantity.replace(/^-/, '') },
      effective_date: revision.effective_date,
      comment: changes.comment ?? revision.comment ?? '',
      tag_ids: tags,
      participant_id:
        changes.participantId === undefined
          ? (revision.participant?.id ?? null)
          : changes.participantId,
      custom_fields:
        revision.custom_fields?.map((field) => ({
          field_id: field.field_id,
          option_id: field.option_id,
        })) ?? [],
      // Omission deliberately preserves immutable itemization via the existing correction contract.
    },
  };
}

type BulkAttempt = {
  id: string;
  key: string;
  command: PreviewJournalCorrectionBody;
  receipt: string;
};

export async function runBulkCorrections({
  operations,
  changes,
  completed,
  attempt,
  loadRevision,
  preview,
  commit,
  newKey,
  onProgress,
}: {
  operations: readonly Pick<ListJournal200OperationsItem, 'id' | 'revision_id'>[];
  changes: BulkChanges;
  completed: Set<string>;
  attempt: { current: BulkAttempt | null };
  loadRevision: (id: string) => Promise<ListJournalHistory200RevisionsItem | undefined>;
  preview: (command: PreviewJournalCorrectionBody) => Promise<string>;
  commit: (pending: BulkAttempt) => Promise<void>;
  newKey: () => string;
  onProgress: (done: number) => void;
}) {
  async function finishPending() {
    const pending = attempt.current;
    if (!pending) return;
    await commit(pending);
    completed.add(pending.id);
    attempt.current = null;
    onProgress(completed.size);
  }

  // Resolve any uncertain write before issuing more reads or changing its command.
  await finishPending();
  const prepared: { id: string; command: PreviewJournalCorrectionBody }[] = [];
  for (const operation of operations) {
    if (completed.has(operation.id)) continue;
    const current = await loadRevision(operation.id);
    if (!current || current.revision_id !== operation.revision_id)
      throw new Error('bulk_revision_conflict');
    prepared.push({ id: operation.id, command: bulkCorrection(current, changes) });
  }
  for (const item of prepared) {
    const receipt = await preview(item.command);
    attempt.current = { ...item, key: newKey(), receipt };
    await finishPending();
  }
}

export function JournalBulkEdit({
  spaceId,
  operations,
  onClose,
  onSaved,
}: {
  spaceId: string;
  operations: ListJournal200OperationsItem[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const intl = useIntl(),
    f = intl.formatMessage;
  const formId = useId();
  const household = useHousehold(spaceId);
  const [changeCategory, setChangeCategory] = useState(false);
  const [changeComment, setChangeComment] = useState(false);
  const [category, setCategory] = useState<{ id: string; name: string }>();
  const [comment, setComment] = useState('');
  const [addTags, setAddTags] = useState<{ id: string; name: string }[]>([]);
  const [removeTags, setRemoveTags] = useState<{ id: string; name: string }[]>([]);
  const [changeParticipant, setChangeParticipant] = useState(false);
  const [participantId, setParticipantId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false),
    [done, setDone] = useState(0),
    [error, setError] = useState<unknown>(),
    [conflict, setConflict] = useState(false);
  const completed = useRef(new Set<string>()),
    gate = useRef(false);
  const attempt = useRef<BulkAttempt | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const direction = operations[0]?.kind;
  const mixed = operations.some((o) => o.kind !== direction);
  async function apply() {
    if (gate.current) return;
    gate.current = true;
    setBusy(true);
    setError(undefined);
    setUncertain(false);
    try {
      await runBulkCorrections({
        operations,
        changes: {
          ...(changeCategory && !mixed && category ? { categoryId: category.id } : {}),
          ...(changeComment ? { comment } : {}),
          addTagIds: addTags.map((tag) => tag.id),
          removeTagIds: removeTags.map((tag) => tag.id),
          ...(changeParticipant ? { participantId } : {}),
        },
        completed: completed.current,
        attempt,
        loadRevision: async (id) => {
          const history = await listJournalHistory(spaceId, id);
          if (history.status !== 200) throw new Error('history_unavailable');
          return history.data.revisions.find(
            (r) => r.revision_id === history.data.current_revision_id,
          );
        },
        preview: async (command) => {
          const result = await previewJournalCorrection(spaceId, command);
          if (result.status !== 200) throw new Error('preview_unavailable');
          return result.data.receipt;
        },
        commit: async (pending) => {
          await commitJournalCorrection(
            spaceId,
            { command: pending.command, receipt: pending.receipt },
            { 'idempotency-key': pending.key },
          );
        },
        newKey: () => crypto.randomUUID(),
        onProgress: setDone,
      });
      await onSaved();
    } catch (e) {
      if (e instanceof Error && e.message === 'bulk_revision_conflict') setConflict(true);
      else setError(e);
      // A definite Problem response did not leave an unknown transport outcome.
      if (
        e instanceof ApiProblem &&
        [
          'validation_failed',
          'journal_revision_conflict',
          'journal_entry_deleted',
          'preview_receipt_invalid',
          'preview_receipt_expired',
          'preview_receipt_stale',
          'not_found',
          'forbidden',
        ].includes(problemCodeOf(e) ?? '')
      )
        attempt.current = null;
      setUncertain(!!attempt.current);
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  const locked = busy || done > 0 || uncertain;
  const canApply =
    operations.length > 0 &&
    (changeCategory ||
      changeComment ||
      addTags.length > 0 ||
      removeTags.length > 0 ||
      changeParticipant) &&
    (!changeCategory || (!!category && !mixed));
  return (
    <OperationDrawer
      centered
      title={f(bulkMessages.title)}
      canClose={!busy && !uncertain}
      onClose={onClose}
      footer={
        <button
          className={styles['primary']}
          type="submit"
          form={formId}
          disabled={busy || conflict || done === operations.length || !canApply}
        >
          {f(error ? bulkMessages.retry : bulkMessages.apply)}
        </button>
      }
    >
      <p id={`${formId}-hint`}>{f(bulkMessages.hint, { count: operations.length })}</p>
      <form
        id={formId}
        aria-describedby={`${formId}-hint`}
        onSubmit={(event) => {
          event.preventDefault();
          if (canApply) void apply();
        }}
      >
        <fieldset className={styles['entryFields']} disabled={locked}>
          <div className={styles['entryModes']} data-mode={mixed ? undefined : direction}>
            {(['expense', 'income', 'transfer'] as const).map((kind) => (
              <button key={kind} type="button" disabled aria-pressed={!mixed && kind === direction}>
                {f(messages[kind])}
              </button>
            ))}
          </div>
          <div className={styles['entryHero']}>
            <label className={styles['field']}>
              {f(messages.amount)}
              <input disabled value={f(bulkMessages.unchanged)} />
            </label>
            <label className={styles['field']}>
              {f(messages.date)}
              <input disabled value={f(bulkMessages.unchanged)} />
            </label>
          </div>
          <label className={styles['field']}>
            {f(messages.account)}
            <input disabled value={f(bulkMessages.unchanged)} />
          </label>
          <div className={styles['entryCategory']}>
            <label className={styles['checkboxField']}>
              <input
                type="checkbox"
                checked={changeCategory}
                disabled={locked || mixed}
                onChange={(event) => setChangeCategory(event.target.checked)}
              />
              {f(bulkMessages.changeCategory)}
            </label>
            <EntryCategoryField
              spaceId={spaceId}
              kind={direction === 'income' ? 'income' : 'expense'}
              selected={category}
              disabled={locked || mixed || !changeCategory}
              onSelect={setCategory}
            />
          </div>
          {(['add', 'remove'] as const).map((mode) => {
            const tags = mode === 'add' ? addTags : removeTags;
            const setTags = mode === 'add' ? setAddTags : setRemoveTags;
            return (
              <div key={mode} className={styles['wideField']}>
                <EntryPicker
                  spaceId={spaceId}
                  kind="tag"
                  label={f(mode === 'add' ? bulkMessages.addTags : bulkMessages.removeTags)}
                  keepOpen
                  excluded={[...addTags, ...removeTags].map((tag) => tag.id)}
                  disabled={locked || tags.length >= 16}
                  onSelect={(tag) => setTags([...tags, tag])}
                />
                <ul className={styles['selectedTags']}>
                  {tags.map((tag) => (
                    <li key={tag.id}>
                      <bdi>{tag.name}</bdi>
                      <button
                        type="button"
                        disabled={locked}
                        aria-label={f(messages.removeTag, { name: tag.name })}
                        onClick={() => setTags(tags.filter((item) => item.id !== tag.id))}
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
          })}
          <label className={styles['checkboxField']}>
            <input
              type="checkbox"
              checked={changeParticipant}
              onChange={(event) => setChangeParticipant(event.target.checked)}
            />
            {f(bulkMessages.participant)}
          </label>
          <TransactionParticipant
            spaceId={spaceId}
            value={participantId}
            disabled={locked || !changeParticipant}
            onChange={setParticipantId}
          />
          <label className={`${styles['checkboxField']} ${styles['wideField']}`}>
            <input
              type="checkbox"
              checked={changeComment}
              onChange={(event) => setChangeComment(event.target.checked)}
            />
            {f(bulkMessages.changeComment)}
          </label>
          <EntryCommentField
            value={comment}
            onChange={setComment}
            disabled={locked || !changeComment}
            placeholder={changeComment ? f(messages.comment) : f(bulkMessages.unchanged)}
          />
        </fieldset>
      </form>
      {canApply ? (
        <section aria-label={f(bulkMessages.preview, { count: operations.length })}>
          <h3>{f(bulkMessages.preview, { count: operations.length })}</h3>
          <ul>
            {changeCategory && category ? (
              <li>{f(bulkMessages.categoryPreview, { category: <bdi>{category.name}</bdi> })}</li>
            ) : null}
            {changeComment ? (
              <li>
                {f(bulkMessages.commentPreview, {
                  comment: <bdi>{comment || f(bulkMessages.clearComment)}</bdi>,
                })}
              </li>
            ) : null}
            {addTags.length ? (
              <li>
                {f(bulkMessages.tagPreview, {
                  mode: 'add',
                  names: intl.formatList(addTags.map((tag) => tag.name)),
                })}
              </li>
            ) : null}
            {removeTags.length ? (
              <li>
                {f(bulkMessages.tagPreview, {
                  mode: 'remove',
                  names: intl.formatList(removeTags.map((tag) => tag.name)),
                })}
              </li>
            ) : null}
            {changeParticipant ? (
              <li>
                {f(bulkMessages.participantPreview, {
                  participant: (
                    <bdi>
                      {participantId
                        ? (household.data?.people.find((person) => person.id === participantId)
                            ?.name ?? participantId)
                        : f(householdMessages.everyone)}
                    </bdi>
                  ),
                })}
              </li>
            ) : null}
          </ul>
        </section>
      ) : null}
      {mixed ? <p>{f(bulkMessages.mixed)}</p> : null}
      <p role="status">{f(bulkMessages.progress, { done, total: operations.length })}</p>
      {conflict ? <p role="alert">{f(bulkMessages.conflict)}</p> : null}
      {error ? (
        <FormAlert
          message={
            error instanceof Error && error.message === 'bulk_tag_limit'
              ? bulkMessages.tagLimit
              : problemMessage(problemCodeOf(error))
          }
        />
      ) : null}
    </OperationDrawer>
  );
}
