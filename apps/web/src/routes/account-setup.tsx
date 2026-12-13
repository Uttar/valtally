import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { ApiProblem } from '../api/http.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { AccountGroupField, type AccountGroup } from './account-groups.js';
import { useWalletCatalog } from './use-wallet-structure.js';
import {
  AccountPlacementField,
  useAccountPlacement,
  type AccountParent,
  type ParentEditor,
} from './account-placement.js';
import { WalletManagement } from './wallet-management.js';
import { walletMessages } from './wallet-messages.js';
import { CurrencySelect, useAccountCurrencies } from './currency-catalog.js';
import { assetDesignation, refreshPersonalSetup } from './personal-setup.js';
import { Link } from 'react-router';
import {
  listAccounts,
  createAccount,
  createWalletAccount,
  useGetAccount,
  useListAccounts,
  type Account,
  type CreateAccountBody,
  type CreateAccountBodyAssetPolicyAsset,
  type Space,
} from '../api/generated/valtally.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf, rejectedFields } from '../auth/session.js';
import styles from '../styles/form.module.css';
import { ChoiceField, FormAlert, SubmitButton, TextField } from './credential-form.js';
import { OpeningBalance } from './opening-balance.js';
import { QuickEntry } from './quick-entry.js';
import { messages as workspaceMessages } from './workspace-messages.js';
import workspaceStyles from './workspace.module.css';

const messages = defineMessages({
  another: {
    defaultMessage: 'Create another account',
    description: 'Begin a deliberate blank account creation draft after a known success.',
  },
  committed: {
    defaultMessage: 'Account created. Updating the account list…',
    description: 'Creation has committed; only reads can be retried.',
  },
  additional: {
    defaultMessage: 'Additional settings',
    description: 'Optional account type settings; the group determines its financial role.',
  },
  structureTitle: {
    defaultMessage: 'Account structure',
    description: 'Heading above the account list and account creation controls.',
  },
  structureLede: {
    defaultMessage:
      'Review the accounts in this space, open one account’s balance and transaction tools, or add an exact single-asset account.',
    description: 'Explanation of the account structure and its selected-account finance panel.',
  },
  accountsTitle: {
    defaultMessage: 'Accounts',
    description: 'Heading above the paged list of accounts.',
  },
  accountsLoading: {
    defaultMessage: 'Loading accounts…',
    description: 'Status shown while the first page of accounts is loading.',
  },
  accountsEmpty: {
    defaultMessage: 'No accounts yet.',
    description: 'Status shown when the financial space has no accounts.',
  },
  retryAccounts: {
    defaultMessage: 'Try loading accounts again',
    description: 'Button that retries the first account page after a read failure.',
  },
  loadMore: {
    defaultMessage: 'Load more accounts',
    description: 'Button that loads the next bounded account page.',
  },
  openingAndBalance: {
    defaultMessage: 'Balance and transactions',
    description:
      'Button that opens balance, opening, and categorized transactions for one account.',
  },
  loadingMore: {
    defaultMessage: 'Loading more accounts…',
    description: 'Button label while the next bounded account page is loading.',
  },
  createTitle: {
    defaultMessage: 'Create account',
    description: 'Heading above the exact account creation form.',
  },
  createLede: {
    defaultMessage:
      'Cash and bank accounts are assets. A generic account can be an asset or a liability.',
    description: 'Explanation of the truthful account type and role choices.',
  },
  name: {
    defaultMessage: 'Account name',
    description: 'Label for the user-provided account name.',
  },
  nameError: {
    defaultMessage: 'Give the account a name of up to 80 characters.',
    description: 'Error shown when an account name is empty or too long.',
  },
  accountType: {
    defaultMessage: 'Account type',
    description: 'Label for choosing generic, cash, or bank account.',
  },
  accountTypeError: {
    defaultMessage: 'Choose generic, cash, or bank account.',
    description: 'Error shown when the account type is not supported.',
  },
  generic: {
    defaultMessage: 'Generic account',
    description: 'Generic account choice and display name.',
  },
  cash: {
    defaultMessage: 'Cash',
    description: 'Cash account choice and display name.',
  },
  bank: {
    defaultMessage: 'Bank account',
    description: 'Bank account choice and display name.',
  },
  accountingRole: {
    defaultMessage: 'Accounting role',
    description: 'Label for the role of a generic account.',
  },
  accountingRoleError: {
    defaultMessage: 'Choose asset or liability.',
    description: 'Error shown when a generic account role is not supported.',
  },
  assetRole: {
    defaultMessage: 'Asset',
    description: 'Localized display name of the asset accounting role.',
  },
  liabilityRole: {
    defaultMessage: 'Liability',
    description: 'Localized display name of the liability accounting role.',
  },
  accountAsset: {
    defaultMessage: 'Account asset',
    description: 'Label naming the exact asset bound to the account.',
  },
  submit: {
    defaultMessage: 'Create account',
    description: 'Button that creates an exact account.',
  },
  reading: {
    defaultMessage: 'Reading the saved account…',
    description: 'Status shown while the UI reads the newly created account back.',
  },
  retryRead: {
    defaultMessage: 'Reload account',
    description: 'Button that retries reading an account after a transient failure.',
  },
  saved: {
    defaultMessage: 'Account created',
    description: 'Heading above the account read back from the server.',
  },
  savedStatus: {
    defaultMessage: 'The account was created, verified and added to the account structure.',
    description: 'Accessible confirmation after account creation, read-back, and list refresh.',
  },
  type: {
    defaultMessage: 'Type',
    description: 'Label of an account type summary row.',
  },
  role: {
    defaultMessage: 'Accounting role',
    description: 'Label of an account role summary row.',
  },
  normalBalance: {
    defaultMessage: 'Normal balance',
    description: 'Label of the normal balance derived from the account role.',
  },
  debit: {
    defaultMessage: 'Debit',
    description: 'Localized display name of a debit normal balance.',
  },
  credit: {
    defaultMessage: 'Credit',
    description: 'Localized display name of a credit normal balance.',
  },
  policy: {
    defaultMessage: 'Asset policy',
    description: 'Label of an account asset policy summary row.',
  },
  singleAsset: {
    defaultMessage: 'Single asset',
    description: 'Localized display name of a single-asset account policy.',
  },
  sign: {
    defaultMessage: 'Posting sign',
    description: 'Label of an account posting sign convention summary row.',
  },
  debitPositive: {
    defaultMessage: 'Debit-positive',
    description: 'Localized display name of the debit-positive posting convention.',
  },
  storedPrecision: {
    defaultMessage: 'Stored precision',
    description: 'Label of the exact decimal precision carried by the account asset.',
  },
  storedPrecisionValue: {
    defaultMessage:
      '{places, plural, one {# stored decimal place} other {# stored decimal places}}',
    description: 'Exact number of decimal places carried by an account asset.',
  },
  displayPrecision: {
    defaultMessage: 'Display precision',
    description: 'Label of the display precision used for the account asset.',
  },
  displayPrecisionValue: {
    defaultMessage:
      '{places, plural, one {# displayed decimal place} other {# displayed decimal places}}',
    description: 'Exact number of decimal places displayed for an account asset.',
  },
});

type AccountType = 'generic' | 'cash' | 'bank';
type AccountingRole = 'asset' | 'liability';

interface Attempt {
  readonly digest: string;
  readonly key: string;
}

type PageRefreshState = 'idle' | 'pending' | 'failed';

function roleLabel(account: Account, intl: ReturnType<typeof useIntl>): string {
  return intl.formatMessage(
    account.accounting_role === 'asset' ? messages.assetRole : messages.liabilityRole,
  );
}

function accountBody(
  asset: CreateAccountBodyAssetPolicyAsset,
  name: string,
  accountType: AccountType,
  accountingRole: AccountingRole,
  accountGroup: AccountGroup,
): CreateAccountBody {
  return {
    name,
    account_group: accountGroup,
    account_type: accountGroup === 'liabilities' ? 'generic' : accountType,
    accounting_role: accountingRole,
    asset_policy: {
      kind: 'single_asset',
      asset,
    },
  };
}

function appendUnique(existing: readonly Account[], incoming: readonly Account[]): Account[] {
  const byId = new Map(existing.map((account) => [account.id, account]));
  for (const account of incoming) byId.set(account.id, account);
  return [...byId.values()];
}

function AccountListSection({
  accounts,
  awaitingFirstPage,
  canLoadMore,
  error,
  firstPageLoaded,
  firstPageRefreshFailed,
  loadingMore,
  onLoadMore,
  onOpenAccount,
  onRetryFirstPage,
}: {
  readonly accounts: readonly Account[];
  readonly awaitingFirstPage: boolean;
  readonly canLoadMore: boolean;
  readonly error: unknown;
  readonly firstPageLoaded: boolean;
  readonly firstPageRefreshFailed: boolean;
  readonly loadingMore: boolean;
  readonly onLoadMore: () => void;
  readonly onOpenAccount: (account: Account) => void;
  readonly onRetryFirstPage: () => void;
}): ReactNode {
  const intl = useIntl();
  return (
    <section aria-labelledby="accounts-title" className={styles['accountSection']}>
      <h3 id="accounts-title">{intl.formatMessage(messages.accountsTitle)}</h3>
      {error === null ? null : <FormAlert message={problemMessage(problemCodeOf(error))} />}
      {awaitingFirstPage ? (
        <p role="status">{intl.formatMessage(messages.accountsLoading)}</p>
      ) : !firstPageLoaded ? (
        <button className={styles['submit']} type="button" onClick={onRetryFirstPage}>
          {intl.formatMessage(messages.retryAccounts)}
        </button>
      ) : accounts.length === 0 ? (
        <p role="status">{intl.formatMessage(messages.accountsEmpty)}</p>
      ) : (
        <ul className={`${styles['accountList']} ${workspaceStyles['setupAccountList']}`}>
          {accounts.map((account) => (
            <li className={styles['accountItem']} key={account.id}>
              <article aria-labelledby={`account-${account.id}`}>
                <h4 className={styles['accountName']} id={`account-${account.id}`}>
                  <bdi dir="auto">{account.name}</bdi>
                </h4>
                <span>
                  <bdi>{assetDesignation(account.asset_policy.asset)}</bdi>
                  {
                    // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Decorative glyph; surrounding content and accessible labels are localized.
                    ' ·'
                  }
                  {
                    // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Language-neutral layout spacing or separator.
                    ' '
                  }
                  {roleLabel(account, intl)}
                </span>
                <button
                  className={styles['submit']}
                  type="button"
                  onClick={() => onOpenAccount(account)}
                >
                  {intl.formatMessage(messages.openingAndBalance)}
                </button>
              </article>
            </li>
          ))}
        </ul>
      )}
      {firstPageRefreshFailed ? (
        <button className={styles['submit']} type="button" onClick={onRetryFirstPage}>
          {intl.formatMessage(messages.retryAccounts)}
        </button>
      ) : null}
      {canLoadMore ? (
        <button
          className={styles['submit']}
          type="button"
          disabled={loadingMore}
          onClick={onLoadMore}
        >
          {intl.formatMessage(loadingMore ? messages.loadingMore : messages.loadMore)}
        </button>
      ) : null}
    </section>
  );
}

function CreateAccountSection({
  account,
  busy,
  locked = false,
  invalidPlacement,
  createdId,
  name,
  accountGroup,
  accountType,
  onAccountTypeChange,
  onAccountGroupChange,
  onNameChange,
  onRetryRead,
  onSubmit,
  problem,
  readError,
  readPending,
  rejected,
  currency,
  currencies,
  onCurrencyChange,
  placement,
}: {
  readonly placement: ReactNode;
  readonly account: Account | undefined;
  readonly busy: boolean;
  readonly locked?: boolean;
  readonly invalidPlacement: boolean;
  readonly createdId: string | undefined;
  readonly name: string;
  readonly accountType: AccountType;
  readonly onAccountTypeChange: (value: AccountType) => void;
  readonly accountGroup: AccountGroup;
  readonly onAccountGroupChange: (value: AccountGroup) => void;
  readonly onNameChange: (value: string) => void;
  readonly onRetryRead: () => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  readonly problem: unknown;
  readonly readError: unknown;
  readonly readPending: boolean;
  readonly rejected: readonly string[];
  readonly currency: string;
  readonly currencies: ReturnType<typeof useAccountCurrencies>;
  readonly onCurrencyChange: (value: string) => void;
}): ReactNode {
  const intl = useIntl();
  return (
    <section aria-labelledby="create-account-title" className={styles['accountSection']}>
      <h3 id="create-account-title">{intl.formatMessage(messages.createTitle)}</h3>

      {problem === null ? null : <FormAlert message={problemMessage(problemCodeOf(problem))} />}
      <form name="account" onSubmit={onSubmit} noValidate>
        <fieldset disabled={busy || locked}>
          <TextField
            name="name"
            label={messages.name}
            value={name}
            direction="auto"
            onChange={onNameChange}
            invalid={rejected.includes('name')}
            errorMessage={messages.nameError}
          />
          <AccountGroupField value={accountGroup} onChange={onAccountGroupChange} disabled={busy} />
          {placement}
          {accountGroup !== 'liabilities' ? (
            <details>
              <summary>{intl.formatMessage(messages.additional)}</summary>
              <ChoiceField
                name="account_type"
                label={messages.accountType}
                value={accountType}
                options={[
                  { value: 'generic', label: intl.formatMessage(messages.generic) },
                  { value: 'cash', label: intl.formatMessage(messages.cash) },
                  { value: 'bank', label: intl.formatMessage(messages.bank) },
                ]}
                onChange={(value) => onAccountTypeChange(value as AccountType)}
                invalid={rejected.includes('account_type')}
                errorMessage={messages.accountTypeError}
              />
            </details>
          ) : null}
          <CurrencySelect
            query={currencies}
            value={currency}
            onChange={onCurrencyChange}
            disabled={busy}
          />
        </fieldset>
        <SubmitButton
          label={messages.submit}
          busy={busy || !currencies.data || currencies.isError || locked || invalidPlacement}
        />
      </form>
      {createdId !== undefined && account === undefined && readError === null ? (
        <p role="status">{intl.formatMessage(messages.reading)}</p>
      ) : null}
      {createdId !== undefined && readError !== null ? (
        <button
          className={styles['submit']}
          type="button"
          disabled={readPending}
          onClick={onRetryRead}
        >
          {intl.formatMessage(messages.retryRead)}
        </button>
      ) : null}
    </section>
  );
}

export function AccountSetup({
  space,
  ref,
  section = 'accounts',
  onCreated,
  onPendingChange,
  onContextChange,
  initialParent,
  initialGroup,
}: {
  readonly onContextChange?: (active: boolean) => void;
  readonly initialParent?: AccountParent | undefined;
  readonly initialGroup?: AccountGroup | undefined;
  readonly section?: 'accounts' | 'create';
  readonly onCreated?: (account: Account) => void;
  readonly onPendingChange?: ((pending: boolean) => void) | undefined;
  readonly space: Space;
  readonly ref?: Ref<{ resetImportPages(): Promise<void> }>;
}): ReactNode {
  const intl = useIntl();
  const create = useMutation({
    mutationFn: ({
      data,
      parent,
      key,
    }: {
      data: CreateAccountBody;
      parent: AccountParent | undefined;
      key: string;
    }) =>
      parent?.kind === 'wallet'
        ? createWalletAccount(space.id, parent.id, data, { 'idempotency-key': key })
        : createAccount(
            space.id,
            { ...data, ...(parent ? { service_id: parent.id } : {}) },
            { 'idempotency-key': key },
          ),
  });
  const creationLock = useRef(false);
  const inFlight = useRef(false);
  const structure = useWalletCatalog(space.id);
  const [parent, setParent] = useState(initialParent);
  const placement = useAccountPlacement(structure.data, parent);
  const [context, setContext] = useState<ParentEditor>();
  useEffect(() => {
    onContextChange?.(!!context);
    return () => onContextChange?.(false);
  }, [context, onContextChange]);
  const client = useQueryClient();
  const currencies = useAccountCurrencies(space.id);
  const [currency, setCurrency] = useState(space.base_asset.id);
  const [currencyAsset, setCurrencyAsset] = useState<CreateAccountBodyAssetPolicyAsset>({
    id: space.base_asset.id,
  });
  const firstPage = useListAccounts(space.id, { limit: '200' });
  const [name, setName] = useState('');
  const [accountType, setAccountType] = useState<AccountType>('bank');
  const [accountGroup, setAccountGroup] = useState<AccountGroup>(initialGroup ?? 'money');
  const accountingRole: AccountingRole = accountGroup === 'liabilities' ? 'liability' : 'asset';
  const [createdId, setCreatedId] = useState<string | undefined>();
  const [followingAccounts, setFollowingAccounts] = useState<readonly Account[]>([]);
  const [followingCursor, setFollowingCursor] = useState<string | null | undefined>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [pageRefreshState, setPageRefreshState] = useState<PageRefreshState>('idle');
  const [refreshedId, setRefreshedId] = useState<string | undefined>();
  const [selectedAccount, setSelectedAccount] = useState<Account | undefined>();
  const listGeneration = useRef(0);
  const pendingPage = useRef<Promise<void> | undefined>(undefined);
  const [entryAccount, setEntryAccount] = useState<string>();
  useImperativeHandle(ref, () => ({
    async resetImportPages() {
      listGeneration.current++;
      setFollowingAccounts([]);
      setFollowingCursor(undefined);
      setLoadingMore(false);
      setLoadError(null);
      pageRefreshStateRef.current = 'idle';
      setPageRefreshState('idle');
      await pendingPage.current?.catch(() => undefined);
    },
  }));
  const pageRefreshStateRef = useRef<PageRefreshState>('idle');
  const attempt = useRef<Attempt | undefined>(undefined);
  const pendingCreation =
    create.isPending ||
    (!!attempt.current &&
      create.isError &&
      (!(create.error instanceof ApiProblem) ||
        create.error.status >= 500 ||
        [408, 429].includes(create.error.status) ||
        create.error.code === 'idempotency_in_progress'));
  useEffect(() => {
    onPendingChange?.(pendingCreation);
  }, [pendingCreation, onPendingChange]);
  const read = useGetAccount(space.id, createdId ?? '', {
    query: { enabled: createdId !== undefined },
  });

  const account = read.data?.status === 200 ? read.data.data : undefined;
  const first = firstPage.data?.status === 200 ? firstPage.data.data : undefined;
  const accounts = appendUnique(first?.accounts ?? [], followingAccounts);
  const nextCursor = followingCursor === undefined ? first?.next_cursor : followingCursor;
  const accountId = account?.id;
  const returnedAccount = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (account && onCreated && returnedAccount.current !== account.id) {
      returnedAccount.current = account.id;
      onCreated(account);
    }
  }, [account, onCreated]);
  const refetchFirstPage = firstPage.refetch;

  const refreshFirstPage = useCallback(async () => {
    const generation = ++listGeneration.current;
    pageRefreshStateRef.current = 'pending';
    setPageRefreshState('pending');
    setFollowingAccounts([]);
    setFollowingCursor(undefined);
    setLoadingMore(false);
    setLoadError(null);
    const result = await refetchFirstPage();
    if (generation === listGeneration.current) {
      const nextState: PageRefreshState = result.isSuccess ? 'idle' : 'failed';
      pageRefreshStateRef.current = nextState;
      setPageRefreshState(nextState);
      if (result.isSuccess && accountId !== undefined) setRefreshedId(accountId);
    }
    return result;
  }, [accountId, refetchFirstPage]);

  useEffect(() => {
    if (accountId === undefined || refreshedId === accountId) return;
    void refreshFirstPage();
  }, [accountId, refreshFirstPage, refreshedId]);

  const submit = (event?: FormEvent<HTMLFormElement>): void => {
    event?.preventDefault();
    if (
      inFlight.current ||
      creationLock.current ||
      createdId ||
      create.isPending ||
      currencies.isError ||
      !structure.data ||
      structure.isError
    )
      return;
    if (!currencies.data || (placement.invalid && !pendingCreation)) return;
    const data = accountBody(currencyAsset, name, accountType, accountingRole, accountGroup);
    const digest = JSON.stringify({ data, parent });
    if (pendingCreation && attempt.current?.digest !== digest) return;
    if (attempt.current?.digest !== digest) {
      attempt.current = { digest, key: globalThis.crypto.randomUUID() };
    }
    const key = attempt.current.key;
    inFlight.current = true;
    create.mutate(
      {
        data,
        parent,
        key,
      },
      {
        onSuccess: (created) => {
          if (created.status === 201) {
            creationLock.current = true;
            attempt.current = undefined;
            setName('');
            setCreatedId(created.data.account_id);
            void client.invalidateQueries({
              queryKey: spaceQueryKey(space.id, 'account-currencies'),
            });
          }
        },
        onSettled: () => {
          inFlight.current = false;
        },
        onError: (error) => {
          if (
            error instanceof ApiProblem &&
            error.status >= 400 &&
            error.status < 500 &&
            ![408, 429].includes(error.status) &&
            error.code !== 'idempotency_in_progress'
          )
            attempt.current = undefined;
        },
      },
    );
  };

  const loadNextPage = async (): Promise<void> => {
    if (
      pageRefreshStateRef.current !== 'idle' ||
      nextCursor === null ||
      nextCursor === undefined ||
      loadingMore
    )
      return;
    setLoadingMore(true);
    setLoadError(null);
    const generation = listGeneration.current;
    try {
      const response = await listAccounts(space.id, { cursor: nextCursor, limit: '200' });
      if (response.status === 200 && generation === listGeneration.current) {
        setFollowingAccounts((current) => appendUnique(current, response.data.accounts));
        setFollowingCursor(response.data.next_cursor);
      }
    } catch (error) {
      if (generation === listGeneration.current) setLoadError(error);
    } finally {
      if (generation === listGeneration.current) setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (attempt.current || !currency.startsWith('currency:')) return;
    const code = currency.slice('currency:'.length);
    const saved = currencies.data?.find((choice) => choice.code === code);
    if (saved && saved.value !== currency) {
      setCurrency(saved.value);
      setCurrencyAsset(saved.asset);
    }
  }, [currency, currencies.data]);

  const rejected = rejectedFields(create.error);

  return (
    <section aria-labelledby="account-structure-title" className={styles['accountStructure']}>
      <h2 id="account-structure-title" className={workspaceStyles['searchLabel']}>
        {intl.formatMessage(messages.structureTitle)}
      </h2>
      <div hidden={section !== 'accounts'}>
        <AccountListSection
          accounts={accounts}
          awaitingFirstPage={first === undefined && firstPage.isPending}
          canLoadMore={
            pageRefreshState === 'idle' && nextCursor !== null && nextCursor !== undefined
          }
          error={firstPage.error ?? loadError}
          firstPageLoaded={first !== undefined}
          firstPageRefreshFailed={pageRefreshState === 'failed'}
          loadingMore={loadingMore}
          onLoadMore={() => {
            pendingPage.current = loadNextPage();
          }}
          onOpenAccount={setSelectedAccount}
          onRetryFirstPage={() => void refreshFirstPage()}
        />

        {selectedAccount === undefined ? null : (
          <div key={selectedAccount.id}>
            <OpeningBalance account={selectedAccount} space={space} />
            <button type="button" onClick={() => setEntryAccount(selectedAccount.id)}>
              {intl.formatMessage(workspaceMessages.add)}
            </button>
            <Link to="/">{intl.formatMessage(workspaceMessages.journal)}</Link>
          </div>
        )}
      </div>
      {entryAccount ? (
        <QuickEntry
          space={space}
          initialAccountId={entryAccount}
          onClose={() => setEntryAccount(undefined)}
          onSaved={async () => {
            await refreshPersonalSetup(client, space.id);
          }}
        />
      ) : null}
      <div hidden={section !== 'create' || !!context}>
        {createdId ? (
          <>
            <p role="status">{intl.formatMessage(messages.committed)}</p>
            {!account && read.error ? (
              <>
                <FormAlert message={problemMessage(problemCodeOf(read.error))} />
                <button disabled={read.isFetching} onClick={() => void read.refetch()}>
                  {intl.formatMessage(messages.retryRead)}
                </button>
              </>
            ) : !account ? (
              <p role="status">{intl.formatMessage(messages.reading)}</p>
            ) : (
              <button
                type="button"
                onClick={() => {
                  creationLock.current = false;
                  setCreatedId(undefined);
                  setName('');
                  setAccountType('bank');
                  setAccountGroup(initialGroup ?? 'money');
                  setCurrency(space.base_asset.id);
                  setCurrencyAsset({ id: space.base_asset.id });
                  create.reset();
                }}
              >
                {intl.formatMessage(messages.another)}
              </button>
            )}
          </>
        ) : (
          <CreateAccountSection
            placement={
              <>
                <AccountPlacementField
                  name="create-account-wallet"
                  placement={placement}
                  onChange={setParent}
                  onEdit={setContext}
                  disabled={pendingCreation || !structure.data || structure.isError}
                />
                {structure.isError ? (
                  <>
                    <FormAlert message={problemMessage(problemCodeOf(structure.error))} />
                    <button type="button" onClick={() => void structure.refetch()}>
                      {intl.formatMessage(workspaceMessages.retry)}
                    </button>
                  </>
                ) : null}
              </>
            }
            account={account}
            busy={create.isPending}
            invalidPlacement={placement.invalid}
            locked={pendingCreation || !structure.data || structure.isError}
            createdId={createdId}
            name={name}
            accountGroup={accountGroup}
            accountType={accountType}
            onAccountTypeChange={setAccountType}
            onAccountGroupChange={(value) => {
              setAccountGroup(value);
              if (value === 'liabilities') setAccountType('generic');
            }}
            onNameChange={setName}
            onRetryRead={() => void read.refetch()}
            onSubmit={submit}
            problem={create.error ?? read.error}
            readError={read.error}
            readPending={read.isFetching}
            rejected={rejected}
            currency={currency}
            currencies={currencies}
            onCurrencyChange={(value) => {
              const choice = currencies.data?.find((choice) => choice.value === value);
              if (choice) {
                setCurrency(value);
                setCurrencyAsset(choice.asset);
              }
            }}
          />
        )}
        {!createdId && create.isError && pendingCreation ? (
          <button type="button" disabled={create.isPending} onClick={() => submit()}>
            {intl.formatMessage(workspaceMessages.retry)}
          </button>
        ) : null}
      </div>
      {context ? (
        <WalletManagement
          key={context.id}
          space={space}
          embedded
          initialEditor={context}
          backLabel={intl.formatMessage(walletMessages.backToAccount)}
          onClose={() => setContext(undefined)}
          onExit={() => setContext(undefined)}
          onPendingChange={onPendingChange}
          onSaved={async () => {
            await refreshPersonalSetup(client, space.id);
          }}
          onCompleted={async () => {
            const r = await structure.refetch();
            if (r.error) throw r.error;
            setParent({ kind: context.kind, id: context.id });
            setContext(undefined);
          }}
        />
      ) : null}
    </section>
  );
}
