import { describe, expect, it } from 'vitest';
import { CoinGeckoMarketDataProvider } from './coingecko.js';
import type { CryptoAsset } from './model.js';
const asset: CryptoAsset = {
  id: 'exchange:test/asset:btc',
  chain: 'exchange:test',
  contract_address: null,
  symbol: 'BTC',
  name: null,
  decimals: null,
  coingecko_id: 'bitcoin',
  logo_url: null,
};
describe('CoinGecko independent market data', () => {
  it('retains exact numeric lexemes and batches/caches IDs without exposing the key', async () => {
    const calls: URL[] = [];
    const provider = new CoinGeckoMarketDataProvider({
      apiKey: 'synthetic-key',
      fetch: (url, init) => {
        calls.push(new URL(url instanceof Request ? url.url : url));
        expect(new Headers(init?.headers).get('x-cg-demo-api-key')).toBe('synthetic-key');
        return Promise.resolve(
          new Response(
            '{"bitcoin":{"usd":0.123456789012345678901,"usd_market_cap":9007199254740993,"usd_24h_vol":null,"last_updated_at":1700000000}}',
          ),
        );
      },
    });
    const first = await provider.currentPrices([asset, { ...asset, id: 'second' }]);
    expect(first).toHaveLength(2);
    expect(first[0]?.price).toBe('0.123456789012345678901');
    expect(first[0]?.market_cap).toBe('9007199254740993');
    expect(first[0]?.volume_24h).toBeNull();
    await provider.currentPrices([asset]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.searchParams.get('ids')).toBe('bitcoin');
    expect(calls[0]?.href).not.toContain('synthetic-key');
  });
  it('does not manufacture zero prices for unknown or missing assets', async () => {
    const provider = new CoinGeckoMarketDataProvider({
      fetch: () => Promise.resolve(new Response('{"bitcoin":{"usd":null}}')),
    });
    expect(await provider.currentPrices([asset])).toEqual([]);
    expect(await provider.currentPrices([{ ...asset, coingecko_id: null }])).toEqual([]);
  });
  it('matches network and contract independently of symbols and claimed IDs', async () => {
    const provider = new CoinGeckoMarketDataProvider({
      fetch: (url) => {
        const path = new URL(url instanceof Request ? url.url : url).pathname;
        if (path.endsWith('asset_platforms'))
          return Promise.resolve(
            new Response('[{"id":"ethereum","chain_identifier":1,"native_coin_id":"ethereum"}]'),
          );
        expect(path).toContain(
          '/coins/ethereum/contract/0x1111111111111111111111111111111111111111',
        );
        return Promise.resolve(
          new Response(
            '{"id":"real-token","symbol":"btc","name":"Real token","image":{"small":"https://assets.coingecko.com/token.png"},"detail_platforms":{"ethereum":{"decimal_place":18,"contract_address":"0x1111111111111111111111111111111111111111"}}}',
          ),
        );
      },
    });
    const result = await provider.resolveAssets([
      {
        ...asset,
        chain: 'eip155:1',
        contract_address: '0x1111111111111111111111111111111111111111',
      },
    ]);
    expect(result[0]?.coingecko_id).toBe('real-token');
    expect(result[0]?.decimals).toBe(18);
  });
  it('keeps known asset metadata when another contract is absent from the catalog', async () => {
    let missingCalls = 0;
    const provider = new CoinGeckoMarketDataProvider({
      fetch: (url) => {
        const path = new URL(url instanceof Request ? url.url : url).pathname;
        if (path.endsWith('asset_platforms'))
          return Promise.resolve(
            new Response('[{"id":"ethereum","chain_identifier":1,"native_coin_id":"ethereum"}]'),
          );
        if (path.includes('/contract/')) {
          missingCalls++;
          return Promise.resolve(new Response('Not found', { status: 404 }));
        }
        return Promise.resolve(
          new Response('{"id":"ethereum","symbol":"eth","name":"Ethereum","image":{}}'),
        );
      },
    });
    const inputs = [
      {
        ...asset,
        chain: 'eip155:1',
        contract_address: '0x1111111111111111111111111111111111111111',
      },
      { ...asset, chain: 'eip155:1', coingecko_id: null },
    ];
    expect((await provider.resolveAssets(inputs)).map((item) => item.coingecko_id)).toEqual([
      null,
      'ethereum',
    ]);
    await provider.resolveAssets(inputs);
    expect(missingCalls).toBe(1);
  });
  it('rejects contract metadata that mismatches the exact network mapping', async () => {
    const provider = new CoinGeckoMarketDataProvider({
      fetch: (url) =>
        Promise.resolve(
          new Response(
            new URL(url instanceof Request ? url.url : url).pathname.endsWith('asset_platforms')
              ? '[{"id":"ethereum","chain_identifier":1,"native_coin_id":"ethereum"}]'
              : '{"id":"token","symbol":"t","name":"Token","detail_platforms":{"ethereum":{"contract_address":"0x2222222222222222222222222222222222222222"}},"image":{}}',
          ),
        ),
    });
    await expect(
      provider.resolveAssets([
        {
          ...asset,
          chain: 'eip155:1',
          contract_address: '0x1111111111111111111111111111111111111111',
        },
      ]),
    ).rejects.toThrow('crypto_provider_invalid_response');
  });
  it('clears a claimed native ID when the network catalog has no canonical mapping', async () => {
    const provider = new CoinGeckoMarketDataProvider({
      fetch: () =>
        Promise.resolve(
          new Response('[{"id":"synthetic","chain_identifier":1,"native_coin_id":null}]'),
        ),
    });
    const [resolved] = await provider.resolveAssets([{ ...asset, chain: 'eip155:1' }]);
    expect(resolved?.coingecko_id).toBeNull();
  });
  it('preserves history precision and missing market fields', async () => {
    const provider = new CoinGeckoMarketDataProvider({
      fetch: () =>
        Promise.resolve(
          new Response('{"prices":[[1700000000000,1e-20]],"market_caps":[],"total_volumes":[]}'),
        ),
    });
    const result = await provider.historicalPrices(
      asset,
      '2023-11-14T00:00:00Z',
      '2023-11-15T00:00:00Z',
    );
    expect(result[0]?.price).toBe('0.00000000000000000001');
    expect(result[0]?.market_cap).toBeNull();
    await expect(provider.historicalPrices(asset, '2020-01-01', '2021-01-01')).rejects.toThrow(
      'crypto_provider_rejected',
    );
  });
  it('sanitizes errors and does not immediately retry long Retry-After limits', async () => {
    let calls = 0;
    const provider = new CoinGeckoMarketDataProvider({
      fetch: () => {
        calls++;
        return Promise.resolve(
          new Response('private upstream error', {
            status: 429,
            headers: { 'retry-after': '120' },
          }),
        );
      },
    });
    await expect(provider.currentPrices([asset])).rejects.toThrow('crypto_provider_rate_limited');
    expect(calls).toBe(1);
  });
});
