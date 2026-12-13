import { addCryptoAmounts } from './review-model.js';
import ccxt from 'ccxt';
import { exactCryptoDecimal, parseExactCryptoJson } from './transport.js';
import type {
  CryptoAsset,
  CryptoFee,
  CryptoHistoryPage,
  CryptoHistoryRequest,
  CryptoProviderCapabilities,
  CryptoSnapshot,
  CryptoSyncProvider,
  CryptoTransaction,
  CryptoWallet,
} from './model.js';
import { CryptoProviderFailure } from './provider.js';

const invalid = (): never => {
  throw new CryptoProviderFailure('crypto_provider_invalid_response');
};
const rejected = (): never => {
  throw new CryptoProviderFailure('crypto_provider_rejected');
};
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
}
function text(value: unknown): string {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    !value.includes('\0') &&
    !/\p{Cs}/u.test(value)
    ? value
    : invalid();
}
function optionalText(value: unknown): string | null {
  return value == null || value === '' ? null : text(value);
}
function array(value: unknown): unknown[] {
  return Array.isArray(value) && value.length <= 10000 ? value : invalid();
}
function timestamp(value: unknown): number {
  const result =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(result) && result >= 0 && result <= 8640000000000000
    ? result
    : invalid();
}
/** All monetary numbers are quoted before CCXT can parse them; its parseNumber scientific-notation float path is bypassed. */
export const parseExactCcxtJson = parseExactCryptoJson;
export interface CcxtCredentials {
  readonly api_key?: string;
  readonly secret?: string;
  readonly password?: string;
}
export type CcxtHistoryStream = 'trades' | 'deposits' | 'withdrawals';
/** Narrow injectable boundary: only read methods are called by this adapter. */
export interface CcxtReadOnlyClient {
  readonly id: string;
  readonly has: Record<string, boolean | string | undefined>;
  readonly urls: { readonly api: unknown };
  readonly currencies: Record<string, unknown>;
  number: unknown;
  parseJson: (source: string) => unknown;
  parseNumber: (value: unknown, fallback?: unknown) => unknown;
  fetchImplementation: unknown;
  enableRateLimit: boolean;
  timeout: number;
  verbose: boolean;
  enableLastHttpResponse: boolean;
  enableLastJsonResponse: boolean;
  enableLastResponseHeaders: boolean;
  loadMarkets(): Promise<unknown>;
  privateGetDeposits(parameters: Record<string, unknown>): Promise<unknown>;
  privateGetWithdrawals(parameters: Record<string, unknown>): Promise<unknown>;
  privateGetAccounts(parameters: Record<string, unknown>): Promise<unknown>;
  safeCurrencyCode(currency: string): string;
  fetchBalance(parameters: Record<string, unknown>): Promise<unknown>;
  market(symbol: string): unknown;
  parseTransaction(value: unknown): unknown;
  parseTrades(values: unknown[], market?: unknown, since?: number, limit?: number): unknown[];
  parseTransactionsByType(
    type: string,
    values: unknown[],
    code?: string,
    since?: number,
    limit?: number,
  ): unknown[];
  privatePostQueryLedgers?(parameters: Record<string, unknown>): Promise<unknown>;
  privatePostTradesHistory(parameters: Record<string, unknown>): Promise<unknown>;
  privatePostDepositStatus(parameters: Record<string, unknown>): Promise<unknown>;
  privatePostWithdrawStatus(parameters: Record<string, unknown>): Promise<unknown>;
}
export interface CcxtHistoryPolicy {
  readonly exchange: string;
  readonly warnings: readonly string[];
  readonly streams?: readonly CcxtHistoryStream[];
  page(
    client: CcxtReadOnlyClient,
    stream: CcxtHistoryStream,
    request: CryptoHistoryRequest,
    cursor: string | null,
    limit: number,
  ): Promise<{ readonly records: readonly unknown[]; readonly next_cursor: string | null }>;
}
/** Separate product providers may implement this contract; their observations are never mixed into spot balances implicitly. */
export interface CcxtProductExtension extends CryptoSyncProvider {
  readonly product: 'earn' | 'margin' | 'futures' | 'p2p';
}

// Kraken's native opaque cursors retain same-timestamp events, unlike generic since+1 pagination.
export const krakenHistoryPolicy: CcxtHistoryPolicy = {
  exchange: 'kraken',
  warnings: [
    'ccxt_kraken_funding_recent_only',
    'ccxt_kraken_legacy_funding_api',
    'ccxt_margin_futures_earn_p2p_excluded',
  ],
  async page(client, stream, request, cursor, limit) {
    const since = request.since === null ? 0 : Date.parse(request.since);
    const until = Date.parse(request.until);
    const parameters: Record<string, unknown> = {
      start: String(Math.max(0, Math.floor(since / 1000) - 1)),
      end: String(Math.ceil(until / 1000)),
      limit,
    };
    if (stream === 'trades') {
      parameters['with_cursor'] = true;
      parameters['consolidate_taker'] = false;
      parameters['ledgers'] = true;
      if (cursor !== null) parameters['cursor'] = cursor;
      const response = object(await client.privatePostTradesHistory(parameters));
      const result = object(response['result']);
      const trades = object(result['trades']);
      const values = Object.entries(trades).map(([id, value]) => ({ ...object(value), id }));
      if (values.length > limit) return invalid();
      const next = result['cursor'] == null ? null : optionalText(object(result['cursor'])['next']);
      const ledgerIds = [
        ...new Set(
          values.flatMap((value) => {
            const refs = (value as Record<string, unknown>)['ledgers'];
            return Array.isArray(refs) &&
              refs.length <= 10 &&
              refs.every((ref) => typeof ref === 'string' && ref.length <= 128)
              ? (refs as string[])
              : [];
          }),
        ),
      ];
      let ledgers: Record<string, unknown> = {};
      if (client.privatePostQueryLedgers && ledgerIds.length <= 1000) {
        try {
          for (let offset = 0; offset < ledgerIds.length; offset += 20) {
            const response = object(
              await client.privatePostQueryLedgers({
                id: ledgerIds.slice(offset, offset + 20).join(','),
              }),
            );
            ledgers = { ...ledgers, ...object(response['result']) };
          }
        } catch {
          ledgers = {}; /* Keep history visible when ledger permission/evidence is unavailable. */
        }
      }
      const records = client.parseTrades(values).map((value) => {
        const parsed = object(value);
        const raw = values.find((v) => v.id === parsed['id']) as
          Record<string, unknown> | undefined;
        const refs = raw?.['ledgers'];
        const evidence =
          Array.isArray(refs) &&
          refs.length > 0 &&
          refs.length <= 10 &&
          new Set(refs).size === refs.length &&
          refs.every((ref) => typeof ref === 'string' && ledgers[ref])
            ? refs.map((ref) => ledgers[ref as string])
            : undefined;
        return { ...parsed, ...(evidence ? { valtally_ledgers: evidence } : {}) };
      });
      return { records, next_cursor: next };
    }
    parameters['cursor'] = cursor ?? true;
    const response = object(
      await (stream === 'deposits'
        ? client.privatePostDepositStatus(parameters)
        : client.privatePostWithdrawStatus(parameters)),
    );
    const result = object(response['result']);
    const values = array(result[stream]);
    if (values.length > limit) return invalid();
    return {
      records: client.parseTransactionsByType(
        stream === 'deposits' ? 'deposit' : 'withdrawal',
        values,
      ),
      next_cursor: optionalText(result['next_cursor']),
    };
  },
};

// Use current General-permission endpoints even when initial history starts at epoch.
export const kucoinHistoryPolicy: CcxtHistoryPolicy = {
  exchange: 'kucoin',
  streams: ['deposits', 'withdrawals'],
  warnings: [
    'ccxt_kucoin_history_coverage_limited',
    'ccxt_trades_unsupported',
    'ccxt_margin_futures_earn_p2p_excluded',
  ],
  async page(client, stream, request, cursor, limit) {
    if (stream === 'trades') return invalid();
    const currentPage = cursor === null ? 1 : Number(cursor);
    if (
      !Number.isSafeInteger(currentPage) ||
      currentPage < 1 ||
      currentPage > 1000 ||
      (cursor !== null && String(currentPage) !== cursor)
    )
      return invalid();
    const parameters = {
      currentPage,
      pageSize: limit,
      startAt: Math.max(0, (request.since === null ? 0 : Date.parse(request.since)) - 1),
      endAt: Date.parse(request.until),
    };
    const response = object(
      await (stream === 'deposits'
        ? client.privateGetDeposits(parameters)
        : client.privateGetWithdrawals(parameters)),
    );
    if (response['code'] !== '200000') return invalid();
    const data = object(response['data']);
    const pageNumber = (value: unknown): number => {
      const result =
        typeof value === 'number'
          ? value
          : typeof value === 'string' && /^\d+$/.test(value)
            ? Number(value)
            : NaN;
      return Number.isSafeInteger(result) && result >= 0 ? result : invalid();
    };
    const totalPage = pageNumber(data['totalPage']),
      totalNum = pageNumber(data['totalNum']);
    const items = array(data['items']);
    if (
      pageNumber(data['currentPage']) !== currentPage ||
      pageNumber(data['pageSize']) !== limit ||
      totalPage > 1000 ||
      items.length > limit ||
      totalNum < items.length ||
      (totalNum === 0
        ? totalPage !== 0 || items.length !== 0
        : totalPage < currentPage || items.length === 0)
    )
      return invalid();
    return {
      records: items.map((item) => ({
        ...object(client.parseTransaction(item)),
        type: stream === 'deposits' ? 'deposit' : 'withdrawal',
      })),
      next_cursor: currentPage < totalPage ? String(currentPage + 1) : null,
    };
  },
};

/** CCXT handles official exchange signing/rate limits. No transfer, withdrawal, order, or other write method is exposed. */
export class CcxtProvider implements CryptoSyncProvider {
  readonly id = 'ccxt';
  readonly capabilities: CryptoProviderCapabilities;
  private readonly client: CcxtReadOnlyClient;
  private readonly policy: CcxtHistoryPolicy | null;
  private activeSignal: AbortSignal | null = null;
  constructor(
    readonly exchange: string,
    credentials: CcxtCredentials,
    client?: CcxtReadOnlyClient,
    policy?: CcxtHistoryPolicy,
  ) {
    if (!ccxt.exchanges.includes(exchange) || !/^[a-z0-9]{1,64}$/.test(exchange)) rejected();
    for (const value of [credentials.api_key, credentials.secret, credentials.password]) {
      if (value !== undefined && !/^[\x21-\x7e]{1,512}$/.test(value)) rejected();
    }
    if (!credentials.api_key || !credentials.secret) rejected();
    const Constructor = (
      ccxt as unknown as Record<
        string,
        new (options: Record<string, unknown>) => CcxtReadOnlyClient
      >
    )[exchange];
    if (!Constructor) throw new CryptoProviderFailure('crypto_provider_rejected');
    this.client =
      client ??
      new Constructor({
        apiKey: credentials.api_key,
        secret: credentials.secret,
        ...(credentials.password ? { password: credentials.password } : {}),
        enableRateLimit: true,
        timeout: 20000,
        verbose: false,
        options: { defaultType: 'spot', maxRetriesOnFailure: 0 },
      });
    if (this.client.id !== exchange) rejected();
    this.policy =
      policy ??
      (exchange === 'kraken'
        ? krakenHistoryPolicy
        : exchange === 'kucoin'
          ? kucoinHistoryPolicy
          : null);
    if (this.policy && this.policy.exchange !== exchange) rejected();
    this.client.number = String;
    this.client.parseJson = parseExactCcxtJson;
    this.client.parseNumber = (value, fallback) =>
      value == null ? fallback : exactCryptoDecimal(value);
    this.client.enableRateLimit = true;
    this.client.timeout = 20000;
    this.client.verbose = false;
    this.client.enableLastHttpResponse = false;
    this.client.enableLastJsonResponse = false;
    this.client.enableLastResponseHeaders = false;
    const origins = new Set<string>();
    const collect = (value: unknown): void => {
      if (typeof value === 'string') {
        try {
          const url = new URL(value);
          if (url.protocol === 'https:') origins.add(url.origin);
        } catch {
          /* Template endpoints fail closed at request time. */
        }
      } else if (value !== null && typeof value === 'object')
        for (const entry of Object.values(value)) collect(entry);
    };
    collect(this.client.urls.api);
    this.client.fetchImplementation = async (target: string, init: RequestInit = {}) => {
      const url = new URL(target);
      if (url.protocol !== 'https:' || url.username || url.password || !origins.has(url.origin))
        rejected();
      const signal = AbortSignal.any([
        AbortSignal.timeout(20000),
        ...(this.activeSignal ? [this.activeSignal] : []),
        ...(init.signal ? [init.signal] : []),
      ]);
      const response = await fetch(url, { ...init, redirect: 'error', signal });
      if (!response.body) return response;
      const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (let fragments = 0; fragments < 65536; fragments++) {
          const { done, value } = await reader.read();
          if (done) break;
          if (fragments === 65535) return invalid();
          size += value.byteLength;
          if (size > 4 * 1024 * 1024) return invalid();
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      return new Response(Buffer.concat(chunks), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
    this.capabilities = {
      balances: this.client.has['fetchBalance'] === true,
      history: this.policy !== null,
      positions: false,
      rewards: false,
      historical_balances: false,
    };
  }
  private async operation<T>(
    wallet: CryptoWallet,
    signal: AbortSignal | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    if (
      wallet.kind !== 'exchange' ||
      wallet.provider !== this.id ||
      wallet.exchange !== this.exchange ||
      wallet.chain !== `exchange:${this.exchange}` ||
      this.activeSignal
    )
      rejected();
    this.activeSignal = AbortSignal.any([AbortSignal.timeout(60000), ...(signal ? [signal] : [])]);
    try {
      this.activeSignal.throwIfAborted();
      const result = await run();
      this.activeSignal.throwIfAborted();
      return result;
    } catch (error) {
      if (error instanceof CryptoProviderFailure) throw error;
      const name = error instanceof Error ? error.constructor.name : '';
      throw new CryptoProviderFailure(
        name === 'RateLimitExceeded' || name === 'DDoSProtection'
          ? 'crypto_provider_rate_limited'
          : [
                'AuthenticationError',
                'PermissionDenied',
                'NotSupported',
                'ArgumentsRequired',
              ].includes(name)
            ? 'crypto_provider_rejected'
            : 'crypto_provider_unavailable',
      );
    } finally {
      this.activeSignal = null;
    }
  }
  private asset(code: unknown, assets: Map<string, CryptoAsset>): string {
    const symbol = text(code);
    const raw = this.client.currencies[symbol];
    const currency = raw === undefined ? null : object(raw);
    const upstream = currency?.['id'] === undefined ? symbol : text(currency['id']);
    const id = `exchange:${this.exchange}/asset:${encodeURIComponent(upstream)}`;
    assets.set(id, {
      id,
      chain: `exchange:${this.exchange}`,
      contract_address: null,
      symbol,
      name: currency ? optionalText(currency['name']) : null,
      decimals: null,
      coingecko_id: null,
      logo_url: null,
    });
    return id;
  }
  snapshot(wallet: CryptoWallet, signal?: AbortSignal): Promise<CryptoSnapshot> {
    return this.operation(wallet, signal, async () => {
      if (!this.capabilities.balances) rejected();
      await this.client.loadMarkets();
      let result: Record<string, unknown>;
      if (this.exchange === 'kucoin') {
        const response = object(await this.client.privateGetAccounts({}));
        if (response['code'] !== '200000') return invalid();
        const totals = Object.create(null) as Record<string, string>,
          free = Object.create(null) as Record<string, string>,
          used = Object.create(null) as Record<string, string>;
        const seen = new Set<string>();
        for (const value of array(response['data'])) {
          const account = object(value);
          const id = text(account['id']);
          if (seen.has(id)) return invalid();
          seen.add(id);
          const type = text(account['type']);
          if (!['main', 'trade', 'trade_hf'].includes(type)) continue;
          const symbol = text(this.client.safeCurrencyCode(text(account['currency'])));
          for (const [field, target] of [
            ['balance', totals],
            ['available', free],
            ['holds', used],
          ] as const) {
            const amount = exactCryptoDecimal(account[field]);
            if (amount.startsWith('-')) return invalid();
            target[symbol] = text(ccxt.Precise.stringAdd(target[symbol] ?? '0', amount));
          }
        }
        result = { total: totals, free, used };
      } else result = object(await this.client.fetchBalance({ type: 'spot' }));
      const totals = object(result['total']);
      const free = object(result['free'] ?? {}),
        used = object(result['used'] ?? {});
      const observed_at = new Date().toISOString(),
        assets = new Map<string, CryptoAsset>();
      const warnings = [
        'ccxt_assets_exchange_scoped',
        ...(this.exchange === 'kucoin' ? ['ccxt_kucoin_classic_accounts_only'] : []),
        'ccxt_margin_futures_earn_p2p_excluded',
        ...(this.policy ? [] : ['ccxt_history_pagination_unsupported']),
      ];
      const balances = Object.entries(totals)
        .filter(([symbol]) => {
          const currency = this.client.currencies[symbol];
          const upstream = currency == null ? symbol : text(object(currency)['id']);
          if (this.exchange === 'kraken' && /\.[BMSF]$/.test(upstream)) {
            warnings.push('ccxt_kraken_earn_balance_excluded');
            return false;
          }
          return true;
        })
        .map(([symbol, value]) => {
          const total = exactCryptoDecimal(value);
          if (total.startsWith('-')) return invalid();
          let available = free[symbol] == null ? null : exactCryptoDecimal(free[symbol]);
          if (this.exchange === 'kraken' && result['info'] != null) {
            const info = object(result['info']),
              rawBalances = object(info['result']);
            const currency = this.client.currencies[symbol];
            const upstream = currency == null ? symbol : text(object(currency)['id']);
            const raw = rawBalances[upstream] == null ? null : object(rawBalances[upstream]);
            if (
              raw &&
              ((raw['credit'] != null && exactCryptoDecimal(raw['credit']) !== '0') ||
                (raw['credit_used'] != null && exactCryptoDecimal(raw['credit_used']) !== '0'))
            ) {
              available = null;
              warnings.push('ccxt_kraken_credit_availability_unknown');
            }
          }
          return {
            asset_id: this.asset(symbol, assets),
            total,
            available,
            locked: used[symbol] == null ? null : exactCryptoDecimal(used[symbol]),
            observed_at,
          };
        });
      if (balances.length > 10000) return invalid();
      return {
        observed_at,
        assets: [...assets.values()],
        balances,
        positions: [],
        prices: [],
        total_usd: null,
        warnings: [...new Set(warnings)],
      };
    });
  }
  history(
    wallet: CryptoWallet,
    request: CryptoHistoryRequest,
    signal?: AbortSignal,
  ): Promise<CryptoHistoryPage> {
    return this.operation(wallet, signal, async () => {
      if (!this.policy) rejected();
      const since = request.since === null ? 0 : Date.parse(request.since),
        until = Date.parse(request.until);
      if (
        !Number.isFinite(since) ||
        since < 0 ||
        !Number.isFinite(until) ||
        until < since ||
        !Number.isInteger(request.limit) ||
        request.limit < 1 ||
        request.limit > 1000
      )
        return invalid();
      const limit = Math.min(request.limit, 100);
      let stage = 0,
        upstream: string | null = null,
        pages = 0;
      if (request.cursor !== null) {
        if (request.cursor.length > 4096) return invalid();
        try {
          const cursor = object(JSON.parse(request.cursor));
          if (
            cursor['exchange'] !== this.exchange ||
            cursor['since'] !== request.since ||
            cursor['until'] !== request.until ||
            cursor['limit'] !== limit
          )
            return invalid();
          stage = Number(cursor['stage']);
          pages = Number(cursor['pages']);
          upstream = optionalText(cursor['upstream']);
          if (
            !Number.isInteger(stage) ||
            stage < 0 ||
            stage > 2 ||
            !Number.isInteger(pages) ||
            pages < 0 ||
            pages >= 1000
          )
            return invalid();
        } catch {
          return invalid();
        }
      }
      await this.client.loadMarkets();
      const streams: CcxtHistoryStream[] = ['trades', 'deposits', 'withdrawals'];
      const assets = new Map<string, CryptoAsset>();
      const warnings = [...this.policy!.warnings, 'ccxt_assets_exchange_scoped'];
      const capabilityNames = ['fetchMyTrades', 'fetchDeposits', 'fetchWithdrawals'];
      while (
        stage < 3 &&
        (this.client.has[capabilityNames[stage]!] !== true ||
          (this.policy!.streams !== undefined && !this.policy!.streams.includes(streams[stage]!)))
      ) {
        warnings.push(`ccxt_${streams[stage]}_unsupported`);
        stage++;
        upstream = null;
      }
      if (stage === 3)
        return { transactions: [], assets: [], next_cursor: null, complete: true, warnings };
      const stream = streams[stage]!;
      const page = await this.policy!.page(this.client, stream, request, upstream, limit);
      if (
        page.records.length > limit ||
        (page.next_cursor !== null && page.next_cursor === upstream)
      )
        return invalid();
      const transactions = page.records
        .map((value) => this.transaction(stream, object(value), assets))
        .filter(
          (value) =>
            Date.parse(value.occurred_at) >= since && Date.parse(value.occurred_at) <= until,
        );
      pages++;
      if (page.next_cursor === null) {
        stage++;
        upstream = null;
      } else upstream = text(page.next_cursor);
      const complete = stage === 3;
      if (!complete && pages >= 1000) return invalid();
      return {
        transactions,
        assets: [...assets.values()],
        next_cursor: complete
          ? null
          : JSON.stringify({
              exchange: this.exchange,
              since: request.since,
              until: request.until,
              limit,
              stage,
              upstream,
              pages,
            }),
        complete,
        warnings,
      };
    });
  }
  private transaction(
    stream: CcxtHistoryStream,
    value: Record<string, unknown>,
    assets: Map<string, CryptoAsset>,
  ): CryptoTransaction {
    const source_id = text(value['id']);
    const occurred_at = new Date(timestamp(value['timestamp'])).toISOString();
    const fees: CryptoFee[] = [];
    const rawFees =
      value['fees'] == null ? (value['fee'] == null ? [] : [value['fee']]) : array(value['fees']);
    for (const raw of rawFees) {
      const fee = object(raw);
      if (fee['cost'] == null) continue;
      fees.push({
        asset_id: this.asset(fee['currency'], assets),
        amount: exactCryptoDecimal(fee['cost']),
        kind: stream === 'trades' ? 'trading' : stream === 'withdrawals' ? 'withdrawal' : 'other',
      });
    }
    const base = {
      id: `exchange:${this.exchange}:${stream}:${encodeURIComponent(source_id)}`,
      source_id,
      chain: `exchange:${this.exchange}`,
      hash: optionalText(value['txid']),
      block_number: null,
      block_hash: null,
      ...(this.exchange === 'kucoin'
        ? {
            network: optionalText(value['network'] ?? object(value['info'] ?? {})['chain']),
            memo: optionalText(value['tag'] ?? object(value['info'] ?? {})['memo']),
            internal: typeof value['internal'] === 'boolean' ? value['internal'] : null,
            updated_at:
              value['updated'] == null ? null : new Date(timestamp(value['updated'])).toISOString(),
          }
        : {}),
      occurred_at,
      status:
        value['status'] === 'failed' || value['status'] === 'canceled'
          ? ('failed' as const)
          : stream === 'trades' || value['status'] === 'ok'
            ? ('confirmed' as const)
            : ('pending' as const),
      rewards: [],
      fees,
    };
    if (stream === 'trades') {
      const market = object(this.client.market(text(value['symbol'])));
      if (market['spot'] !== true) rejected();
      // Kraken's unified spot trades may also expose margin fills; never silently include them.
      const info = object(value['info']);
      if (info['margin'] != null && exactCryptoDecimal(info['margin']) !== '0') rejected();
      const amount = {
        asset_id: this.asset(market['base'], assets),
        amount: exactCryptoDecimal(value['amount']),
      };
      const cost = {
        asset_id: this.asset(market['quote'], assets),
        amount: exactCryptoDecimal(value['cost']),
      };
      if (value['side'] !== 'buy' && value['side'] !== 'sell') return invalid();
      let verifiedFees: CryptoFee[] | undefined;
      if (this.exchange === 'kraken' && Array.isArray(value['valtally_ledgers'])) {
        const sold = value['side'] === 'buy' ? cost : amount;
        const bought = value['side'] === 'buy' ? amount : cost;
        const totals = new Map<string, string>();
        const actual: CryptoFee[] = [];
        let valid = true;
        for (const candidate of value['valtally_ledgers']) {
          const row = object(candidate);
          if (
            row['refid'] !== source_id ||
            row['type'] !== 'trade' ||
            row['aclass'] !== 'currency' ||
            (row['subtype'] != null && row['subtype'] !== '')
          ) {
            valid = false;
            break;
          }
          const assetId = this.asset(this.client.safeCurrencyCode(text(row['asset'])), assets);
          const principal = exactCryptoDecimal(row['amount']);
          const charged = exactCryptoDecimal(row['fee']);
          if (
            charged.startsWith('-') ||
            (!['0', '0.0'].includes(principal) &&
              assetId !== sold.asset_id &&
              assetId !== bought.asset_id)
          ) {
            valid = false;
            break;
          }
          totals.set(assetId, addCryptoAmounts(totals.get(assetId) ?? '0', principal));
          if (!/^0(?:\.0+)?$/.test(charged))
            actual.push({ asset_id: assetId, amount: charged, kind: 'trading' });
        }
        if (
          valid &&
          totals.get(sold.asset_id) === addCryptoAmounts('0', sold.amount, true) &&
          totals.get(bought.asset_id) === addCryptoAmounts(bought.amount, '0')
        )
          verifiedFees = actual;
      }
      return {
        ...base,
        id: `exchange:${this.exchange}:${stream}:${encodeURIComponent(text(value['symbol']))}:${encodeURIComponent(source_id)}`,
        kind: 'trade',
        ...(verifiedFees ? { fees: verifiedFees, fee_evidence: 'ledger' as const } : {}),
        transfers: [],
        trades: [
          {
            sold: value['side'] === 'buy' ? cost : amount,
            bought: value['side'] === 'buy' ? amount : cost,
            venue: this.exchange,
          },
        ],
      };
    }
    return {
      ...base,
      kind: 'transfer',
      transfers: [
        {
          asset_id: this.asset(value['currency'], assets),
          amount: exactCryptoDecimal(value['amount']),
          from: stream === 'withdrawals' ? null : optionalText(value['addressFrom']),
          to: optionalText(value['addressTo'] ?? value['address']),
          direction: stream === 'deposits' ? 'in' : 'out',
        },
      ],
      trades: [],
    };
  }
}
