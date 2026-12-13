import { useState, type FormEvent } from 'react';
import { useIntl } from 'react-intl';
import { useQueryClient } from '@tanstack/react-query';
import { getGetSpaceSharingQueryKey, transferSpaceOwnership } from '../api/generated/valtally.js';
import { accountDeletionMessages as m } from '../auth/account-deletion-messages.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from '../routes/credential-form.js';
import { OperationDrawer } from '../routes/operation-drawer.js';
import { SearchableSelect } from '../routes/searchable-select.js';
import styles from '../styles/form.module.css';
import deletion from '../auth/account-deletion.module.css';

export function TransferOwnership({
  spaceId,
  members,
}: {
  spaceId: string;
  members: readonly { user_id: string; label: string }[];
}) {
  const intl = useIntl();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [successor, setSuccessor] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  function close() {
    setOpen(false);
    setConfirmed(false);
    setSuccessor('');
    setError(null);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!confirmed || !successor || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await transferSpaceOwnership(spaceId, { successor_user_id: successor });
      if (result.status !== 200) throw new Error('ownership_transfer_failed');
      close();
      setSaved(true);
      await client.invalidateQueries({ queryKey: getGetSpaceSharingQueryKey(spaceId) });
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {members.length ? (
        <button type="button" onClick={() => setOpen(true)}>
          {intl.formatMessage(m.transfer)}
        </button>
      ) : null}
      {saved ? <p role="status">{intl.formatMessage(m.transferred)}</p> : null}
      {open ? (
        <OperationDrawer
          centered
          compact
          title={intl.formatMessage(m.transfer)}
          canClose={!busy}
          onClose={close}
        >
          <form className={deletion['form']} onSubmit={(event) => void submit(event)}>
            <p>{intl.formatMessage(m.transferHelp)}</p>
            <SearchableSelect
              name="space-successor"
              label={intl.formatMessage(m.successor)}
              value={successor}
              options={members.map((member) => ({ id: member.user_id, name: member.label }))}
              emptyLabel={intl.formatMessage(m.successor)}
              disabled={busy}
              onChange={(id) => {
                setSuccessor(id);
                setConfirmed(false);
              }}
            />
            <label className={deletion['confirmation']}>
              <input
                type="checkbox"
                disabled={busy}
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              <span>{intl.formatMessage(m.transferConfirm)}</span>
            </label>
            {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
            <div className={styles['actions']}>
              <button type="button" disabled={busy} onClick={close}>
                {intl.formatMessage(m.cancel)}
              </button>
              <button className={styles['submit']} disabled={busy || !confirmed || !successor}>
                {intl.formatMessage(m.transfer)}
              </button>
            </div>
          </form>
        </OperationDrawer>
      ) : null}
    </>
  );
}
