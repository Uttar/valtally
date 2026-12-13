import { useQuery } from '@tanstack/react-query';
import { defineMessages, useIntl } from 'react-intl';
import {
  getCurrencyCatalog,
  listAccounts,
  type Account,
  type AccountAsset,
  type CreateAccountBodyAssetPolicyAsset,
  type GetCurrencyCatalog200CurrenciesItem,
} from '../api/generated/valtally.js';
import { readSpaceAssets } from '../api/space-assets.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { currencyName } from '../i18n/currency-name.js';
import { FormAlert } from './credential-form.js';
import { SearchableSelect } from './searchable-select.js';

const messages = defineMessages({
  label: { defaultMessage: 'Currency', description: 'Currency selected when creating an account.' },
  retry: {
    defaultMessage: 'Reload currencies',
    description: 'Retry loading the account currency catalog.',
  },
  custom: {
    defaultMessage: 'Other asset…',
    description: 'Define a custom token or asset inside wallet account creation.',
  },
});

export interface CurrencyChoice {
  value: string;
  code: string;
  kind: 'fiat' | 'crypto';
  name?: string | null;
  network: string | null;
  contract: string | null;
  asset: CreateAccountBodyAssetPolicyAsset;
}

export function accountCurrencyChoices(
  assets: readonly AccountAsset[],
  catalog: readonly GetCurrencyCatalog200CurrenciesItem[],
  accounts: readonly Pick<Account, 'id' | 'archived' | 'asset_policy'>[] = [],
): CurrencyChoice[] {
  const existing = new Set(assets.map((asset) => asset.code));
  const counts = new Map<string, number>();
  for (const account of new Map(accounts.map((account) => [account.id, account])).values()) {
    if (account.archived) continue;
    const assetId = account.asset_policy.asset.id;
    counts.set(assetId, (counts.get(assetId) ?? 0) + 1);
  }
  return [
    ...assets.map((asset) => ({
      value: asset.id,
      code: asset.code,
      kind: asset.kind,
      name: asset.display_name ?? asset.short_designation ?? null,
      network: asset.network,
      contract: asset.contract_address,
      asset: { id: asset.id },
    })),
    ...catalog
      .filter((asset) => !existing.has(asset.code))
      .map((asset) => ({
        value: `currency:${asset.code}`,
        code: asset.code,
        kind: asset.kind,
        network: asset.network,
        contract: asset.contract_address,
        asset,
      })),
  ].sort(
    (a, b) =>
      (counts.get(b.value) ?? 0) - (counts.get(a.value) ?? 0) || a.code.localeCompare(b.code, 'en'),
  );
}

async function activeCurrencyAccounts(spaceId: string, signal: AbortSignal) {
  const accounts: Account[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await listAccounts(
      spaceId,
      { state: 'active', limit: '200', ...(cursor ? { cursor } : {}) },
      { signal },
    );
    if (page.status !== 200) throw new Error('currency usage unavailable');
    accounts.push(...page.data.accounts);
    cursor = page.data.next_cursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error('account pagination repeated');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return accounts;
}

export function useAccountCurrencies(spaceId: string) {
  return useQuery({
    queryKey: spaceQueryKey(spaceId, 'account-currencies'),
    retry: false,
    queryFn: async ({ signal }) => {
      const catalog = await getCurrencyCatalog(spaceId, { signal });
      if (catalog.status !== 200) throw new Error('currency catalog unavailable');
      const stop = new AbortController();
      const pageSignal = AbortSignal.any([signal, stop.signal]);
      try {
        const [assets, accounts] = await Promise.all([
          readSpaceAssets(spaceId, pageSignal),
          activeCurrencyAccounts(spaceId, pageSignal),
        ]);
        return accountCurrencyChoices(assets, catalog.data.currencies, accounts);
      } catch (error) {
        stop.abort();
        throw error;
      }
    },
  });
}

export function CurrencySelect({
  query,
  value,
  onChange,
  disabled = false,
  allowCustom = false,
}: {
  query: ReturnType<typeof useAccountCurrencies>;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  allowCustom?: boolean;
}) {
  const intl = useIntl();
  return (
    <>
      <SearchableSelect
        name="currency"
        label={intl.formatMessage(messages.label)}
        value={value}
        options={
          query.data?.map((choice) => {
            const name = choice.name ?? currencyName(choice.code, choice.kind, intl.locale);
            return {
              id: choice.value,
              name: [
                choice.code,
                name === choice.code ? null : name,
                choice.network,
                choice.contract,
              ]
                .filter(Boolean)
                .join(' — '),
            };
          }) ?? []
        }
        selectedLabel={
          value && !query.data?.some((choice) => choice.value === value)
            ? value.startsWith('currency:')
              ? value.slice('currency:'.length)
              : value
            : undefined
        }
        emptyLabel={allowCustom ? intl.formatMessage(messages.custom) : undefined}
        disabled={disabled || query.isPending || query.isError}
        loading={query.isPending}
        onChange={onChange}
      />
      {query.isError ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(query.error))} />
          <button
            type="button"
            disabled={disabled || query.isFetching}
            onClick={() => void query.refetch()}
          >
            {intl.formatMessage(messages.retry)}
          </button>
        </>
      ) : null}
    </>
  );
}
