import { useState, type FormEvent } from 'react';
import { useIntl } from 'react-intl';
import { useQueryClient } from '@tanstack/react-query';
import {
  deleteCurrentAccount,
  reauthenticate,
  useGetAccountDeletionAvailability,
} from '../api/generated/valtally.js';
import { forgetCsrfToken } from '../api/http.js';
import { problemMessage } from './problems.js';
import { problemCodeOf, useSession } from './session.js';
import { IdentityReauthentication } from './identity.js';
import { FormAlert } from '../routes/credential-form.js';
import { OperationDrawer } from '../routes/operation-drawer.js';
import { accountDeletionMessages as m } from './account-deletion-messages.js';
import styles from '../styles/form.module.css';
import deletion from './account-deletion.module.css';

export function AccountDeletionSettings() {
  const intl = useIntl();
  const client = useQueryClient();
  const identity = useSession().data?.data.identity_provider;
  const availability = useGetAccountDeletionAvailability();
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const enabled = availability.data?.status === 200 && availability.data.data.enabled;
  function close() {
    setOpen(false);
    setConfirmed(false);
    setPassword('');
    setError(null);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!confirmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!identity?.managed_account) await reauthenticate({ password });
      setPassword('');
      const result = await deleteCurrentAccount({ confirmation: 'delete-account' });
      if (result.status !== 200) throw new Error('account_deletion_failed');
      await client.cancelQueries();
      client.clear();
      forgetCsrfToken();
      globalThis.location.replace(`/login?account_deleted=${result.data.status}`);
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }
  return (
    <section className={styles['settingsCard']}>
      <h2>{intl.formatMessage(m.title)}</h2>
      <p>{intl.formatMessage(m.help)}</p>
      {availability.error ? (
        <FormAlert message={problemMessage(problemCodeOf(availability.error))} />
      ) : null}
      {availability.data?.status === 200 && !enabled ? (
        <p>{intl.formatMessage(problemMessage('account_deletion_unavailable'))}</p>
      ) : null}
      <button
        type="button"
        className={deletion['danger']}
        disabled={!enabled}
        onClick={() => setOpen(true)}
      >
        {intl.formatMessage(m.title)}
      </button>
      {open ? (
        <OperationDrawer
          centered
          compact
          title={intl.formatMessage(m.title)}
          canClose={!busy}
          onClose={close}
        >
          <form className={deletion['form']} onSubmit={(event) => void submit(event)}>
            <p>{intl.formatMessage(m.warning)}</p>
            {!identity?.managed_account ? <p>{intl.formatMessage(m.localClosure)}</p> : null}
            {identity?.managed_account ? (
              <IdentityReauthentication returnTo="/settings" />
            ) : (
              <label className={styles['field']}>
                <span>{intl.formatMessage(m.password)}</span>
                <input
                  className={styles['input']}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  required
                  disabled={busy}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
            )}
            <label className={deletion['confirmation']}>
              <input
                type="checkbox"
                checked={confirmed}
                disabled={busy}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              <span>{intl.formatMessage(m.confirm)}</span>
            </label>
            {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
            <div className={styles['actions']}>
              <button type="button" disabled={busy} onClick={close}>
                {intl.formatMessage(m.cancel)}
              </button>
              <button
                className={deletion['danger']}
                disabled={busy || !confirmed || (!identity?.managed_account && !password)}
              >
                {intl.formatMessage(busy ? m.deleting : m.title)}
              </button>
            </div>
          </form>
        </OperationDrawer>
      ) : null}
    </section>
  );
}
