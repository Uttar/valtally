import { describe, expect, it, vi } from 'vitest';
import { DeBankProvider } from './debank.js';
import { exactCryptoDecimal } from './transport.js';
import { CryptoProviderFailure } from './provider.js';
const address = '0x' + 'a'.repeat(40);
const key = 'synthetic-debank-key';
const wallet = {
  id: 'synthetic-wallet',
  kind: 'blockchain' as const,
  provider: 'debank',
  chain: 'eip155:1',
  address,
  exchange: null,
};
const contract = '0x' + 'b'.repeat(40);
function detailedToken(amount: string) {
  return {
    id: contract,
    chain: 'eth',
    name: 'Synthetic asset',
    symbol: 'SYN',
    decimals: 18,
    amount,
    price: '1.5',
  };
}
describe('DeBank normalized selected-chain observations', () => {
  it('keeps lending supply, debt and unclaimed rewards separate with canonical identity', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify([detailedToken('1.000000000000000001')])))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              id: 'synthetic-lending',
              chain: 'eth',
              name: 'Synthetic lending',
              portfolio_item_list: [
                {
                  name: 'Lending',
                  detail_types: ['lending'],
                  stats: { net_usd_value: '-2.5' },
                  update_at: '1700000000',
                  detail: {
                    supply_token_list: [detailedToken('3')],
                    borrow_token_list: [detailedToken('5')],
                    reward_token_list: [detailedToken('0.25')],
                  },
                },
              ],
            },
          ]),
        ),
      );
    transport.mockResolvedValueOnce(
      new Response(
        '{"total_usd_value":999999999999999999,"chain_list":[{"id":"eth","usd_value":9007199254740993.123456789},{"id":"bsc","usd_value":42}]}',
      ),
    );
    const result = await new DeBankProvider(key, transport).snapshot(wallet);
    const asset_id = `eip155:1/erc20:${contract}`;
    expect(result.assets).toHaveLength(1);
    expect(result.balances[0]).toMatchObject({ asset_id, total: '1.000000000000000001' });
    expect(result.positions[0]).toMatchObject({
      kind: 'lending',
      assets: [{ asset_id, amount: '3' }],
      debts: [{ asset_id, amount: '5', kind: 'borrowed' }],
      rewards: [{ asset_id, amount: '0.25', claimed: false }],
      net_usd: '-2.5',
    });
    expect(result.total_usd).toBe('9007199254740993.123456789');
    expect(result.warnings).not.toContain('debank_selected_chain_total_unavailable');
    expect(transport).toHaveBeenCalledTimes(3);
    expect((transport.mock.calls[2]![0] as URL).pathname).toBe('/v1/user/total_balance');
    for (const [url] of transport.mock.calls.slice(0, 2))
      expect((url as URL).searchParams.get('chain_id')).toBe('eth');
  });
  it('keeps a missing selected-chain total unknown rather than using the cross-chain aggregate', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('[]'))
      .mockResolvedValueOnce(new Response('[]'))
      .mockResolvedValueOnce(
        new Response('{"total_usd_value":42,"chain_list":[{"id":"bsc","usd_value":42}]}'),
      );
    const result = await new DeBankProvider(key, transport).snapshot(wallet);
    expect(result.total_usd).toBeNull();
    expect(result.warnings).toContain('debank_selected_chain_total_unavailable');
  });
  it('rejects a mismatched chain before requesting credentials', async () => {
    const transport = vi.fn<typeof fetch>();
    await expect(
      new DeBankProvider(key, transport).snapshot({ ...wallet, chain: 'solana:mainnet' }),
    ).rejects.toMatchObject({ code: 'crypto_provider_rejected' });
    expect(transport).not.toHaveBeenCalled();
  });
  it('uses chain/hash identity, exact transfer quantities and native network fees', async () => {
    const hash = '0x' + 'c'.repeat(64);
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          token_dict: { [contract]: detailedToken('0') },
          history_list: [
            {
              chain: 'eth',
              id: hash,
              time_at: '1700000000',
              cate_id: 'send',
              sends: [
                {
                  token_id: contract,
                  amount: '0.123456789012345678',
                  to_addr: '0x' + 'd'.repeat(40),
                },
              ],
              receives: [],
              tx: { status: '1', from_addr: address, eth_gas_fee: '0.000000000000000001' },
            },
          ],
        }),
      ),
    );
    const result = await new DeBankProvider(key, transport).history(wallet, {
      cursor: null,
      since: null,
      until: '2023-11-15T00:00:00.000Z',
      limit: 20,
    });
    expect(result.complete).toBe(true);
    expect(result.transactions[0]).toMatchObject({
      id: `eip155:1:${hash}`,
      status: 'confirmed',
      transfers: [
        {
          asset_id: `eip155:1/erc20:${contract}`,
          amount: '0.123456789012345678',
          direction: 'out',
        },
      ],
      fees: [{ asset_id: 'eip155:1/native', amount: '0.000000000000000001', kind: 'network' }],
    });
  });
  it('refuses to skip a saturated same-second history boundary', async () => {
    const history_list = Array.from({ length: 20 }, (_, index) => ({
      chain: 'eth',
      id: '0x' + index.toString(16).padStart(64, '0'),
      time_at: '1700000000',
      cate_id: 'approve',
      sends: [],
      receives: [],
      tx: { status: '1' },
    }));
    const transport = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ token_dict: {}, history_list }))),
      );
    const provider = new DeBankProvider(key, transport);
    const request = { cursor: null, since: null, until: '2023-11-15T00:00:00.000Z', limit: 20 };
    const result = await provider.history(wallet, request);
    expect(result.complete).toBe(false);
    await expect(
      provider.history(wallet, { ...request, cursor: result.next_cursor }),
    ).rejects.toMatchObject({ code: 'crypto_provider_invalid_response' });
    expect((transport.mock.calls[1]![0] as URL).searchParams.get('start_time')).toBe('1700000001');
  });
});

describe('DeBank bounded HTTP and exact decimal boundary', () => {
  it('captures numeric JSON lexemes before unsafe decimal values are rounded', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          '[{"id":"eth","chain":"eth","name":null,"symbol":"ETH","amount":9007199254740993.123456789,"price":1e-8}]',
        ),
      )
      .mockResolvedValueOnce(new Response('[]'))
      .mockResolvedValueOnce(new Response('{"chain_list":[]}'));
    const result = await new DeBankProvider(key, transport).snapshot(wallet);
    expect(result.balances[0]?.total).toBe('9007199254740993.123456789');
    expect(result.prices[0]?.price).toBe('0.00000001');
    for (const [url, options] of transport.mock.calls) {
      expect((url as URL).origin).toBe('https://pro-openapi.debank.com');
      expect(options).toMatchObject({ headers: { AccessKey: key }, redirect: 'error' });
      expect(options?.signal).toBeInstanceOf(AbortSignal);
    }
  });
  it.each([
    [401, 'crypto_provider_rejected', 1],
    [403, 'crypto_provider_rejected', 1],
    [429, 'crypto_provider_rate_limited', 2],
    [500, 'crypto_provider_unavailable', 2],
  ])('sanitizes HTTP %s and bounds retries', async (status, code, attempts) => {
    const transport = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(new Response('synthetic-secret-prose', { status: Number(status) })),
      );
    await expect(new DeBankProvider(key, transport).snapshot(wallet)).rejects.toMatchObject({
      code,
    });
    expect(transport).toHaveBeenCalledTimes(Number(attempts));
  });
  it('respects short Retry-After delays and refuses to retry long provider backoff', async () => {
    vi.useFakeTimers();
    try {
      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '2' } }))
        .mockResolvedValueOnce(new Response('[]'))
        .mockResolvedValueOnce(new Response('[]'))
        .mockResolvedValueOnce(new Response('{"chain_list":[]}'));
      const pending = new DeBankProvider(key, transport).snapshot(wallet);
      await vi.advanceTimersByTimeAsync(1999);
      expect(transport).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      transport
        .mockReset()
        .mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': '60' } }));
      await expect(new DeBankProvider(key, transport).snapshot(wallet)).rejects.toMatchObject({
        code: 'crypto_provider_rate_limited',
      });
      expect(transport).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it('bounds response size and sanitizes network failures', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(' '.repeat(4 * 1024 * 1024 + 1)));
    await expect(new DeBankProvider(key, transport).snapshot(wallet)).rejects.toMatchObject({
      code: 'crypto_provider_invalid_response',
    });
    transport.mockRejectedValue(new Error(key));
    await expect(new DeBankProvider(key, transport).snapshot(wallet)).rejects.toMatchObject({
      message: 'crypto_provider_unavailable',
    });
  });
  it.each([
    ['1e-18', '0.000000000000000001'],
    ['-0.00', '0'],
    ['100.0100', '100.01'],
    ['1.234e3', '1234'],
  ])('normalizes %s exactly', (input, output) => expect(exactCryptoDecimal(input)).toBe(output));
  it.each(['NaN', 'Infinity', '1e99999', '1e-120', '', '1.2.3', 0.1])(
    'rejects invalid or already rounded amounts',
    (value) => expect(() => exactCryptoDecimal(value)).toThrow(CryptoProviderFailure),
  );
});
