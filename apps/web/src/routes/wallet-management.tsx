import { useDemoReadOnly } from '../auth/session.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import {
  getAccountBalances,
  setCustomServiceProvider,
  setService,
  setWallet,
  setWalletReference,
  type Account,
  type AccountBalance as Balance,
  type ListWalletReferences200ItemsItem as Reference,
  type ListServices200ItemsItem as Service,
  type SetServiceBody,
  type SetWalletBody,
  type Space,
  type ListWallets200ItemsItem as Wallet,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from './credential-form.js';
import { useDisplayMoney } from './display-money.js';
import { ManagementPage } from './management-page.js';
import { OwnershipSettings } from './ownership-settings.js';
import { assetDesignation, refreshPersonalSetup } from './personal-setup.js';
import { ServiceIcon } from './service-icon.js';
import { ServiceProviderPicker } from './service-provider-picker.js';
import { SearchableSelect } from './searchable-select.js';
import { walletMessages as messages } from './wallet-messages.js';
import { messages as common } from './workspace-messages.js';
import styles from './workspace.module.css';
import layout from './wallet-management.module.css';
import {
  useWalletCatalog,
  useAccountInventory,
  useWalletReferences,
} from './use-wallet-structure.js';
import type { AccountParent } from './account-placement.js';
import { searchWalletStructure } from './wallet-search.js';

type EditorKind = 'provider' | 'service' | 'wallet' | 'address' | 'card';
type Editor = {
  kind: EditorKind;
  id: string;
  version: number;
  fields: Record<string, string>;
};
function toEditor(kind: EditorKind, item: Service | Wallet | Reference | Account): Editor {
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(item))
    if (typeof value === 'string' || typeof value === 'boolean' || value === null)
      fields[key] = value === null ? '' : String(value);
  return { kind, id: item.id, version: item.version, fields };
}
function nameForSelectedProvider(fields: Record<string, string>, providerName: string): string {
  const name = fields['name'] ?? '';
  const previousProviderName = fields['provider_name'] ?? '';
  return !name || name === previousProviderName.slice(0, 80) ? providerName.slice(0, 80) : name;
}
function AccountBalance({
  account,
  parentName,
  balance,
  failed,
  retry,
}: {
  account: Account;
  parentName: string;
  balance: Balance | undefined;
  failed: boolean;
  retry: () => void;
}) {
  const intl = useIntl();
  const money = useDisplayMoney();
  return (
    <div className={layout['balance']}>
      <span className={layout['accountIdentity']}>
        <bdi>
          {account.name === parentName
            ? assetDesignation(account.asset_policy.asset)
            : account.name}
        </bdi>
        <span className={layout['asset']}>
          {account.name !== parentName ? (
            <bdi>{assetDesignation(account.asset_policy.asset)}</bdi>
          ) : null}
          {account.asset_policy.asset.network ? (
            <bdi>{account.asset_policy.asset.network}</bdi>
          ) : null}
        </span>
      </span>
      {balance ? (
        <strong>
          <bdi>
            {money(
              balance.presentation === 'amount_owed' ? balance.natural_quantity : balance.quantity,
              balance.asset,
              intl.locale,
            )}
          </bdi>
          {balance.presentation === 'amount_owed' ? (
            <small>{intl.formatMessage(common.owed)}</small>
          ) : null}
        </strong>
      ) : failed ? (
        <button onClick={retry}>{intl.formatMessage(common.retry)}</button>
      ) : (
        <span role="status">{intl.formatMessage(common.loading)}</span>
      )}
    </div>
  );
}

function groupByParent<T>(items: readonly T[], parent: (item: T) => string | null | undefined) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = parent(item);
    if (!id) continue;
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}

export function WalletManagement({
  space,
  onClose,
  onSaved,
  embedded = false,
  search: sharedSearch,
  onCreateAccount,
  onEditAccount,
  onAttachAccount,
  onActiveChange,
  onPendingChange,
  initialEditor,
  backLabel,
  onExit,
  onCompleted,
  highlightId,
  initialExpansion,
}: {
  backLabel?: string;
  highlightId?: string | undefined;
  embedded?: boolean;
  search?: string;
  initialExpansion?:
    { services: Record<string, boolean>; wallets: Record<string, boolean> } | undefined;
  onCreateAccount?: (
    parent: AccountParent,
    expansion: { services: Record<string, boolean>; wallets: Record<string, boolean> },
  ) => void;
  onEditAccount?: (
    account: Account,
    expansion: { services: Record<string, boolean>; wallets: Record<string, boolean> },
  ) => void;
  onAttachAccount?: (
    parent: AccountParent,
    expansion: { services: Record<string, boolean>; wallets: Record<string, boolean> },
  ) => void;
  onActiveChange?: (active: boolean) => void;
  onPendingChange?: ((pending: boolean) => void) | undefined;
  initialEditor?: {
    kind: 'service' | 'wallet';
    id?: string;
    wallet?: Wallet;
    service?: Service;
    serviceId?: string;
  };
  onExit?: () => void;
  onCompleted?: () => Promise<void>;
  space: Space;
  onClose: () => void;
  onSaved: () => Promise<void>;
}): ReactNode {
  const readOnly = useDemoReadOnly();
  const intl = useIntl(),
    client = useQueryClient();
  const t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  const [editor, setEditor] = useState<Editor | undefined>(() =>
    initialEditor
      ? initialEditor.wallet
        ? toEditor('wallet', initialEditor.wallet)
        : initialEditor.service
          ? toEditor('service', initialEditor.service)
          : {
              kind: initialEditor.kind,
              id: initialEditor.id ?? crypto.randomUUID(),
              version: 0,
              fields: {
                name: '',
                archived: 'false',
                provider: '',
                service_id: initialEditor.serviceId ?? '',
                kind: initialEditor.kind === 'service' ? 'bank' : 'self_custody',
              },
            }
      : undefined,
  );
  const [localSearch, setSearch] = useState('');
  const search = sharedSearch ?? localSearch;
  const [expandedServices, setExpandedServices] = useState<Record<string, boolean>>(
    initialExpansion?.services ?? {},
  );
  const [expandedWallets, setExpandedWallets] = useState<Record<string, boolean>>(
    initialExpansion?.wallets ?? {},
  );
  const previousSharedSearch = useRef(sharedSearch);
  useEffect(() => {
    // The shared inventory search has the same disclosure reset as the local search.
    if (sharedSearch === undefined || previousSharedSearch.current === sharedSearch) return;
    previousSharedSearch.current = sharedSearch;
    setExpandedServices({});
    setExpandedWallets({});
  }, [sharedSearch]);
  const serviceDraft = useRef<Editor | undefined>(undefined);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const pending = useRef<
    { run: () => Promise<void>; committed: boolean; after?: () => void } | undefined
  >(undefined);
  const lock = useRef(false);
  const inventory = useAccountInventory(space.id);
  const catalog = useWalletCatalog(space.id);
  const referenceQuery = useWalletReferences(space.id);
  const data =
    inventory.data && catalog.data && referenceQuery.data
      ? { ...catalog.data, accounts: inventory.data, references: referenceQuery.data }
      : undefined;
  const readError = inventory.error ?? catalog.error ?? referenceQuery.error;
  const refetch = () =>
    Promise.all([inventory.refetch(), catalog.refetch(), referenceQuery.refetch()]);
  const revealedAccount = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!highlightId || revealedAccount.current === highlightId) return;
    const account = data?.accounts.find((a) => a.id === highlightId);
    if (!account) return;
    revealedAccount.current = highlightId;
    if (account.wallet_id) {
      setExpandedWallets((value) => ({ ...value, [account.wallet_id!]: true }));
      const wallet = data?.wallets.find((w) => w.id === account.wallet_id);
      if (wallet?.service_id)
        setExpandedServices((value) => ({ ...value, [wallet.service_id!]: true }));
    } else if (account.service_id) {
      const serviceId = account.service_id;
      setExpandedServices((value) => ({ ...value, [serviceId]: true }));
    }
  }, [highlightId, data]);
  const balanceIds = (inventory.data ?? []).map((account) => account.id);
  const balances = useQuery({
    queryKey: spaceQueryKey(space.id, 'wallet-balances', balanceIds),
    enabled: !!inventory.data && balanceIds.length > 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = new Map<string, Balance>();
      for (let offset = 0; offset < balanceIds.length; offset += 200) {
        const response = await getAccountBalances(
          space.id,
          { account_ids: balanceIds.slice(offset, offset + 200).join(',') },
          { signal },
        );
        if (response.status !== 200) throw new Error('balances unavailable');
        for (const balance of response.data.balances) result.set(balance.account_id, balance);
      }
      return result;
    },
  });
  const [ownersPending, setOwnersPending] = useState(false);
  const disabled = busy || !!pending.current || ownersPending;
  useEffect(() => {
    onActiveChange?.(!!editor);
    return () => onActiveChange?.(false);
  }, [editor, onActiveChange]);
  useEffect(() => {
    onPendingChange?.(disabled);
    return () => onPendingChange?.(false);
  }, [disabled, onPendingChange]);
  const walletDraft = useRef<Editor | undefined>(undefined);
  function closeEditor() {
    const parent = editor?.kind === 'provider' ? serviceDraft.current : walletDraft.current;
    setEditor(parent);
    if (!parent) onExit?.();
    if (editor?.kind === 'provider') serviceDraft.current = undefined;
    else walletDraft.current = undefined;
    setError(undefined);
    setConflict(false);
  }
  function begin(kind: EditorKind, fields: Record<string, string> = {}) {
    if (fields['service_id'])
      setExpandedServices((value) => ({ ...value, [fields['service_id']!]: true }));
    if (fields['wallet_id'])
      setExpandedWallets((value) => ({ ...value, [fields['wallet_id']!]: true }));
    setEditor({
      kind,
      id: crypto.randomUUID(),
      version: 0,
      fields: {
        name: '',
        archived: 'false',
        provider: '',
        kind: kind === 'service' ? 'exchange' : kind === 'wallet' ? 'self_custody' : 'crypto',
        service_id: '',
        network: '',
        address: '',
        last_four: '',
        wallet_id: '',
        asset_id: space.base_asset.id,
        decimal_places: '18',
        accounting_role: 'asset',
        ...fields,
      },
    });
    setError(undefined);
    setConflict(false);
  }
  function edit(kind: EditorKind, item: Service | Wallet | Reference | Account) {
    setEditor(toEditor(kind, item));
    setError(undefined);
    setConflict(false);
  }
  async function perform(run?: () => Promise<void>, after?: () => void) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    if (!pending.current && run)
      pending.current = { run, committed: false, ...(after ? { after } : {}) };
    try {
      if (!pending.current) return;
      if (!pending.current.committed) {
        await pending.current.run();
        pending.current.committed = true;
      }
      await refreshPersonalSetup(client, space.id);
      await onSaved();
      if (editor && initialEditor && editor.kind === initialEditor.kind) await onCompleted?.();
      const after = pending.current.after;
      pending.current = undefined;
      setEditor(undefined);
      after?.();
      setConflict(false);
    } catch (e) {
      if (
        !pending.current?.committed &&
        e instanceof ApiProblem &&
        e.status >= 400 &&
        e.status < 500 &&
        ![408, 429].includes(e.status) &&
        e.code !== 'idempotency_in_progress'
      ) {
        pending.current = undefined;
        if (e.status === 412) setConflict(true);
      }
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function save(addAnotherService = false) {
    if (!editor || conflict || (editor.kind === 'service' && !editor.fields['provider'])) return;
    const e = editor,
      f = { ...e.fields },
      key = crypto.randomUUID(),
      headers = { 'idempotency-key': key };
    const base = {
      name: f['name'] ?? '',
      archived: f['archived'] === 'true',
      expected_version: e.version,
    };
    void perform(
      async () => {
        if (e.kind === 'provider') {
          const r = await setCustomServiceProvider(
            space.id,
            e.id,
            { ...base, kind: f['kind'] as SetServiceBody['kind'] },
            headers,
          );
          if (r.status !== 200) throw new Error('provider save unavailable');
          await client.invalidateQueries({
            queryKey: spaceQueryKey(space.id, 'service-providers'),
          });
        } else if (e.kind === 'service') {
          const r = await setService(
            space.id,
            e.id,
            { ...base, provider: f['provider'] ?? '', kind: f['kind'] as SetServiceBody['kind'] },
            headers,
          );
          if (r.status !== 200) throw new Error('service save unavailable');
        } else if (e.kind === 'wallet') {
          const r = await setWallet(
            space.id,
            e.id,
            {
              ...base,
              service_id: f['service_id'] || null,
              kind: f['kind'] as SetWalletBody['kind'],
            },
            headers,
          );
          if (r.status !== 200) throw new Error('wallet save unavailable');
        } else {
          const r = await setWalletReference(
            space.id,
            e.id,
            {
              ...base,
              wallet_id: f['wallet_id'] ?? '',
              kind: e.kind,
              network: e.kind === 'address' ? f['network'] || null : null,
              address: e.kind === 'address' ? f['address'] || null : null,
              last_four: e.kind === 'card' ? f['last_four'] || null : null,
            },
            headers,
          );
          if (r.status !== 200) throw new Error('reference save unavailable');
        }
      },
      e.kind === 'provider'
        ? () => {
            const draft = serviceDraft.current;
            if (draft)
              setEditor({
                ...draft,
                fields: {
                  ...draft.fields,
                  provider: 'custom.' + e.id,
                  provider_name: base.name,
                  provider_icon_url: '',
                  kind: f['kind'] ?? 'other',
                  name: nameForSelectedProvider(draft.fields, base.name),
                },
              });
            serviceDraft.current = undefined;
          }
        : addAnotherService && e.kind === 'service' && e.version === 0
          ? () => begin('service')
          : walletDraft.current
            ? () => {
                const parent = walletDraft.current;
                setEditor(
                  e.kind === 'service' && parent
                    ? { ...parent, fields: { ...parent.fields, service_id: e.id } }
                    : parent,
                );
                walletDraft.current = undefined;
              }
            : undefined,
    );
  }
  const services = data?.services ?? [],
    wallets = data?.wallets ?? [],
    references = data?.references ?? [],
    accounts = data?.accounts ?? [];
  const activeServices = new Set(
    services.filter((service) => !service.archived).map((service) => service.id),
  );
  const activeWallet = (w: Wallet) =>
    !w.archived && (w.service_id === null || activeServices.has(w.service_id));
  const walletChoices = wallets
    .filter((w) => activeWallet(w) || w.id === editor?.fields['wallet_id'])
    .map((w) => [w.id, w.name] as const);
  function field(
    key: string,
    label: keyof typeof messages,
    options?: readonly (readonly [string, string])[],
    maximum = 80,
  ) {
    const value = editor?.fields[key] ?? '';
    const change = (v: string) =>
      setEditor((e) => (e ? { ...e, fields: { ...e.fields, [key]: v } } : e));
    if (options && (key === 'service_id' || key === 'wallet_id'))
      return (
        <SearchableSelect
          name={`wallet-${key}`}
          label={t(label)}
          value={value}
          options={options.filter(([id]) => id).map(([id, name]) => ({ id, name }))}
          emptyLabel={options.find(([id]) => !id)?.[1]}
          disabled={disabled}
          onChange={change}
          footer={
            key === 'service_id' ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  walletDraft.current = editor;
                  begin('service');
                }}
              >
                {t('addService')}
              </button>
            ) : undefined
          }
        />
      );
    return (
      <label className={styles['field']}>
        {t(label)}
        {options ? (
          <select value={value} onChange={(event) => change(event.target.value)}>
            {options.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        ) : (
          <input
            required={
              !['last_four', 'contract_address'].includes(key) &&
              (key !== 'network' || editor?.kind === 'address')
            }
            maxLength={maximum}
            value={value}
            onChange={(event) => change(event.target.value)}
            {...(key === 'last_four' ? { inputMode: 'numeric' as const, pattern: '[0-9]{4}' } : {})}
          />
        )}
      </label>
    );
  }
  const visible = searchWalletStructure(
    { services, wallets, accounts, references },
    search,
    intl.locale,
  );
  const searching = search.trim().length > 0;
  const accountsByWallet = groupByParent(visible.accounts, (account) => account.wallet_id);
  const accountsByService = groupByParent(visible.accounts, (account) => account.service_id);
  const walletsByService = groupByParent(visible.wallets, (wallet) => wallet.service_id);
  const referencesByWallet = groupByParent(visible.references, (reference) => reference.wallet_id);
  const allAccountsByWallet = searching
    ? groupByParent(accounts, (account) => account.wallet_id)
    : accountsByWallet;
  const allAccountsByService = searching
    ? groupByParent(accounts, (account) => account.service_id)
    : accountsByService;
  const allWalletsByService = searching
    ? groupByParent(wallets, (wallet) => wallet.service_id)
    : walletsByService;
  function renderAccount(a: Account, parentName: string) {
    return (
      <div
        className={layout[parentName ? 'accountRow' : 'unassigned']}
        key={a.id}
        data-highlighted={a.id === highlightId || undefined}
      >
        <AccountBalance
          account={a}
          parentName={parentName}
          balance={balances.data?.get(a.id)}
          failed={balances.isError}
          retry={() => void balances.refetch()}
        />
        {a.archived ? <span className={layout['badge']}>{t('archived')}</span> : null}
        {readOnly ? null : (
          <button
            className={layout['action']}
            disabled={disabled}
            onClick={() =>
              onEditAccount?.(a, { services: expandedServices, wallets: expandedWallets })
            }
          >
            {t('edit')}
          </button>
        )}
      </div>
    );
  }
  function accountActions(parent: AccountParent, expanded: boolean, active: boolean) {
    return (
      <>
        <button
          type="button"
          className={layout['action']}
          disabled={disabled || !active}
          hidden={!expanded}
          onClick={() =>
            onCreateAccount?.(parent, { services: expandedServices, wallets: expandedWallets })
          }
        >
          {t('createAccount')}
        </button>
        <button
          type="button"
          className={layout['action']}
          disabled={disabled || !active}
          hidden={!expanded}
          onClick={() =>
            onAttachAccount?.(parent, { services: expandedServices, wallets: expandedWallets })
          }
        >
          {t('attachExisting')}
        </button>
      </>
    );
  }
  function renderWallet(w: Wallet) {
    const walletAccounts = accountsByWallet.get(w.id) ?? [];
    const walletReferences = referencesByWallet.get(w.id) ?? [];
    const expanded = expandedWallets[w.id] ?? true;
    return (
      <section className={layout['wallet']} key={w.id}>
        <div className={layout['header']}>
          <h3>
            <button
              type="button"
              className={layout['toggle']}
              aria-expanded={expanded}
              aria-controls={`wallet-contents-${w.id}`}
              aria-describedby={`wallet-count-${w.id}`}
              onClick={() => setExpandedWallets((value) => ({ ...value, [w.id]: !expanded }))}
            >
              <span className={layout['chevron']} aria-hidden="true" />
              <bdi>{w.name}</bdi>
              <span id={`wallet-count-${w.id}`} aria-hidden="true" className={layout['count']}>
                {intl.formatMessage(messages.accountCount, {
                  count: allAccountsByWallet.get(w.id)?.length ?? 0,
                })}
              </span>
            </button>
          </h3>
          {w.archived ? <span className={layout['badge']}>{t('archived')}</span> : null}
          {readOnly ? null : (
            <div className={layout['actions']}>
              <button
                className={layout['action']}
                disabled={disabled}
                onClick={() => edit('wallet', w)}
              >
                {t('editWallet')}
              </button>
              {accountActions({ kind: 'wallet', id: w.id }, expanded, activeWallet(w))}
            </div>
          )}
        </div>
        <div id={`wallet-contents-${w.id}`} hidden={!expanded} className={layout['walletContents']}>
          {walletAccounts.map((a) => renderAccount(a, w.name))}
          {walletReferences.map((a) => (
            <div className={layout['reference']} key={a.id}>
              <span>
                <bdi>{a.name}</bdi>
                {a.network ? <bdi>{a.network}</bdi> : null}
                <bdi className={styles['structureAddress']}>{a.address ?? a.last_four}</bdi>
              </span>
              {a.archived ? <span className={layout['badge']}>{t('archived')}</span> : null}
              {readOnly ? null : (
                <button
                  className={layout['action']}
                  disabled={disabled}
                  onClick={() => edit(a.kind, a)}
                >
                  {t('edit')}
                </button>
              )}
            </div>
          ))}
          {!walletAccounts.length && !walletReferences.length ? (
            <p className={layout['empty']}>{t('emptyWallet')}</p>
          ) : null}
        </div>
      </section>
    );
  }
  return (
    <ManagementPage
      embedded={embedded}
      compact
      title={
        editor
          ? editor.kind === 'wallet'
            ? t(editor.version ? 'editWallet' : 'addWallet')
            : editor.kind === 'service'
              ? t(editor.version ? 'editService' : 'addService')
              : editor.kind === 'provider'
                ? t('addCustomProvider')
                : editor.kind === 'address'
                  ? t('address')
                  : t(editor.version ? 'card' : 'addCard')
          : t('title')
      }
      onClose={onClose}
      canClose={!disabled}
      editor={!!editor}
      onBack={closeEditor}
      backLabel={
        editor?.kind === 'provider' && serviceDraft.current
          ? t('backToService')
          : walletDraft.current
            ? t('backToWallet')
            : (backLabel ?? t('back'))
      }
    >
      {inventory.isPending || catalog.isPending || referenceQuery.isPending ? (
        <p role="status">{intl.formatMessage(common.loading)}</p>
      ) : null}
      {readError ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(readError))} />
          <button onClick={() => void refetch()}>{intl.formatMessage(common.retry)}</button>
        </>
      ) : null}
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
      {pending.current ? (
        <button disabled={busy} onClick={() => void perform()}>
          {t('retry')}
        </button>
      ) : null}
      {editor ? (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const submitter = event.nativeEvent.submitter;
              save(submitter instanceof HTMLButtonElement && submitter.value === 'add-another');
            }}
          >
            <fieldset disabled={disabled} className={styles['structureForm']}>
              {editor.kind === 'service' ? (
                <ServiceProviderPicker
                  key={editor.id}
                  spaceId={space.id}
                  code={editor.fields['provider'] ?? ''}
                  name={editor.fields['provider_name'] || editor.fields['provider'] || ''}
                  disabled={disabled}
                  onSelect={(p) =>
                    setEditor((current) =>
                      current
                        ? {
                            ...current,
                            fields: {
                              ...current.fields,
                              provider: p.code,
                              provider_name: p.name,
                              provider_icon_url: p.icon_url ?? '',
                              kind: p.kind,
                              name: nameForSelectedProvider(current.fields, p.name),
                            },
                          }
                        : current,
                    )
                  }
                  onCustom={() => {
                    serviceDraft.current = editor;
                    begin('provider', { kind: 'other' });
                  }}
                />
              ) : null}
              {field(
                'name',
                editor.kind === 'service'
                  ? 'instanceName'
                  : editor.kind === 'provider'
                    ? 'providerName'
                    : 'name',
              )}
              {editor.kind === 'provider' ? (
                <>
                  {field(
                    'kind',
                    'kind',
                    ['bank', 'exchange', 'fintech', 'other'].map(
                      (k) => [k, t(k as keyof typeof messages)] as const,
                    ),
                  )}
                </>
              ) : null}
              {editor.kind === 'wallet' ? (
                <>
                  {field(
                    'kind',
                    'kind',
                    ['custodial', 'self_custody', 'bank', 'cash', 'other'].map(
                      (k) => [k, t(k as keyof typeof messages)] as const,
                    ),
                  )}
                  {field('service_id', 'service', [
                    ['', t('none')],
                    ...services
                      .filter((s) => !s.archived || s.id === editor.fields['service_id'])
                      .map((s) => [s.id, s.name] as const),
                  ])}
                  <div className={styles['structureActions']}>
                    {services.find((s) => s.id === editor.fields['service_id']) ? (
                      <button
                        type="button"
                        onClick={() => {
                          const service = services.find(
                            (s) => s.id === editor.fields['service_id'],
                          );
                          if (service) {
                            walletDraft.current = editor;
                            edit('service', service);
                          }
                        }}
                      >
                        {t('editService')}
                      </button>
                    ) : null}
                  </div>
                </>
              ) : null}
              {['address', 'card'].includes(editor.kind)
                ? field('wallet_id', 'wallet', [['', t('none')], ...walletChoices])
                : null}
              {editor.kind === 'address' ? (
                <>
                  {field('network', 'network', undefined, 64)}
                  {field('address', 'address', undefined, 256)}
                </>
              ) : null}
              {editor.kind === 'card' ? <>{field('last_four', 'last_four', undefined, 4)}</> : null}
              {editor.kind !== 'provider' ? (
                <details className={styles['managementSecondary']}>
                  <summary>{t('archiveSettings')}</summary>
                  <label>
                    <input
                      type="checkbox"
                      checked={editor.fields['archived'] === 'true'}
                      onChange={(event) =>
                        setEditor({
                          ...editor,
                          fields: { ...editor.fields, archived: String(event.target.checked) },
                        })
                      }
                    />
                    {t('archived')}
                  </label>
                </details>
              ) : null}
              <div className={styles['structureActions']}>
                <button
                  type="submit"
                  disabled={conflict || (editor.kind === 'service' && !editor.fields['provider'])}
                >
                  {t('save')}
                </button>
                {editor.kind === 'service' &&
                editor.version === 0 &&
                !initialEditor &&
                !walletDraft.current ? (
                  <button
                    type="submit"
                    value="add-another"
                    disabled={conflict || !editor.fields['provider']}
                  >
                    {t('saveAndAddService')}
                  </button>
                ) : null}
                {!embedded ? (
                  <button type="button" onClick={closeEditor}>
                    {t('cancel')}
                  </button>
                ) : null}
              </div>
            </fieldset>
            {conflict ? (
              <>
                <p role="alert">{t('conflict')}</p>
                <button
                  type="button"
                  onClick={() =>
                    void refetch().then(([accounts, catalog, references]) => {
                      if (accounts.error || catalog.error || references.error) {
                        setError(accounts.error ?? catalog.error ?? references.error);
                        return;
                      }
                      const e = editor;
                      const item =
                        e.kind === 'service'
                          ? catalog.data?.services.find((x) => x.id === e.id)
                          : e.kind === 'wallet'
                            ? catalog.data?.wallets.find((x) => x.id === e.id)
                            : references.data?.find((x) => x.id === e.id);
                      if (item) edit(e.kind, item);
                    })
                  }
                >
                  {t('reload')}
                </button>
              </>
            ) : null}
          </form>
          {editor.kind === 'wallet' && editor.version > 0 ? (
            <details className={styles['managementSecondary']}>
              <summary>{t('walletDetails')}</summary>
              <OwnershipSettings
                key={editor.id}
                spaceId={space.id}
                target="wallet"
                id={editor.id}
                disabled={busy || !!pending.current}
                onPending={setOwnersPending}
                onSaved={async (previousVersion, version) => {
                  setEditor((value) =>
                    value?.version === previousVersion ? { ...value, version } : value,
                  );
                  await refreshPersonalSetup(client, space.id);
                  await onSaved();
                }}
              />
              <div className={styles['structureActions']}>
                <button
                  disabled={disabled}
                  onClick={() => {
                    walletDraft.current = editor;
                    begin('address', { wallet_id: editor.id });
                  }}
                >
                  {t('addAddress')}
                </button>
                <button
                  disabled={disabled}
                  onClick={() => {
                    walletDraft.current = editor;
                    begin('card', { wallet_id: editor.id });
                  }}
                >
                  {t('addCard')}
                </button>
              </div>
            </details>
          ) : null}
        </>
      ) : (
        <>
          <div className={layout['toolbar']}>
            {sharedSearch === undefined ? (
              <label className={layout['search']}>
                <span>{t('search')}</span>
                <input
                  type="search"
                  value={search}
                  maxLength={120}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setExpandedServices({});
                    setExpandedWallets({});
                  }}
                />
              </label>
            ) : null}
            {readOnly ? null : (
              <div className={layout['actions']}>
                <button
                  className={layout['primary']}
                  disabled={!data || disabled}
                  onClick={() => begin('service')}
                >
                  {t('addService')}
                </button>
                <button disabled={!data || disabled} onClick={() => begin('wallet')}>
                  {t('addWallet')}
                </button>
              </div>
            )}
          </div>
          <div className={layout['tree']}>
            {visible.services.map((s) => {
              const expanded = expandedServices[s.id] ?? (searching || services.length <= 3);
              const directAccounts = accountsByService.get(s.id) ?? [];
              const directCount = allAccountsByService.get(s.id)?.length ?? 0;
              const serviceWallets = walletsByService.get(s.id) ?? [];
              return (
                <section className={layout['service']} key={s.id}>
                  <div className={layout['header']}>
                    <h2>
                      <button
                        type="button"
                        className={layout['toggle']}
                        aria-expanded={expanded}
                        aria-controls={`service-wallets-${s.id}`}
                        aria-describedby={
                          s.name !== (s.provider_name ?? s.provider)
                            ? `service-count-${s.id} service-provider-${s.id}`
                            : `service-count-${s.id}`
                        }
                        onClick={() =>
                          setExpandedServices((value) => ({ ...value, [s.id]: !expanded }))
                        }
                      >
                        <span className={layout['chevron']} aria-hidden="true" />
                        <ServiceIcon name={s.name} url={s.provider_icon_url} />
                        <span className={layout['serviceName']}>
                          <bdi>{s.name}</bdi>
                          {s.name !== (s.provider_name ?? s.provider) ? (
                            <small id={`service-provider-${s.id}`} aria-hidden="true">
                              <bdi>{s.provider_name ?? s.provider}</bdi>
                            </small>
                          ) : null}
                        </span>
                        <span
                          id={`service-count-${s.id}`}
                          aria-hidden="true"
                          className={layout['count']}
                        >
                          {directCount > 0
                            ? intl.formatMessage(messages.serviceCounts, {
                                accounts: directCount,
                                wallets: allWalletsByService.get(s.id)?.length ?? 0,
                              })
                            : intl.formatMessage(messages.walletCount, {
                                count: allWalletsByService.get(s.id)?.length ?? 0,
                              })}
                        </span>
                      </button>
                    </h2>
                    {s.archived ? <span className={layout['badge']}>{t('archived')}</span> : null}
                    {readOnly ? null : (
                      <div className={layout['actions']}>
                        <button
                          className={layout['action']}
                          disabled={disabled}
                          onClick={() => edit('service', s)}
                        >
                          {t('editService')}
                        </button>
                        {accountActions({ kind: 'service', id: s.id }, expanded, !s.archived)}
                        <button
                          className={layout['action']}
                          disabled={disabled || s.archived}
                          hidden={!expanded}
                          onClick={() =>
                            begin('wallet', {
                              service_id: s.id,
                              kind: s.kind === 'bank' ? 'bank' : 'custodial',
                            })
                          }
                        >
                          {t('addWallet')}
                        </button>
                      </div>
                    )}
                  </div>
                  <div
                    id={`service-wallets-${s.id}`}
                    hidden={!expanded}
                    className={layout['serviceContents']}
                  >
                    {directAccounts.map((a) => renderAccount(a, s.name))}
                    {serviceWallets.map(renderWallet)}
                    {!serviceWallets.length && !directAccounts.length ? (
                      <p className={layout['empty']}>{t('empty')}</p>
                    ) : null}
                  </div>
                </section>
              );
            })}
            {visible.wallets.some((w) => w.service_id === null) ? (
              <h2 className={layout['groupHeading']}>{t('standalone')}</h2>
            ) : null}
            {visible.wallets.filter((w) => w.service_id === null).map(renderWallet)}
            {visible.accounts.some((a) => !a.wallet_id && !a.service_id) ? (
              <h2 className={layout['groupHeading']}>{t('unassigned')}</h2>
            ) : null}
            {visible.accounts
              .filter((a) => !a.wallet_id && !a.service_id)
              .map((a) => renderAccount(a, ''))}
          </div>
          {data &&
          !visible.services.length &&
          !visible.wallets.length &&
          !visible.accounts.length ? (
            <p role="status" className={layout['empty']}>
              {searching ? t('noMatches') : t('empty')}
            </p>
          ) : null}
        </>
      )}
    </ManagementPage>
  );
}
