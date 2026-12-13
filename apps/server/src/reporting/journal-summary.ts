// Reporting values Ledger's complete account positions with the same policy as Accounts.
import type { AssetIdentity } from '../assets/service.js';
import { convertAtoms, type MarketRate } from '../assets/valuation.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';
import type { AccountGroup } from '../ledger/account-groups.js';

export function resolveJournalSummary(
  positions: readonly {
    asset_id: string;
    account_group: AccountGroup | null;
    closing: string;
    income: string;
    expense: string;
  }[],
  valuation: {
    asset: AssetIdentity;
    rates: readonly {
      asset: AssetIdentity;
      quote: Pick<MarketRate, 'rate' | 'inverse' | 'basis'> | null;
    }[];
  },
  accountSelected = false,
) {
  const totals = { closing: 0n, income: 0n, expense: 0n };
  let complete = true;
  for (const position of positions) {
    const entry = valuation.rates.find((row) => row.asset.id === position.asset_id);
    if (!entry) throw new Error('journal summary asset unavailable');
    for (const metric of ['closing', 'income', 'expense'] as const) {
      // All-account closing matches the Money card; an explicit account retains its balance.
      if (metric === 'closing' && !accountSelected && position.account_group !== 'money') continue;
      const atoms = BigInt(position[metric]);
      if (entry.quote) {
        totals[metric] += convertAtoms(
          metric === 'expense' ? -atoms : atoms,
          entry.asset.decimalPlaces,
          valuation.asset.decimalPlaces,
          entry.quote.rate,
          entry.quote.inverse,
          entry.quote.basis,
        );
      } else if (atoms !== 0n) complete = false;
    }
  }
  const format = (atoms: bigint) => formatAtomicQuantity(atoms, valuation.asset.decimalPlaces);
  return {
    asset: valuation.asset,
    closing: format(totals.closing),
    income: format(totals.income),
    expense: format(totals.expense),
    valuation_complete: complete,
  };
}
