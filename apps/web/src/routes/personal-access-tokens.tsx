import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { defineMessages, useIntl, type MessageDescriptor } from 'react-intl';

import {
  getListPersonalAccessTokensQueryKey,
  issuePersonalAccessToken,
  PersonalAccessTokenScopesItem,
  useListPersonalAccessTokens,
  useRevokePersonalAccessToken,
  type PersonalAccessToken,
} from '../api/generated/valtally.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { useManagedIdentity } from '../auth/identity.js';
import styles from '../styles/form.module.css';
import { FormAlert } from './credential-form.js';

const messages = defineMessages({
  title: {
    defaultMessage: 'Personal access tokens',
    description: 'Heading of the personal access token settings section.',
  },
  lede: {
    defaultMessage: 'Use a space-bound token for automation.',
    description: 'Explanation of the personal access token settings section.',
  },
  permissions: {
    defaultMessage: 'Token permissions',
    description: 'Legend for choosing personal access token scopes.',
  },
  create: {
    defaultMessage: 'Create token',
    description: 'Button that creates a personal access token.',
  },
  spaceId: {
    defaultMessage: 'Financial space ID',
    description: 'Nonsecret space identifier used when connecting an API agent.',
  },
  agentSetup: {
    defaultMessage:
      'For ChatGPT, Claude and compatible agents, use AI connections in Settings. Personal tokens are for advanced API automation; never paste a token into chat.',
    description: 'Direct consumers to OAuth connections instead of repository scripts.',
  },
  localAgentSetup: {
    defaultMessage:
      'For an MCP agent that supports Bearer tokens, use this token with the connector URL shown in AI connections. Include space:read and the permissions needed for your task. Save the token only in the client’s private credential settings; never paste it into chat. ChatGPT uses the browser sign-in flow in AI connections.',
    description: 'Self-hosted token-based MCP setup.',
  },
  newToken: {
    defaultMessage: 'New personal access token',
    description: 'Accessible name of the one-time token disclosure region.',
  },
  once: {
    defaultMessage: 'Copy this token now. It will not be shown again.',
    description: 'Warning beside a newly issued personal access token.',
  },
  copy: {
    defaultMessage: 'Copy token',
    description: 'Button that copies the newly issued personal access token.',
  },
  copied: {
    defaultMessage: 'Token copied.',
    description: 'Confirmation after a personal access token is copied.',
  },
  copyFailed: {
    defaultMessage: 'The token could not be copied. Select it and copy it manually.',
    description: 'Failure shown when the browser clipboard refuses a token copy.',
  },
  dismiss: {
    defaultMessage: 'Dismiss token',
    description: 'Button that permanently clears the one-time token display.',
  },
  existing: {
    defaultMessage: 'Issued tokens',
    description: 'Heading above personal access token metadata.',
  },
  none: {
    defaultMessage: 'No personal access tokens have been issued.',
    description: 'Empty state for the personal access token list.',
  },
  previousPage: {
    defaultMessage: 'Previous page',
    description: 'Button that returns to newer personal access token metadata.',
  },
  nextPage: {
    defaultMessage: 'Next page',
    description: 'Button that advances to older personal access token metadata.',
  },
  prefix: {
    defaultMessage: 'Prefix',
    description: 'Label for the public identifying prefix of a personal access token.',
  },
  scopes: {
    defaultMessage: 'Permissions',
    description: 'Label for the scopes granted to a personal access token.',
  },
  expires: {
    defaultMessage: 'Expires',
    description: 'Label for a personal access token expiry.',
  },
  never: {
    defaultMessage: 'Never',
    description: 'Value shown when a personal access token has no expiry.',
  },
  lastUsed: {
    defaultMessage: 'Last used',
    description: 'Label for when a personal access token was last used.',
  },
  unused: {
    defaultMessage: 'Not yet used',
    description: 'Value shown when a personal access token has not been used.',
  },
  revoked: {
    defaultMessage: 'Revoked',
    description: 'Status of a revoked personal access token.',
  },
  revoke: {
    defaultMessage: 'Revoke token',
    description: 'Button that revokes one personal access token.',
  },
  spaceRead: { defaultMessage: 'Read space metadata', description: 'Label for space:read.' },
  accountsRead: { defaultMessage: 'Read accounts', description: 'Label for accounts:read.' },
  accountsWrite: { defaultMessage: 'Write accounts', description: 'Label for accounts:write.' },
  transactionsRead: {
    defaultMessage: 'Read transactions',
    description: 'Label for transactions:read.',
  },
  transactionsWrite: {
    defaultMessage: 'Write transactions',
    description: 'Label for transactions:write.',
  },
  configurationRead: {
    defaultMessage: 'Read configuration',
    description: 'Label for configuration:read.',
  },
  configurationWrite: {
    defaultMessage: 'Write configuration',
    description: 'Label for configuration:write.',
  },
  budgetsRead: { defaultMessage: 'Read budgets', description: 'Label for budgets:read.' },
  budgetsWrite: { defaultMessage: 'Manage budgets', description: 'Label for budgets:write.' },
  importsRead: { defaultMessage: 'Read imports', description: 'Label for imports:read.' },
  importsStage: { defaultMessage: 'Stage imports', description: 'Label for imports:stage.' },
  importsCommit: { defaultMessage: 'Commit imports', description: 'Label for imports:commit.' },
});

type PatScope = (typeof PersonalAccessTokenScopesItem)[keyof typeof PersonalAccessTokenScopesItem];

const SCOPE_MESSAGES: Readonly<Record<PatScope, MessageDescriptor>> = {
  'space:read': messages.spaceRead,
  'accounts:read': messages.accountsRead,
  'accounts:write': messages.accountsWrite,
  'transactions:read': messages.transactionsRead,
  'transactions:write': messages.transactionsWrite,
  'configuration:read': messages.configurationRead,
  'configuration:write': messages.configurationWrite,
  'budgets:read': messages.budgetsRead,
  'budgets:write': messages.budgetsWrite,
  'imports:read': messages.importsRead,
  'imports:stage': messages.importsStage,
  'imports:commit': messages.importsCommit,
};

const DEFAULT_SCOPES = new Set<PatScope>([
  'space:read',
  'accounts:read',
  'transactions:read',
  'configuration:read',
  'imports:read',
]);
const PAT_PAGE_SIZE = '20';

function scopeMessage(scope: PatScope): MessageDescriptor {
  return SCOPE_MESSAGES[scope] ?? messages.spaceRead;
}

function TokenMetadata({
  token,
  onRevoke,
  busy,
}: {
  readonly token: PersonalAccessToken;
  readonly onRevoke: () => void;
  readonly busy: boolean;
}): ReactNode {
  const intl = useIntl();
  const prefixId = useId();
  const revokeLabelId = useId();
  const instant = (value: string): string =>
    intl.formatDate(new Date(value), { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <li className={styles['tokenItem']}>
      <dl className={styles['summary']}>
        <div className={styles['summaryRow']}>
          <dt className={styles['summaryLabel']}>{intl.formatMessage(messages.prefix)}</dt>
          <dd className={styles['summaryValue']}>
            <bdi id={prefixId}>{token.prefix}</bdi>
          </dd>
        </div>
        <div className={styles['summaryRow']}>
          <dt className={styles['summaryLabel']}>{intl.formatMessage(messages.scopes)}</dt>
          <dd className={styles['summaryValue']}>
            {token.scopes.map((scope) => intl.formatMessage(scopeMessage(scope))).join(', ')}
          </dd>
        </div>
        <div className={styles['summaryRow']}>
          <dt className={styles['summaryLabel']}>{intl.formatMessage(messages.expires)}</dt>
          <dd className={styles['summaryValue']}>
            {token.expires_at === null
              ? intl.formatMessage(messages.never)
              : instant(token.expires_at)}
          </dd>
        </div>
        <div className={styles['summaryRow']}>
          <dt className={styles['summaryLabel']}>{intl.formatMessage(messages.lastUsed)}</dt>
          <dd className={styles['summaryValue']}>
            {token.last_used_at === null
              ? intl.formatMessage(messages.unused)
              : instant(token.last_used_at)}
          </dd>
        </div>
      </dl>
      {token.revoked_at === null ? null : <p>{intl.formatMessage(messages.revoked)}</p>}
      {token.revoked_at === null ? (
        <button
          className={styles['signOut']}
          type="button"
          name="revoke-personal-access-token"
          aria-labelledby={`${revokeLabelId} ${prefixId}`}
          disabled={busy}
          onClick={onRevoke}
        >
          <span id={revokeLabelId}>{intl.formatMessage(messages.revoke)}</span>
        </button>
      ) : null}
    </li>
  );
}

export function PersonalAccessTokens({ spaceId }: { readonly spaceId: string }): ReactNode {
  const managedIdentity = useManagedIdentity();
  const intl = useIntl();
  const headingId = useId();
  const queryClient = useQueryClient();
  const [cursor, setCursor] = useState<string>();
  const [previousCursors, setPreviousCursors] = useState<(string | undefined)[]>([]);
  const listed = useListPersonalAccessTokens(spaceId, {
    limit: PAT_PAGE_SIZE,
    ...(cursor === undefined ? {} : { cursor }),
  });
  const revoke = useRevokePersonalAccessToken();
  const [issuing, setIssuing] = useState(false);
  const [issueError, setIssueError] = useState<unknown>(null);
  const [selected, setSelected] = useState(DEFAULT_SCOPES);
  const [credential, setCredential] = useState<string>();
  const [copyState, setCopyState] = useState<'copied' | 'failed'>();
  const disclosure = useRef<HTMLElement>(null);
  const credentialControl = useRef<HTMLInputElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (credential !== undefined) disclosure.current?.focus();
  }, [credential]);

  const refreshList = (): void => {
    void queryClient.invalidateQueries({ queryKey: getListPersonalAccessTokensQueryKey(spaceId) });
  };

  const create = (): void => {
    setIssuing(true);
    setIssueError(null);
    void issuePersonalAccessToken(spaceId, { scopes: [...selected] })
      .then(
        (response) => {
          if (response.status !== 201) return;
          setCredential(response.data.token);
          setCopyState(undefined);
          refreshList();
        },
        (error: unknown) => setIssueError(error),
      )
      .finally(() => setIssuing(false));
  };

  const dismiss = (): void => {
    setCredential(undefined);
    setCopyState(undefined);
    createButton.current?.focus();
  };

  const copyCredential = (): void => {
    if (credential === undefined) return;
    const failed = (): void => {
      setCopyState('failed');
      credentialControl.current?.focus();
      credentialControl.current?.select();
    };
    const clipboard = navigator.clipboard;
    if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
      failed();
      return;
    }
    try {
      void clipboard.writeText(credential).then(() => setCopyState('copied'), failed);
    } catch {
      failed();
    }
  };

  const response = listed.data?.status === 200 ? listed.data.data : undefined;
  const error = issueError ?? revoke.error ?? listed.error;

  return (
    <section className={styles['tokenSection']} aria-labelledby={headingId}>
      <h2 id={headingId}>{intl.formatMessage(messages.title)}</h2>
      <p className={styles['hint']}>{intl.formatMessage(messages.lede)}</p>
      {error === null ? null : <FormAlert message={problemMessage(problemCodeOf(error))} />}
      <dl className={styles['summary']}>
        <div className={styles['summaryRow']}>
          <dt className={styles['summaryLabel']}>{intl.formatMessage(messages.spaceId)}</dt>
          <dd className={styles['summaryValue']}>
            <bdi>{spaceId}</bdi>
          </dd>
        </div>
      </dl>
      <p className={styles['hint']}>
        {intl.formatMessage(managedIdentity ? messages.agentSetup : messages.localAgentSetup)}
      </p>
      <fieldset className={styles['scopeGrid']}>
        <legend className={styles['label']}>{intl.formatMessage(messages.permissions)}</legend>
        {Object.values(PersonalAccessTokenScopesItem).map((scope) => (
          <label className={styles['scopeChoice']} key={scope}>
            <input
              type="checkbox"
              name="pat_scope"
              value={scope}
              checked={selected.has(scope)}
              onChange={(event) => {
                const next = new Set(selected);
                if (event.target.checked) next.add(scope);
                else next.delete(scope);
                setSelected(next);
              }}
            />
            <span>{intl.formatMessage(scopeMessage(scope))}</span>
          </label>
        ))}
      </fieldset>
      <button
        className={styles['submit']}
        type="button"
        name="create-personal-access-token"
        ref={createButton}
        disabled={selected.size === 0 || issuing}
        onClick={create}
      >
        {intl.formatMessage(messages.create)}
      </button>
      {credential === undefined ? null : (
        <section
          className={styles['tokenDisclosure']}
          aria-label={intl.formatMessage(messages.newToken)}
          tabIndex={-1}
          ref={disclosure}
        >
          <p>{intl.formatMessage(messages.once)}</p>
          <input
            className={styles['tokenSecret']}
            type="text"
            name="personal-access-token-credential"
            aria-label={intl.formatMessage(messages.newToken)}
            dir="ltr"
            value={credential}
            readOnly
            autoComplete="off"
            spellCheck={false}
            tabIndex={-1}
            ref={credentialControl}
          />
          <div className={styles['actions']}>
            <button
              className={styles['signOut']}
              type="button"
              name="copy-personal-access-token"
              onClick={copyCredential}
            >
              {intl.formatMessage(messages.copy)}
            </button>
            <button
              className={styles['signOut']}
              type="button"
              name="dismiss-personal-access-token"
              onClick={dismiss}
            >
              {intl.formatMessage(messages.dismiss)}
            </button>
          </div>
          {copyState === undefined ? null : (
            <p role={copyState === 'copied' ? 'status' : 'alert'}>
              {intl.formatMessage(copyState === 'copied' ? messages.copied : messages.copyFailed)}
            </p>
          )}
        </section>
      )}
      <h3>{intl.formatMessage(messages.existing)}</h3>
      {response === undefined || response.personal_access_tokens.length === 0 ? (
        <p>{intl.formatMessage(messages.none)}</p>
      ) : (
        <ul className={styles['tokenList']}>
          {response.personal_access_tokens.map((token) => (
            <TokenMetadata
              key={token.id}
              token={token}
              busy={revoke.isPending}
              onRevoke={() => {
                revoke.mutate({ spaceId, tokenId: token.id }, { onSuccess: refreshList });
              }}
            />
          ))}
        </ul>
      )}
      {response !== undefined && (previousCursors.length > 0 || response.next_cursor !== null) ? (
        <div className={styles['actions']}>
          {previousCursors.length > 0 ? (
            <button
              className={styles['signOut']}
              type="button"
              disabled={listed.isFetching}
              onClick={() => {
                const previous = previousCursors.at(-1);
                setPreviousCursors((history) => history.slice(0, -1));
                setCursor(previous);
              }}
            >
              {intl.formatMessage(messages.previousPage)}
            </button>
          ) : null}
          {response?.next_cursor === null || response?.next_cursor === undefined ? null : (
            <button
              className={styles['signOut']}
              type="button"
              disabled={listed.isFetching}
              onClick={() => {
                setPreviousCursors((history) => [...history, cursor]);
                setCursor(response.next_cursor ?? undefined);
              }}
            >
              {intl.formatMessage(messages.nextPage)}
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}
