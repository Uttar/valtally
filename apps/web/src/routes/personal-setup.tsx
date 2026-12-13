import { usePluginEnabled } from '../plugins/provider.js';
import { bundledApps } from '../plugins/bundled.js';
import { useDemoReadOnly } from '../auth/session.js';
import { BankBalanceStatus, useBankReview } from '../plugins/enable-banking/review-summary.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { Link } from 'react-router';
import {
  getAccountBalances,
  setAccountOrganization,
  type Account,
  type AccountAsset,
  type AccountBalance,
  type Space,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { refreshSpaceQueries, spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import {
  AccountGroupContext,
  AccountGroupField,
  AccountGroupTotals,
  GroupSection,
  accountGroupHeading,
  accountGroupMessages,
  accountGroups,
  groupMoney,
  groupOf,
  naturalGroupQuantity,
  useAccountGroupSummary,
  type AccountGroup,
} from './account-groups.js';
import { FormAlert } from './credential-form.js';
import { useDisplayMoney } from './display-money.js';
import { ManagementPage, accountToolsMessages } from './management-page.js';
import { ServiceIcon } from './service-icon.js';
import { AccountEditor } from './account-editor.js';
import { searchWalletStructure } from './wallet-search.js';
import { useWalletCatalog, useAccountInventory } from './use-wallet-structure.js';
import { messages as common } from './workspace-messages.js';
import styles from './workspace.module.css';

export const setupMessages = defineMessages({
  order: {
    defaultMessage: 'Account order within each group',
    description: 'Explain and control account ordering.',
  },
  nameOrder: { defaultMessage: 'Name (A–Z)', description: 'Alphabetical account order.' },
  favoriteOrder: {
    defaultMessage: 'Favorites first, then name',
    description: 'Explicit favorite-first account order.',
  },
  accountJournal: {
    defaultMessage: 'Account transactions',
    description: 'Open the journal filtered to this account.',
  },
  returnAccount: {
    defaultMessage: 'Back to account details',
    description: 'Return from filtered journal to the preserved account browsing context.',
  },
  reloadAccount: {
    defaultMessage: 'Reload saved account',
    description: 'Explicitly reload the latest account version after a conflicting edit.',
  },
  reloadHint: {
    defaultMessage: 'Reloading will replace your draft with the saved version.',
    description:
      'Explain the explicit draft-discard and renewed-save recovery for an account conflict.',
  },
  organize: {
    defaultMessage: 'Edit',
    description: 'Edit account name, group and favorite status.',
  },
  accountName: {
    defaultMessage: 'Account name',
    description: 'Editable account display name.',
  },
  group: {
    defaultMessage: 'Account label (for filtering)',
    description: 'Optional custom account label, separate from the fixed account group.',
  },
  comment: {
    defaultMessage: 'Account comment',
    description: 'Optional free-form note saved on the account.',
  },
  labelExample: {
    defaultMessage: 'For example, Family or Travel',
    description: 'Example custom account labels for filtering.',
  },
  favorite: {
    defaultMessage: 'Favorite',
    description: 'Mark an account as a favorite shortcut.',
  },
  favorites: {
    defaultMessage: 'Favorites only',
    description: 'Filter the account list to favorite accounts without changing financial totals.',
  },
  searchAccounts: {
    defaultMessage: 'Find an account',
    description: 'Search all account names before pagination.',
  },
  filterGroup: {
    defaultMessage: 'Filter by label',
    description: 'Filter all accounts by an exact custom account label.',
  },
  saveOrganization: {
    defaultMessage: 'Save account',
    description: 'Confirm account name, group and favorite changes.',
  },
  organizationHint: {
    defaultMessage: 'Group accounts and pin favorites. Your history stays intact.',
    description: 'Explain the display-only effect of account organization.',
  },
  manage: {
    defaultMessage: 'Manage accounts',
    description: 'Open compact account and currency display management.',
  },
  active: {
    defaultMessage: 'Active',
    description: 'Active account management tab.',
  },
  archived: {
    defaultMessage: 'Archived',
    description: 'Archived account management tab.',
  },
  currencies: {
    defaultMessage: 'Currencies',
    description: 'Asset presentation management tab.',
  },
  archive: {
    defaultMessage: 'Archive',
    description: 'Reversibly hide an account from new entry and the default sidebar.',
  },
  unarchive: {
    defaultMessage: 'Unarchive',
    description: 'Return an account to ordinary entry choices.',
  },
  identity: {
    defaultMessage: 'Accounting identity',
    description: 'Technical immutable asset identity disclosure.',
  },
  scope: {
    defaultMessage: 'Archived accounts remain in balances and history.',
    description: 'Explain that archived accounts remain in financial totals.',
  },
  balanceWarning: {
    defaultMessage: 'Archived accounts may retain a balance. Each exact balance is shown below.',
    description: 'Disclose nonzero archived positions in the management panel.',
  },
  archivedTotal: {
    defaultMessage: 'Archived ({count}): {balance}',
    description:
      'Exact archived-account contribution to this asset total; accounts are counted, currencies are never combined.',
  },
  allScope: {
    defaultMessage: 'Totals include active and archived accounts.',
    description: 'Scope of default journal all-account totals, independent of sidebar visibility.',
  },
});
export function assetDesignation(
  asset: Pick<AccountAsset, 'code' | 'short_designation' | 'display_name'>,
): string {
  return asset.short_designation ?? asset.display_name ?? asset.code;
}

/** Cancel older generations before reloading every cached view of this space. */
export async function refreshPersonalSetup(
  client: ReturnType<typeof useQueryClient>,
  spaceId: string,
) {
  await refreshSpaceQueries(client, spaceId);
}

export interface AccountBrowsingContext {
  detailId: string;
  grouping?: 'groups' | 'wallets';
  search: string;
  tab: 'active' | 'archived';
  sort: 'favorites' | 'name';
  favoritesOnly: boolean;
  walletExpansion?: { services: Record<string, boolean>; wallets: Record<string, boolean> };
}

export type AccountReturnState =
  { spaceId: string; context: AccountBrowsingContext; requested: boolean } | undefined;
export type AccountReturnAction =
  | { type: 'remember'; spaceId: string; context: AccountBrowsingContext }
  | { type: 'return' }
  | { type: 'clear' };
export function accountReturnReducer(
  state: AccountReturnState,
  action: AccountReturnAction,
): AccountReturnState {
  switch (action.type) {
    case 'remember':
      return { spaceId: action.spaceId, context: action.context, requested: false };
    case 'return':
      return state ? { ...state, requested: true } : undefined;
    case 'clear':
      return undefined;
  }
}
export function returningAccountContext(state: AccountReturnState, spaceId: string) {
  return state?.requested && state.spaceId === spaceId ? state.context : undefined;
}

export function PersonalSetup({
  space,
  onClose,
  onSaved,
  embedded = false,
  search: sharedSearch,
  onEdit,
  onCreate,
  onActiveChange,
  onPendingChange,
  highlightId,
  initialContext,
  restoreDetail = true,
  onRestoredDetail,
  onJournal,
}: {
  readonly embedded?: boolean;
  readonly search?: string;
  readonly onEdit?: (account: Account, context: AccountBrowsingContext) => void;
  readonly onCreate?: (group: AccountGroup | undefined, context: AccountBrowsingContext) => void;
  readonly onActiveChange?: (active: boolean) => void;
  readonly onPendingChange?: (pending: boolean) => void;
  readonly highlightId?: string | undefined;
  readonly initialContext?: AccountBrowsingContext | undefined;
  readonly restoreDetail?: boolean;
  readonly onRestoredDetail?: () => void;
  readonly onJournal?: (accountId: string, context: AccountBrowsingContext) => void;
  readonly space: Space;
  readonly onClose: () => void;
  readonly onSaved: () => Promise<void>;
}): ReactNode {
  const readOnly = useDemoReadOnly();
  const imports = usePluginEnabled(bundledApps.imports.id);
  const bankReview = useBankReview(space.id);
  const intl = useIntl();
  const money = useDisplayMoney();
  const client = useQueryClient();
  const t = (key: keyof typeof setupMessages) => intl.formatMessage(setupMessages[key]);
  const c = (key: keyof typeof common) => intl.formatMessage(common[key]);
  const [restoredContext] = useState(initialContext);
  const [tab, setTab] = useState<'active' | 'archived'>(restoredContext?.tab ?? 'active');
  const [sort, setSort] = useState<'favorites' | 'name'>(restoredContext?.sort ?? 'favorites');
  const [favoritesOnly, setFavoritesOnly] = useState(restoredContext?.favoritesOnly ?? false);
  const summary = useAccountGroupSummary(space);
  const [batch, setBatch] = useState(false);
  const [destinationGroup, setDestinationGroup] = useState<AccountGroup>('money');
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [saved, setSaved] = useState(false);
  const [selectedAccount, setSelectedAccount] = useState<Account>();
  const [localSearch, setSearch] = useState('');
  const search = sharedSearch ?? localSearch;
  const inventory = useAccountInventory(space.id);
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !restoreDetail || !restoredContext || !inventory.data) return;
    restored.current = true;
    // Restore through the same editor as a direct selection, including its refresh on save.
    const account = inventory.data.find((item) => item.id === restoredContext.detailId);
    if (account && onEdit) onEdit(account, restoredContext);
    else setSelectedAccount(account);
    onRestoredDetail?.();
  }, [restoredContext, restoreDetail, inventory.data, onEdit, onRestoredDetail]);
  const searching = search.trim().length > 0;
  const structure = useWalletCatalog(space.id, searching);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ run: () => Promise<unknown>; committed: boolean } | undefined>(
    undefined,
  );
  const lock = useRef(false);
  // An inventory refresh with the same IDs must not cancel an in-flight balance read.
  const accounts = useMemo(
    () => inventory.data?.filter((account) => account.archived === (tab === 'archived')),
    [inventory.data, tab],
  );
  const balanceIds = accounts?.map((account) => account.id) ?? [];
  // On return from the editor the cached inventory can predate the new account.
  const inventoryReady = inventory.isSuccess && inventory.isFetchedAfterMount;
  const query = useQuery({
    queryKey: spaceQueryKey(space.id, 'personal-setup', tab, balanceIds),
    retry: false,
    enabled: inventoryReady,
    queryFn: async ({ signal }) => {
      const balances = new Map<string, AccountBalance>();
      for (let offset = 0; offset < balanceIds.length; offset += 200) {
        const page = balanceIds.slice(offset, offset + 200);
        const r = await getAccountBalances(space.id, { account_ids: page.join(',') }, { signal });
        if (r.status !== 200) throw new Error('balances unavailable');
        for (const balance of r.data.balances) balances.set(balance.account_id, balance);
        if (page.some((id) => !balances.has(id))) throw new Error('account balance unavailable');
      }
      return balances;
    },
  });
  // An edit can change the opening balance or currency without changing the IDs.
  const balances =
    inventoryReady && query.isSuccess && query.isFetchedAfterMount ? query.data : undefined;
  const visibleAccounts = useMemo(() => {
    if (!accounts || !balances) return undefined;
    const rows = accounts.map((account) => ({ account, balance: balances.get(account.id)! }));
    if (!searching) return rows;
    if (!structure.data || !inventory.data) return undefined;
    const matches = searchWalletStructure(
      { ...structure.data, accounts: inventory.data, references: [] },
      search,
      intl.locale,
    );
    const ids = new Set(matches.accounts.map((account) => account.id));
    return rows.filter(({ account }) => ids.has(account.id));
  }, [accounts, balances, searching, search, structure.data, inventory.data, intl.locale]);
  const selectedRows =
    batch && selection.size
      ? (visibleAccounts ?? []).filter(
          ({ account }) => selection.has(account.id) && (!favoritesOnly || account.favorite),
        )
      : [];
  async function perform(run?: () => Promise<unknown>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    if (!attempt.current && run) attempt.current = { run, committed: false };
    try {
      const value = attempt.current;
      if (!value) return;
      if (!value.committed) {
        await value.run();
        value.committed = true;
      }
      await refreshPersonalSetup(client, space.id);
      await onSaved();
      attempt.current = undefined;
      setSelectedAccount(undefined);
      setSelection(new Set());
      setSaved(true);
    } catch (failure) {
      if (
        failure instanceof ApiProblem &&
        failure.status >= 400 &&
        failure.status < 500 &&
        failure.status !== 408 &&
        failure.status !== 429 &&
        failure.code !== 'idempotency_in_progress'
      ) {
        attempt.current = undefined;
      }
      if (batch) {
        await query.refetch();
        await summary.refetch();
      }
      setError(failure);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const [refreshRequested, setRefreshRequested] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  useEffect(() => {
    if (!refreshRequested || selectedAccount) return;
    setRefreshRequested(false);
    setRefreshFailed(false);
    setError(undefined);
    void refreshPersonalSetup(client, space.id)
      .then(onSaved)
      .catch((failure) => {
        setRefreshFailed(true);
        setError(failure);
      });
  }, [refreshRequested, selectedAccount, client, space.id, onSaved]);
  const disabled = busy || !!attempt.current;
  useEffect(() => {
    onActiveChange?.(!!selectedAccount || batch);
    return () => onActiveChange?.(false);
  }, [selectedAccount, batch, onActiveChange]);
  useEffect(() => {
    onPendingChange?.(disabled);
    return () => onPendingChange?.(false);
  }, [disabled, onPendingChange]);
  if (selectedAccount)
    return (
      <AccountEditor
        space={space}
        initialAccount={selectedAccount}
        embedded={embedded}
        onBack={() => setSelectedAccount(undefined)}
        onDone={() => {
          setSelectedAccount(undefined);
          setRefreshRequested(true);

          return Promise.resolve();
        }}
        onPendingChange={onPendingChange}
        {...(onJournal
          ? {
              onJournal: () =>
                onJournal(selectedAccount.id, {
                  detailId: selectedAccount.id,
                  search,
                  tab,
                  sort,
                  favoritesOnly,
                  grouping: 'groups',
                }),
            }
          : {})}
      />
    );
  return (
    <ManagementPage
      embedded={embedded}
      title={c('accounts')}
      onClose={onClose}
      canClose={!disabled}
      editor={false}
      onBack={() => {
        setSelectedAccount(undefined);
        setError(undefined);
      }}
    >
      <>
        {!readOnly ? (
          <nav
            className={styles['setupLinks']}
            aria-label={intl.formatMessage(accountToolsMessages.title)}
          >
            {onCreate ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  onCreate(undefined, {
                    detailId: '',
                    search,
                    tab,
                    sort,
                    favoritesOnly,
                    grouping: 'groups',
                  })
                }
              >
                {intl.formatMessage(accountToolsMessages.create)}
              </button>
            ) : (
              <Link to="/?view=setup&panel=create">
                {intl.formatMessage(accountToolsMessages.create)}
              </Link>
            )}
            {imports ? (
              <Link to="/?view=setup&panel=imports">
                {intl.formatMessage(accountToolsMessages.imports)}
              </Link>
            ) : null}
          </nav>
        ) : null}
        <div className={styles['filters']}>
          <div className={styles['accountVisibility']}>
            {(['active', 'archived'] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={tab === value}
                disabled={disabled}
                onClick={() => {
                  setTab(value);
                  setSelection(new Set());
                  setSelectedAccount(undefined);
                  setError(undefined);
                }}
              >
                {t(value)}
              </button>
            ))}
          </div>
          <label className={styles['accountOrder']}>
            {t('order')}
            <select
              disabled={disabled}
              value={sort}
              onChange={(event) => setSort(event.target.value as 'favorites' | 'name')}
            >
              <option value="favorites">{t('favoriteOrder')}</option>
              <option value="name">{t('nameOrder')}</option>
            </select>
          </label>
          <label className={styles['favoritesOnly']}>
            <input
              type="checkbox"
              disabled={disabled}
              checked={favoritesOnly}
              onChange={(event) => setFavoritesOnly(event.target.checked)}
            />
            {t('favorites')}
          </label>
        </div>
        {summary.data && !summary.isError ? (
          <AccountGroupTotals data={summary.data} />
        ) : summary.isPending ? (
          <p role="status">{intl.formatMessage(accountGroupMessages.loading)}</p>
        ) : (
          <p role="alert">
            {intl.formatMessage(accountGroupMessages.failed)}
            {
              // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Language-neutral layout spacing or separator.
              ' '
            }
            <button onClick={() => void summary.refetch()}>
              {intl.formatMessage(accountGroupMessages.retry)}
            </button>
          </p>
        )}
        {!readOnly ? (
          <button
            type="button"
            disabled={disabled}
            aria-expanded={batch}
            onClick={() => {
              setBatch(!batch);
              setSelection(new Set());
              setSaved(false);
            }}
          >
            {intl.formatMessage(accountGroupMessages.organize)}
          </button>
        ) : null}
        {batch ? (
          <fieldset disabled={disabled}>
            <p>{intl.formatMessage(accountGroupMessages.batchHint)}</p>
            <AccountGroupField
              value={destinationGroup}
              onChange={(value) => {
                setDestinationGroup(value);
                setSelection(new Set());
              }}
            />
            <p role="status">
              {intl.formatMessage(accountGroupMessages.selected, { count: selectedRows.length })}
            </p>
            <button
              type="button"
              disabled={!selectedRows.length || disabled}
              onClick={() => {
                const commands = selectedRows.map(({ account }) => ({
                  account,
                  key: crypto.randomUUID(),
                }));
                const completed = new Set<string>();
                void perform(async () => {
                  for (const { account, key } of commands) {
                    if (completed.has(account.id)) continue;
                    const result = await setAccountOrganization(
                      space.id,
                      account.id,
                      {
                        expected_version: account.version,
                        name: account.name,
                        group_name: account.group_name ?? null,
                        favorite: account.favorite ?? false,
                        account_group: destinationGroup,
                      },
                      { 'idempotency-key': key },
                    );
                    if (result.status !== 200) throw new Error('account organization unavailable');
                    completed.add(account.id);
                  }
                });
              }}
            >
              {intl.formatMessage(accountGroupMessages.apply)}
            </button>
          </fieldset>
        ) : null}
        {saved ? <p role="status">{intl.formatMessage(accountGroupMessages.done)}</p> : null}
        {sharedSearch === undefined ? (
          <label className={styles['field']}>
            <span className={styles['searchLabel']}> {t('searchAccounts')}</span>
            <input
              type="search"
              placeholder={t('searchAccounts')}
              value={search}
              maxLength={120}
              disabled={disabled}
              onChange={(event) => {
                setSearch(event.target.value);
                setSelection(new Set());
                setSelectedAccount(undefined);
              }}
            />
          </label>
        ) : null}

        {(!balances && !inventory.isError && !query.isError) ||
        (searching && structure.isPending) ? (
          <p role="status">{c('loading')}</p>
        ) : null}
        {inventory.isError || (searching && structure.isError) ? (
          <>
            <FormAlert
              message={problemMessage(problemCodeOf(inventory.error ?? structure.error))}
            />
            <button
              onClick={() =>
                void Promise.all([inventory.refetch(), ...(searching ? [structure.refetch()] : [])])
              }
            >
              {c('retry')}
            </button>
          </>
        ) : null}
        {query.isError ? (
          <>
            <FormAlert message={problemMessage(problemCodeOf(query.error))} />
            <button
              onClick={() => {
                void query.refetch();
              }}
            >
              {c('retry')}
            </button>
          </>
        ) : null}
        {accountGroups.map((group) => {
          const rows =
            visibleAccounts
              ?.filter(
                ({ account }) => groupOf(account) === group && (!favoritesOnly || account.favorite),
              )
              .sort(
                (a, b) =>
                  (sort === 'favorites'
                    ? Number(b.account.favorite) - Number(a.account.favorite)
                    : 0) ||
                  a.account.name.localeCompare(b.account.name, intl.locale) ||
                  a.account.id.localeCompare(b.account.id),
              ) ?? [];
          if (
            !rows.length &&
            (tab !== 'active' || searching || favoritesOnly || readOnly || !onCreate)
          )
            return null;
          const groupTotal = summary.isError
            ? undefined
            : summary.data?.groups.find((value) => value.account_group === group);
          const { count, total } = accountGroupHeading(
            groupTotal,
            rows.length,
            searching || favoritesOnly,
          );
          return (
            <GroupSection
              key={group}
              group={group}
              count={count}
              spaceId={space.id}
              reveal={
                Boolean(search) || batch || rows.some(({ account }) => account.id === highlightId)
              }
              total={
                total && summary.data ? (
                  <span>
                    {intl.formatMessage(
                      {
                        defaultMessage: '{amount}{complete, select, yes {} other { · {status}}}',
                        description:
                          'Account group amount with an explicit partial-valuation status when incomplete.',
                      },
                      {
                        amount: (
                          <bdi>
                            {groupMoney(
                              naturalGroupQuantity(group, total.subtotal),
                              summary.data.asset,
                              intl.locale,
                            )}
                          </bdi>
                        ),
                        complete: total.valuation_complete ? 'yes' : 'no',
                        status: intl.formatMessage(accountGroupMessages.partial),
                      },
                    )}
                  </span>
                ) : undefined
              }
            >
              {!readOnly && onCreate && tab === 'active' && !batch ? (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    onCreate(group, {
                      detailId: '',
                      search,
                      tab,
                      sort,
                      favoritesOnly,
                      grouping: 'groups',
                    })
                  }
                >
                  {intl.formatMessage(accountToolsMessages.create)}
                </button>
              ) : null}
              {rows.map(({ account, balance }) => (
                <div
                  className={styles['managementRow']}
                  key={account.id}
                  data-highlighted={account.id === highlightId || undefined}
                >
                  {batch ? (
                    <input
                      type="checkbox"
                      aria-label={intl.formatMessage(accountGroupMessages.select, {
                        name: account.name,
                      })}
                      checked={selection.has(account.id)}
                      disabled={
                        disabled ||
                        (account.accounting_role === 'liability') !==
                          (destinationGroup === 'liabilities')
                      }
                      onChange={(event) =>
                        setSelection((previous) => {
                          const next = new Set(previous);
                          if (event.target.checked) next.add(account.id);
                          else next.delete(account.id);
                          return next;
                        })
                      }
                    />
                  ) : null}
                  <div className={styles['managementName']}>
                    <ServiceIcon name={account.name} url={account.icon_url} />
                    <bdi title={account.name}>{account.name}</bdi>
                    {account.group_name ? <bdi>{account.group_name}</bdi> : null}
                    {account.favorite ? <span>{t('favorite')}</span> : null}
                    {bankReview.data
                      ?.filter((s) => s.account_id === account.id)
                      .map((source) => (
                        <BankBalanceStatus
                          key={source.id}
                          source={source}
                          timezone={space.timezone}
                        />
                      ))}
                  </div>
                  <strong>
                    <bdi>
                      {money(
                        balance.presentation === 'amount_owed'
                          ? balance.natural_quantity
                          : balance.quantity,
                        balance.asset,
                        intl.locale,
                      )}
                    </bdi>
                    <AccountGroupContext account={account} quantity={balance.quantity} />
                  </strong>
                  {!readOnly ? (
                    <div className={styles['managementActions']}>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() =>
                          onEdit
                            ? onEdit(account, {
                                detailId: account.id,
                                search,
                                tab,
                                sort,
                                favoritesOnly,
                                grouping: 'groups',
                              })
                            : setSelectedAccount(account)
                        }
                      >
                        {t('organize')}
                      </button>
                    </div>
                  ) : null}
                </div>
              ))}
            </GroupSection>
          );
        })}
      </>
      {error ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(error))} />
          {refreshFailed ? (
            <button disabled={busy} onClick={() => setRefreshRequested(true)}>
              {c('retry')}
            </button>
          ) : null}
          {attempt.current ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void perform();
              }}
            >
              {c('retry')}
            </button>
          ) : null}
        </>
      ) : null}
    </ManagementPage>
  );
}
