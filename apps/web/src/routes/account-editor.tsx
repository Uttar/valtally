import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { Link } from 'react-router';
import {
  deleteUnusedAccount,
  getAccount,
  getAccountEditability,
  getWalletOwners,
  setAccountArchived,
  setAccountOrganization,
  type Account,
  type Space,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { AccountGroupField, groupOf } from './account-groups.js';
import { AccountFinancialReview, financialSetupMessages } from './account-financial-review.js';
import { AccountOpeningFields, type AccountOpeningHandle } from './account-opening-fields.js';
import { CurrencySelect, useAccountCurrencies } from './currency-catalog.js';
import { FormAlert } from './credential-form.js';
import { householdMessages, useHousehold } from './household-fields.js';
import { ManagementPage } from './management-page.js';
import { OwnershipSettings } from './ownership-settings.js';
import { assetDesignation, refreshPersonalSetup, setupMessages } from './personal-setup.js';
import { WalletManagement } from './wallet-management.js';
import { walletMessages } from './wallet-messages.js';
import {
  AccountPlacementField,
  useAccountPlacement,
  accountParent,
  type AccountParent,
  type ParentEditor,
} from './account-placement.js';
import { useWalletCatalog, useAccountInventory } from './use-wallet-structure.js';
import { messages as common } from './workspace-messages.js';
import styles from './workspace.module.css';
import layout from './account-editor.module.css';

export const accountEditorMessages = defineMessages({
  collision: {
    defaultMessage:
      'This wallet already has an account with this currency and role, including archived accounts. Choose another wallet or currency.',
    description: 'Explain wallet asset-role uniqueness before saving account placement.',
  },
  inherited: {
    defaultMessage: 'Owners are inherited from “{wallet}”.',
    description: 'Explain current wallet account ownership.',
  },
  advanced: {
    defaultMessage: 'Additional settings',
    description: 'Optional account labels and notes.',
  },
  history: {
    defaultMessage:
      'This account has retained history. Its currency cannot be changed; archive it if you no longer need it.',
    description:
      'Explain correction and deletion being blocked by historical use, including zero balances.',
  },
  linked: {
    defaultMessage:
      'This account is linked to banking, an import, a debt or a schedule. Its currency and identity must be retained.',
    description: 'Explain why a linked account cannot be corrected or deleted.',
  },
  ownersBlock: {
    defaultMessage:
      'This account has its own owners. To attach it, explicitly clear and save those owners below. It will then inherit the wallet’s owners.',
    description: 'Ownership conversion is explicit and blocks wallet assignment until saved.',
  },
  inherit: {
    defaultMessage: 'Owners after saving: {owners}. Wallet accounts inherit their wallet’s owners.',
    description: 'Explain the chosen wallet ownership before attachment or moving.',
  },
  noOwners: {
    defaultMessage: 'No assigned owners',
    description: 'Wallet ownership summary with no people selected.',
  },
  delete: {
    defaultMessage: 'Delete unused account',
    description: 'Start confirmation to permanently remove an unused ordinary account.',
  },
  confirm: {
    defaultMessage:
      'Delete “{name}”? It will disappear from the account lists and cannot be restored. Accounts with history or linked data cannot be deleted.',
    description: 'Confirmation of unused account logical deletion.',
  },
  confirmed: {
    defaultMessage: 'Delete this account',
    description: 'Explicit confirmation button for unused account deletion.',
  },
  lifecycle: {
    defaultMessage: 'Archive or delete account',
    description: 'Account lifecycle actions, separate from ownership settings.',
  },
  archiveHint: {
    defaultMessage: 'Archived accounts stay in balances and history.',
    description: 'Explain the financial scope of archiving an account.',
  },
  archiveConfirm: {
    defaultMessage:
      'Archive “{name}”? It will remain in balances and history. Unsaved account changes will not be saved.',
    description: 'Confirm account archiving and explain unsaved draft behavior.',
  },
  unarchiveConfirm: {
    defaultMessage: 'Unarchive “{name}”? Unsaved account changes will not be saved.',
    description: 'Confirm account restoration and explain unsaved draft behavior.',
  },
  deletionHistory: {
    defaultMessage:
      'This account cannot be deleted because it has history. An opening balance also creates history; setting it back to zero does not remove that history. You can archive the account instead.',
    description:
      'Explain retained ledger history, including opening balances, as an account deletion blocker.',
  },
  deletionLinked: {
    defaultMessage:
      'This account cannot be deleted while it is linked to other records. Review its banking, import, debt or schedule links, or archive it instead.',
    description: 'Explain linked records as an account deletion blocker.',
  },
  saveBeforeJournal: {
    defaultMessage: 'Save or discard your changes before opening transactions.',
    description:
      'Explain why account navigation is disabled while the account form has unsaved changes.',
  },
  saved: {
    defaultMessage: 'Account saved. Updating the account lists…',
    description: 'Known successful mutation while refreshing reads; the form has been retired.',
  },
});

/** Shared account editor for both grouping views, with one atomic configuration save. */
export function AccountEditor({
  space,
  initialAccount,
  initialParent,
  embedded = false,
  onBack,
  onDone,
  onPendingChange,
  onJournal,
}: {
  space: Space;
  initialAccount: Account;
  initialParent?: AccountParent | undefined;
  embedded?: boolean;
  onBack: () => void;
  onDone: () => Promise<void>;
  onPendingChange?: ((pending: boolean) => void) | undefined;
  onJournal?: (() => void) | undefined;
}) {
  const intl = useIntl(),
    client = useQueryClient();
  const t = (key: keyof typeof accountEditorMessages) =>
    intl.formatMessage(accountEditorMessages[key]);
  const s = (key: keyof typeof setupMessages) => intl.formatMessage(setupMessages[key]);
  const [account, setAccount] = useState(initialAccount);
  const [name, setName] = useState(account.name);
  const [group, setGroup] = useState(groupOf(account));
  const [label, setLabel] = useState(account.group_name ?? '');
  const [comment, setComment] = useState(account.comment ?? '');
  const [favorite, setFavorite] = useState(account.favorite ?? false);
  const [parent, setParent] = useState(initialParent ?? accountParent(account));
  const wallet = parent?.kind === 'wallet' ? parent.id : '';
  const service = parent?.kind === 'service' ? parent.id : '';
  const [currency, setCurrency] = useState(account.asset_policy.asset.id);
  const [busy, setBusy] = useState(false),
    [committed, setCommitted] = useState(false);
  const [conflict, setConflict] = useState(false),
    [error, setError] = useState<unknown>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [ownersPending, setOwnersPending] = useState(false),
    [openingPending, setOpeningPending] = useState(false);
  const [ownersDirty, setOwnersDirty] = useState(false);
  const [contextPending, setContextPending] = useState(false);
  const [context, setContext] = useState<ParentEditor>();
  const [openingDirty, setOpeningDirty] = useState(false);
  const opening = useRef<AccountOpeningHandle>(null);
  const attempt = useRef<{ run: () => Promise<unknown>; committed: boolean } | undefined>(
    undefined,
  );
  const lock = useRef(false);
  const currencies = useAccountCurrencies(space.id),
    structure = useWalletCatalog(space.id),
    inventory = useAccountInventory(space.id),
    household = useHousehold(space.id);
  const eligibility = useQuery({
    queryKey: spaceQueryKey(space.id, 'account-editability', account.id, account.version),
    retry: false,
    queryFn: async () => {
      const r = await getAccountEditability(space.id, account.id);
      if (r.status !== 200) throw new Error('account eligibility unavailable');
      return r.data;
    },
  });
  const targetOwners = useQuery({
    queryKey: spaceQueryKey(space.id, 'ownership', 'wallet', wallet),
    enabled: !!wallet,
    retry: false,
    queryFn: async () => {
      const r = await getWalletOwners(space.id, wallet);
      if (r.status !== 200) throw new Error('wallet ownership unavailable');
      return r.data;
    },
  });
  const pending = busy || !!attempt.current || ownersPending || contextPending;
  useEffect(() => {
    onPendingChange?.(pending);
    return () => onPendingChange?.(false);
  }, [pending, onPendingChange]);
  const blockedOwners =
    !!wallet && wallet !== account.wallet_id && eligibility.data?.has_explicit_owners;
  const changedCurrency = currency !== account.asset_policy.asset.id;
  const dirty =
    name !== account.name ||
    group !== groupOf(account) ||
    label !== (account.group_name ?? '') ||
    comment !== (account.comment ?? '') ||
    favorite !== (account.favorite ?? false) ||
    wallet !== (account.wallet_id ?? '') ||
    service !== (account.service_id ?? '') ||
    changedCurrency ||
    openingDirty ||
    ownersDirty;
  const placement = useAccountPlacement(
    structure.data,
    parent,
    wallet && changedCurrency ? undefined : account,
  );
  const currencyChoice = currencies.data?.find((c) => c.value === currency);
  const collision =
    !!wallet &&
    (wallet !== account.wallet_id || changedCurrency) &&
    inventory.data?.some(
      (a) =>
        a.id !== account.id &&
        a.wallet_id === wallet &&
        a.accounting_role === account.accounting_role &&
        (a.asset_policy.asset.id === currency ||
          a.asset_policy.asset.code === currencyChoice?.code),
    );
  async function perform(run?: () => Promise<unknown>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    if (!attempt.current && run) attempt.current = { run, committed: false };
    try {
      const work = attempt.current;
      if (!work) return;
      if (!work.committed) {
        await work.run();
        work.committed = true;
        setCommitted(true);
      }
      await onDone();
      attempt.current = undefined;
    } catch (e) {
      if (
        !attempt.current?.committed &&
        e instanceof ApiProblem &&
        e.status >= 400 &&
        e.status < 500 &&
        ![408, 429].includes(e.status) &&
        e.code !== 'idempotency_in_progress'
      ) {
        attempt.current = undefined;
        opening.current?.reset();
        if (e.status === 412 || e.code === 'preview_receipt_stale' || e.code === 'opening_exists')
          setConflict(true);
      }
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function reload() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const r = await getAccount(space.id, account.id);
      if (r.status !== 200) throw new Error('account unavailable');
      setAccount(r.data);
      setName(r.data.name);
      setGroup(groupOf(r.data));
      setLabel(r.data.group_name ?? '');
      setComment(r.data.comment ?? '');
      setFavorite(r.data.favorite ?? false);
      setParent(accountParent(r.data));
      setCurrency(r.data.asset_policy.asset.id);
      await opening.current?.reload();
      setConflict(false);
      setError(undefined);
    } catch (e) {
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <ManagementPage
      title={account.name}
      onClose={onBack}
      embedded={embedded}
      editor
      canClose={!pending}
      onBack={context ? undefined : onBack}
      backLabel={intl.formatMessage(walletMessages.back)}
    >
      <div hidden={!!context}>
        {committed ? (
          <p role="status">{t('saved')}</p>
        ) : (
          <>
            <AccountFinancialReview account={account} space={space} compact />
            {onJournal ? (
              <button type="button" disabled={pending || dirty} onClick={onJournal}>
                {s('accountJournal')}
              </button>
            ) : dirty || pending ? (
              <button type="button" disabled>
                {s('accountJournal')}
              </button>
            ) : (
              <Link to={`/?period=all&account_id=${encodeURIComponent(account.id)}`}>
                {s('accountJournal')}
              </Link>
            )}
            {dirty ? <p>{t('saveBeforeJournal')}</p> : null}
            <details className={styles['managementSecondary']}>
              <summary>{intl.formatMessage(financialSetupMessages.title)}</summary>
              <AccountFinancialReview account={account} space={space} />
            </details>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (
                  pending ||
                  conflict ||
                  collision ||
                  blockedOwners ||
                  ownersDirty ||
                  placement.invalid ||
                  !eligibility.data ||
                  !structure.data ||
                  !inventory.data ||
                  inventory.isError
                )
                  return;
                const key = crypto.randomUUID();
                const selected = currencies.data?.find((c) => c.value === currency);
                if (changedCurrency && !selected) return;
                const body = {
                  expected_version: account.version,
                  name,
                  group_name: label || null,
                  comment: comment || null,
                  favorite,
                  account_group: group,
                  ...(service !== (account.service_id ?? '')
                    ? { service_id: service || null }
                    : {}),
                  ...(wallet !== (account.wallet_id ?? '') ? { wallet_id: wallet || null } : {}),
                  ...(changedCurrency ? { asset: selected!.asset } : {}),
                };
                void perform(async () => {
                  const prepared = changedCurrency ? undefined : await opening.current?.prepare();
                  const r = await setAccountOrganization(
                    space.id,
                    account.id,
                    { ...body, ...(prepared ? { opening: prepared } : {}) },
                    { 'idempotency-key': key },
                  );
                  if (r.status !== 200) throw new Error('account save unavailable');
                });
              }}
            >
              <fieldset disabled={pending} className={layout['fields']}>
                <label className={styles['field']}>
                  {s('accountName')}
                  <input
                    required
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <AccountGroupField
                  value={group}
                  onChange={setGroup}
                  role={account.accounting_role}
                />
                <AccountPlacementField
                  name="account-wallet"
                  placement={placement}
                  onChange={setParent}
                  onEdit={setContext}
                  disabled={pending || !structure.data || structure.isError}
                />
                {collision ? <p role="alert">{t('collision')}</p> : null}
                {account.wallet_id ? (
                  <p>
                    {intl.formatMessage(accountEditorMessages.inherited, {
                      wallet:
                        structure.data?.wallets.find((w) => w.id === account.wallet_id)?.name ?? '',
                    })}
                  </p>
                ) : null}
                {structure.isError || inventory.isError ? (
                  <button
                    type="button"
                    onClick={() => void Promise.all([structure.refetch(), inventory.refetch()])}
                  >
                    {intl.formatMessage(common.retry)}
                  </button>
                ) : null}
                {eligibility.data?.can_change_currency ? (
                  <CurrencySelect
                    query={currencies}
                    value={currency}
                    onChange={setCurrency}
                    disabled={pending || openingDirty}
                  />
                ) : (
                  <div className={styles['field']}>
                    <bdi>{assetDesignation(account.asset_policy.asset)}</bdi>
                  </div>
                )}
                {eligibility.data?.reason ? <p>{t(eligibility.data.reason)}</p> : null}
                {blockedOwners ? <p role="alert">{t('ownersBlock')}</p> : null}
                {wallet && wallet !== account.wallet_id ? (
                  <p role="status">
                    {targetOwners.data && household.data
                      ? intl.formatMessage(accountEditorMessages.inherit, {
                          owners:
                            targetOwners.data.person_ids
                              .map(
                                (id) => household.data?.people.find((p) => p.id === id)?.name ?? id,
                              )
                              .join(', ') || t('noOwners'),
                        })
                      : intl.formatMessage(common.loading)}
                  </p>
                ) : null}
                <div hidden={changedCurrency}>
                  <AccountOpeningFields
                    account={account}
                    space={space}
                    ref={opening}
                    onPending={setOpeningPending}
                    onDirty={setOpeningDirty}
                  />
                </div>
                <details className={styles['wideField']}>
                  <summary>{t('advanced')}</summary>
                  <label className={styles['field']}>
                    {s('group')}
                    <input
                      value={label}
                      maxLength={80}
                      placeholder={s('labelExample')}
                      onChange={(e) => setLabel(e.target.value)}
                    />
                  </label>
                  <label className={styles['checkboxField']}>
                    <input
                      type="checkbox"
                      checked={favorite}
                      onChange={(e) => setFavorite(e.target.checked)}
                    />
                    {s('favorite')}
                  </label>
                  <label className={styles['field']}>
                    {s('comment')}
                    <textarea
                      maxLength={2000}
                      rows={3}
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                    />
                  </label>
                </details>
                <button
                  className={styles['primary']}
                  type="submit"
                  disabled={
                    conflict ||
                    !!collision ||
                    !!blockedOwners ||
                    ownersDirty ||
                    placement.invalid ||
                    (!changedCurrency && openingPending) ||
                    !eligibility.data ||
                    !structure.data ||
                    !inventory.data ||
                    inventory.isError ||
                    structure.isError ||
                    (changedCurrency && (!currencies.data || currencies.isError)) ||
                    (!!wallet &&
                      wallet !== account.wallet_id &&
                      (!targetOwners.data || targetOwners.isError || !household.data))
                  }
                >
                  {s('saveOrganization')}
                </button>
              </fieldset>
            </form>
            <details className={styles['managementSecondary']} open={blockedOwners || undefined}>
              <summary>{intl.formatMessage(householdMessages.owners)}</summary>
              <OwnershipSettings
                spaceId={space.id}
                target={account.wallet_id ? 'wallet' : 'account'}
                id={account.wallet_id ?? account.id}
                disabled={pending}
                onPending={setOwnersPending}
                onDirty={setOwnersDirty}
                onSaved={async () => {
                  const r = await getAccount(space.id, account.id);
                  if (r.status !== 200) throw new Error('account unavailable');
                  setAccount(r.data);
                  await eligibility.refetch();
                }}
              />
            </details>
            <details className={styles['managementSecondary']}>
              <summary>{t('lifecycle')}</summary>
              <p>{t('archiveHint')}</p>
              <div className={layout['actions']}>
                <button disabled={pending || ownersDirty} onClick={() => setConfirmArchive(true)}>
                  {s(account.archived ? 'unarchive' : 'archive')}
                </button>
                <button
                  disabled={
                    pending ||
                    ownersDirty ||
                    conflict ||
                    !eligibility.data?.can_delete ||
                    eligibility.isError
                  }
                  onClick={() => setConfirmDelete(true)}
                >
                  {t('delete')}
                </button>
              </div>
              {eligibility.data?.reason ? (
                <p>
                  {t(eligibility.data.reason === 'history' ? 'deletionHistory' : 'deletionLinked')}
                </p>
              ) : null}
              {confirmArchive ? (
                <section aria-label={s(account.archived ? 'unarchive' : 'archive')}>
                  <p>
                    {intl.formatMessage(
                      account.archived
                        ? accountEditorMessages.unarchiveConfirm
                        : accountEditorMessages.archiveConfirm,
                      { name: account.name },
                    )}
                  </p>
                  <button
                    disabled={pending || ownersDirty}
                    onClick={() => {
                      const key = crypto.randomUUID();
                      void perform(async () => {
                        const r = await setAccountArchived(
                          space.id,
                          account.id,
                          { expected_version: account.version, archived: !account.archived },
                          { 'idempotency-key': key },
                        );
                        if (r.status !== 200) throw new Error('archive unavailable');
                      });
                    }}
                  >
                    {s(account.archived ? 'unarchive' : 'archive')}
                  </button>
                  <button disabled={pending} onClick={() => setConfirmArchive(false)}>
                    {intl.formatMessage(common.cancel)}
                  </button>
                </section>
              ) : null}
              {confirmDelete ? (
                <section aria-label={t('delete')}>
                  <p>{intl.formatMessage(accountEditorMessages.confirm, { name: account.name })}</p>
                  <button
                    disabled={pending || ownersDirty}
                    onClick={() => {
                      const key = crypto.randomUUID();
                      void perform(async () => {
                        const r = await deleteUnusedAccount(
                          space.id,
                          account.id,
                          { expected_version: account.version },
                          { 'idempotency-key': key },
                        );
                        if (r.status !== 200) throw new Error('deletion unavailable');
                      });
                    }}
                  >
                    {t('confirmed')}
                  </button>
                  <button disabled={pending} onClick={() => setConfirmDelete(false)}>
                    {intl.formatMessage(common.cancel)}
                  </button>
                </section>
              ) : null}
            </details>
          </>
        )}
        {error || eligibility.isError || targetOwners.isError ? (
          <FormAlert
            message={problemMessage(
              problemCodeOf(error ?? eligibility.error ?? targetOwners.error),
            )}
          />
        ) : null}
        {eligibility.isError ? (
          <button onClick={() => void eligibility.refetch()}>
            {intl.formatMessage(common.retry)}
          </button>
        ) : null}
        {conflict && !committed ? (
          <>
            <p>{s('reloadHint')}</p>
            <button disabled={busy} onClick={() => void reload()}>
              {s('reloadAccount')}
            </button>
          </>
        ) : null}
        {attempt.current ? (
          <button disabled={busy} onClick={() => void perform()}>
            {intl.formatMessage(common.retry)}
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
          onPendingChange={setContextPending}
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
    </ManagementPage>
  );
}
