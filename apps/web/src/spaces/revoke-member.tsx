import { useRef, useState, type FormEvent } from 'react';
import { useIntl } from 'react-intl';
import { useQueryClient } from '@tanstack/react-query';
import { getGetSpaceSharingQueryKey, revokeSpaceMember } from '../api/generated/valtally.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from '../routes/credential-form.js';
import { OperationDrawer } from '../routes/operation-drawer.js';
import { sharingMessages as m } from './sharing-messages.js';
import styles from '../styles/form.module.css';
import deletion from '../auth/account-deletion.module.css';

export interface SelectedMember {
  readonly userId: string;
  readonly accessId: string;
  readonly label: string;
}

/** The selected access generation stays fixed through failures and explicit retries. */
export function RevokeMember({
  spaceId,
  member,
  onClose,
  onRevoked,
}: {
  readonly spaceId: string;
  readonly member: SelectedMember;
  readonly onClose: () => void;
  readonly onRevoked: () => void;
}) {
  const intl = useIntl();
  const client = useQueryClient();
  const gate = useRef(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!confirmed || gate.current) return;
    gate.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const result = await revokeSpaceMember(spaceId, member.userId, {
        expected_access_id: member.accessId,
        confirmation: 'revoke-access',
      });
      if (result.status !== 200) throw new Error('member_revocation_failed');
      onRevoked();
    } catch (failure) {
      setError(failure);
      if (['precondition_failed', 'not_found'].includes(problemCodeOf(failure)))
        void client.invalidateQueries({ queryKey: getGetSpaceSharingQueryKey(spaceId) });
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  return (
    <OperationDrawer
      centered
      compact
      title={intl.formatMessage(m.revokeMember)}
      canClose={!busy}
      onClose={onClose}
    >
      <form className={deletion['form']} onSubmit={(event) => void submit(event)}>
        <p>
          {intl.formatMessage(m.revokeMemberHelp, {
            identity: member.label,
            name: (chunks) => <bdi>{chunks}</bdi>,
          })}
        </p>
        <label className={deletion['confirmation']}>
          <input
            type="checkbox"
            disabled={busy}
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          <span>{intl.formatMessage(m.revokeMemberConfirm)}</span>
        </label>
        {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
        <div className={styles['actions']}>
          <button type="button" disabled={busy} onClick={onClose}>
            {intl.formatMessage(m.cancelAction)}
          </button>
          <button className={deletion['danger']} disabled={busy || !confirmed}>
            {intl.formatMessage(m.revokeMember)}
          </button>
        </div>
      </form>
    </OperationDrawer>
  );
}
