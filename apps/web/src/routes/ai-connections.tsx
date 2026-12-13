import { useId, useRef, useState, type ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAiConnectionsQueryKey,
  useGetAiConnections,
  useConnectAiClient,
  useRevokeAiClient,
} from '../api/generated/valtally.js';
import { useManagedIdentity } from '../auth/identity.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from './credential-form.js';
import { messages as workspaceMessages } from './workspace-messages.js';
import styles from '../styles/form.module.css';

const messages = defineMessages({
  title: { defaultMessage: 'AI connections', description: 'Heading for OAuth agent access.' },
  help: {
    defaultMessage:
      'Allow an agent to access this financial space until you revoke access in Settings. Your selected AI provider can read all data in this space, including imports, reports and connected bank data, and your interface and module settings. Sign in on the Valtally authorization page; never send passwords or tokens in chat.',
    description: 'Consent and credential handling for AI connections.',
  },
  localHelp: {
    defaultMessage:
      'Add the connector URL below to ChatGPT or another MCP application and choose OAuth. Sign in to this Valtally instance, select your financial space and approve access. No separate identity service or client secret is needed. Compatible agents can also use a personal access token from the section below in their private credential settings.',
    description: 'Simple self-hosted MCP connection instructions.',
  },
  localSetup: {
    defaultMessage:
      'Connect me to Valtally at {endpoint} using remote Streamable HTTP MCP and OAuth with automatic client registration. Request scopes: {scopes} offline_access. Read and follow {skill}. Open this Valtally instance in my browser for sign-in and consent. Never ask for passwords, tokens or authorization codes in chat or tool arguments. Once connected, call valtally_connection and report the space and permissions. Setup does not authorize financial changes.',
    description: 'Nonsecret self-hosted OAuth setup instruction.',
  },
  client: { defaultMessage: 'Application', description: 'AI client selector label.' },
  terminal: {
    defaultMessage: 'Other compatible agents',
    description: 'Generic MCP client option.',
  },
  write: {
    defaultMessage:
      'Also allow managing financial data, imports, bank synchronization and settings after confirmation',
    description: 'Optional financial write authority.',
  },
  accountWrite: {
    defaultMessage:
      'Also allow changing my interface settings and ordinary modules across all my spaces',
    description: 'Separate account-wide permission for a hosted AI connection.',
  },
  allow: {
    defaultMessage: 'Allow access / update permissions',
    description: 'Create or replace a space-bound OAuth grant.',
  },
  revoke: { defaultMessage: 'Revoke access', description: 'Revoke selected AI client grant.' },
  untilRevoked: {
    defaultMessage: 'Access continues until you revoke it.',
    description: 'AI grant without a scheduled expiry.',
  },
  expires: { defaultMessage: 'Access expires: {date}.', description: 'AI grant expiry timestamp.' },
  expired: {
    defaultMessage: 'Access has expired. Allow access again, then reconnect the application.',
    description: 'Expired AI grant recovery.',
  },
  rights: {
    defaultMessage: '{write, select, yes {Reading and managing data} other {Read only}}',
    description: 'Current AI grant permissions.',
  },
  ready: {
    defaultMessage:
      'Access saved. Copy the instruction below to your agent, then complete sign-in. After changing permissions, reconnect the application.',
    description: 'Next action after saving a grant.',
  },
  removed: { defaultMessage: 'Access revoked.', description: 'AI grant revocation success.' },
  instruction: {
    defaultMessage: 'Connection instruction',
    description: 'Accessible label for copyable nonsecret setup text.',
  },
  setup: {
    defaultMessage:
      'Connect me to Valtally at {endpoint} using remote MCP and OAuth client ID {client}. Request scopes: {scopes}. Read and follow {skill}. If you can configure MCP, set it up and install the Valtally skill in your supported skill location. Otherwise guide me through adding this connector in the application settings. Open the Valtally sign-in/consent flow; never ask me to paste tokens, passwords or authorization codes in chat or tool arguments. Do not inspect credential storage. Once connected, call valtally_connection and report the connected space and permissions. Setup does not authorize any financial changes.',
    description: 'Nonsecret instruction copied into the selected agent.',
  },
  desktop: {
    defaultMessage:
      'In ChatGPT or Claude, add a custom connector in application settings using the URL and public client ID below. Availability depends on your plan and workspace policy. The application may require this step to be completed by you.',
    description: 'Desktop connector connection limitations.',
  },
  endpoint: { defaultMessage: 'Connector URL', description: 'Public MCP endpoint field label.' },
  clientId: {
    defaultMessage: 'Public client ID',
    description: 'Nonsecret OAuth client identifier.',
  },
  copy: { defaultMessage: 'Copy connection instruction', description: 'Copy agent setup prompt.' },
  copied: { defaultMessage: 'Instruction copied.', description: 'Setup clipboard success.' },
  copyFailed: {
    defaultMessage: 'Select the instruction and copy it manually.',
    description: 'Setup clipboard fallback.',
  },
});

type ClientId = 'valtally-chatgpt' | 'valtally-claude' | 'valtally-cli';
export function AiConnections({ spaceId }: { readonly spaceId: string }): ReactNode {
  const intl = useIntl();
  const id = useId();
  const identity = useManagedIdentity();
  const cache = useQueryClient();
  const listed = useGetAiConnections(spaceId);
  const connect = useConnectAiClient();
  const revoke = useRevokeAiClient();
  const [client, setClient] = useState<ClientId>('valtally-chatgpt');
  const [write, setWrite] = useState<boolean>();
  const [accountWrite, setAccountWrite] = useState<boolean>();
  const [status, setStatus] = useState<'ready' | 'removed' | 'copied' | 'copyFailed'>();
  const control = useRef<HTMLTextAreaElement>(null);
  const data = listed.data?.status === 200 ? listed.data.data : undefined;
  if (!data && listed.isError)
    return (
      <section className={styles['tokenSection']}>
        <h2>{intl.formatMessage(messages.title)}</h2>
        <FormAlert message={problemMessage(problemCodeOf(listed.error))} />
        <button type="button" disabled={listed.isFetching} onClick={() => void listed.refetch()}>
          {intl.formatMessage(workspaceMessages.retry)}
        </button>
      </section>
    );
  if (!data?.enabled || !data.endpoint) return null;
  const local = !identity;
  const grant = data.connections.find((g) => g.client_id === client);
  const canWrite = write ?? grant?.can_write ?? false;
  const canChangeAccount = canWrite && (accountWrite ?? grant?.account_settings_write ?? false);
  const expiry =
    grant?.scheduled_expires_at === undefined ? grant?.expires_at : grant.scheduled_expires_at;
  const expired = expiry != null && new Date(expiry).getTime() <= Date.now();
  const busy = connect.isPending || revoke.isPending;
  const error = connect.error ?? revoke.error ?? listed.error;
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: getGetAiConnectionsQueryKey(spaceId) });
  };
  const instruction = intl.formatMessage(local ? messages.localSetup : messages.setup, {
    endpoint: data.endpoint,
    client,
    scopes: local || grant?.can_write ? 'valtally.read valtally.write' : 'valtally.read',
    skill: new URL('/agent/SKILL.md', data.endpoint).href,
  });
  const copy = () => {
    const failed = () => {
      setStatus('copyFailed');
      control.current?.focus();
      control.current?.select();
    };
    if (!navigator.clipboard) {
      failed();
      return;
    }
    void navigator.clipboard.writeText(instruction).then(() => setStatus('copied'), failed);
  };
  return (
    <section className={styles['tokenSection']} aria-labelledby={id}>
      <h2 id={id}>{intl.formatMessage(messages.title)}</h2>
      <p>{intl.formatMessage(local ? messages.localHelp : messages.help)}</p>
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
      <div className={styles['field']}>
        <label htmlFor={`${id}-client`}>{intl.formatMessage(messages.client)}</label>
        <select
          id={`${id}-client`}
          className={styles['input']}
          value={client}
          disabled={busy}
          onChange={(event) => {
            const next = event.target.value as ClientId;
            setClient(next);
            setWrite(data.connections.find((g) => g.client_id === next)?.can_write ?? false);
            setAccountWrite(undefined);
            setStatus(undefined);
          }}
        >
          {data.clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.id === 'valtally-cli' ? intl.formatMessage(messages.terminal) : c.name}
            </option>
          ))}
        </select>
      </div>
      {grant ? (
        <p>
          {intl.formatMessage(messages.rights, { write: grant.can_write ? 'yes' : 'no' })}
          <br />
          {expiry == null
            ? intl.formatMessage(messages.untilRevoked)
            : expired
              ? intl.formatMessage(messages.expired)
              : intl.formatMessage(messages.expires, {
                  date: intl.formatDate(new Date(expiry), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }),
                })}
        </p>
      ) : null}
      {!local ? (
        <label className={styles['scopeChoice']}>
          <input
            type="checkbox"
            checked={canWrite}
            disabled={busy}
            onChange={(e) => setWrite(e.target.checked)}
          />
          {intl.formatMessage(messages.write)}
        </label>
      ) : null}
      {!local ? (
        <label className={styles['scopeChoice']}>
          <input
            type="checkbox"
            checked={canChangeAccount}
            disabled={busy || !canWrite}
            onChange={(event) => setAccountWrite(event.target.checked)}
          />
          {intl.formatMessage(messages.accountWrite)}
        </label>
      ) : null}
      <div className={styles['actions']}>
        {!local ? (
          <button
            className={styles['submit']}
            type="button"
            disabled={busy}
            onClick={() =>
              connect.mutate(
                {
                  spaceId,
                  clientId: client,
                  data: {
                    can_write: canWrite,
                    account_settings_write: canChangeAccount,
                    duration: 'until_revoked',
                  },
                },
                {
                  onSuccess: () => {
                    refresh();
                    setStatus('ready');
                  },
                },
              )
            }
          >
            {intl.formatMessage(messages.allow)}
          </button>
        ) : null}
        {grant ? (
          <button
            className={styles['signOut']}
            type="button"
            disabled={busy}
            onClick={() =>
              revoke.mutate(
                { spaceId, clientId: client },
                {
                  onSuccess: () => {
                    refresh();
                    setStatus('removed');
                  },
                },
              )
            }
          >
            {intl.formatMessage(messages.revoke)}
          </button>
        ) : null}
      </div>
      {status ? <p role="status">{intl.formatMessage(messages[status])}</p> : null}
      {local || (grant && !expired) ? (
        <>
          {!local ? <p>{intl.formatMessage(messages.desktop)}</p> : null}
          <dl className={styles['summary']}>
            <dt>{intl.formatMessage(messages.endpoint)}</dt>
            <dd>
              <code>{data.endpoint}</code>
            </dd>
            {!local ? (
              <>
                <dt>{intl.formatMessage(messages.clientId)}</dt>
                <dd>
                  <code>{client}</code>
                </dd>
              </>
            ) : null}
          </dl>
          <label htmlFor={`${id}-instruction`}>{intl.formatMessage(messages.instruction)}</label>
          <textarea
            id={`${id}-instruction`}
            className={styles['input']}
            rows={8}
            readOnly
            value={instruction}
            ref={control}
          />
          <button className={styles['signOut']} type="button" onClick={copy}>
            {intl.formatMessage(messages.copy)}
          </button>
        </>
      ) : null}
    </section>
  );
}
