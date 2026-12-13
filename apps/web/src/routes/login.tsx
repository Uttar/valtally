import { accountDeletionMessages } from '../auth/account-deletion-messages.js';
import { useIntl } from 'react-intl';
import { useSession } from '../auth/session.js';
import { IdentityAction, IdentityLegalLinks, identityMessages } from '../auth/identity.js';
import styles from '../styles/form.module.css';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { defineMessages } from 'react-intl';

import { useLogIn, useLogInToDemo } from '../api/generated/valtally.js';
import { rememberCsrfToken } from '../api/http.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf, useSessionRefresh } from '../auth/session.js';
import { Field, FormAlert, FormPanel, SubmitButton } from './credential-form.js';

const messages = defineMessages({
  title: { defaultMessage: 'Sign in', description: 'Heading of the sign-in screen.' },
  demoTitle: {
    defaultMessage: 'Explore a demo',
    description: 'Heading and link for public demo sign-in.',
  },
  demoLede: {
    defaultMessage:
      'Browse a fictional financial space in read-only mode. Sign in with a demo username and the shared demo password.',
    description: 'Explain the public demo credential and permissions.',
  },
  regular: {
    defaultMessage: 'Back to sign in',
    description: 'Return to regular sign-in from demo login.',
  },
  username: { defaultMessage: 'Username', description: 'Label for the sign-in username field.' },
  password: { defaultMessage: 'Password', description: 'Label for the sign-in password field.' },
  submit: { defaultMessage: 'Sign in', description: 'Button that submits the sign-in form.' },
});

function valueOf(form: HTMLFormElement, name: string): string {
  const field = form.elements.namedItem(name);
  return field instanceof HTMLInputElement ? field.value : '';
}

function LocalLoginForm({ demo = false }: { readonly demo?: boolean }): ReactNode {
  const ordinaryLogin = useLogIn();
  const demoLogin = useLogInToDemo();
  const logIn = demo ? demoLogin : ordinaryLogin;
  const refreshSession = useSessionRefresh();

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (logIn.isPending) return;
    const form = event.currentTarget;
    logIn.mutate(
      { data: { username: valueOf(form, 'username'), password: valueOf(form, 'password') } },
      {
        onSuccess: (established) => {
          if (established.status === 200) {
            rememberCsrfToken(established.data.csrf_token);
          }
          void refreshSession();
        },
      },
    );
  };

  return (
    <>
      {logIn.error === null ? null : (
        <FormAlert message={problemMessage(problemCodeOf(logIn.error))} />
      )}
      <form onSubmit={submit} noValidate>
        <Field name="username" label={messages.username} autoComplete="username" />
        <Field
          name="password"
          type="password"
          label={messages.password}
          autoComplete="current-password"
        />
        <SubmitButton label={messages.submit} busy={logIn.isPending} />
      </form>
    </>
  );
}

export function LoginRoute({
  returnTo = '/',
}: { readonly returnTo?: '/' | '/invitations' | '/account/billing' } = {}): ReactNode {
  const intl = useIntl();
  const session = useSession().data?.data;
  const identity = session?.identity_provider;
  const [leaving, setLeaving] = useState(false);
  const [search] = useSearchParams();
  const erased = search.get('account_deleted');
  const erasureStatus =
    erased === 'deleted' || erased === 'pending' ? (
      <p role="status">{intl.formatMessage(accountDeletionMessages[erased])}</p>
    ) : null;
  if (session?.demo_available && search.get('demo') === '1')
    return (
      <FormPanel title={messages.demoTitle} lede={messages.demoLede} showAppearance={false}>
        <LocalLoginForm demo />
        <Link className={styles['link']} to="/login">
          {intl.formatMessage(messages.regular)}
        </Link>
      </FormPanel>
    );
  if (!identity)
    return (
      <FormPanel title={messages.title}>
        {erasureStatus}
        <LocalLoginForm />
      </FormPanel>
    );
  return (
    <FormPanel title={messages.title} showAppearance={false}>
      {erasureStatus}
      {search.get('authentication') === 'failed' ? (
        <FormAlert message={identityMessages.failed} />
      ) : null}
      <fieldset
        className={styles['signInOptions']}
        disabled={leaving}
        aria-label={intl.formatMessage(messages.title)}
      >
        <IdentityAction
          returnTo={returnTo}
          intent="login"
          label={identityMessages.login}
          onPendingChange={setLeaving}
        />
        <IdentityAction
          returnTo={returnTo}
          intent="google"
          label={identityMessages.google}
          appearance="secondary"
          onPendingChange={setLeaving}
        />
        <div className={styles['accessLinks']}>
          <IdentityAction
            returnTo={returnTo}
            intent="register"
            label={identityMessages.register}
            appearance="link"
            onPendingChange={setLeaving}
          />
          <IdentityAction
            returnTo={returnTo}
            intent="recover"
            label={identityMessages.recover}
            appearance="link"
            onPendingChange={setLeaving}
          />
        </div>
      </fieldset>
      {session?.demo_available && !leaving ? (
        <Link className={styles['link']} to="/login?demo=1">
          {intl.formatMessage(messages.demoTitle)}
        </Link>
      ) : null}
      <IdentityLegalLinks />
    </FormPanel>
  );
}
