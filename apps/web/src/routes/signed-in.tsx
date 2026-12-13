import { SpaceSwitcher } from '../spaces/switcher.js';
import { FeedbackButton } from '../feedback/feedback.js';
import { sharingMessages } from '../spaces/sharing-messages.js';
import { useManagedIdentity } from '../auth/identity.js';
import { useDemoReadOnly } from '../auth/session.js';
import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { Link } from 'react-router';
import { useLogOut } from '../api/generated/valtally.js';
import { clearClientState } from '../auth/client-state.js';
import styles from '../styles/form.module.css';
import shellStyles from '../appearance/shell.module.css';
import { Panel } from './credential-form.js';

const messages = defineMessages({
  overview: {
    defaultMessage: 'Overview',
    description: 'Link back from the settings to the space overview.',
  },
  settings: {
    defaultMessage: 'Settings',
    description: 'Link from the space overview to its settings.',
  },
  signOut: { defaultMessage: 'Sign out', description: 'Button that ends the current session.' },
  demo: {
    defaultMessage: 'Fictional demo · Read only',
    description: 'Marks the workspace as fictional and read-only.',
  },
});

/** Reuse the same session cleanup from every signed-in surface. */
export function SignOutButton(): ReactNode {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const logOut = useLogOut();
  const identity = useManagedIdentity();

  const signOut = (): void => {
    logOut.mutate(undefined, {
      // Signing out is settled whether or not the server could be reached: a session
      // this browser can no longer prove is one it must stop holding anything for.
      onSettled: () => {
        void clearClientState(queryClient)
          .catch(() => undefined)
          .finally(() => {
            // A full navigation rather than a client-side one, so nothing this tab kept in
            // memory outlives the session that owned it.
            globalThis.location.assign(identity?.logout_url ?? '/login');
          });
      },
    });
  };

  return (
    <button
      className={styles['signOut']}
      type="button"
      name="sign-out"
      onClick={signOut}
      disabled={logOut.isPending}
    >
      {intl.formatMessage(messages.signOut)}
    </button>
  );
}

export function SessionActions({
  destination,
  showSignOut = true,
  showSpaceSwitcher = true,
}: {
  readonly destination?: 'overview' | 'settings' | undefined;
  readonly showSignOut?: boolean;
  readonly showSpaceSwitcher?: boolean;
}): ReactNode {
  const intl = useIntl();
  return (
    <nav className={styles['actions']}>
      <FeedbackButton />
      {showSpaceSwitcher ? <SpaceSwitcher /> : null}
      <Link to="/invitations">{intl.formatMessage(sharingMessages.invitations)}</Link>
      {destination === undefined ? null : (
        <Link className={styles['link']} to={destination === 'settings' ? '/settings' : '/'}>
          {intl.formatMessage(destination === 'settings' ? messages.settings : messages.overview)}
        </Link>
      )}
      {showSignOut ? <SignOutButton /> : null}
    </nav>
  );
}

export function SignedInPanel({
  heading,
  wide = false,
  userTextHeading = false,
  lede,
  destination,
  children,
  navigation: workspaceNavigation,
  mobileAction,
}: {
  readonly heading: string;
  readonly wide?: boolean;
  readonly userTextHeading?: boolean;
  readonly lede?: string | undefined;
  /**
   * Where the other signed-in screen is, so each one offers the way to the other. It is
   * absent during onboarding, when there is no other screen yet — but signing out is
   * offered there too, because nobody should be stuck in a flow they opened by mistake.
   */
  readonly destination?: 'overview' | 'settings' | undefined;
  readonly children: ReactNode;
  readonly navigation?: ReactNode;
  readonly mobileAction?: ReactNode;
}): ReactNode {
  const readOnly = useDemoReadOnly();
  const intl = useIntl();
  return (
    <Panel
      wide={wide}
      mobileAction={mobileAction}
      navigation={
        <>
          {workspaceNavigation}
          {wide ? (
            <div className={shellStyles['accountActions']}>
              {readOnly ? <span>{intl.formatMessage(messages.demo)}</span> : <FeedbackButton />}
              <SignOutButton />
            </div>
          ) : null}
        </>
      }
      heading={heading}
      userTextHeading={userTextHeading}
      lede={lede}
    >
      {children}
      {wide ? null : (
        <SessionActions destination={destination} showSpaceSwitcher={destination !== undefined} />
      )}
    </Panel>
  );
}
