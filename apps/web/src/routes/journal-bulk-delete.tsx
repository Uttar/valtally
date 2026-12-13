import { useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import type { ListJournal200OperationsItem } from '../api/generated/valtally.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from './credential-form.js';
import { displayDate } from './journal-period.js';
import { useDisplayMoney } from './display-money.js';
import { bulkMessages } from './journal-bulk.js';
import { createJournalDeletion } from './journal-deletion.js';
import { OperationDrawer } from './operation-drawer.js';
import { messages } from './workspace-messages.js';
import styles from './workspace.module.css';

export const deletionMessages = defineMessages({
  selectPage: {
    defaultMessage: 'Select transactions on this page',
    description:
      'Select posted expenses, income and transfers on the current journal page; exclude opening balances.',
  },
  selected: {
    defaultMessage: 'Delete selected ({count})…',
    description: 'Open confirmation before deleting selected journal operations.',
  },
  title: {
    defaultMessage: 'Delete selected transactions',
    description: 'Journal bulk deletion confirmation dialog heading.',
  },
  warning: {
    defaultMessage:
      '{count, plural, one {Delete # selected transaction?} other {Delete # selected transactions?}} Their effect on account balances will be removed. You can restore them from Deleted. Transactions are deleted one at a time; if one fails, completed deletions remain saved.',
    description:
      'Explain financial consequences, restoration and partial results before bulk deletion.',
  },
  confirm: {
    defaultMessage: 'Delete selected ({count})',
    description: 'Explicit confirmation to begin selected-operation deletion.',
  },
  progress: {
    defaultMessage: 'Deleted {done, number} of {total, number}.',
    description: 'Acknowledged bulk deletions, including partial success.',
  },
  retry: {
    defaultMessage: 'Retry remaining deletions',
    description:
      'Replay the uncertain deletion with its original key, then continue remaining entries.',
  },
});

export function JournalBulkDelete({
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
  const money = useDisplayMoney();
  const [deletion] = useState(() => createJournalDeletion(spaceId, operations));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [error, setError] = useState<unknown>();
  const [refreshFailed, setRefreshFailed] = useState(false);
  const gate = useRef(false);
  async function refresh() {
    try {
      await onSaved();
      setRefreshFailed(false);
    } catch {
      setRefreshFailed(true);
    }
  }
  async function apply() {
    if (gate.current || deletion.conflict) return;
    gate.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await deletion.run(setDone);
    } catch (failure) {
      setError(failure);
    } finally {
      if (deletion.done > 0) await refresh();
      gate.current = false;
      setBusy(false);
    }
  }
  return (
    <OperationDrawer
      centered
      title={f(deletionMessages.title)}
      onClose={onClose}
      canClose={!busy && !deletion.uncertain}
      footer={
        done === operations.length ? (
          <button type="button" disabled={busy} onClick={onClose}>
            {f(messages.close)}
          </button>
        ) : (
          <button
            type="button"
            className={styles['dangerAction']}
            disabled={busy || deletion.conflict}
            onClick={() => void apply()}
          >
            {f(error ? deletionMessages.retry : deletionMessages.confirm, {
              count: operations.length,
            })}
          </button>
        )
      }
    >
      <p>{f(deletionMessages.warning, { count: operations.length })}</p>
      <ul>
        {operations.map((operation) => (
          <li key={operation.id}>
            {intl.formatMessage(
              {
                defaultMessage: '{date} · <category>{name}</category>',
                description: 'Date and category of an operation selected for deletion.',
              },
              {
                date: displayDate(operation.effective_date, intl.locale),
                name: operation.category?.name ?? f(messages[operation.kind]),
                category: (chunks) => <bdi>{chunks}</bdi>,
              },
            )}
            {operation.legs.map((leg, index) => (
              <p key={index}>
                {intl.formatMessage(
                  {
                    defaultMessage: '<account>{name}</account> · <amount>{quantity}</amount>',
                    description: 'Account and exact amount of a posting selected for deletion.',
                  },
                  {
                    name: leg.account_name,
                    quantity: money(leg.quantity, leg.asset, intl.locale),
                    account: (chunks) => <bdi>{chunks}</bdi>,
                    amount: (chunks) => <bdi>{chunks}</bdi>,
                  },
                )}
              </p>
            ))}
          </li>
        ))}
      </ul>
      <p role="status">{f(deletionMessages.progress, { done, total: operations.length })}</p>
      {deletion.conflict ? <p role="alert">{f(bulkMessages.conflict)}</p> : null}
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
      {deletion.uncertain ? <p role="alert">{f(messages.unknown)}</p> : null}
      {refreshFailed ? (
        <>
          <p role="alert">{f(messages.refreshFailed)}</p>
          <button type="button" disabled={busy} onClick={() => void refresh()}>
            {f(messages.retryRefresh)}
          </button>
        </>
      ) : null}
    </OperationDrawer>
  );
}
