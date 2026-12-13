import { exactCryptoDecimal, readExactCryptoJson } from './transport.js';
import { CryptoProviderFailure } from './provider.js';
import type { CryptoAsset, CryptoMarketDataProvider, CryptoPricePoint } from './model.js';

export interface CoinGeckoConfig {
  readonly plan?: 'demo' | 'pro';
  readonly apiKey?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}
type ObjectValue = Record<string, unknown>;
const fail = (): never => {
  throw new CryptoProviderFailure('crypto_provider_invalid_response');
};
const object = (v: unknown): ObjectValue =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as ObjectValue) : fail();
const string = (v: unknown): string =>
  typeof v === 'string' && v.length > 0 && v.length <= 256 ? v : fail();
const identifier = (v: unknown): string => {
  const s = string(v);
  return /^[a-z0-9][a-z0-9-]{0,127}$/.test(s) ? s : fail();
};
const decimal = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  const result = exactCryptoDecimal(v);
  return result.startsWith('-') ? fail() : result;
};
const timestamp = (v: unknown, scale = 1): string => {
  const n = Number(string(v));
  return Number.isSafeInteger(n) && n >= 0 && n * scale <= 8640000000000000
    ? new Date(n * scale).toISOString()
    : fail();
};

/** Independent metadata and USD observations; never resolves symbols as identities. */
export class CoinGeckoMarketDataProvider implements CryptoMarketDataProvider {
  readonly id = 'coingecko';
  private readonly cache = new Map<string, { expires: number; value: unknown }>();
  private readonly now: () => number;
  private readonly transport: typeof fetch;
  constructor(private readonly config: CoinGeckoConfig = {}) {
    this.now = config.now ?? Date.now;
    this.transport = config.fetch ?? fetch;
    if (
      (config.plan !== undefined && !['demo', 'pro'].includes(config.plan)) ||
      (config.apiKey !== undefined && !/^[\x21-\x7e]{1,512}$/.test(config.apiKey)) ||
      (config.plan === 'pro' && !config.apiKey)
    )
      throw new CryptoProviderFailure('crypto_provider_rejected');
  }
  private async get(
    path: string,
    parameters: Record<string, string>,
    ttl: number,
    signal?: AbortSignal,
    allowMissing = false,
  ): Promise<unknown> {
    const url = new URL(
      '/api/v3/' + path,
      this.config.plan === 'pro' ? 'https://pro-api.coingecko.com' : 'https://api.coingecko.com',
    );
    url.search = new URLSearchParams(parameters).toString();
    const key = url.href;
    const cached = this.cache.get(key);
    if (cached && cached.expires > this.now()) return cached.value;
    const bounded = AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (this.config.apiKey)
          headers[this.config.plan === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] =
            this.config.apiKey;
        const response = await this.transport(url, { headers, redirect: 'error', signal: bounded });
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 404 && allowMissing) {
            if (this.cache.size >= 512) this.cache.delete(this.cache.keys().next().value!);
            this.cache.set(key, { value: null, expires: this.now() + ttl });
            return null;
          }
          if ([429, 502, 503, 504].includes(response.status) && attempt === 0) {
            const retry = response.headers.get('retry-after');
            const delay =
              retry === null
                ? 1000
                : /^\d+$/.test(retry)
                  ? Number(retry) * 1000
                  : Date.parse(retry) - this.now();
            if (Number.isFinite(delay) && delay >= 0 && delay <= 3000) {
              await new Promise<void>((resolve, reject) => {
                const abort = () => {
                  clearTimeout(timer);
                  reject(new CryptoProviderFailure('crypto_provider_unavailable'));
                };
                const timer = setTimeout(() => {
                  bounded.removeEventListener('abort', abort);
                  resolve();
                }, delay);
                bounded.addEventListener('abort', abort, { once: true });
                if (bounded.aborted) abort();
              });
              continue;
            }
          }
          throw new CryptoProviderFailure(
            response.status === 429
              ? 'crypto_provider_rate_limited'
              : [400, 401, 403, 404].includes(response.status)
                ? 'crypto_provider_rejected'
                : 'crypto_provider_unavailable',
          );
        }
        const value = await readExactCryptoJson(response);
        if (this.cache.size >= 512) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(key, { value, expires: this.now() + ttl });
        return value;
      }
      throw new CryptoProviderFailure('crypto_provider_rate_limited');
    } catch (error) {
      if (error instanceof CryptoProviderFailure) throw error;
      throw new CryptoProviderFailure('crypto_provider_unavailable');
    }
  }
  async resolveAssets(
    assets: readonly CryptoAsset[],
    signal?: AbortSignal,
  ): Promise<readonly CryptoAsset[]> {
    if (assets.length > 500) throw new CryptoProviderFailure('crypto_provider_rejected');
    const result: CryptoAsset[] = [];
    let platforms: ObjectValue[] | undefined;
    for (const asset of assets) {
      let platform: ObjectValue | undefined;
      if (/^eip155:\d+$/.test(asset.chain)) {
        if (!platforms) {
          const value = await this.get('asset_platforms', {}, 86400000, signal);
          if (!Array.isArray(value)) fail();
          platforms = (value as unknown[]).map(object);
        }
        platform = platforms.find((p) => p['chain_identifier'] === asset.chain.slice(7));
      }
      let id = asset.coingecko_id;
      let metadata: ObjectValue | undefined;
      if (asset.contract_address !== null) {
        if (!platform || !/^0x[0-9a-f]{40}$/i.test(asset.contract_address)) {
          result.push({ ...asset, coingecko_id: null });
          continue;
        }
        const raw = await this.get(
          `coins/${identifier(platform['id'])}/contract/${asset.contract_address.toLowerCase()}`,
          {},
          86400000,
          signal,
          true,
        );
        if (raw === null) {
          result.push({ ...asset, coingecko_id: null });
          continue;
        }
        const data = object(raw);
        id = identifier(data['id']);
        metadata = data;
      } else if (platform) {
        id = platform['native_coin_id'] == null ? null : identifier(platform['native_coin_id']);
      } else if (!asset.chain.startsWith('exchange:')) {
        // Unsupported network identity cannot be rescued by a name or claimed ID.
        result.push({ ...asset, coingecko_id: null });
        continue;
      }
      if (!id) {
        result.push({ ...asset, coingecko_id: null });
        continue;
      }
      const raw =
        metadata ??
        (await this.get(
          `coins/${identifier(id)}`,
          {
            localization: 'false',
            tickers: 'false',
            market_data: 'false',
            community_data: 'false',
            developer_data: 'false',
            sparkline: 'false',
          },
          86400000,
          signal,
          true,
        ));
      if (raw === null) {
        result.push({ ...asset, coingecko_id: null });
        continue;
      }
      const data = object(raw);
      if (identifier(data['id']) !== id) fail();
      let decimals = asset.decimals;
      if (asset.contract_address !== null && platform) {
        const details = object(object(data['detail_platforms'])[identifier(platform['id'])]);
        if (
          string(details['contract_address']).toLowerCase() !== asset.contract_address.toLowerCase()
        )
          fail();
        if (details['decimal_place'] != null) {
          decimals = Number(string(details['decimal_place']));
          if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) fail();
        }
      }
      const image = object(data['image'])['small'];
      const logo =
        typeof image === 'string' &&
        image.length <= 256 &&
        /^https:\/\/(?:assets|coin-images)\.coingecko\.com\//.test(image)
          ? image
          : null;
      result.push({
        ...asset,
        coingecko_id: id,
        symbol: string(data['symbol']),
        name: string(data['name']),
        decimals,
        logo_url: logo,
      });
    }
    return result;
  }
  async currentPrices(
    assets: readonly CryptoAsset[],
    signal?: AbortSignal,
  ): Promise<readonly CryptoPricePoint[]> {
    if (assets.length > 500) throw new CryptoProviderFailure('crypto_provider_rejected');
    const ids = [
      ...new Set(assets.flatMap((a) => (a.coingecko_id ? [identifier(a.coingecko_id)] : []))),
    ].sort();
    if (!ids.length) return [];
    const data = object(
      await this.get(
        'simple/price',
        {
          ids: ids.join(','),
          vs_currencies: 'usd',
          precision: 'full',
          include_market_cap: 'true',
          include_24hr_vol: 'true',
          include_last_updated_at: 'true',
        },
        60000,
        signal,
      ),
    );
    return assets.flatMap((asset) => {
      if (!asset.coingecko_id || data[asset.coingecko_id] == null) return [];
      const row = object(data[asset.coingecko_id]);
      const price = decimal(row['usd']);
      if (price === null || row['last_updated_at'] == null) return [];
      return [
        {
          asset_id: asset.id,
          quote_currency: 'USD' as const,
          price,
          observed_at: timestamp(row['last_updated_at'], 1000),
          provider: this.id,
          market_cap: decimal(row['usd_market_cap']),
          volume_24h: decimal(row['usd_24h_vol']),
        },
      ];
    });
  }
  async historicalPrices(
    asset: CryptoAsset,
    from: string,
    to: string,
    signal?: AbortSignal,
    interval?: 'daily',
  ): Promise<readonly CryptoPricePoint[]> {
    const start = Date.parse(from),
      end = Date.parse(to);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end < start ||
      end - start > 90 * 86400000 ||
      end > this.now()
    )
      throw new CryptoProviderFailure('crypto_provider_rejected');
    if (!asset.coingecko_id) return [];
    const data = object(
      await this.get(
        `coins/${identifier(asset.coingecko_id)}/market_chart/range`,
        {
          vs_currency: 'usd',
          from: String(Math.floor(start / 1000)),
          to: String(Math.floor(end / 1000)),
          precision: 'full',
          ...(interval ? { interval } : {}),
        },
        3600000,
        signal,
      ),
    );
    const series = (v: unknown): Map<string, string | null> => {
      if (!Array.isArray(v) || v.length > 10000) return fail();
      return new Map(
        v.map((row) => {
          if (!Array.isArray(row) || row.length !== 2) return fail();
          return [timestamp(row[0]), decimal(row[1])];
        }),
      );
    };
    const caps = series(data['market_caps']),
      volumes = series(data['total_volumes']);
    return [...series(data['prices'])].flatMap(([time, price]) =>
      price === null || Date.parse(time) < start || Date.parse(time) > end
        ? []
        : [
            {
              asset_id: asset.id,
              quote_currency: 'USD' as const,
              price,
              observed_at: time,
              provider: this.id,
              market_cap: caps.get(time) ?? null,
              volume_24h: volumes.get(time) ?? null,
            },
          ],
    );
  }
}
