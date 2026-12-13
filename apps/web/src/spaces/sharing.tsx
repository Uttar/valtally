import { TransferOwnership } from './transfer-ownership.js';
import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { SpaceSwitcher } from './switcher.js';
import { RevokeMember, type SelectedMember } from './revoke-member.js';
import { useIntl } from 'react-intl';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetSpaceSharing,
  getGetSpaceSharingQueryKey,
  inviteSpaceMember,
  resendSpaceInvitation,
  revokeSpaceInvitation,
} from '../api/generated/valtally.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf, useSession } from '../auth/session.js';
import { FormAlert } from '../routes/credential-form.js';
import { sharingMessages as m } from './sharing-messages.js';
import styles from '../styles/form.module.css';

export function SpaceSharing({ spaceId }: { readonly spaceId: string }) {
  const intl = useIntl();
  const heading = useRef<HTMLHeadingElement>(null);
  const [selectedMember, setSelectedMember] = useState<SelectedMember>();
  const [memberRevoked, setMemberRevoked] = useState(false);
  const client = useQueryClient();
  const actorId = useSession().data?.data.user?.id;
  const query = useGetSpaceSharing(spaceId);
  const data = query.data?.status === 200 ? query.data.data : undefined;
  const [email, setEmail] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [status, setStatus] = useState<'sent' | 'failed' | 'pending' | 'cancelled' | null>(null);
  async function perform(action: () => Promise<'sent' | 'failed' | 'pending' | 'cancelled'>) {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      setStatus(await action());
      await client.invalidateQueries({ queryKey: getGetSpaceSharingQueryKey(spaceId) });
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void perform(async () => {
      const response = await inviteSpaceMember(spaceId, requestId, { email });
      if (response.status !== 200) throw new Error('invitation_failed');
      setEmail('');
      setRequestId(crypto.randomUUID());
      return response.data.delivery;
    });
  }
  return (
    <section className={styles['settingsCard']}>
      <h2 ref={heading} tabIndex={-1}>
        {intl.formatMessage(m.title)}
      </h2>
      <SpaceSwitcher />
      <p>
        <Link to="/invitations">{intl.formatMessage(m.invitations)}</Link>
      </p>
      {memberRevoked ? <p role="status">{intl.formatMessage(m.memberRevoked)}</p> : null}
      {query.isPending ? <p role="status">{intl.formatMessage(m.loading)}</p> : null}
      {query.error ? <FormAlert message={problemMessage(problemCodeOf(query.error))} /> : null}
      {data ? (
        <>
          <p>{intl.formatMessage(m.help)}</p>
          <h3>{intl.formatMessage(m.members)}</h3>
          <ul>
            {data.members.map((member) => (
              <li key={member.user_id}>
                {intl.formatMessage(m.member, {
                  identity:
                    member.user_id === actorId
                      ? intl.formatMessage(m.current)
                      : (data.invitations.find((i) => i.accepted_by === member.user_id)
                          ?.recipient_email ?? member.user_id),
                  role: intl.formatMessage(member.role === 'owner' ? m.owner : m.editor),
                  name: (chunks) => <bdi>{chunks}</bdi>,
                })}
                {data.role === 'owner' && member.role === 'editor' && member.user_id !== actorId ? (
                  <div className={styles['actions']}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setMemberRevoked(false);
                        setSelectedMember({
                          userId: member.user_id,
                          accessId: member.access_id,
                          label:
                            data.invitations.find((i) => i.accepted_by === member.user_id)
                              ?.recipient_email ?? member.user_id,
                        });
                      }}
                    >
                      {intl.formatMessage(m.revokeMember)}
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
          {data.role === 'owner' ? (
            <>
              <TransferOwnership
                spaceId={spaceId}
                members={data.members
                  .filter((member) => member.user_id !== actorId)
                  .map((member) => ({
                    user_id: member.user_id,
                    label:
                      data.invitations.find(
                        (invitation) => invitation.accepted_by === member.user_id,
                      )?.recipient_email ?? member.user_id,
                  }))}
              />
              {!data.email_enabled ? <p>{intl.formatMessage(m.disabled)}</p> : null}
              <form onSubmit={submit}>
                <label className={styles['field']}>
                  <span>{intl.formatMessage(m.email)}</span>
                  <input
                    className={styles['input']}
                    type="email"
                    autoComplete="email"
                    required
                    maxLength={254}
                    value={email}
                    disabled={busy || !data.email_enabled}
                    onChange={(event) => {
                      setEmail(event.target.value);
                      setRequestId(crypto.randomUUID());
                    }}
                  />
                </label>
                <button className={styles['submit']} disabled={busy || !data.email_enabled}>
                  {intl.formatMessage(m.send)}
                </button>
              </form>
              {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
              {status ? <p role="status">{intl.formatMessage(m[status])}</p> : null}
              <ul>
                {data.invitations.map((invitation) => (
                  <li key={invitation.id}>
                    <bdi>{invitation.recipient_email}</bdi>
                    <p>
                      {intl.formatMessage(
                        invitation.accepted_by ? m.accepted : m[invitation.delivery],
                      )}
                    </p>
                    {!invitation.accepted_by ? (
                      <>
                        <p>
                          {intl.formatMessage(m.expires, {
                            date: intl.formatDate(invitation.expires_at, {
                              dateStyle: 'medium',
                              timeZone: 'UTC',
                            }),
                          })}
                        </p>
                        <div className={styles['actions']}>
                          <button
                            type="button"
                            disabled={busy || !data.email_enabled}
                            onClick={() =>
                              void perform(async () => {
                                const response = await resendSpaceInvitation(
                                  spaceId,
                                  invitation.id,
                                  {},
                                );
                                if (response.status !== 200) throw new Error('invitation_failed');
                                return response.data.delivery;
                              })
                            }
                          >
                            {intl.formatMessage(m.resend)}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void perform(async () => {
                                const response = await revokeSpaceInvitation(
                                  spaceId,
                                  invitation.id,
                                  {},
                                );
                                if (response.status !== 200) throw new Error('invitation_failed');
                                return 'cancelled';
                              })
                            }
                          >
                            {intl.formatMessage(m.revoke)}
                          </button>
                        </div>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : null}
      {selectedMember ? (
        <RevokeMember
          spaceId={spaceId}
          member={selectedMember}
          onClose={() => setSelectedMember(undefined)}
          onRevoked={() => {
            setSelectedMember(undefined);
            setMemberRevoked(true);
            void client
              .invalidateQueries({ queryKey: getGetSpaceSharingQueryKey(spaceId) })
              .then(() => heading.current?.focus());
          }}
        />
      ) : null}
    </section>
  );
}
