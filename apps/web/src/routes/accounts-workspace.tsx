import { PluginSlot } from '../plugins/slot.js';
import { usePluginEnabled } from '../plugins/provider.js';
import { bundledApps } from '../plugins/bundled.js';
import { useDemoReadOnly } from '../auth/session.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { Link, useSearchParams } from 'react-router';
import type { Account, Space } from '../api/generated/valtally.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { type AccountParent } from './account-placement.js';
import type { AccountGroup } from './account-groups.js';
import { AccountEditor } from './account-editor.js';
import { AccountSetup } from './account-setup.js';
import { FormAlert } from './credential-form.js';
import { ManagementPage, accountToolsMessages, managementMessages } from './management-page.js';
import { PersonalSetup, type AccountBrowsingContext } from './personal-setup.js';
import { SearchableSelect } from './searchable-select.js';
import { useWalletCatalog, useAccountInventory } from './use-wallet-structure.js';
import { WalletManagement } from './wallet-management.js';
import { walletMessages } from './wallet-messages.js';
import { messages as common } from './workspace-messages.js';
import styles from './workspace.module.css';

const messages = defineMessages({
  grouping: {
    defaultMessage: 'Group accounts',
    description: 'Choose how the same account inventory is grouped.',
  },
  groups: {
    defaultMessage: 'By financial group',
    description: 'Display accounts grouped by financial classification.',
  },
  wallets: {
    defaultMessage: 'By service and wallet',
    description: 'Display the same accounts grouped by wallet placement.',
  },
  attach: {
    defaultMessage: 'Select an existing account',
    description: 'Choose an ordinary account to attach to the selected wallet.',
  },
  created: {
    defaultMessage: 'Account created',
    description: 'Confirmation after returning to the account inventory.',
  },
  updated: {
    defaultMessage: 'Updating the account lists…',
    description: 'Known successful account creation with pending list reads.',
  },
});

type Draft =
  | { kind: 'create'; parent?: AccountParent; group?: AccountGroup }
  | { kind: 'edit'; account: Account; parent?: AccountParent; context?: AccountBrowsingContext }
  | { kind: 'attach'; parent: AccountParent };

export function AccountsWorkspace({
  space,
  onClose,
  onSaved,
  initialGrouping = 'groups',
  initialContext,
  onJournal,
}: {
  space: Space;
  onClose: () => void;
  onSaved: () => Promise<void>;
  initialGrouping?: 'groups' | 'wallets';
  initialContext?: AccountBrowsingContext | undefined;
  onJournal?: (accountId: string, context: AccountBrowsingContext) => void;
}) {
  const readOnly = useDemoReadOnly();
  const imports = usePluginEnabled(bundledApps.imports.id);
  const intl = useIntl();
  const [restoredContext] = useState(initialContext);
  const [listContext, setListContext] = useState(restoredContext);
  const [restoreDetail, setRestoreDetail] = useState(true);
  const [walletExpansion, setWalletExpansion] = useState(restoredContext?.walletExpansion);
  const [grouping, setGrouping] = useState(restoredContext?.grouping ?? initialGrouping),
    [search, setSearch] = useState(restoredContext?.search ?? '');
  const [draft, setDraft] = useState<Draft>(),
    [active, setActive] = useState(false),
    [contextActive, setContextActive] = useState(false),
    [pending, setPending] = useState(false);
  const [params] = useSearchParams();
  const [highlightId, setHighlightId] = useState<string | undefined>(
      params.get('account') ?? undefined,
    ),
    [updating, setUpdating] = useState(false),
    [error, setError] = useState<unknown>();
  const structure = useWalletCatalog(space.id, draft?.kind === 'attach');
  const inventory = useAccountInventory(
    space.id,
    draft?.kind === 'attach' || restoredContext?.grouping === 'wallets',
  );
  const restoredWalletAccount = useRef(false);
  useEffect(() => {
    if (restoredWalletAccount.current || restoredContext?.grouping !== 'wallets' || !inventory.data)
      return;
    restoredWalletAccount.current = true;
    const account = inventory.data.find((item) => item.id === restoredContext.detailId);
    if (account) setDraft({ kind: 'edit', account, context: restoredContext });
    setRestoreDetail(false);
  }, [restoredContext, inventory.data]);
  const [refreshRequest, setRefreshRequest] = useState(0);
  const refreshedRequest = useRef(0);
  const refreshCreated = useCallback(async () => {
    setUpdating(true);
    setError(undefined);
    try {
      // The journal refresh already invalidates every active view of this space.
      await onSaved();
      setUpdating(false);
    } catch (e) {
      setError(e);
    }
  }, [onSaved]);
  useEffect(() => {
    if (refreshRequest === refreshedRequest.current) return;
    refreshedRequest.current = refreshRequest;
    void refreshCreated();
  }, [refreshRequest, refreshCreated]);
  const back = () => {
    if (!pending) {
      setDraft(undefined);
      setActive(false);
    }
  };
  // Do not expose a new draft until a journal return has either restored its
  // account or failed: a late inventory response must never replace a write.
  if (restoredContext?.grouping === 'wallets' && !restoredWalletAccount.current) {
    return (
      <ManagementPage title={intl.formatMessage(managementMessages.accounts)} onClose={onClose}>
        {inventory.isError ? (
          <>
            <FormAlert message={problemMessage(problemCodeOf(inventory.error))} />
            <button type="button" onClick={() => void inventory.refetch()}>
              {intl.formatMessage(common.retry)}
            </button>
          </>
        ) : (
          <p role="status">{intl.formatMessage(common.loading)}</p>
        )}
      </ManagementPage>
    );
  }
  return (
    <ManagementPage
      title={intl.formatMessage(managementMessages.accounts)}
      onClose={onClose}
      canClose={!pending}
      editor={!!draft || active}
      onBack={draft ? back : undefined}
    >
      {!draft && !active ? (
        <>
          <PluginSlot surface="accounts" spaceId={space.id} />
          <div className={styles['accountBrowsing']}>
            <nav
              className={styles['setupLinks']}
              aria-label={intl.formatMessage(messages.grouping)}
            >
              {(['groups', 'wallets'] as const).map((view) => (
                <button
                  key={view}
                  aria-pressed={grouping === view}
                  disabled={pending}
                  onClick={() => setGrouping(view)}
                >
                  {intl.formatMessage(messages[view])}
                </button>
              ))}
            </nav>
            <label className={styles['field']}>
              {intl.formatMessage(walletMessages.search)}
              <input
                type="search"
                maxLength={120}
                value={search}
                disabled={pending}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
          </div>
          {!readOnly && grouping === 'wallets' ? (
            <div className={styles['setupLinks']}>
              <button disabled={pending} onClick={() => setDraft({ kind: 'create' })}>
                {intl.formatMessage(accountToolsMessages.create)}
              </button>
              {imports ? (
                <Link to="/?view=setup&panel=imports">
                  {intl.formatMessage(accountToolsMessages.imports)}
                </Link>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
      {draft ? (
        <>
          {draft.kind !== 'edit' && !contextActive ? (
            <button disabled={pending} onClick={back}>
              {intl.formatMessage(walletMessages.back)}
            </button>
          ) : null}
          {draft.kind === 'create' ? (
            <AccountSetup
              key={draft.parent?.id ?? 'unassigned'}
              space={space}
              section="create"
              initialParent={draft.parent}
              initialGroup={draft.group}
              onPendingChange={setPending}
              onContextChange={setContextActive}
              onCreated={(account) => {
                setDraft(undefined);
                setHighlightId(account.id);
                setSearch('');
                if (grouping === 'groups') {
                  setListContext((context) =>
                    context
                      ? { ...context, search: '', tab: 'active', favoritesOnly: false }
                      : context,
                  );
                }
                setRefreshRequest((value) => value + 1);
              }}
            />
          ) : draft.kind === 'edit' ? (
            <AccountEditor
              key={draft.account.id}
              space={space}
              initialAccount={draft.account}
              initialParent={draft.parent}
              embedded
              onBack={back}
              onPendingChange={setPending}
              {...(onJournal
                ? {
                    onJournal: () =>
                      onJournal(
                        draft.account.id,
                        draft.context ?? {
                          detailId: draft.account.id,
                          grouping,
                          search,
                          tab: draft.account.archived ? 'archived' : 'active',
                          sort: 'favorites',
                          favoritesOnly: false,
                          ...(grouping === 'wallets' && walletExpansion ? { walletExpansion } : {}),
                        },
                      ),
                  }
                : {})}
              onDone={() => {
                setHighlightId(undefined);
                setDraft(undefined);
                setActive(false);
                setRefreshRequest((value) => value + 1);

                return Promise.resolve();
              }}
            />
          ) : (
            <SearchableSelect
              name="existing-account"
              label={intl.formatMessage(messages.attach)}
              value=""
              disabled={
                !structure.data || !inventory.data || structure.isError || inventory.isError
              }
              options={(inventory.data ?? [])
                .filter(
                  (a) =>
                    !a.archived &&
                    (draft.parent.kind === 'wallet' ? a.wallet_id : a.service_id) !==
                      draft.parent.id,
                )
                .map((a) => ({
                  id: a.id,
                  name: [
                    a.name,
                    a.asset_policy.asset.code,
                    structure.data?.wallets.find((w) => w.id === a.wallet_id)?.name ??
                      structure.data?.services.find((s) => s.id === a.service_id)?.name ??
                      intl.formatMessage(walletMessages.unassigned),
                  ].join(' / '),
                }))}
              onChange={(id) => {
                const account = inventory.data?.find((a) => a.id === id);
                if (account) setDraft({ kind: 'edit', account, parent: draft.parent });
              }}
            />
          )}
        </>
      ) : grouping === 'groups' ? (
        <PersonalSetup
          embedded
          space={space}
          onClose={onClose}
          onSaved={onSaved}
          search={search}
          onEdit={(account, context) => {
            setListContext(context);
            setRestoreDetail(false);
            setDraft({ kind: 'edit', account, context });
          }}
          onCreate={(group, context) => {
            setListContext(context);
            setRestoreDetail(false);
            setDraft({ kind: 'create', ...(group ? { group } : {}) });
          }}
          onActiveChange={setActive}
          onPendingChange={setPending}
          highlightId={highlightId}
          initialContext={listContext}
          restoreDetail={restoreDetail}
          onRestoredDetail={() => setRestoreDetail(false)}
          {...(onJournal ? { onJournal } : {})}
        />
      ) : (
        <WalletManagement
          embedded
          highlightId={highlightId}
          space={space}
          onClose={onClose}
          onSaved={onSaved}
          search={search}
          initialExpansion={walletExpansion}
          onCreateAccount={(parent, expansion) => {
            setWalletExpansion(expansion);
            setDraft({ kind: 'create', parent });
          }}
          onAttachAccount={(parent, expansion) => {
            setWalletExpansion(expansion);
            setDraft({ kind: 'attach', parent });
          }}
          onEditAccount={(account, expansion) => {
            setWalletExpansion(expansion);
            setDraft({ kind: 'edit', account });
          }}
          onActiveChange={setActive}
          onPendingChange={setPending}
        />
      )}
      {draft?.kind === 'attach' && (structure.isError || inventory.isError) ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(structure.error ?? inventory.error))} />
          <button onClick={() => void Promise.all([structure.refetch(), inventory.refetch()])}>
            {intl.formatMessage(common.retry)}
          </button>
        </>
      ) : null}
      {highlightId && !updating ? (
        <p role="status">{intl.formatMessage(messages.created)}</p>
      ) : null}
      {updating ? <p role="status">{intl.formatMessage(messages.updated)}</p> : null}
      {error ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(error))} />
          <button disabled={pending} onClick={() => void refreshCreated()}>
            {intl.formatMessage(common.retry)}
          </button>
        </>
      ) : null}
    </ManagementPage>
  );
}
