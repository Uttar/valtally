import type { AssetIdentity } from '../../assets/service.js';
import type { CryptoAsset } from './model.js';
import type { CryptoTransaction } from './model.js';

export type FeeBasis = 'separate' | 'included';
export interface CryptoReviewComponent {
  id: string;
  kind: 'income' | 'expense' | 'swap' | 'fee';
  asset_id: string;
  amount: string;
  destination_asset_id?: string;
  destination_amount?: string;
}
export interface CryptoReviewPlan {
  reason:
    'not_confirmed' | 'unsupported_shape' | 'fee_basis_required' | 'fee_evidence_required' | null;
  components: CryptoReviewComponent[];
  fee_basis_required: boolean;
}
const positive = (s: string) =>
  /^(?:[1-9]\d*(?:\.\d+)?|0\.\d*[1-9]\d*)$/.test(s) && s.length <= 110;
const zero = (s: string) => /^0(?:\.0+)?$/.test(s);

/** Corroborating DeBank legs describe the same swap, not additional movements. */
function consistentTradeTransfers(tx: CryptoTransaction): boolean {
  const trade = tx.trades[0];
  if (
    !trade ||
    !positive(trade.sold.amount) ||
    !positive(trade.bought.amount) ||
    trade.sold.asset_id === trade.bought.asset_id
  )
    return false;
  return (
    tx.transfers.every((t) => positive(t.amount)) &&
    (!tx.transfers.length ||
      (tx.transfers.length === 2 &&
        tx.transfers.some(
          (t) =>
            t.direction === 'out' &&
            t.asset_id === trade.sold.asset_id &&
            addCryptoAmounts(t.amount, '0') === addCryptoAmounts(trade.sold.amount, '0'),
        ) &&
        tx.transfers.some(
          (t) =>
            t.direction === 'in' &&
            t.asset_id === trade.bought.asset_id &&
            addCryptoAmounts(t.amount, '0') === addCryptoAmounts(trade.bought.amount, '0'),
        )))
  );
}

/** Original display facts, never fee-adjusted components or authorization to post. */
export function cryptoReviewSourceAmounts(
  tx: CryptoTransaction,
  provider: string,
  exchange: string | null,
) {
  const amounts: { kind: 'income' | 'expense' | 'fee'; asset_id: string; amount: string }[] = [];
  if (tx.rewards.length || tx.fees.length > 8) return amounts;
  if (tx.kind === 'trade' && tx.trades.length === 1 && consistentTradeTransfers(tx)) {
    if (provider === 'ccxt' && exchange === 'kraken' && tx.fee_evidence !== 'ledger')
      return amounts;
    const trade = tx.trades[0]!;
    amounts.push(
      { kind: 'expense', asset_id: trade.sold.asset_id, amount: trade.sold.amount },
      { kind: 'income', asset_id: trade.bought.asset_id, amount: trade.bought.amount },
    );
  } else if (tx.kind === 'transfer' && tx.transfers.length === 1 && !tx.trades.length) {
    const transfer = tx.transfers[0]!;
    if (transfer.direction === 'self') return amounts;
    amounts.push({
      kind: transfer.direction === 'in' ? 'income' : 'expense',
      asset_id: transfer.asset_id,
      amount: transfer.amount,
    });
  } else return amounts;
  amounts.push(
    ...tx.fees.map((fee) => ({ kind: 'fee' as const, asset_id: fee.asset_id, amount: fee.amount })),
  );
  return amounts.every(
    (a) => a.amount.length <= 110 && (positive(a.amount) || (a.kind === 'fee' && zero(a.amount))),
  )
    ? amounts
    : [];
}

/** Exact decimal arithmetic for source quantities; never rounds to an account scale. */
export function addCryptoAmounts(a: string, b: string, subtract = false): string {
  const scale = Math.max(a.split('.')[1]?.length ?? 0, b.split('.')[1]?.length ?? 0);
  const atoms = (s: string) => {
    const [whole, fraction = ''] = s.split('.');
    return BigInt(whole! + fraction.padEnd(scale, '0'));
  };
  const total = atoms(a) + (subtract ? -atoms(b) : atoms(b));
  const negative = total < 0n;
  const digits = (negative ? -total : total).toString().padStart(scale + 1, '0');
  const value = scale
    ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/0+$/, '').replace(/\.$/, '')
    : digits;
  return `${negative ? '-' : ''}${value}`;
}

/** A source transaction is one indivisible review group, including every fee. */
export function cryptoReviewPlan(
  tx: CryptoTransaction,
  provider: string,
  exchange: string | null,
  feeBasis?: FeeBasis,
): CryptoReviewPlan {
  const reject = (reason: NonNullable<CryptoReviewPlan['reason']>): CryptoReviewPlan => ({
    reason,
    components: [],
    fee_basis_required: reason === 'fee_basis_required',
  });
  if (tx.status !== 'confirmed') return reject('not_confirmed');
  if (
    tx.rewards.length ||
    tx.fees.length > 8 ||
    tx.fees.some((f) => !positive(f.amount) && !zero(f.amount))
  )
    return reject('unsupported_shape');
  const fees = tx.fees.filter((f) => !zero(f.amount));
  const components: CryptoReviewComponent[] = [];
  let needsBasis = false;
  if (tx.kind === 'trade' && tx.trades.length === 1) {
    const trade = tx.trades[0]!;
    if (
      !positive(trade.sold.amount) ||
      !positive(trade.bought.amount) ||
      trade.sold.asset_id === trade.bought.asset_id
    )
      return reject('unsupported_shape');
    if (provider === 'ccxt' && exchange === 'kraken' && tx.fee_evidence !== 'ledger')
      return reject('fee_evidence_required');
    if (!consistentTradeTransfers(tx)) return reject('unsupported_shape');
    components.push({
      id: 'principal',
      kind: 'swap',
      asset_id: trade.sold.asset_id,
      amount: trade.sold.amount,
      destination_asset_id: trade.bought.asset_id,
      destination_amount: trade.bought.amount,
    });
  } else if (tx.kind === 'transfer' && tx.transfers.length === 1 && !tx.trades.length) {
    const movement = tx.transfers[0]!;
    if (!positive(movement.amount) || movement.direction === 'self')
      return reject('unsupported_shape');
    needsBasis =
      fees.length > 0 &&
      provider === 'ccxt' &&
      !(exchange === 'kraken' && movement.direction === 'out');
    if (needsBasis && !feeBasis) return reject('fee_basis_required');
    let amount = movement.amount;
    if (needsBasis && feeBasis === 'included') {
      if (fees.some((f) => f.asset_id !== movement.asset_id)) return reject('unsupported_shape');
      for (const fee of fees)
        amount = addCryptoAmounts(amount, fee.amount, movement.direction === 'out');
      if (!positive(amount)) return reject('unsupported_shape');
    }
    components.push({
      id: 'principal',
      kind: movement.direction === 'in' ? 'income' : 'expense',
      asset_id: movement.asset_id,
      amount,
    });
  } else return reject('unsupported_shape');
  fees.forEach((fee, i) =>
    components.push({ id: `fee:${i}`, kind: 'fee', asset_id: fee.asset_id, amount: fee.amount }),
  );
  return { reason: null, components, fee_basis_required: needsBasis };
}

/** Match known on-chain coordinates; explicit user confirmation cannot change identity. */
export function cryptoAssetMatches(source: CryptoAsset, target: AssetIdentity): boolean {
  if (target.kind !== 'crypto') return false;
  const networks: Record<string, string> = {
    ethereum: 'eip155:1',
    arbitrum: 'eip155:42161',
    optimism: 'eip155:10',
    base: 'eip155:8453',
    polygon: 'eip155:137',
    bsc: 'eip155:56',
    avalanche: 'eip155:43114',
    fantom: 'eip155:250',
    gnosis: 'eip155:100',
    celo: 'eip155:42220',
    linea: 'eip155:59144',
    scroll: 'eip155:534352',
    zksync: 'eip155:324',
    blast: 'eip155:81457',
    sonic: 'eip155:146',
    mantle: 'eip155:5000',
    taiko: 'eip155:167000',
    mode: 'eip155:34443',
    polygon_zkevm: 'eip155:1101',
    zora: 'eip155:7777777',
  };
  const network = target.network ?? (target.code === 'ETH' ? 'ethereum' : '');
  const chain =
    networks[network] ??
    (/^eip155-[1-9]\d{0,15}$/.test(network) ? network.replace('eip155-', 'eip155:') : null);
  if (chain !== source.chain) return false;
  if (source.contract_address)
    return target.contractAddress?.toLowerCase() === source.contract_address.toLowerCase();
  // History-only gas assets may have no display metadata (for example, a drained
  // wallet). Their canonical chain/native identity still identifies the fee asset.
  const nativeCodes: Record<string, readonly string[]> = {
    'eip155:1': ['ETH'],
    'eip155:42161': ['ETH'],
    'eip155:10': ['ETH'],
    'eip155:8453': ['ETH'],
    'eip155:137': ['POL', 'MATIC'],
    'eip155:56': ['BNB'],
    'eip155:43114': ['AVAX'],
    'eip155:250': ['FTM'],
    'eip155:100': ['XDAI'],
    'eip155:42220': ['CELO'],
    'eip155:59144': ['ETH'],
    'eip155:534352': ['ETH'],
    'eip155:324': ['ETH'],
    'eip155:81457': ['ETH'],
    'eip155:146': ['S'],
    'eip155:5000': ['MNT'],
    'eip155:167000': ['ETH'],
    'eip155:34443': ['ETH'],
    'eip155:1101': ['ETH'],
    'eip155:7777777': ['ETH'],
  };
  return (
    target.contractAddress === null &&
    source.id === source.chain + '/native' &&
    (nativeCodes[source.chain]?.includes(target.code) ?? target.code === source.symbol)
  );
}
