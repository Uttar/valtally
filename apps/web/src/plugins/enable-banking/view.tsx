import { BankAccountSettings } from './workflow.js';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import {
  createBankProviderCredential,
  revokeBankProviderCredential,
  listBankProviderCredentials,
  listBankInstitutions,
  startBankAuthorization,
  completeBankAuthorization,
  listBankConnections,
  listBankAccounts,
  refreshBankBalances,
  type Space,
  type ListBankProviderCredentials200ItemsItem,
  type ListBankConnections200ItemsItem,
  type ListBankInstitutions200BanksItem,
  type ListBankAccounts200AccountsItem,
} from '../../api/generated/valtally.js';
import { ApiProblem } from '../../api/http.js';
import { problemCodeOf } from '../../auth/session.js';
import { problemMessage } from '../../auth/problems.js';
import { formatExactDecimal } from '../../i18n/money.js';
import { SignedInPanel } from '../../routes/signed-in.js';
import { PageHeading } from '../../routes/page-heading.js';
import { WorkspaceNavigation } from '../../routes/workspace-navigation.js';
import { FormAlert } from '../../routes/credential-form.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import styles from '../../styles/form.module.css';
import bankStyles from './view.module.css';

const messages = defineMessages({
  savedCredentials: {
    defaultMessage: 'Saved credentials',
    description: 'Manage locally stored bank provider credentials.',
  },
  disableCredential: {
    defaultMessage: 'Disable locally',
    description: 'Begin local bank credential revocation.',
  },
  confirmDisable: {
    defaultMessage: 'Erase saved key',
    description: 'Confirm erasing the saved provider secret.',
  },
  cancelDisable: {
    defaultMessage: 'Cancel',
    description: 'Cancel local credential revocation confirmation.',
  },
  disableHelp: {
    defaultMessage:
      'Erase this saved key and stop future bank requests from Valtally? Imported history stays. To revoke bank consent, use your bank or provider.',
    description:
      'Explicit local credential revocation consequences; no claim of remote consent revocation.',
  },
  disabledCredential: {
    defaultMessage: 'Disabled locally',
    description: 'Provider credential has been revoked and its saved secret erased.',
  },

  add: { defaultMessage: 'Connect another bank', description: 'Expand bank setup.' },
  chooseBank: {
    defaultMessage: 'Choose your bank',
    description: 'Bank authorization setup heading.',
  },
  setup: {
    defaultMessage: 'Provider setup instructions',
    description: 'Expand technical BYO setup details.',
  },
  errorReference: {
    defaultMessage:
      'Error reference: {id}. Use this reference to find the failure in the server logs.',
    description: 'Safe correlation ID for diagnosing a failed bank operation.',
  },
  callbackRetry: {
    defaultMessage:
      'If finishing fails, the one-time bank code may already have been used. Start a fresh authorization if retrying does not complete the connection.',
    description: 'Explain recovery after an indeterminate one-time code exchange.',
  },
  invalidKeyFile: {
    defaultMessage: 'Choose a PEM private key file smaller than 16 KB.',
    description: 'Provider key file size validation.',
  },
  unavailableAccount: {
    defaultMessage: 'This account is unavailable at the bank. Its balances cannot be fetched.',
    description: 'A closed or blocked bank account has no provider query identifier.',
  },
  CLAV: { defaultMessage: 'Closing available balance', description: 'Bank balance type CLAV.' },
  CLBD: { defaultMessage: 'Closing booked balance', description: 'Bank balance type CLBD.' },
  FWAV: { defaultMessage: 'Forward available balance', description: 'Bank balance type FWAV.' },
  INFO: { defaultMessage: 'Informational balance', description: 'Bank balance type INFO.' },
  ITAV: { defaultMessage: 'Interim available balance', description: 'Bank balance type ITAV.' },
  ITBD: { defaultMessage: 'Interim booked balance', description: 'Bank balance type ITBD.' },
  OPAV: { defaultMessage: 'Opening available balance', description: 'Bank balance type OPAV.' },
  OPBD: { defaultMessage: 'Opening booked balance', description: 'Bank balance type OPBD.' },
  OTHR: { defaultMessage: 'Other bank balance', description: 'Bank balance type OTHR.' },
  PRCD: { defaultMessage: 'Previously closed balance', description: 'Bank balance type PRCD.' },
  VALU: { defaultMessage: 'Value-date balance', description: 'Bank balance type VALU.' },
  XPCD: { defaultMessage: 'Expected balance', description: 'Bank balance type XPCD.' },

  title: { defaultMessage: 'Bank connections', description: 'Bank integration workspace heading.' },
  settings: {
    defaultMessage: 'Back to settings',
    description: 'Navigate from bank connections to settings.',
  },
  intro: {
    defaultMessage:
      'Connect your own accounts directly through Enable Banking. Your key stays encrypted on this instance. Payments are not supported.',
    description: 'Explain direct BYO bank integration.',
  },
  prepare: {
    defaultMessage:
      'Create a Production application in Enable Banking, then activate it by linking your own accounts. Register this exact callback URL:',
    description: 'Setup instructions before credential entry.',
  },
  local: {
    defaultMessage:
      'Production may require an HTTPS callback. Local HTTP acceptance has not been verified. Use the same browser and Valtally address throughout authorization.',
    description: 'Local callback limitation and same-session requirement.',
  },
  configure: {
    defaultMessage: 'Add Enable Banking configuration',
    description: 'Heading for write-only provider credential form.',
  },
  name: {
    defaultMessage: 'Configuration name',
    description: 'Name for a personal bank provider configuration.',
  },
  app: { defaultMessage: 'Application ID', description: 'Enable Banking application UUID field.' },
  key: {
    defaultMessage: 'Private key file (.pem)',
    description: 'Write-only Enable Banking RSA key file input.',
  },
  save: {
    defaultMessage: 'Save encrypted configuration',
    description: 'Submit a provider key securely.',
  },
  saved: {
    defaultMessage: 'Configuration saved. Choose your bank below.',
    description: 'Successful bank credential registration.',
  },
  provider: {
    defaultMessage: 'Your provider configuration',
    description: 'Select a user-owned Enable Banking configuration.',
  },
  country: {
    defaultMessage: 'Bank country (two-letter code)',
    description: 'Country code for Enable Banking institution discovery.',
  },
  discover: {
    defaultMessage: 'Find banks',
    description: 'Fetch supported personal banks from Enable Banking.',
  },
  bank: { defaultMessage: 'Bank', description: 'Select a bank for authorization.' },
  connect: {
    defaultMessage: 'Authorize bank access',
    description: 'Open the bank authorization flow.',
  },
  finish: {
    defaultMessage: 'Retry connection',
    description: 'Retry completing the bank callback after an error.',
  },
  connecting: {
    defaultMessage: 'Connecting your bank…',
    description: 'Progress while completing authorization after returning from the bank.',
  },
  cancelled: {
    defaultMessage:
      'Bank authorization was cancelled or could not be completed. Start connecting again.',
    description: 'Bank callback error without provider prose.',
  },
  connected: {
    defaultMessage: 'Bank connected. Open its accounts to read balances.',
    description: 'Bank authorization completed successfully.',
  },
  connections: {
    defaultMessage: 'Connected sources',
    description: 'Heading of persisted bank connection list.',
  },
  empty: {
    defaultMessage: 'No bank sources connected yet.',
    description: 'Empty bank connection list.',
  },
  accounts: {
    defaultMessage: 'Show accounts',
    description: 'Read discovered accounts of a connection.',
  },
  refresh: {
    defaultMessage: 'Read bank balances',
    description: 'Fetch one discovered account bank balances.',
  },
  observed: {
    defaultMessage: 'Observed {time}',
    description: 'Time when bank balance was fetched.',
  },
  sourceTime: {
    defaultMessage: 'Bank timestamp: {time}',
    description: 'Provider timestamp for a bank balance.',
  },
  referenceDate: {
    defaultMessage: 'Bank reference date: {date}',
    description: 'Provider calendar date for a balance.',
  },
  balanceHelp: {
    defaultMessage:
      'Balances come from the bank and may differ from your journal. Connecting a bank does not create accounts or import transactions.',
    description: 'Bank versus accounting balance distinction.',
  },
  noBalances: {
    defaultMessage: 'No balances received from the bank yet.',
    description: 'Empty bank balance state.',
  },
  unavailable: {
    defaultMessage: 'The bank provided no accounts for this connection.',
    description: 'Empty authorized bank account list.',
  },
  account: {
    defaultMessage: 'Bank account',
    description: 'Fallback for an unnamed discovered account.',
  },
  active: { defaultMessage: 'Connected', description: 'Bank connection authorized status.' },
  expired: {
    defaultMessage: 'Authorization expired',
    description: 'Bank consent or session expiry status.',
  },
  busy: { defaultMessage: 'Working…', description: 'Bank connection action in progress.' },
  more: {
    defaultMessage: 'Load more',
    description: 'Load another page of configurations or connections.',
  },
  next: { defaultMessage: 'Choose…', description: 'Empty native select option.' },
  refreshed: {
    defaultMessage: 'Bank balances updated.',
    description: 'Successful bank balance refresh.',
  },
});

export function BankConnectionsRoute({
  space,
  callback = false,
  embedded = false,
}: {
  readonly space: Space;
  readonly callback?: boolean;
  readonly embedded?: boolean;
}) {
  const intl = useIntl();
  const f = intl.formatMessage;
  const [credentials, setCredentials] = useState<ListBankProviderCredentials200ItemsItem[]>([]);
  const [credentialCursor, setCredentialCursor] = useState<string | null>(null);
  const [connections, setConnections] = useState<ListBankConnections200ItemsItem[]>([]);
  const [connectionCursor, setConnectionCursor] = useState<string | null>(null);
  const [revokeId, setRevokeId] = useState<string>();
  const [credentialId, setCredentialId] = useState('');
  const [country, setCountry] = useState('');
  const [banks, setBanks] = useState<ListBankInstitutions200BanksItem[]>([]);
  const [bank, setBank] = useState('');
  const [accounts, setAccounts] = useState<ListBankAccounts200AccountsItem[]>([]);
  const [connectionId, setConnectionId] = useState('');
  const [name, setName] = useState('');
  const [appId, setAppId] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const authorizationAttempt = useRef<{ command: string; key: string } | undefined>(undefined);
  const credentialKey = useRef<string | null>(null);
  const gate = useRef(false);
  const callbackStarted = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState('');
  const [returned, setReturned] = useState(() => {
    if (!callback) return null;
    const query = new URLSearchParams(window.location.search);
    return {
      state: query.get('state') ?? '',
      code: query.get('code') ?? '',
      failed: query.has('error'),
    };
  });
  useEffect(() => {
    if (callback)
      window.history.replaceState(window.history.state, '', '/bank-connections/callback');
  }, [callback]);
  const callbackUrl = new URL('/bank-connections/callback', window.location.origin).href;
  async function loadCredentials(cursor?: string) {
    const r = await listBankProviderCredentials(space.id, cursor ? { cursor } : {});
    if (r.status === 200) {
      setCredentials((old) => (cursor ? [...old, ...r.data.items] : r.data.items));
      setCredentialCursor(r.data.next_cursor);
    }
  }
  async function loadConnections(cursor?: string) {
    const r = await listBankConnections(space.id, cursor ? { cursor } : {});
    if (r.status === 200) {
      setConnections((old) => (cursor ? [...old, ...r.data.items] : r.data.items));
      setConnectionCursor(r.data.next_cursor);
    }
  }
  useEffect(() => {
    if (returned && !returned.failed && returned.code && returned.state) {
      // StrictMode replays effects; a one-time bank code must be sent only once.
      if (callbackStarted.current) return;
      callbackStarted.current = true;
      void action(async () => {
        await Promise.all([loadCredentials(), loadConnections()]);
        await finishConnection();
      });
    } else {
      void Promise.all([loadCredentials(), loadConnections()]).catch(setError);
    }
  }, [space.id]);
  async function action(work: () => Promise<void>) {
    if (gate.current) return;
    gate.current = true;
    setBusy(true);
    setError(undefined);
    setNotice('');
    try {
      await work();
    } catch (failure) {
      setError(failure);
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void action(async () => {
      const selected = file.current?.files?.[0];
      if (!selected || selected.size > 16000) {
        setNotice(f(messages.invalidKeyFile));
        return;
      }
      // Direct generated call: do not retain secret-bearing mutation variables in query caches.
      const key = await selected.text();
      const saved = await createBankProviderCredential(
        space.id,
        { name, provider: 'enable_banking', application_id: appId, private_key: key },
        {
          'idempotency-key': credentialKey.current ?? (credentialKey.current = crypto.randomUUID()),
        },
      );
      if (saved.status === 201) {
        await loadCredentials();
        setCredentialId(saved.data.id);
        credentialKey.current = null;
        if (file.current) file.current.value = '';
        setNotice(f(messages.saved));
      }
    });
  };
  async function showAccounts(id: string) {
    const r = await listBankAccounts(space.id, id);
    if (r.status === 200) {
      setConnectionId(id);
      setAccounts(r.data.accounts);
    }
  }
  async function finishConnection() {
    if (!returned) return;
    const r = await completeBankAuthorization(space.id, {
      state: returned.state,
      code: returned.code,
    });
    if (r.status === 200) {
      setReturned(null);
      await loadConnections();
      await showAccounts(r.data.connection_id);
      setNotice(f(messages.connected));
    }
  }
  const content = (
    <>
      {embedded ? (
        <>
          <h2>{f(messages.title)}</h2>
          <p>{f(messages.intro)}</p>
        </>
      ) : (
        <PageHeading title={f(messages.title)} description={f(messages.intro)} />
      )}
      <div className={bankStyles['workspace']}>
        {error !== undefined ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
        {error instanceof ApiProblem && /^[0-9a-f-]{36}$/i.test(error.correlationId) ? (
          <p>{f(messages.errorReference, { id: error.correlationId })}</p>
        ) : null}
        <p role="status">{busy ? f(returned ? messages.connecting : messages.busy) : notice}</p>
        {returned &&
        (returned.failed || !returned.code || !returned.state || error !== undefined) ? (
          <section className={styles['settingsCard']}>
            {returned.failed || !returned.code || !returned.state ? (
              <p role="alert">{f(messages.cancelled)}</p>
            ) : (
              <>
                <p>{f(messages.callbackRetry)}</p>
                <button type="button" disabled={busy} onClick={() => void action(finishConnection)}>
                  {f(messages.finish)}
                </button>
              </>
            )}
          </section>
        ) : null}
        <section className={styles['settingsCard']}>
          <h2>{f(messages.connections)}</h2>
          <p>{f(messages.balanceHelp)}</p>
          {connections.length === 0 ? (
            <p>{f(messages.empty)}</p>
          ) : (
            connections.map((c) => (
              <div key={c.id} className={bankStyles['connection']}>
                <h3>
                  <bdi>{c.institution_name}</bdi>
                </h3>
                <p>{c.status === 'expired' ? f(messages.expired) : f(messages.active)}</p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void action(() => showAccounts(c.id))}
                >
                  {f(messages.accounts)}
                </button>
              </div>
            ))
          )}
          {connectionCursor ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void action(() => loadConnections(connectionCursor))}
            >
              {f(messages.more)}
            </button>
          ) : null}
        </section>
        {connectionId ? (
          <section className={styles['settingsCard']}>
            {accounts.length === 0 ? (
              <p>{f(messages.unavailable)}</p>
            ) : (
              accounts.map((a) => (
                <article key={a.id} className={bankStyles['source']}>
                  <h3>
                    <bdi>
                      {a.name || f(messages.account)}
                      {
                        // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Decorative glyph; surrounding content and accessible labels are localized.
                        ' · '
                      }
                      {a.currency}
                    </bdi>
                  </h3>
                  <button
                    type="button"
                    disabled={busy || !a.available}
                    onClick={() =>
                      void action(async () => {
                        await refreshBankBalances(
                          space.id,
                          connectionId,
                          { account_id: a.id },
                          { 'idempotency-key': crypto.randomUUID() },
                        );
                        await showAccounts(connectionId);
                        await loadConnections();
                        setNotice(f(messages.refreshed));
                      })
                    }
                  >
                    {f(messages.refresh)}
                  </button>
                  {!a.available ? (
                    <p>{f(messages.unavailableAccount)}</p>
                  ) : a.balances.length === 0 ? (
                    <p>{f(messages.noBalances)}</p>
                  ) : (
                    a.balances.map((b, index) => (
                      <div key={index}>
                        <p>
                          <bdi>
                            {formatExactDecimal(b.quantity, intl.locale)} {b.currency}
                          </bdi>
                          {
                            // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Language-neutral layout spacing or separator.
                            ' '
                          }
                          {
                            // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Decorative glyph; surrounding content and accessible labels are localized.
                            ' · '
                          }
                          {f(messages[b.type as 'CLAV'] ?? messages.OTHR)}
                        </p>
                        <p>
                          {f(messages.observed, {
                            time: intl.formatDate(b.observed_at, {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                              timeZone: space.timezone,
                            }),
                          })}
                        </p>
                        {b.source_time ? (
                          <p>
                            {f(messages.sourceTime, {
                              time: intl.formatDate(b.source_time, {
                                dateStyle: 'medium',
                                timeStyle: 'short',
                                timeZone: space.timezone,
                              }),
                            })}
                          </p>
                        ) : null}
                        {b.reference_date ? (
                          <p>
                            {f(messages.referenceDate, {
                              date: intl.formatDate(b.reference_date + 'T12:00:00Z', {
                                dateStyle: 'medium',
                                timeZone: 'UTC',
                              }),
                            })}
                          </p>
                        ) : null}
                      </div>
                    ))
                  )}
                  {a.available ? <BankAccountSettings spaceId={space.id} sourceId={a.id} /> : null}
                </article>
              ))
            )}
          </section>
        ) : null}
        <details className={bankStyles['setup']}>
          <summary>{f(messages.add)}</summary>
          <details className={bankStyles['help']}>
            <summary>{f(messages.setup)}</summary>
            <p>
              {f(messages.prepare)} <code>{callbackUrl}</code>
            </p>
            <p>{f(messages.local)}</p>
          </details>
          <div className={styles['settingsGrid']}>
            <details className={styles['settingsCard']}>
              <summary>{f(messages.configure)}</summary>
              <form onSubmit={save} autoComplete="off">
                <label className={styles['field']}>
                  {f(messages.name)}
                  <input
                    className={styles['input']}
                    required
                    maxLength={80}
                    value={name}
                    disabled={busy}
                    onChange={(e) => {
                      setName(e.target.value);
                      credentialKey.current = null;
                    }}
                  />
                </label>
                <label className={styles['field']}>
                  {f(messages.app)}
                  <input
                    className={styles['input']}
                    required
                    value={appId}
                    disabled={busy}
                    onChange={(e) => {
                      setAppId(e.target.value);
                      credentialKey.current = null;
                    }}
                    pattern="[0-9a-fA-F-]{36}"
                  />
                </label>
                <label className={styles['field']}>
                  {f(messages.key)}
                  <input
                    className={styles['input']}
                    ref={file}
                    required
                    type="file"
                    accept=".pem"
                    disabled={busy}
                    onChange={() => {
                      credentialKey.current = null;
                    }}
                  />
                </label>
                <button disabled={busy} type="submit">
                  {f(messages.save)}
                </button>
              </form>
            </details>
            <section className={styles['settingsCard']}>
              <h2>{f(messages.chooseBank)}</h2>
              <SearchableSelect
                name="bank-credential"
                label={f(messages.provider)}
                value={credentialId}
                options={credentials
                  .filter((c) => c.provider === 'enable_banking' && !c.revoked_at)
                  .map((c) => ({ id: c.id, name: c.name }))}
                emptyLabel={f(messages.next)}
                disabled={busy}
                onChange={(id) => {
                  setCredentialId(id);
                  setBanks([]);
                  setBank('');
                }}
              />
              <details>
                <summary>{f(messages.savedCredentials)}</summary>
                <ul>
                  {credentials.map((credential) => (
                    <li key={credential.id}>
                      <bdi>{credential.name}</bdi>
                      {credential.revoked_at ? (
                        <p>{f(messages.disabledCredential)}</p>
                      ) : revokeId === credential.id ? (
                        <div>
                          <p>{f(messages.disableHelp)}</p>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void action(async () => {
                                await revokeBankProviderCredential(space.id, credential.id);
                                await loadCredentials();
                                if (credentialId === credential.id) {
                                  setCredentialId('');
                                  setBanks([]);
                                  setBank('');
                                }
                                setRevokeId(undefined);
                                setNotice(f(messages.disabledCredential));
                              })
                            }
                          >
                            {f(messages.confirmDisable)}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setRevokeId(undefined)}
                          >
                            {f(messages.cancelDisable)}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setRevokeId(credential.id)}
                        >
                          {f(messages.disableCredential)}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
              {credentialCursor ? (
                <button
                  disabled={busy}
                  type="button"
                  onClick={() => void action(() => loadCredentials(credentialCursor))}
                >
                  {f(messages.more)}
                </button>
              ) : null}
              <label className={styles['field']}>
                {f(messages.country)}
                <input
                  className={styles['input']}
                  maxLength={2}
                  disabled={busy}
                  value={country}
                  onChange={(e) => {
                    setCountry(e.target.value.toUpperCase());
                    setBanks([]);
                    setBank('');
                  }}
                />
              </label>
              <button
                type="button"
                disabled={busy || !credentialId || !/^[A-Z]{2}$/.test(country)}
                onClick={() =>
                  void action(async () => {
                    const r = await listBankInstitutions(space.id, {
                      credential_id: credentialId,
                      country,
                    });
                    if (r.status === 200) {
                      setBanks(r.data.banks);
                      setBank('');
                    }
                  })
                }
              >
                {f(messages.discover)}
              </button>
              <SearchableSelect
                name="bank-institution"
                label={f(messages.bank)}
                value={bank}
                options={banks.map((b) => ({ id: b.name, name: b.name }))}
                emptyLabel={f(messages.next)}
                disabled={busy}
                onChange={setBank}
              />
              <button
                type="button"
                disabled={busy || !bank}
                onClick={() =>
                  void action(async () => {
                    const body = { credential_id: credentialId, country, bank };
                    const command = JSON.stringify([space.id, body]);
                    if (authorizationAttempt.current?.command !== command)
                      authorizationAttempt.current = { command, key: crypto.randomUUID() };
                    try {
                      const r = await startBankAuthorization(space.id, body, {
                        'idempotency-key': authorizationAttempt.current.key,
                      });
                      if (r.status === 200) window.location.assign(r.data.url);
                    } catch (error) {
                      if (
                        error instanceof ApiProblem &&
                        error.code === 'bank_authorization_invalid'
                      )
                        authorizationAttempt.current = undefined;
                      throw error;
                    }
                  })
                }
              >
                {f(messages.connect)}
              </button>
            </section>
          </div>
        </details>
      </div>
    </>
  );
  return embedded ? (
    content
  ) : (
    <SignedInPanel
      heading="Valtally"
      wide
      navigation={<WorkspaceNavigation active="settings" />}
      destination="overview"
    >
      {content}
    </SignedInPanel>
  );
}
