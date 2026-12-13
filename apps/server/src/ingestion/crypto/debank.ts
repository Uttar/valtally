import { exactCryptoDecimal, readExactCryptoJson } from './transport.js';
import { createHash } from 'node:crypto';
import type {
  CryptoAsset,
  CryptoHistoryPage,
  CryptoHistoryRequest,
  CryptoNormalizedPosition,
  CryptoSnapshot,
  CryptoSyncProvider,
  CryptoTransaction,
  CryptoWallet,
} from './model.js';
import { CryptoProviderFailure } from './provider.js';

const invalid = (): never => {
  throw new CryptoProviderFailure('crypto_provider_invalid_response');
};
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
}
function text(value: unknown, max = 256): string {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    !value.includes('\0') &&
    !/\p{Cs}/u.test(value)
    ? value
    : invalid();
}
function optionalText(value: unknown): string | null {
  return value === null || value === undefined || value === '' ? null : text(value);
}
function array(value: unknown): unknown[] {
  return Array.isArray(value) && value.length <= 10000 ? value : invalid();
}
/** Fixed official HTTPS origin; caller input cannot change the credential destination. */
export class DeBankProvider implements CryptoSyncProvider {
  readonly capabilities = {
    balances: true,
    history: true,
    positions: true,
    rewards: true,
    historical_balances: false,
  };
  readonly id = 'debank';
  constructor(
    private readonly accessKey: string,
    private readonly transport: typeof fetch = fetch,
  ) {
    if (!/^[\x21-\x7e]{1,512}$/.test(accessKey))
      throw new CryptoProviderFailure('crypto_provider_rejected');
  }
  private selectedWallet(wallet: CryptoWallet): { address: string; chain: string } {
    const chain = Object.entries(debankChains).find(
      ([, canonical]) => canonical === wallet.chain,
    )?.[0];
    if (
      wallet.kind !== 'blockchain' ||
      wallet.provider !== this.id ||
      !chain ||
      !wallet.address ||
      !/^0x[0-9a-f]{40}$/i.test(wallet.address)
    )
      throw new CryptoProviderFailure('crypto_provider_rejected');
    return { address: wallet.address.toLowerCase(), chain };
  }
  private async get(
    address: string,
    path: string,
    parameters: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const bounded = AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]);
    const url = new URL('/v1/user/' + path, 'https://pro-openapi.debank.com');
    url.search = new URLSearchParams({ id: address, ...parameters }).toString();
    // One bounded retry for transient responses, respecting short provider backoff.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await this.transport(url, {
          headers: { Accept: 'application/json', AccessKey: this.accessKey },
          redirect: 'error',
          signal: bounded,
        });
        if (response.ok) return await readExactCryptoJson(response);
        await response.body?.cancel();
        if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
          let delayMs = 250;
          if (response.status === 429 && response.headers.has('Retry-After')) {
            const retryAfter = response.headers.get('Retry-After')!.trim();
            const requested = /^\d+(?:\.\d+)?$/.test(retryAfter)
              ? Number(retryAfter) * 1000
              : Date.parse(retryAfter) - Date.now();
            if (!Number.isFinite(requested) || requested > 3000)
              throw new CryptoProviderFailure('crypto_provider_rate_limited');
            delayMs = Math.max(250, requested);
          }
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(done, delayMs);
            function done() {
              bounded.removeEventListener('abort', aborted);
              resolve();
            }
            function aborted() {
              clearTimeout(timer);
              reject(new CryptoProviderFailure('crypto_provider_unavailable'));
            }
            bounded.addEventListener('abort', aborted, { once: true });
            if (bounded.aborted) aborted();
          });
          continue;
        }
        throw new CryptoProviderFailure(
          response.status === 429
            ? 'crypto_provider_rate_limited'
            : [400, 401, 403].includes(response.status)
              ? 'crypto_provider_rejected'
              : 'crypto_provider_unavailable',
        );
      } catch (error) {
        if (error instanceof CryptoProviderFailure) throw error;
        throw new CryptoProviderFailure('crypto_provider_unavailable');
      }
    }
    throw new CryptoProviderFailure('crypto_provider_unavailable');
  }
  async snapshot(wallet: CryptoWallet, signal?: AbortSignal): Promise<CryptoSnapshot> {
    const { address, chain } = this.selectedWallet(wallet);
    const observed_at = new Date().toISOString();
    const assets = new Map<string, CryptoAsset>();
    const prices = new Map<string, CryptoSnapshot['prices'][number]>();
    const token = (raw: unknown) => {
      const value = object(raw);
      const asset = debankAsset(value, chain);
      assets.set(asset.id, asset);
      if (value['price'] !== undefined && value['price'] !== null) {
        const price = exactCryptoDecimal(value['price']);
        if (price.startsWith('-')) return invalid();
        if (price !== '0')
          prices.set(asset.id, {
            asset_id: asset.id,
            quote_currency: 'USD',
            price,
            observed_at,
            provider: this.id,
            market_cap: null,
            volume_24h: null,
          });
      }
      return { asset_id: asset.id, amount: exactCryptoDecimal(value['amount']) };
    };
    const tokens = array(
      await this.get(address, 'token_list', { chain_id: chain, is_all: 'false' }, signal),
    );
    const balances = tokens
      .map((value) => ({ ...token(value), observed_at }))
      .map(({ asset_id, amount, observed_at }) => ({
        asset_id,
        total: amount,
        available: null,
        locked: null,
        observed_at,
      }));
    const protocols = array(
      await this.get(address, 'complex_protocol_list', { chain_id: chain }, signal),
    );
    const positions: CryptoNormalizedPosition[] = [];
    const identities = new Map<string, number>();
    for (const raw of protocols) {
      const protocol = object(raw);
      if (protocol['chain'] !== chain) return invalid();
      for (const rawItem of array(protocol['portfolio_item_list'])) {
        const item = object(rawItem),
          detail = object(item['detail']),
          stats = object(item['stats']);
        const detailTypes = array(item['detail_types']).map((value) => text(value, 64));
        const name = text(item['name']);
        const supplied = array(detail['supply_token_list'] ?? []).map(token);
        const debts = array(detail['borrow_token_list'] ?? [])
          .map(token)
          .map((value) => ({ ...value, kind: 'borrowed' as const }));
        const rewards = array(detail['reward_token_list'] ?? [])
          .map(token)
          .map((value) => ({ ...value, claimed: false }));
        const unsupported = detailTypes.filter(
          (type) => !['common', 'lending', 'locked', 'farming', 'leveraged_farming'].includes(type),
        );
        if (detail['supply_nft_list'] || detail['borrow_nft_list']) unsupported.push('nft_assets');
        // DeBank has no position identifier. Membership, pool identity and name are stable across amount updates;
        // identical unidentified positions are grouped by ordinal and explicitly advertised as unstable.
        const identity = JSON.stringify([
          wallet.chain,
          protocol['id'],
          name,
          detail['description'] ?? null,
          supplied.map((v) => v.asset_id).sort(),
          debts.map((v) => v.asset_id).sort(),
        ]);
        const base = createHash('sha256').update(identity).digest('hex');
        const ordinal = identities.get(base) ?? 0;
        identities.set(base, ordinal + 1);
        if (ordinal > 0) unsupported.push('duplicate_position_identity');
        const kind: CryptoNormalizedPosition['kind'] =
          detailTypes.includes('leveraged_farming') || /farm/i.test(name)
            ? 'farming'
            : detailTypes.includes('lending') || /lend|borrow/i.test(name)
              ? 'lending'
              : /liquidity|pool/i.test(name)
                ? 'liquidity_pool'
                : /stake|staked|lock/i.test(name) || detailTypes.includes('locked')
                  ? 'staking'
                  : 'other';
        positions.push({
          id: `debank:${base}:${ordinal}`,
          chain: wallet.chain,
          protocol_id: text(protocol['id']),
          protocol_name: optionalText(protocol['name']),
          name,
          kind,
          assets: supplied,
          debts,
          rewards,
          net_usd: exactCryptoDecimal(stats['net_usd_value']),
          updated_at: item['update_at'] == null ? null : debankTime(item['update_at']),
          unsupported_details: unsupported,
        });
      }
    }
    if (positions.length > 10000) return invalid();
    // This endpoint's chain value already includes tokens and protocol net assets.
    // Never use its cross-chain aggregate or add its positions/balances again.
    const totalBalance = object(await this.get(address, 'total_balance', {}, signal));
    const selectedTotals = array(totalBalance['chain_list'])
      .map(object)
      .filter((value) => value['id'] === chain);
    if (selectedTotals.length > 1) return invalid();
    const total_usd =
      selectedTotals[0] === undefined ? null : exactCryptoDecimal(selectedTotals[0]['usd_value']);
    return {
      observed_at,
      assets: [...assets.values()],
      balances,
      positions,
      prices: [...prices.values()],
      total_usd,
      warnings: [
        ...(total_usd === null ? ['debank_selected_chain_total_unavailable'] : []),
        'debank_position_identity_inferred',
        'debank_nft_and_specialized_details_not_normalized',
      ],
    };
  }
  async history(
    wallet: CryptoWallet,
    request: CryptoHistoryRequest,
    signal?: AbortSignal,
  ): Promise<CryptoHistoryPage> {
    const { address, chain } = this.selectedWallet(wallet);
    const until = Date.parse(request.until),
      since = request.since === null ? 0 : Date.parse(request.since);
    if (
      !Number.isFinite(until) ||
      !Number.isFinite(since) ||
      since < 0 ||
      until < since ||
      !Number.isInteger(request.limit) ||
      request.limit < 1 ||
      request.limit > 1000
    )
      return invalid();
    const count = Math.min(request.limit, 20);
    let start = Math.floor(until / 1000) + 1;
    let seen: string[] = [];
    if (request.cursor !== null) {
      if (request.cursor.length > 8192) return invalid();
      try {
        const cursor = object(JSON.parse(request.cursor));
        if (
          cursor['chain'] !== wallet.chain ||
          cursor['until'] !== request.until ||
          cursor['since'] !== request.since ||
          cursor['count'] !== count
        )
          return invalid();
        start = Number(cursor['start']);
        seen = array(cursor['seen']).map((value) => text(value));
        if (
          !Number.isSafeInteger(start) ||
          start < 0 ||
          start > Math.floor(until / 1000) + 1 ||
          seen.length > 20
        )
          return invalid();
      } catch {
        return invalid();
      }
    }
    const result = object(
      await this.get(
        address,
        'history_list',
        { chain_id: chain, start_time: String(start), page_count: String(count) },
        signal,
      ),
    );
    const tokenDict = object(result['token_dict']);
    const assets = new Map<string, CryptoAsset>();
    const getAsset = (id: unknown) => {
      const tokenId = text(id);
      const asset = debankAsset(object(tokenDict[tokenId]), chain);
      assets.set(asset.id, asset);
      return asset.id;
    };
    const rawItems = array(result['history_list']);
    if (rawItems.length > count) return invalid();
    const transactions: CryptoTransaction[] = [];
    let oldest = start * 1000;
    const boundary = new Map<number, string[]>();
    for (const raw of rawItems) {
      const item = object(raw),
        tx = object(item['tx']);
      if (item['chain'] !== chain) return invalid();
      const occurred_at = debankTime(item['time_at']);
      const time = Date.parse(occurred_at);
      if (time >= start * 1000) return invalid();
      oldest = Math.min(oldest, time);
      const hash = text(item['id']).toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(hash)) return invalid();
      const second = Math.floor(time / 1000);
      boundary.set(second, [...(boundary.get(second) ?? []), hash]);
      if (seen.includes(hash) || time < since || time > until) continue;
      const sends = array(item['sends'] ?? []).map((v) => {
        const transfer = object(v),
          to = optionalText(transfer['to_addr']);
        return {
          asset_id: getAsset(transfer['token_id']),
          amount: exactCryptoDecimal(transfer['amount']),
          from: address,
          to,
          direction: to?.toLowerCase() === address ? ('self' as const) : ('out' as const),
        };
      });
      const receives = array(item['receives'] ?? []).map((v) => {
        const transfer = object(v),
          from = optionalText(transfer['from_addr']);
        return {
          asset_id: getAsset(transfer['token_id']),
          amount: exactCryptoDecimal(transfer['amount']),
          from,
          to: address,
          direction: from?.toLowerCase() === address ? ('self' as const) : ('in' as const),
        };
      });
      const isSwap = item['cate_id'] === 'swap' && sends.length === 1 && receives.length === 1;
      const fees: CryptoTransaction['fees'][number][] = [];
      if (tx['eth_gas_fee'] != null && optionalText(tx['from_addr'])?.toLowerCase() === address) {
        // eth_gas_fee is the chain's native fee quantity (not a USD amount).
        const native = debankAsset({ id: chain, chain }, chain);
        assets.set(native.id, native);
        fees.push({
          asset_id: native.id,
          amount: exactCryptoDecimal(tx['eth_gas_fee']),
          kind: 'network',
        });
      }
      transactions.push({
        id: `${wallet.chain}:${hash}`,
        source_id: hash,
        chain: wallet.chain,
        hash,
        block_number: null,
        block_hash: null,
        occurred_at,
        status: tx['status'] === '0' ? 'failed' : tx['status'] === '1' ? 'confirmed' : 'pending',
        kind: isSwap ? 'trade' : sends.length + receives.length > 0 ? 'transfer' : 'unknown',
        transfers: [...sends, ...receives],
        trades: isSwap
          ? [{ sold: sends[0]!, bought: receives[0]!, venue: optionalText(item['project_id']) }]
          : [],
        rewards: [],
        fees,
      });
    }
    const complete = rawItems.length < count || oldest < since;
    if (!complete && transactions.length === 0 && seen.length > 0)
      throw new CryptoProviderFailure('crypto_provider_invalid_response');
    const next_cursor = complete
      ? null
      : JSON.stringify({
          chain: wallet.chain,
          until: request.until,
          since: request.since,
          count,
          start: Math.floor(oldest / 1000) + 1,
          seen: boundary.get(Math.floor(oldest / 1000)) ?? [],
        });
    return {
      transactions,
      assets: [...assets.values()],
      next_cursor,
      complete,
      warnings: [
        'debank_history_provider_retention_unknown',
        'debank_history_no_block_or_log_identity',
        'debank_history_rewards_not_classified',
        'debank_history_same_second_saturation_fails_explicitly',
      ],
    };
  }
}

/** Official DeBank identifiers mapped to canonical EVM chain identity. Unsupported chains fail closed. */
const debankChains: Readonly<Record<string, string>> = {
  eth: 'eip155:1',
  bsc: 'eip155:56',
  matic: 'eip155:137',
  arb: 'eip155:42161',
  op: 'eip155:10',
  base: 'eip155:8453',
  avax: 'eip155:43114',
  ftm: 'eip155:250',
  xdai: 'eip155:100',
  celo: 'eip155:42220',
  linea: 'eip155:59144',
  scroll: 'eip155:534352',
  era: 'eip155:324',
  blast: 'eip155:81457',
  sonic: 'eip155:146',
  mantle: 'eip155:5000',
  taiko: 'eip155:167000',
  mode: 'eip155:34443',
  polygon_zkevm: 'eip155:1101',
  zora: 'eip155:7777777',
};
function debankTime(value: unknown): string {
  const seconds = Number(exactCryptoDecimal(value));
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 8640000000000) return invalid();
  return new Date(seconds * 1000).toISOString();
}
function debankAsset(token: Record<string, unknown>, selectedChain: string): CryptoAsset {
  if (token['chain'] !== selectedChain) return invalid();
  const chain = debankChains[selectedChain];
  if (!chain) return invalid();
  const upstream = text(token['id']).toLowerCase();
  const contract_address = /^0x[0-9a-f]{40}$/.test(upstream) ? upstream : null;
  if (contract_address === null && upstream !== selectedChain) return invalid();
  const decimals = token['decimals'] == null ? null : Number(token['decimals']);
  if (decimals !== null && (!Number.isInteger(decimals) || decimals < 0 || decimals > 255))
    return invalid();
  return {
    id: `${chain}/${contract_address ? 'erc20:' + contract_address : 'native'}`,
    chain,
    contract_address,
    symbol:
      optionalText(token['optimized_symbol']) ??
      optionalText(token['display_symbol']) ??
      optionalText(token['symbol']),
    name: optionalText(token['name']),
    decimals,
    coingecko_id: null,
    logo_url: optionalText(token['logo_url']),
  };
}
