import type {
  Account,
  ListServices200ItemsItem as Service,
  ListWallets200ItemsItem as Wallet,
  ListWalletReferences200ItemsItem as Reference,
} from '../api/generated/valtally.js';

export function searchWalletStructure(
  structure: {
    services: Service[];
    wallets: Wallet[];
    accounts: Account[];
    references: Reference[];
  },
  search: string,
  locale: string,
) {
  const needle = search.trim().toLocaleLowerCase(locale);
  if (!needle) return structure;
  const matches = (...values: (string | null | undefined)[]) =>
    values.some((value) => value?.toLocaleLowerCase(locale).includes(needle));
  const serviceMatches = new Set(
    structure.services.filter((s) => matches(s.name, s.provider_name, s.provider)).map((s) => s.id),
  );
  const walletMatches = new Set(
    structure.wallets
      .filter((w) => matches(w.name) || (w.service_id !== null && serviceMatches.has(w.service_id)))
      .map((w) => w.id),
  );
  const accounts = structure.accounts.filter(
    (a) =>
      (a.wallet_id != null && walletMatches.has(a.wallet_id)) ||
      (a.service_id != null && serviceMatches.has(a.service_id)) ||
      matches(
        a.name,
        a.asset_policy.asset.code,
        a.asset_policy.asset.display_name,
        a.asset_policy.asset.short_designation,
        a.asset_policy.asset.network,
      ),
  );
  const references = structure.references.filter(
    (r) => walletMatches.has(r.wallet_id) || matches(r.name, r.network, r.address, r.last_four),
  );
  const visibleWallets = new Set([
    ...walletMatches,
    ...accounts.flatMap((a) => (a.wallet_id ? [a.wallet_id] : [])),
    ...references.map((r) => r.wallet_id),
  ]);
  const wallets = structure.wallets.filter((w) => visibleWallets.has(w.id));
  const visibleServices = new Set([
    ...serviceMatches,
    ...accounts.flatMap((a) => (a.service_id ? [a.service_id] : [])),
    ...wallets.flatMap((w) => (w.service_id ? [w.service_id] : [])),
  ]);
  return {
    services: structure.services.filter((s) => visibleServices.has(s.id)),
    wallets,
    accounts,
    references,
  };
}
