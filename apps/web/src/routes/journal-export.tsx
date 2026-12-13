import { useOptionalFeature } from './feature-preferences.js';
import { Link } from 'react-router';
import { useJournalSelection } from './journal-selection.js';
import { writeJournalUrl } from './journal-url.js';
import styles from './workspace.module.css';
import { useEffect, useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { exportJournal, type ListJournalParams } from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { JOURNAL_CSV_HEADER, journalCsvRows } from './journal-csv.js';

export const journalExportMessages = defineMessages({
  title: {
    defaultMessage: 'Journal export',
    description: 'Settings section for downloading the selected journal as CSV.',
  },
  selection: {
    defaultMessage:
      'Export includes all transactions matching your current journal filters, across all pages. Row checkboxes are for bulk actions and do not limit the export. Review the filters in Journal before downloading.',
    description: 'The export retains the journal filters in space-scoped session memory.',
  },
  all: {
    defaultMessage: 'No journal filters in this session. All posted transactions will be exported.',
    description: 'Explicit default scope when opening export settings without a journal selection.',
  },
  review: {
    defaultMessage: 'Review journal filters',
    description: 'Open the journal with the same filters used by export settings.',
  },
  invalidPeriod: {
    defaultMessage:
      'The start date is after the end date. Correct the period in Journal before exporting.',
    description: 'Block export of a journal selection with reversed date bounds.',
  },
  about: {
    defaultMessage: 'About this export',
    description: 'Open the CSV encoding and selection explanation.',
  },
  export: {
    defaultMessage: 'Export all matching transactions',
    description: 'Download the entire selected journal as spreadsheet-safe CSV, across all pages.',
  },
  preparing: {
    defaultMessage: 'Preparing export…',
    description:
      'A complete financial-version-consistent export is being collected privately in the browser.',
  },
  cancel: {
    defaultMessage: 'Cancel export',
    description: 'Stop an in-progress journal export and discard collected pages.',
  },
  saved: {
    defaultMessage: 'Export ready: {count, plural, one {# transaction} other {# transactions}}.',
    description: 'Announce the complete operation count when the browser download is initiated.',
  },
  failed: {
    defaultMessage: 'Export could not finish. No file was downloaded. Try again.',
    description: 'Safe whole-export recovery after a read or browser download failure.',
  },
  changed: {
    defaultMessage:
      'Financial records changed during export. No file was downloaded. Start the export again.',
    description: 'Discard all pages when the server detects changed financial revisions.',
  },
  size: {
    defaultMessage:
      'This selection exceeds the 64 MiB export limit. Select a shorter period or one account and try again.',
    description:
      'Bound the in-memory browser export and disclose the need for a narrower complete selection.',
  },
  hint: {
    defaultMessage:
      'CSV exports all transactions matching the journal filters, with one row per account leg. Row checkboxes do not limit the export. Fields are stored as text to preserve exact digits and prevent spreadsheet formulas. This is not a backup.',
    description:
      'Explain CSV transfer rows, literal text encoding and the scope of selected journal export.',
  },
});
const messages = journalExportMessages;

export function JournalExportSettings({ spaceId }: { readonly spaceId: string }) {
  const intl = useIntl();
  const saved = useJournalSelection(spaceId).data;
  const rememberFilters = useOptionalFeature('journal_url_state');
  const { filters, period } = saved ?? {
    filters: { order: 'desc' as const },
    period: 'all' as const,
  };
  const invalid = !!filters.from && !!filters.to && filters.from > filters.to;
  const search = writeJournalUrl(new URLSearchParams(), filters, period).toString();
  return (
    <>
      <h2>{intl.formatMessage(messages.title)}</h2>
      <p>{intl.formatMessage(saved ? messages.selection : messages.all)}</p>
      <p>
        <Link to={rememberFilters ? `/?${search}` : '/'}>
          {intl.formatMessage(messages.review)}
        </Link>
      </p>
      {invalid ? (
        <p role="alert">{intl.formatMessage(messages.invalidPeriod)}</p>
      ) : (
        <JournalExport
          spaceId={spaceId}
          selection={{ ...filters, include_subcategories: !!filters.category_id }}
        />
      )}
    </>
  );
}

export function JournalExport({
  spaceId,
  selection,
}: {
  readonly spaceId: string;
  readonly selection: ListJournalParams;
}) {
  const intl = useIntl();
  const key = JSON.stringify([spaceId, selection]);
  const controller = useRef<AbortController | undefined>(undefined);
  const download = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<'failed' | 'changed' | 'size' | number>();
  useEffect(() => {
    setBusy(false);
    setResult(undefined);
    return () => {
      controller.current?.abort();
      controller.current = undefined;
      if (download.current) URL.revokeObjectURL(download.current);
      download.current = undefined;
    };
  }, [key]);
  async function run() {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setResult(undefined);
    const chunks = ['\uFEFF', JOURNAL_CSV_HEADER];
    let bytes = new TextEncoder().encode(chunks.join('')).length;
    let count = 0;
    let cursor: string | null = null;
    let version: string | undefined;
    let selectionVersion: string | undefined;
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(300_000)]);
    const seen = new Set<string>();
    try {
      do {
        const {
          cursor: ignoredCursor,
          summary_cursor: ignoredSummary,
          limit: ignoredLimit,
          ...filters
        } = selection;
        void ignoredCursor;
        void ignoredSummary;
        void ignoredLimit;
        const page = await exportJournal(
          spaceId,
          {
            ...filters,
            limit: '50',
            ...(cursor ? { cursor } : {}),
            ...(version ? { ledger_version: version, selection_version: selectionVersion! } : {}),
          },
          { signal },
        );
        if (page.status !== 200) throw new Error('export unavailable');
        signal.throwIfAborted();
        if (
          version !== undefined &&
          (page.data.ledger_version !== version || page.data.selection_version !== selectionVersion)
        ) {
          setResult('changed');
          return;
        }
        const chunk = journalCsvRows(page.data.operations);
        bytes += new TextEncoder().encode(chunk).length;
        if (bytes > 64 * 1024 * 1024) {
          setResult('size');
          return;
        }
        chunks.push(chunk);
        count += page.data.operations.length;
        cursor = page.data.next_cursor;
        if (cursor !== null) {
          if (seen.has(cursor)) throw new Error('export did not advance');
          seen.add(cursor);
        }
        version = page.data.ledger_version;
        selectionVersion = page.data.selection_version;
      } while (cursor !== null);
      signal.throwIfAborted();
      if (download.current) URL.revokeObjectURL(download.current);
      download.current = URL.createObjectURL(new Blob(chunks, { type: 'text/csv;charset=utf-8' }));
      const anchor = document.createElement('a');
      anchor.href = download.current;
      anchor.download = 'valtally-journal.csv';
      anchor.click();
      setResult(count);
    } catch (error) {
      if (controller.current === abort)
        setResult(error instanceof ApiProblem && error.status === 412 ? 'changed' : 'failed');
    } finally {
      if (controller.current === abort) {
        controller.current = undefined;
        setBusy(false);
      }
    }
  }
  return (
    <div className={styles['journalExport']}>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          void run();
        }}
      >
        {intl.formatMessage(messages[busy ? 'preparing' : 'export'])}
      </button>
      {busy ? (
        <button
          type="button"
          onClick={() => {
            controller.current?.abort();
            controller.current = undefined;
            setBusy(false);
          }}
        >
          {intl.formatMessage(messages.cancel)}
        </button>
      ) : null}
      {result !== undefined ? (
        <p role={typeof result === 'number' ? 'status' : 'alert'}>
          {typeof result === 'number'
            ? intl.formatMessage(messages.saved, { count: result })
            : intl.formatMessage(messages[result])}
        </p>
      ) : null}
      <details>
        <summary>{intl.formatMessage(messages.about)}</summary>
        <p>{intl.formatMessage(messages.hint)}</p>
      </details>
    </div>
  );
}
