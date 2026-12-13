import { useState } from 'react';
import { Link } from 'react-router';
import { WorkspaceNavigation } from '../routes/workspace-navigation.js';
import { useIntl } from 'react-intl';
import { useListMySpaceInvitations, acceptSpaceInvitation } from '../api/generated/valtally.js';
import { useSession, problemCodeOf } from '../auth/session.js';
import { problemMessage } from '../auth/problems.js';
import { FormAlert } from '../routes/credential-form.js';
import { SignedInPanel } from '../routes/signed-in.js';
import { PageHeading } from '../routes/page-heading.js';
import { sharingMessages as m } from './sharing-messages.js';
import { openSpace } from './selection.js';
import styles from '../styles/form.module.css';
export function InvitationsRoute() {
  const intl = useIntl();
  const actor = useSession().data?.data.user?.id ?? '';
  const query = useListMySpaceInvitations({ query: { retry: false } });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const failure = error ?? query.error;
  const invitations = query.data?.status === 200 ? query.data.data.invitations : undefined;
  return (
    <SignedInPanel heading="Valtally" wide navigation={<WorkspaceNavigation active="settings" />}>
      <div className={styles['settingsPage']}>
        <PageHeading
          title={intl.formatMessage(m.invitations)}
          actions={<Link to="/settings#access">{intl.formatMessage(m.backToSettings)}</Link>}
        />
        <section className={styles['settingsCard']}>
          <p>{intl.formatMessage(m.inboxHelp)}</p>
          {query.isPending ? <p role="status">{intl.formatMessage(m.loading)}</p> : null}
          {failure ? <FormAlert message={problemMessage(problemCodeOf(failure))} /> : null}
          {invitations?.length === 0 ? <p>{intl.formatMessage(m.empty)}</p> : null}
          <ul>
            {invitations?.map((invitation) => (
              <li key={invitation.id}>
                <h2>
                  <bdi>{invitation.space_name}</bdi>
                </h2>
                <p>{intl.formatMessage(m.access)}</p>
                <p>
                  {intl.formatMessage(m.expires, {
                    date: intl.formatDate(invitation.expires_at, {
                      dateStyle: 'medium',
                      timeZone: 'UTC',
                    }),
                  })}
                </p>
                <button
                  className={styles['submit']}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    setError(null);
                    void acceptSpaceInvitation(invitation.financial_space_id, invitation.id, {})
                      .then((response) => {
                        if (response.status !== 200) throw new Error('invitation_failed');
                        openSpace(actor, response.data.financial_space_id);
                      })
                      .catch((failure: unknown) => {
                        setError(failure);
                        setBusy(false);
                      });
                  }}
                >
                  {intl.formatMessage(m.accept)}
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </SignedInPanel>
  );
}
