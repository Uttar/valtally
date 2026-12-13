import { readMembershipPage } from '../spaces/selection.js';
import { useId, useState, type ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useSearchParams } from 'react-router';
import {
  useAuthorizeMcpClient,
  useGetMcpAuthorizationRequest,
  useListSpaces,
  type GetMcpAuthorizationRequestParams,
} from '../api/generated/valtally.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert, Panel } from './credential-form.js';
import styles from '../styles/form.module.css';

const messages = defineMessages({
  title: { defaultMessage: 'Connect an AI application', description: 'Local MCP consent heading.' },
  loading: { defaultMessage: 'Loading connection details…', description: 'MCP request loading.' },
  application: {
    defaultMessage: 'Application',
    description: 'Name supplied by the requesting MCP client.',
  },
  callback: { defaultMessage: 'Return address', description: 'Validated OAuth callback origin.' },
  space: {
    defaultMessage: 'Financial space',
    description: 'Space selected for local MCP consent.',
  },
  help: {
    defaultMessage:
      'Allow this application to read this space, including financial history, imports, reports and connected bank data, and your interface and module settings. Data it reads is shared with your chosen AI provider. Access continues until you revoke it in Settings.',
    description: 'Explicit local OAuth read consent.',
  },
  write: {
    defaultMessage:
      'Also allow managing financial data, imports, bank synchronization and settings after confirmation',
    description: 'Optional local OAuth write consent.',
  },
  allow: { defaultMessage: 'Allow access', description: 'Explicit OAuth consent action.' },
  deny: { defaultMessage: 'Cancel', description: 'Decline the OAuth connection.' },
  empty: {
    defaultMessage: 'Create a financial space in Valtally before connecting an application.',
    description: 'MCP consent without a financial space.',
  },
});

export function McpAuthorizationRoute(): ReactNode {
  const intl = useIntl();
  const id = useId();
  const [query] = useSearchParams();
  const request: GetMcpAuthorizationRequestParams = {
    client_id: query.get('client_id') ?? '',
    redirect_uri: query.get('redirect_uri') ?? '',
    response_type: query.get('response_type') ?? '',
    code_challenge: query.get('code_challenge') ?? '',
    code_challenge_method: query.get('code_challenge_method') ?? '',
    resource: query.get('resource') ?? '',
    ...(query.has('scope') ? { scope: query.get('scope')! } : {}),
    ...(query.has('state') ? { state: query.get('state')! } : {}),
  };
  const details = useGetMcpAuthorizationRequest(request, { query: { retry: false } });
  const listed = useListSpaces({ limit: '100' }, { query: { queryFn: readMembershipPage } });
  const authorize = useAuthorizeMcpClient();
  const [spaceId, setSpaceId] = useState<string>();
  const [write, setWrite] = useState(false);
  const data = details.data?.status === 200 ? details.data.data : undefined;
  const spaces = listed.data?.status === 200 ? listed.data.data.spaces : undefined;
  const selected = spaceId ?? spaces?.[0]?.id;
  const error = details.error ?? listed.error ?? authorize.error;
  const submit = (approved: boolean) => {
    authorize.mutate(
      {
        data: {
          request,
          ...(selected ? { space_id: selected } : {}),
          can_write: write && data?.can_write === true,
          approved,
          ...(approved ? { duration: 'until_revoked' as const } : {}),
        },
      },
      {
        onSuccess: (response) => {
          if (response.status === 200) globalThis.location.assign(response.data.redirect_url);
        },
      },
    );
  };
  return (
    <Panel heading={intl.formatMessage(messages.title)}>
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
      {details.isPending || listed.isPending ? (
        <p role="status">{intl.formatMessage(messages.loading)}</p>
      ) : null}
      {data && spaces ? (
        <>
          <dl className={styles['summary']}>
            <dt>{intl.formatMessage(messages.application)}</dt>
            <dd>
              <bdi dir="auto">{data.client_name}</bdi>
            </dd>
            <dt>{intl.formatMessage(messages.callback)}</dt>
            <dd>
              <code>{data.redirect_origin}</code>
            </dd>
          </dl>
          <p>{intl.formatMessage(messages.help)}</p>
          {spaces.length ? (
            <div className={styles['field']}>
              <label htmlFor={`${id}-space`}>{intl.formatMessage(messages.space)}</label>
              <select
                id={`${id}-space`}
                className={styles['input']}
                value={selected}
                disabled={authorize.isPending}
                onChange={(event) => setSpaceId(event.target.value)}
              >
                {spaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <p>{intl.formatMessage(messages.empty)}</p>
          )}
          {data.can_write ? (
            <label className={styles['scopeChoice']}>
              <input
                type="checkbox"
                checked={write}
                disabled={authorize.isPending}
                onChange={(event) => setWrite(event.target.checked)}
              />
              {intl.formatMessage(messages.write)}
            </label>
          ) : null}
          <div className={styles['actions']}>
            <button
              type="button"
              className={styles['submit']}
              disabled={authorize.isPending || !selected}
              onClick={() => submit(true)}
            >
              {intl.formatMessage(messages.allow)}
            </button>
            <button
              type="button"
              className={styles['signOut']}
              disabled={authorize.isPending}
              onClick={() => submit(false)}
            >
              {intl.formatMessage(messages.deny)}
            </button>
          </div>
        </>
      ) : null}
    </Panel>
  );
}
