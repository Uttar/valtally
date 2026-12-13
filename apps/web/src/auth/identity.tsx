import { useLayoutEffect, useState, type ReactNode } from 'react';
import { defineMessages, useIntl, type MessageDescriptor } from 'react-intl';
import { startIdentitySignIn } from '../api/generated/valtally.js';
import { composition } from '../edition/index.js';
import { useAppearance } from '../appearance/provider.js';
import { useSession } from './session.js';
import styles from '../styles/form.module.css';
import identityStyles from './identity.module.css';

export const identityMessages = defineMessages({
  login: {
    defaultMessage: 'Sign in with email',
    description: 'Start email sign-in at the identity provider.',
  },
  register: {
    defaultMessage: 'Create an account',
    description: 'Start open account registration.',
  },
  google: { defaultMessage: 'Continue with Google', description: 'Start Google account sign-in.' },
  recover: { defaultMessage: 'Forgot password?', description: 'Start account password recovery.' },
  failed: {
    defaultMessage: 'Sign-in could not be completed. Try again.',
    description: 'Safe error for a failed identity-provider flow.',
  },
  verify: {
    defaultMessage: 'Confirm your identity',
    description: 'Start identity confirmation for a sensitive action.',
  },
  verified: {
    defaultMessage: 'Identity confirmed. You can continue.',
    description: 'Provider authentication is recent enough for a sensitive operation.',
  },
  security: {
    defaultMessage: 'Account and security',
    description: 'Heading for hosted identity account settings.',
  },
  securityHelp: {
    defaultMessage:
      'Manage your email, password, Google sign-in, two-factor authentication and active sessions.',
    description: 'Capabilities of the hosted account console.',
  },
  manage: {
    defaultMessage: 'Manage account',
    description: 'Open the identity-provider account console.',
  },
  profile: {
    defaultMessage: 'Personal details',
    description: 'Account settings link to the profile page.',
  },
  profileHelp: {
    defaultMessage: 'Email address',
    description: 'Description of the profile settings destination.',
  },
  credentials: {
    defaultMessage: 'Password and two-factor authentication',
    description: 'Account settings link to sign-in methods.',
  },
  credentialsHelp: {
    defaultMessage: 'Manage your password, authenticator and passkeys',
    description: 'Description of the account security destination.',
  },
  sessions: {
    defaultMessage: 'Active sessions',
    description: 'Account settings link to signed-in devices.',
  },
  sessionsHelp: {
    defaultMessage: 'Review devices and sign out of sessions',
    description: 'Description of the active sessions destination.',
  },
  connections: {
    defaultMessage: 'Linked accounts',
    description: 'Account settings link to linked identity providers.',
  },
  connectionsHelp: {
    defaultMessage: 'Manage Google sign-in',
    description: 'Description of the linked identity providers destination.',
  },
  legalLinks: {
    defaultMessage: '<privacy>Privacy notice</privacy> · <terms>Terms of use</terms>',
    description: 'Hosted privacy and terms links, including their separator.',
  },
  sensitiveHelp: {
    defaultMessage:
      'Confirm your identity before deleting your account. Follow the sign-in steps required for your account.',
    description: 'Explain fresh authentication for account deletion.',
  },
});

export function useManagedIdentity() {
  const identity = useSession().data?.data.identity_provider;
  return identity?.managed_account ? identity : undefined;
}

export function IdentityAction({
  intent,
  label,
  returnTo = '/',
  appearance = 'primary',
  onPendingChange,
}: {
  readonly intent: 'login' | 'register' | 'recover' | 'google' | 'reauthenticate';
  readonly label: MessageDescriptor;
  readonly onPendingChange?: (pending: boolean) => void;
  readonly appearance?: 'primary' | 'secondary' | 'link';
  readonly returnTo?:
    | '/'
    | '/account/billing'
    | '/settings'
    | '/settings/bank-connections'
    | '/operator'
    | '/plugins/server-integrations'
    | '/invitations';
}): ReactNode {
  const intl = useIntl();
  const [request, setRequest] = useState<AbortController>();
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    if (!request) return;
    onPendingChange?.(true);
    // Browser Back can restore a pending form or switch to demo on this same route.
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setRequest(undefined);
    };
    window.addEventListener('pageshow', restore);
    return () => {
      request.abort();
      window.removeEventListener('pageshow', restore);
      onPendingChange?.(false);
    };
  }, [request, onPendingChange]);
  const begin = async () => {
    if (request) return;
    const controller = new AbortController();
    setRequest(controller);
    setFailed(false);
    try {
      const response = await startIdentitySignIn(
        {
          intent,
          locale: intl.locale.startsWith('fr') ? 'fr' : intl.locale.startsWith('ru') ? 'ru' : 'en',
          return_to: returnTo,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (response.status !== 200) throw new Error('identity_start_failed');
      globalThis.location.assign(response.data.authorization_url);
    } catch {
      if (controller.signal.aborted) return;
      setFailed(true);
      setRequest(undefined);
    }
  };
  return (
    <>
      <button
        className={appearance === 'primary' ? styles['submit'] : identityStyles[appearance]}
        type="button"
        disabled={!!request}
        onClick={() => void begin()}
      >
        {intent === 'login' ? (
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="3" y="5" width="18" height="14" rx="3" />
            <path d="m4 7 8 6 8-6" />
          </svg>
        ) : null}
        {intl.formatMessage(label)}
      </button>
      {failed ? <p role="alert">{intl.formatMessage(identityMessages.failed)}</p> : null}
    </>
  );
}

function useAccountLink() {
  const { mode } = useAppearance();
  return (url: string) => composition.accountLink?.(url, mode) ?? url;
}

export function IdentityReauthentication({
  returnTo,
  explanation,
}: {
  readonly explanation?: ReactNode;
  readonly returnTo:
    | '/account/billing'
    | '/settings'
    | '/settings/bank-connections'
    | '/operator'
    | '/plugins/server-integrations'
    | '/invitations';
}): ReactNode {
  const intl = useIntl();
  const identity = useManagedIdentity();
  const accountLink = useAccountLink();
  return (
    <div className={styles['field']}>
      <p>{explanation ?? intl.formatMessage(identityMessages.sensitiveHelp)}</p>
      {identity ? (
        <a
          className={styles['link']}
          href={accountLink(identity.account_links?.security ?? identity.account_url)}
          rel="noopener noreferrer"
        >
          {intl.formatMessage(identityMessages.credentials)}
        </a>
      ) : null}
      {identity?.recent_authentication ? (
        <p role="status">{intl.formatMessage(identityMessages.verified)}</p>
      ) : null}
      <IdentityAction intent="reauthenticate" label={identityMessages.verify} returnTo={returnTo} />
    </div>
  );
}

export function IdentitySettings(): ReactNode {
  const intl = useIntl();
  const identity = useManagedIdentity();
  const accountLink = useAccountLink();
  if (!identity) return null;
  return (
    <section className={styles['settingsCard']}>
      <h2>{intl.formatMessage(identityMessages.security)}</h2>
      <p>{intl.formatMessage(identityMessages.securityHelp)}</p>
      {identity.account_links ? (
        <div className={identityStyles['accountLinks']}>
          {(
            [
              ['profile', identityMessages.profile, identityMessages.profileHelp],
              ['security', identityMessages.credentials, identityMessages.credentialsHelp],
              ['sessions', identityMessages.sessions, identityMessages.sessionsHelp],
              ['connections', identityMessages.connections, identityMessages.connectionsHelp],
            ] as const
          ).map(([key, title, help]) => (
            <a key={key} href={accountLink(identity.account_links![key])} rel="noreferrer">
              <span>
                <strong>{intl.formatMessage(title)}</strong>
                <span className={identityStyles['description']}>{intl.formatMessage(help)}</span>
              </span>
              <span aria-hidden="true" className={identityStyles['arrow']} />
            </a>
          ))}
        </div>
      ) : (
        <a className={styles['link']} href={accountLink(identity.account_url)} rel="noreferrer">
          {intl.formatMessage(identityMessages.manage)}
        </a>
      )}
    </section>
  );
}

export function IdentityLegalLinks(): ReactNode {
  const intl = useIntl();
  const links = composition.legalLinksForLocale?.(intl.locale) ?? composition.legalLinks;
  if (!links) return null;
  return (
    <p className={identityStyles['legalLinks']}>
      {intl.formatMessage(identityMessages.legalLinks, {
        privacy: (chunks) => (
          <a className={styles['link']} href={links.privacy}>
            {chunks}
          </a>
        ),
        terms: (chunks) => (
          <a className={styles['link']} href={links.terms}>
            {chunks}
          </a>
        ),
      })}
    </p>
  );
}
