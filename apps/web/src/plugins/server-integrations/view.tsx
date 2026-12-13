import { useEffect, useId, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import {
  listServerIntegrations,
  setServerIntegration,
  reauthenticate,
  type ListServerIntegrations200,
} from '../../api/generated/valtally.js';
import { problemCodeOf, useSession } from '../../auth/session.js';
import { problemMessage } from '../../auth/problems.js';
import { IdentityReauthentication } from '../../auth/identity.js';
import { FormAlert } from '../../routes/credential-form.js';
import styles from '../../styles/form.module.css';
import layout from './view.module.css';
import { integrationMessages as m } from './messages.js';
import { SignedInPanel } from '../../routes/signed-in.js';
import { PageHeading } from '../../routes/page-heading.js';
import { WorkspaceNavigation } from '../../routes/workspace-navigation.js';
import { PluginBoundary } from '../provider.js';

type Integration = ListServerIntegrations200['integrations'][number];

function IntegrationForm({
  item,
  changed,
}: {
  item: Integration;
  changed: (value: Integration) => void;
}) {
  const intl = useIntl(),
    id = useId();
  const language = intl.locale.startsWith('fr') ? 'fr' : intl.locale.startsWith('ru') ? 'ru' : 'en';
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      item.fields.map((field) => [
        field.key,
        field.secret ? '' : field.value || field.options[0] || '',
      ]),
    ),
  );
  const [busy, setBusy] = useState(false),
    [failure, setFailure] = useState<string>();
  const error = useRef<HTMLDivElement>(null);
  async function save(mode: Integration['mode']) {
    setBusy(true);
    setFailure(undefined);
    try {
      const response = await setServerIntegration(
        item.id,
        {
          mode,
          values:
            mode === 'configured'
              ? Object.fromEntries(
                  item.fields
                    .filter((field) => !field.secret || values[field.key])
                    .map((field) => [field.key, values[field.key] ?? '']),
                )
              : {},
        },
        { 'if-match': `"${item.version}"` },
      );
      if (response.status === 200) changed(response.data);
    } catch (e) {
      setFailure(problemCodeOf(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (failure) error.current?.focus();
  }, [failure]);
  return (
    <details className={styles['settingsCard']}>
      <summary>
        {intl.formatMessage(
          {
            defaultMessage: '<name>{integration}</name> — {status}',
            description: 'Server integration name and configuration status.',
          },
          {
            name: (chunks) => <strong>{chunks}</strong>,
            integration: item.name[language] ?? item.name.en,
            status: intl.formatMessage(
              item.mode === 'disabled' ? m.disabled : !item.configured ? m.missing : m[item.mode],
            ),
          },
        )}
      </summary>
      <p className={styles['hint']}>
        {intl.formatMessage(m.source, { source: intl.formatMessage(m[item.mode]) })}
      </p>
      {item.updated_at ? (
        <p className={styles['hint']}>
          {intl.formatMessage(m.updated, {
            time: intl.formatDate(item.updated_at, { dateStyle: 'medium', timeStyle: 'short' }),
          })}
        </p>
      ) : null}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save('configured');
        }}
        autoComplete="off"
      >
        {failure ? (
          <div ref={error} tabIndex={-1}>
            <FormAlert
              message={
                failure === 'precondition_failed'
                  ? m.conflict
                  : failure === 'validation_failed'
                    ? m.invalid
                    : problemMessage(failure)
              }
            />
          </div>
        ) : null}
        <fieldset disabled={busy} className={layout['fields']}>
          {item.fields.map((field) => (
            <div className={styles['field']} key={field.key}>
              <label htmlFor={`${id}-${field.key}`} className={styles['label']}>
                {field.label[language] ?? field.label.en}
              </label>
              {field.options.length ? (
                <select
                  id={`${id}-${field.key}`}
                  className={styles['input']}
                  value={values[field.key] ?? ''}
                  onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
                  required={field.required}
                >
                  {field.options.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`${id}-${field.key}`}
                  className={styles['input']}
                  type={field.secret ? 'password' : 'text'}
                  autoComplete={field.secret ? 'new-password' : 'off'}
                  spellCheck={false}
                  maxLength={4096}
                  value={values[field.key] ?? ''}
                  onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
                  required={field.required && !(field.secret && field.configured)}
                  aria-describedby={field.secret ? `${id}-${field.key}-hint` : undefined}
                />
              )}
              {field.secret ? (
                <span id={`${id}-${field.key}-hint`} className={styles['hint']}>
                  {intl.formatMessage(field.configured ? m.secret : m.newSecret)}
                </span>
              ) : null}
            </div>
          ))}
          <p className={styles['hint']}>{intl.formatMessage(m.effects)}</p>
          <div className={layout['actions']}>
            <button className={styles['submit']} type="submit">
              {intl.formatMessage(busy ? m.saving : m.save)}
            </button>
            <button
              className={styles['signOut']}
              type="button"
              disabled={item.mode === 'disabled'}
              onClick={() => void save('disabled')}
            >
              {intl.formatMessage(m.disable)}
            </button>
            <button
              className={styles['signOut']}
              type="button"
              disabled={item.mode === 'environment'}
              onClick={() => void save('environment')}
            >
              {intl.formatMessage(m.reset)}
            </button>
          </div>
        </fieldset>
      </form>
    </details>
  );
}

function ServerIntegrations() {
  const intl = useIntl();
  const managed = useSession().data?.data.identity_provider?.managed_account === true;
  const [items, setItems] = useState<Integration[]>(),
    [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0),
    [saved, setSaved] = useState(false);
  const [password, setPassword] = useState(''),
    [verified, setVerified] = useState(false),
    [verifying, setVerifying] = useState(false);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const load = async () => {
      if (document.hidden) return;
      try {
        const response = await listServerIntegrations({ signal: controller.signal });
        if (active && !document.hidden && response.status === 200) {
          setItems((previous) => previous ?? response.data.integrations);
          setError(undefined);
        }
      } catch (e) {
        if (active && !controller.signal.aborted) {
          setItems(undefined);
          setPassword('');
          setError(problemCodeOf(e));
        }
      }
    };
    const visibility = () => {
      if (document.hidden) {
        setItems(undefined);
        setPassword('');
        setSaved(false);
      } else void load();
    };
    void load();
    const timer = globalThis.setInterval(() => void load(), 30_000);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      active = false;
      controller.abort();
      globalThis.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [revision]);
  if (['authentication_required', 'insufficient_scope', 'not_found'].includes(error ?? ''))
    return null;
  return (
    <section aria-label={intl.formatMessage(m.title)}>
      <p>{intl.formatMessage(m.hint)}</p>
      {error ? <FormAlert message={problemMessage(error)} /> : null}
      {!items && !error ? <p role="status">{intl.formatMessage(m.loading)}</p> : null}
      {items ? (
        <>
          {managed ? (
            <IdentityReauthentication
              returnTo="/plugins/server-integrations"
              explanation={intl.formatMessage(m.verifyHint)}
            />
          ) : (
            <form
              className={styles['field']}
              onSubmit={(event) => {
                event.preventDefault();
                setVerifying(true);
                setError(undefined);
                void reauthenticate({ password })
                  .then(() => setVerified(true))
                  .catch((e: unknown) => setError(problemCodeOf(e)))
                  .finally(() => {
                    setPassword('');
                    setVerifying(false);
                  });
              }}
            >
              <label className={styles['label']} htmlFor="integration-owner-password">
                {intl.formatMessage(m.password)}
              </label>
              <input
                id="integration-owner-password"
                className={styles['input']}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
              <button className={styles['signOut']} disabled={verifying}>
                {intl.formatMessage(m.verify)}
              </button>
              {verified ? <p role="status">{intl.formatMessage(m.verified)}</p> : null}
            </form>
          )}
          {saved ? <p role="status">{intl.formatMessage(m.saved)}</p> : null}
          {items.map((item) => (
            <IntegrationForm
              key={`${item.id}:${item.version}`}
              item={item}
              changed={(value) => {
                setItems((previous) => previous?.map((row) => (row.id === value.id ? value : row)));
                setSaved(true);
              }}
            />
          ))}
        </>
      ) : null}
      <button
        className={styles['signOut']}
        type="button"
        onClick={() => {
          setItems(undefined);
          setSaved(false);
          setRevision((value) => value + 1);
        }}
      >
        {intl.formatMessage(m.refresh)}
      </button>
    </section>
  );
}

export function ServerIntegrationsRoute() {
  const intl = useIntl();
  return (
    <SignedInPanel
      heading="Valtally"
      wide
      navigation={<WorkspaceNavigation active="integrations" />}
      destination="overview"
    >
      <PageHeading title={intl.formatMessage(m.title)} />
      <PluginBoundary id="server-integrations">
        <ServerIntegrations />
      </PluginBoundary>
    </SignedInPanel>
  );
}
