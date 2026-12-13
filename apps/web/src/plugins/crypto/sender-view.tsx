import css from './view.module.css';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import {
  lookupCryptoTransactionSender,
  type ListCryptoTransactions200ItemsItemSenderLookup,
} from '../../api/generated/valtally.js';
import { FormAlert } from '../../routes/credential-form.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { cryptoMessages as m } from './messages.js';
export function CryptoSenderLookup({
  spaceId,
  connectionId,
  transactionId,
  cached,
  onResult,
}: {
  spaceId: string;
  connectionId: string;
  transactionId: string;
  cached?: ListCryptoTransactions200ItemsItemSenderLookup | undefined;
  onResult?: (value: ListCryptoTransactions200ItemsItemSenderLookup) => void;
}) {
  const intl = useIntl(),
    f = intl.formatMessage;
  const [value, setValue] = useState(cached),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  return (
    <div>
      <button
        disabled={busy}
        type="button"
        onClick={() => {
          setBusy(true);
          setError(undefined);
          void lookupCryptoTransactionSender(spaceId, connectionId, {
            transaction_id: transactionId,
          })
            .then((response) => {
              if (response.status !== 200) throw new Error('Unexpected crypto API response');
              setValue(response.data);
              onResult?.(response.data);
            })
            .catch(setError)
            .finally(() => setBusy(false));
        }}
      >
        {f(m.lookupSender)}
      </button>
      {busy ? <p role="status">{f(m.senderLoading)}</p> : null}
      {value ? (
        <p role="status">
          {f(m.senderStatus, { status: value.status })}
          {value.sender ? (
            <>
              {' '}
              <bdi className={css['address']}>{value.sender}</bdi>
            </>
          ) : null}
        </p>
      ) : null}
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
    </div>
  );
}
