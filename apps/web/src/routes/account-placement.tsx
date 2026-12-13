import { useIntl } from 'react-intl';
import type {
  Account,
  ListServices200ItemsItem as Service,
  ListWallets200ItemsItem as Wallet,
} from '../api/generated/valtally.js';
import { SearchableSelect } from './searchable-select.js';
import { walletMessages as messages } from './wallet-messages.js';
import styles from './workspace.module.css';

export type AccountParent = { kind: 'service' | 'wallet'; id: string };
export type ParentEditor = AccountParent & { service?: Service; wallet?: Wallet };

export function accountParent(account: Account): AccountParent | undefined {
  if (account.wallet_id) return { kind: 'wallet', id: account.wallet_id };
  if (account.service_id) return { kind: 'service', id: account.service_id };
  return undefined;
}

export function useAccountPlacement(
  catalog: { services: Service[]; wallets: Wallet[] } | undefined,
  value: AccountParent | undefined,
  saved?: Account,
) {
  const intl = useIntl();
  const services = new Map(catalog?.services.map((s) => [s.id, s]));
  const options = [
    ...(catalog?.services ?? [])
      .filter((s) => !s.archived || saved?.service_id === s.id)
      .map((s) => ({
        id: 'service-' + s.id,
        name: s.name,
        group: intl.formatMessage(messages.services),
        editor: { kind: 'service' as const, id: s.id, service: s },
      })),
    ...(catalog?.wallets ?? [])
      .filter(
        (w) =>
          w.id === saved?.wallet_id ||
          (!w.archived && (!w.service_id || services.get(w.service_id)?.archived === false)),
      )
      .map((w) => ({
        id: 'wallet-' + w.id,
        name: [w.service_id && services.get(w.service_id)?.name, w.name]
          .filter(Boolean)
          .join(' / '),
        group: intl.formatMessage(messages.wallets),
        editor: { kind: 'wallet' as const, id: w.id, wallet: w },
      })),
  ];
  const selected = options.find((o) => o.editor.kind === value?.kind && o.editor.id === value.id);
  const selectedLabel =
    value?.kind === 'wallet'
      ? catalog?.wallets.find((w) => w.id === value.id)?.name
      : value && services.get(value.id)?.name;
  return {
    options,
    selected,
    value: value ? value.kind + '-' + value.id : '',
    selectedLabel: selected?.name ?? selectedLabel ?? value?.id,
    invalid: !!catalog && !!value && !selected,
  };
}

export function AccountPlacementField({
  name,
  placement,
  onChange,
  onEdit,
  disabled,
}: {
  name: string;
  placement: ReturnType<typeof useAccountPlacement>;
  onChange: (parent: AccountParent | undefined) => void;
  onEdit: (editor: ParentEditor) => void;
  disabled: boolean;
}) {
  const intl = useIntl();
  const { options, selected } = placement;
  return (
    <>
      <SearchableSelect
        name={name}
        label={intl.formatMessage(messages.placement)}
        value={placement.value}
        options={options}
        selectedLabel={placement.selectedLabel}
        invalid={placement.invalid}
        errorMessage={intl.formatMessage(messages.unavailableParent)}
        emptyLabel={intl.formatMessage(messages.none)}
        disabled={disabled}
        onChange={(id) => {
          const item = options.find((o) => o.id === id)?.editor;
          onChange(item && { kind: item.kind, id: item.id });
        }}
        footer={
          <>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onEdit({ kind: 'service', id: crypto.randomUUID() })}
            >
              {intl.formatMessage(messages.addService)}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onEdit({ kind: 'wallet', id: crypto.randomUUID() })}
            >
              {intl.formatMessage(messages.addWallet)}
            </button>
          </>
        }
      />
      {selected ? (
        <div className={styles['structureActions']}>
          <button type="button" disabled={disabled} onClick={() => onEdit(selected.editor)}>
            {intl.formatMessage(
              selected.editor.kind === 'wallet' ? messages.editWallet : messages.editService,
            )}
          </button>
        </div>
      ) : null}
    </>
  );
}
