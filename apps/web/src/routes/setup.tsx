import { useState, type FormEvent, type ReactNode } from 'react';
import { defineMessages } from 'react-intl';

import { useBootstrapOwner } from '../api/generated/valtally.js';
import { rememberCsrfToken } from '../api/http.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf, rejectedFields, useSessionRefresh } from '../auth/session.js';
import { Field, FormAlert, FormPanel, SubmitButton } from './credential-form.js';

const messages = defineMessages({
  title: {
    defaultMessage: 'Set up this instance',
    description: 'Heading of the one-time owner bootstrap screen.',
  },
  lede: {
    defaultMessage: 'Create the owner account. This can only be done once.',
    description: 'Explanation under the bootstrap heading.',
  },
  username: { defaultMessage: 'Username', description: 'Label for the owner username field.' },
  usernameHint: {
    defaultMessage: 'Lower-case letters, digits, dot, dash, or underscore. 3 to 64 characters.',
    description: 'Rule shown under the owner username field.',
  },
  usernameError: {
    defaultMessage: 'Use 3 to 64 lower-case letters, digits, dot, dash, or underscore.',
    description: 'Error shown when the submitted username does not meet the rule.',
  },
  password: { defaultMessage: 'Password', description: 'Label for the owner password field.' },
  passwordHint: {
    defaultMessage: 'At least 12 characters.',
    description: 'Rule shown under the owner password field.',
  },
  passwordError: {
    defaultMessage: 'Use at least 12 characters.',
    description: 'Error shown when the submitted password is too short.',
  },
  confirm: {
    defaultMessage: 'Confirm password',
    description: 'Label for the password confirmation field.',
  },
  confirmError: {
    defaultMessage: 'The two passwords do not match.',
    description: 'Error shown when the password confirmation differs.',
  },
  setupKey: { defaultMessage: 'Setup key', description: 'Label for the one-time setup key field.' },
  setupKeyHint: {
    defaultMessage:
      'Read it from the running instance. Leave empty only when you are on the machine itself.',
    description: 'Explains where the one-time setup key comes from.',
  },
  submit: {
    defaultMessage: 'Create owner',
    description: 'Button that submits the bootstrap form.',
  },
});

function valueOf(form: HTMLFormElement, name: string): string {
  const field = form.elements.namedItem(name);
  return field instanceof HTMLInputElement ? field.value : '';
}

export function SetupRoute(): ReactNode {
  const bootstrap = useBootstrapOwner();
  const refreshSession = useSessionRefresh();
  const [mismatch, setMismatch] = useState(false);

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const form = event.currentTarget;
    const password = valueOf(form, 'password');
    if (password !== valueOf(form, 'confirm')) {
      setMismatch(true);
      return;
    }
    setMismatch(false);

    const setupSecret = valueOf(form, 'setup_secret');
    bootstrap.mutate(
      {
        data: {
          username: valueOf(form, 'username'),
          password,
          ...(setupSecret === '' ? {} : { setup_secret: setupSecret }),
        },
      },
      {
        onSuccess: (established) => {
          if (established.status === 201) {
            rememberCsrfToken(established.data.csrf_token);
          }
          void refreshSession();
        },
      },
    );
  };

  const rejected = rejectedFields(bootstrap.error);

  return (
    <FormPanel title={messages.title} lede={messages.lede}>
      {bootstrap.error === null ? null : (
        <FormAlert message={problemMessage(problemCodeOf(bootstrap.error))} />
      )}
      <form onSubmit={submit} noValidate>
        <Field
          name="username"
          label={messages.username}
          hint={messages.usernameHint}
          autoComplete="username"
          invalid={rejected.includes('username')}
          errorMessage={messages.usernameError}
        />
        <Field
          name="password"
          type="password"
          label={messages.password}
          hint={messages.passwordHint}
          autoComplete="new-password"
          invalid={rejected.includes('password')}
          errorMessage={messages.passwordError}
        />
        <Field
          name="confirm"
          type="password"
          label={messages.confirm}
          autoComplete="new-password"
          invalid={mismatch}
          errorMessage={messages.confirmError}
        />
        <Field
          name="setup_secret"
          label={messages.setupKey}
          hint={messages.setupKeyHint}
          autoComplete="off"
          required={false}
        />
        <SubmitButton label={messages.submit} busy={bootstrap.isPending} />
      </form>
    </FormPanel>
  );
}
