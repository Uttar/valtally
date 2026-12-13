import { defineMessages, useIntl } from 'react-intl';
import type { ImportDraftMetadata } from '../api/generated/valtally.js';
import styles from '../styles/form.module.css';

export const draftMessages = defineMessages({
  title: {
    defaultMessage:
      '{count, plural, one {Import of # transaction} other {Import of # transactions}}',
    description: 'Draft title based on its source operation count.',
  },
  origin: {
    defaultMessage:
      '{source, select, web {Created in the app} mcp {Created by an AI agent (MCP)} api {Created via helper or API} other {Creation source was not recorded}}',
    description: 'Trusted creation channel, with honest fallback for older drafts.',
  },
  unknownDate: {
    defaultMessage: 'Creation date unavailable',
    description: 'Legacy metadata without an actual creation timestamp.',
  },
  state: {
    defaultMessage:
      '{state, select, uploading {Uploading} resolving {Needs review} ready {Ready to import} failed {Needs attention} cancelled {Deleted} other {Draft}}',
    description: 'Compact import draft status badge.',
  },
  files: {
    defaultMessage: '{count, plural, one {# source file} other {# source files}}',
    description: 'Count of staged source files.',
  },
  progress: {
    defaultMessage: '{resolved} of {total} mappings confirmed',
    description: 'Draft mapping review progress.',
  },
  open: {
    defaultMessage: 'Continue review',
    description: 'Open an active draft to review source records and mappings.',
  },
  remove: {
    defaultMessage: 'Delete draft',
    description: 'Open confirmation before erasing staged sources.',
  },
  selected: {
    defaultMessage: 'Currently open',
    description: 'Marks the draft being reviewed below the list.',
  },
});

export function ImportDraftCard({
  draft,
  timezone,
  selected = false,
  onOpen,
  onDelete,
}: {
  readonly draft: ImportDraftMetadata;
  readonly timezone: string;
  readonly selected?: boolean;
  readonly onOpen: () => void;
  readonly onDelete: () => void;
}) {
  const intl = useIntl();
  const f = intl.formatMessage;
  return (
    <article className={styles['importCard']} data-selected={selected}>
      <div className={styles['importCardHeading']}>
        <h3>{f(draftMessages.title, { count: draft.candidate_count })}</h3>
        <span className={styles['importBadge']} data-state={draft.status}>
          {f(draftMessages.state, { state: draft.status })}
        </span>
      </div>
      <p className={styles['importMeta']}>
        {draft.created_at ? (
          <time dateTime={draft.created_at}>
            {intl.formatDate(new Date(draft.created_at), {
              timeZone: timezone,
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </time>
        ) : (
          f(draftMessages.unknownDate)
        )}
      </p>
      <p className={styles['importMeta']}>
        {f(draftMessages.origin, { source: draft.created_via ?? 'unknown' })}
      </p>
      {draft.file_count === undefined ? null : (
        <p className={styles['importMeta']}>
          {f(draftMessages.files, { count: draft.file_count })}
        </p>
      )}
      {draft.proposal_count > 0 ? (
        <div className={styles['importCardProgress']}>
          <label htmlFor={`import-progress-${draft.id}`}>
            {f(draftMessages.progress, {
              resolved: draft.resolved_count,
              total: draft.proposal_count,
            })}
          </label>
          <progress
            id={`import-progress-${draft.id}`}
            value={draft.resolved_count}
            max={draft.proposal_count}
          />
        </div>
      ) : null}
      <div className={styles['importActions']}>
        <button
          name="import-open"
          value={draft.id}
          type="button"
          className={styles['importPrimary']}
          aria-pressed={selected}
          onClick={onOpen}
        >
          {f(selected ? draftMessages.selected : draftMessages.open)}
        </button>
        <button
          name="import-delete"
          value={draft.id}
          type="button"
          className={styles['importDanger']}
          onClick={onDelete}
        >
          {f(draftMessages.remove)}
        </button>
      </div>
    </article>
  );
}
