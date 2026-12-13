/** Provider-neutral source observations. Never Ledger identities or postings. */
export interface CryptoAsset {
  readonly id: string;
  readonly chain: string;
  readonly contract_address: string | null;
  readonly symbol: string | null;
  readonly name: string | null;
  readonly decimals: number | null;
  readonly coingecko_id: string | null;
  readonly logo_url: string | null;
}
export interface CryptoWallet {
  readonly id: string;
  readonly kind: 'blockchain' | 'exchange';
  readonly provider: string;
  /** CAIP-2 when known, exchange:<id> for custodial accounts. */
  readonly chain: string;
  readonly address: string | null;
  readonly exchange: string | null;
}
export interface CryptoAmount {
  readonly asset_id: string;
  readonly amount: string;
}
export interface CryptoBalance {
  readonly asset_id: string;
  readonly total: string;
  readonly available: string | null;
  readonly locked: string | null;
  readonly observed_at: string;
}
export interface CryptoDebt extends CryptoAmount {
  readonly kind: 'borrowed' | 'margin' | 'other';
}
export interface CryptoReward extends CryptoAmount {
  readonly claimed: boolean;
}
export interface CryptoFee extends CryptoAmount {
  readonly kind: 'network' | 'trading' | 'withdrawal' | 'other';
}
export interface CryptoTransfer extends CryptoAmount {
  readonly from: string | null;
  readonly to: string | null;
  readonly direction: 'in' | 'out' | 'self';
}
export interface CryptoTrade {
  readonly sold: CryptoAmount;
  readonly bought: CryptoAmount;
  readonly venue: string | null;
}
export interface CryptoNormalizedPosition {
  readonly id: string;
  readonly chain: string;
  readonly protocol_id: string;
  readonly protocol_name: string | null;
  readonly name: string;
  readonly kind: 'lending' | 'staking' | 'liquidity_pool' | 'farming' | 'other';
  readonly assets: readonly CryptoAmount[];
  readonly debts: readonly CryptoDebt[];
  readonly rewards: readonly CryptoReward[];
  readonly net_usd: string | null;
  readonly updated_at: string | null;
  readonly unsupported_details: readonly string[];
}
export interface CryptoTransaction {
  /** Kraken trade fees are usable only after exact native Ledger reconciliation. */
  readonly fee_evidence?: 'ledger';
  /** Stable chain/hash/event or exchange/stream/source identity, not a provider response index. */
  readonly id: string;
  readonly source_id: string;
  readonly chain: string;
  readonly hash: string | null;
  readonly block_number: string | null;
  readonly block_hash: string | null;
  readonly network?: string | null;
  readonly memo?: string | null;
  readonly internal?: boolean | null;
  readonly updated_at?: string | null;
  readonly occurred_at: string;
  readonly status: 'pending' | 'confirmed' | 'failed' | 'reversed';
  readonly kind: 'transfer' | 'trade' | 'reward' | 'fee' | 'unknown';
  readonly transfers: readonly CryptoTransfer[];
  readonly trades: readonly CryptoTrade[];
  readonly rewards: readonly CryptoReward[];
  readonly fees: readonly CryptoFee[];
}
export interface CryptoPricePoint {
  readonly asset_id: string;
  readonly quote_currency: 'USD';
  readonly price: string;
  readonly observed_at: string;
  readonly provider: string;
  readonly market_cap: string | null;
  readonly volume_24h: string | null;
}
export interface CryptoSnapshot {
  readonly observed_at: string;
  readonly assets: readonly CryptoAsset[];
  readonly balances: readonly CryptoBalance[];
  readonly positions: readonly CryptoNormalizedPosition[];
  readonly prices: readonly CryptoPricePoint[];
  /** Upstream inclusive net total; never sum again with balances/positions. */
  readonly total_usd: string | null;
  readonly warnings: readonly string[];
}
export interface CryptoHistoryRequest {
  readonly cursor: string | null;
  /** Inclusive lower watermark with caller-controlled overlap for changed data. */
  readonly since: string | null;
  readonly until: string;
  readonly limit: number;
}
export interface CryptoHistoryPage {
  readonly transactions: readonly CryptoTransaction[];
  readonly assets: readonly CryptoAsset[];
  readonly next_cursor: string | null;
  readonly complete: boolean;
  readonly warnings: readonly string[];
}
export interface CryptoProviderCapabilities {
  readonly balances: boolean;
  readonly history: boolean;
  readonly positions: boolean;
  readonly rewards: boolean;
  readonly historical_balances: boolean;
}
export interface CryptoSyncProvider {
  readonly id: string;
  readonly capabilities: CryptoProviderCapabilities;
  snapshot(wallet: CryptoWallet, signal?: AbortSignal): Promise<CryptoSnapshot>;
  history(
    wallet: CryptoWallet,
    request: CryptoHistoryRequest,
    signal?: AbortSignal,
  ): Promise<CryptoHistoryPage>;
}
export interface CryptoMarketDataProvider {
  readonly id: string;
  resolveAssets(
    assets: readonly CryptoAsset[],
    signal?: AbortSignal,
  ): Promise<readonly CryptoAsset[]>;
  currentPrices(
    assets: readonly CryptoAsset[],
    signal?: AbortSignal,
  ): Promise<readonly CryptoPricePoint[]>;
  historicalPrices(
    asset: CryptoAsset,
    from: string,
    to: string,
    signal?: AbortSignal,
    interval?: 'daily',
  ): Promise<readonly CryptoPricePoint[]>;
}
