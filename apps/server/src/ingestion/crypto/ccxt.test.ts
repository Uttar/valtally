import ccxt from 'ccxt';
import { describe, expect, it, vi } from 'vitest';
import { CcxtProvider, parseExactCcxtJson, type CcxtReadOnlyClient } from './ccxt.js';

const wallet = {
  id: 'synthetic-account',
  kind: 'exchange' as const,
  provider: 'ccxt',
  chain: 'exchange:kraken',
  address: null,
  exchange: 'kraken',
};
const credentials = { api_key: 'synthetic-key', secret: 'synthetic-secret' };
function fixture() {
  const client: CcxtReadOnlyClient = {
    id: 'kraken',
    has: { fetchBalance: true, fetchMyTrades: true, fetchDeposits: true, fetchWithdrawals: true },
    urls: { api: { private: 'https://api.kraken.com' } },
    currencies: { BTC: { id: 'XXBT', name: 'Bitcoin' }, USD: { id: 'ZUSD', name: 'US Dollar' } },
    number: Number,
    parseJson: JSON.parse,
    parseNumber: Number,
    fetchImplementation: null,
    enableRateLimit: false,
    timeout: 0,
    verbose: true,
    enableLastHttpResponse: true,
    enableLastJsonResponse: true,
    enableLastResponseHeaders: true,
    loadMarkets: vi.fn().mockResolvedValue({}),
    privateGetDeposits: vi
      .fn<(parameters: Record<string, unknown>) => Promise<unknown>>()
      .mockResolvedValue({
        code: '200000',
        data: { currentPage: 1, totalPage: 0, totalNum: 0, pageSize: 20, items: [] },
      }),
    privateGetWithdrawals: vi.fn().mockResolvedValue({
      code: '200000',
      data: { currentPage: 1, totalPage: 0, totalNum: 0, pageSize: 20, items: [] },
    }),
    privateGetAccounts: vi.fn().mockResolvedValue({ code: '200000', data: [] }),
    safeCurrencyCode: (code) => code,
    fetchBalance: vi.fn().mockResolvedValue({
      total: { BTC: '0.123456789012345678' },
      free: { BTC: '0.1' },
      used: { BTC: '0.023456789012345678' },
    }),
    market: () => ({ spot: true, base: 'BTC', quote: 'USD' }),
    parseTransaction: (value) => value,
    parseTrades: (values) => values,
    parseTransactionsByType: (_type, values) => values,
    privatePostTradesHistory: vi
      .fn()
      .mockResolvedValue({ result: { trades: {}, cursor: { next: null } } }),
    privatePostDepositStatus: vi
      .fn()
      .mockResolvedValue({ result: { deposits: [], next_cursor: null } }),
    privatePostWithdrawStatus: vi
      .fn()
      .mockResolvedValue({ result: { withdrawals: [], next_cursor: null } }),
  };
  return { client, provider: new CcxtProvider('kraken', credentials, client) };
}
const request = {
  cursor: null,
  since: '2023-11-14T00:00:00.000Z',
  until: '2023-11-15T00:00:00.000Z',
  limit: 20,
};
describe('read-only CCXT exact observations', () => {
  it('preserves raw unsafe decimals and expands exponents without a float path', () => {
    expect(
      parseExactCcxtJson('{"amount":9007199254740993.123456789,"fee":1.234567890123456789e-18}'),
    ).toEqual({
      amount: '9007199254740993.123456789',
      fee: '0.000000000000000001234567890123456789',
    });
    const { client } = fixture();
    expect(client.parseNumber('1.234567890123456789e-18')).toBe(
      '0.000000000000000001234567890123456789',
    );
    expect(() => client.parseNumber(0.1)).toThrow();
    expect(client.number).toBe(String);
  });
  it('keeps exchange assets scoped and rejects already-rounded monetary values', async () => {
    const { client, provider } = fixture();
    expect(await provider.snapshot(wallet)).toMatchObject({
      balances: [
        {
          asset_id: 'exchange:kraken/asset:XXBT',
          total: '0.123456789012345678',
          available: '0.1',
          locked: '0.023456789012345678',
        },
      ],
      positions: [],
    });
    vi.spyOn(client, 'fetchBalance').mockResolvedValue({ total: { BTC: 0.1 } });
    await expect(provider.snapshot(wallet)).rejects.toMatchObject({
      code: 'crypto_provider_invalid_response',
    });
    expect(client.enableRateLimit).toBe(true);
    expect(client.verbose).toBe(false);
  });
  it('excludes Kraken Earn suffixes and leaves credit-adjusted availability unknown', async () => {
    const { client, provider } = fixture();
    client.currencies['BTC.F'] = { id: 'XBT.F' };
    vi.spyOn(client, 'fetchBalance').mockResolvedValue({
      total: { BTC: '1', 'BTC.F': '2' },
      free: { BTC: '0.9' },
      used: { BTC: '0.1' },
      info: { result: { XXBT: { balance: '1', credit: '0.5', credit_used: '0' } } },
    });
    const result = await provider.snapshot(wallet);
    expect(result.balances).toHaveLength(1);
    expect(result.balances[0]?.available).toBeNull();
    expect(result.warnings).toContain('ccxt_kraken_earn_balance_excluded');
    expect(result.warnings).toContain('ccxt_kraken_credit_availability_unknown');
  });
  it('follows native cursors without dropping trades that share a timestamp', async () => {
    const { client, provider } = fixture();
    const trade = {
      symbol: 'BTC/USD',
      timestamp: 1700000000000,
      side: 'buy',
      amount: '0.123456789012345678',
      cost: '2.000000000000000001',
      fee: { currency: 'USD', cost: '0.000000000000000001' },
      info: { margin: '0' },
    };
    vi.spyOn(client, 'privatePostTradesHistory')
      .mockResolvedValueOnce({
        result: { trades: { one: trade }, cursor: { next: 'synthetic-next-token' } },
      })
      .mockResolvedValueOnce({ result: { trades: { two: trade }, cursor: { next: null } } });
    const first = await provider.history(wallet, request);
    const second = await provider.history(wallet, { ...request, cursor: first.next_cursor });
    expect(first.transactions[0]).toMatchObject({
      id: 'exchange:kraken:trades:BTC%2FUSD:one',
      trades: [
        { sold: { amount: '2.000000000000000001' }, bought: { amount: '0.123456789012345678' } },
      ],
      fees: [{ amount: '0.000000000000000001', kind: 'trading' }],
    });
    expect(second.transactions[0]?.id).toBe('exchange:kraken:trades:BTC%2FUSD:two');
    expect(vi.spyOn(client, 'privatePostTradesHistory').mock.calls[1]![0]).toMatchObject({
      with_cursor: true,
      cursor: 'synthetic-next-token',
    });
    const deposits = await provider.history(wallet, { ...request, cursor: second.next_cursor });
    const withdrawals = await provider.history(wallet, {
      ...request,
      cursor: deposits.next_cursor,
    });
    expect(withdrawals.complete).toBe(true);
    expect(withdrawals.warnings).toContain('ccxt_kraken_funding_recent_only');
  });
  it('rejects repeated upstream cursors and sanitizes credential-bearing exceptions', async () => {
    const { client, provider } = fixture();
    vi.spyOn(client, 'privatePostTradesHistory').mockResolvedValue({
      result: { trades: {}, cursor: { next: 'repeat' } },
    });
    const first = await provider.history(wallet, request);
    await expect(
      provider.history(wallet, { ...request, cursor: first.next_cursor }),
    ).rejects.toMatchObject({ code: 'crypto_provider_invalid_response' });
    vi.spyOn(client, 'fetchBalance').mockRejectedValue(
      new Error('synthetic-secret private response'),
    );
    await expect(provider.snapshot(wallet)).rejects.toMatchObject({
      message: 'crypto_provider_unavailable',
    });
  });
  it('rejects unsupported snapshot methods and reports unsupported history streams', async () => {
    const { client, provider } = fixture();
    client.has['fetchMyTrades'] = false;
    client.has['fetchDeposits'] = false;
    client.has['fetchWithdrawals'] = false;
    const page = await provider.history(wallet, request);
    expect(page.transactions).toEqual([]);
    expect(page.warnings).toContain('ccxt_trades_unsupported');
    expect(vi.spyOn(client, 'privatePostTradesHistory')).not.toHaveBeenCalled();
    expect(
      new CcxtProvider('kraken', credentials, { ...client, has: {} }).capabilities.balances,
    ).toBe(false);
  });
  it('refuses a changed credential destination before calling fetch', async () => {
    const { client } = fixture();
    const transport = client.fetchImplementation as (target: string) => Promise<Response>;
    await expect(transport('https://example.invalid/private')).rejects.toMatchObject({
      code: 'crypto_provider_rejected',
    });
  });
});

describe('pinned Kraken parser integration with synthetic upstream responses', () => {
  it('preserves trade and funding decimals through real CCXT normalization', async () => {
    const real = new ccxt.kraken();
    real.setMarkets([
      {
        id: 'XXBTZUSD',
        symbol: 'BTC/USD',
        base: 'BTC',
        quote: 'USD',
        baseId: 'XXBT',
        quoteId: 'ZUSD',
        type: 'spot',
        spot: true,
        margin: false,
        swap: false,
        future: false,
        option: false,
        contract: false,
        active: true,
        info: { altname: 'XBTUSD' },
        precision: { amount: 0.00000001, price: 0.1 },
        limits: { amount: { min: 0.00000001 }, price: {}, cost: {} },
      },
    ]);
    const client = real as unknown as CcxtReadOnlyClient;
    client.currencies['BTC'] = { id: 'XXBT', code: 'BTC', name: 'Bitcoin' };
    client.currencies['USD'] = { id: 'ZUSD', code: 'USD', name: 'US Dollar' };
    vi.spyOn(client, 'loadMarkets').mockResolvedValue(real.markets);
    const provider = new CcxtProvider('kraken', credentials, client);
    vi.spyOn(client, 'privatePostTradesHistory').mockImplementation(() =>
      Promise.resolve(
        client.parseJson(
          `{"result":{"trades":{"synthetic-trade":{"ordertxid":"synthetic-order","pair":"XXBTZUSD","time":1700000000.25,"type":"buy","ordertype":"market","price":"2","cost":9007199254740993.123456789,"fee":1.234567890123456789e-18,"vol":"0.123456789012345678","margin":"0"}},"cursor":{"next":null}}}`,
        ),
      ),
    );
    vi.spyOn(client, 'privatePostDepositStatus').mockImplementation(() =>
      Promise.resolve(
        client.parseJson(
          `{"result":{"deposits":[{"refid":"synthetic-deposit","txid":"synthetic-hash","asset":"XXBT","amount":0.123456789012345678,"fee":1e-18,"time":1700000000,"status":"Success","method":"Bitcoin","info":"synthetic-address"}],"next_cursor":null}}`,
        ),
      ),
    );
    vi.spyOn(client, 'privatePostWithdrawStatus').mockImplementation(() =>
      Promise.resolve(
        client.parseJson(
          `{"result":{"withdrawals":[{"refid":"synthetic-withdrawal","txid":"synthetic-hash","asset":"XXBT","amount":"0.200000000000000001","fee":"0.000000000000000001","time":1700000000,"status":"Success","method":"Bitcoin","info":"synthetic-address"}],"next_cursor":null}}`,
        ),
      ),
    );
    const trades = await provider.history(wallet, request);
    expect(trades.transactions[0]).toMatchObject({
      id: 'exchange:kraken:trades:BTC%2FUSD:synthetic-trade',
      trades: [
        {
          sold: { amount: '9007199254740993.123456789' },
          bought: { amount: '0.123456789012345678' },
        },
      ],
      fees: [
        {
          asset_id: 'exchange:kraken/asset:ZUSD',
          amount: '0.000000000000000001234567890123456789',
        },
      ],
    });
    const deposits = await provider.history(wallet, { ...request, cursor: trades.next_cursor });
    expect(deposits.transactions[0]).toMatchObject({
      id: 'exchange:kraken:deposits:synthetic-deposit',
      status: 'confirmed',
      transfers: [
        { asset_id: 'exchange:kraken/asset:XXBT', amount: '0.123456789012345678', direction: 'in' },
      ],
      fees: [{ amount: '0.000000000000000001' }],
    });
    const withdrawals = await provider.history(wallet, {
      ...request,
      cursor: deposits.next_cursor,
    });
    expect(withdrawals.transactions[0]).toMatchObject({
      transfers: [{ amount: '0.200000000000000001', direction: 'out' }],
      fees: [{ amount: '0.000000000000000001', kind: 'withdrawal' }],
    });
    expect(withdrawals.complete).toBe(true);
  });
});

const kucoinWallet = { ...wallet, chain: 'exchange:kucoin', exchange: 'kucoin' };
it.each(['main', 'trade_hf'])(
  'reads KuCoin %s balances from the complete Classic account list',
  async (type) => {
    const { client } = fixture();
    const kucoin = {
      ...client,
      id: 'kucoin',
      privateGetAccounts: vi.fn().mockResolvedValue({
        code: '200000',
        data: [
          {
            id: 'synthetic-account',
            type,
            currency: 'BTC',
            balance: '0.000000000000000001',
            available: '0.000000000000000001',
            holds: '0',
          },
        ],
      }),
    };
    const provider = new CcxtProvider('kucoin', credentials, kucoin);
    expect((await provider.snapshot(kucoinWallet)).balances[0]).toMatchObject({
      total: '0.000000000000000001',
    });
    expect(kucoin.privateGetAccounts).toHaveBeenCalledWith({});
    expect(vi.mocked(client).fetchBalance.mock.calls).toHaveLength(0);
  },
);
it('aggregates KuCoin Classic account quantities exactly and excludes other products', async () => {
  const { client } = fixture();
  const account = {
    currency: 'BTC',
    balance: '0.000000000000000001',
    available: '0.000000000000000001',
    holds: '0',
  };
  const kucoin = {
    ...client,
    id: 'kucoin',
    privateGetAccounts: vi.fn().mockResolvedValue({
      code: '200000',
      data: [
        { ...account, id: 'one', type: 'main' },
        { ...account, id: 'two', type: 'trade' },
        { ...account, id: 'three', type: 'margin' },
      ],
    }),
  };
  const provider = new CcxtProvider('kucoin', credentials, kucoin);
  expect((await provider.snapshot(kucoinWallet)).balances).toMatchObject([
    { total: '0.000000000000000002', available: '0.000000000000000002', locked: '0' },
  ]);
  kucoin.privateGetAccounts.mockResolvedValue({
    code: '200000',
    data: [
      { ...account, id: 'one', type: 'main' },
      { ...account, id: 'one', type: 'trade' },
    ],
  });
  await expect(provider.snapshot(kucoinWallet)).rejects.toMatchObject({
    code: 'crypto_provider_invalid_response',
  });
  kucoin.privateGetAccounts.mockResolvedValue({ code: '200000', data: null });
  await expect(provider.snapshot(kucoinWallet)).rejects.toMatchObject({
    code: 'crypto_provider_invalid_response',
  });
});

it('uses pinned KuCoin signed read transport for Funding balances without trade filtering', async () => {
  const real = new ccxt.kucoin({
    apiKey: 'synthetic-key',
    secret: 'synthetic-secret',
    password: 'synthetic-password',
  });
  real.setMarkets([]);
  const provider = new CcxtProvider(
    'kucoin',
    { ...credentials, password: 'synthetic-password' },
    real as unknown as CcxtReadOnlyClient,
  );
  const http = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({
        code: '200000',
        data: [
          {
            id: 'synthetic',
            currency: 'USDT',
            type: 'main',
            balance: '9007199254740993.000000000000000001',
            available: '9007199254740993.000000000000000001',
            holds: '0',
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ),
  );
  try {
    const result = await provider.snapshot(kucoinWallet);
    expect(result.balances[0]?.total).toBe('9007199254740993.000000000000000001');
    expect(http).toHaveBeenCalledOnce();
    const target = http.mock.calls[0]?.[0];
    expect(
      target instanceof URL ? target.href : target instanceof Request ? target.url : target,
    ).toBe('https://api.kucoin.com/api/v1/accounts');
    expect(http.mock.calls[0]?.[1]?.method).toBe('GET');
  } finally {
    http.mockRestore();
  }
});

it('paginates KuCoin deposits with stable identities and exact withdrawals without requesting trades', async () => {
  const { client } = fixture();
  const deposit = {
    id: 'synthetic-deposit',
    timestamp: 1700000000000,
    currency: 'BTC',
    amount: '0.000000000000000001',
    status: 'ok',
    txid: null,
  };
  const kucoin = {
    ...client,
    id: 'kucoin',
    privateGetDeposits: vi
      .fn<(parameters: Record<string, unknown>) => Promise<unknown>>()
      .mockResolvedValueOnce({
        code: '200000',
        data: { currentPage: 1, totalPage: 2, totalNum: 2, pageSize: 20, items: [deposit] },
      })
      .mockResolvedValue({
        code: '200000',
        data: {
          currentPage: 2,
          totalPage: 2,
          totalNum: 2,
          pageSize: 20,
          items: [{ ...deposit, id: 'same-time-deposit' }],
        },
      }),
    privateGetWithdrawals: vi.fn().mockResolvedValue({
      code: '200000',
      data: {
        currentPage: 1,
        totalPage: 1,
        totalNum: 1,
        pageSize: 20,
        items: [
          {
            ...deposit,
            id: 'withdrawal',
            fee: { currency: 'BTC', cost: '0.000000000000000001' },
          },
        ],
      },
    }),
  };
  const provider = new CcxtProvider('kucoin', credentials, kucoin);
  const first = await provider.history(kucoinWallet, request);
  const second = await provider.history(kucoinWallet, { ...request, cursor: first.next_cursor });
  const replay = await provider.history(kucoinWallet, { ...request, cursor: first.next_cursor });
  expect(replay.transactions).toEqual(second.transactions);
  expect(first.transactions[0]?.id).toBe('exchange:kucoin:deposits:synthetic-deposit');
  expect(second.transactions[0]?.occurred_at).toBe(first.transactions[0]?.occurred_at);
  const last = await provider.history(kucoinWallet, { ...request, cursor: second.next_cursor });
  expect(last.complete).toBe(true);
  expect(last.transactions[0]).toMatchObject({
    transfers: [{ direction: 'out', amount: '0.000000000000000001' }],
    fees: [{ amount: '0.000000000000000001', kind: 'withdrawal' }],
  });
  expect(kucoin.privateGetDeposits.mock.calls[0]?.[0]).toMatchObject({
    currentPage: 1,
    pageSize: 20,
    startAt: Date.parse(request.since) - 1,
    endAt: Date.parse(request.until),
  });
  expect(vi.mocked(client).privatePostTradesHistory.mock.calls).toHaveLength(0);
});

it('normalizes pinned KuCoin internal deposits and withdrawal fees from current endpoints', async () => {
  const real = new ccxt.kucoin();
  real.setMarkets([]);
  const client = real as unknown as CcxtReadOnlyClient;
  const raw = {
    id: 'synthetic-inner',
    currency: 'USDT',
    amount: '1.000000000000000001',
    fee: '0.000000000000000001',
    createdAt: 1700000000000,
    status: 'SUCCESS',
    isInner: true,
    walletTxId: null,
    chain: 'TRX',
    address: 'synthetic-recipient',
    memo: 'synthetic-memo',
    updatedAt: 1700000000001,
  };
  client.privateGetDeposits = vi.fn().mockResolvedValue({
    code: '200000',
    data: { currentPage: 1, totalPage: 1, totalNum: 1, pageSize: 20, items: [raw] },
  });
  client.privateGetWithdrawals = vi.fn().mockResolvedValue({
    code: '200000',
    data: {
      currentPage: 1,
      totalPage: 1,
      totalNum: 1,
      pageSize: 20,
      items: [{ ...raw, id: 'synthetic-withdrawal' }],
    },
  });
  const provider = new CcxtProvider('kucoin', credentials, client);
  const deposits = await provider.history(kucoinWallet, request);
  expect(deposits.transactions[0]).toMatchObject({
    id: 'exchange:kucoin:deposits:synthetic-inner',
    internal: true,
    memo: 'synthetic-memo',
    updated_at: '2023-11-14T22:13:20.001Z',
    transfers: [{ direction: 'in', amount: '1.000000000000000001', to: 'synthetic-recipient' }],
  });
  expect(['TRC20', 'TRX']).toContain(deposits.transactions[0]?.network);
  const withdrawals = await provider.history(kucoinWallet, {
    ...request,
    cursor: deposits.next_cursor,
  });
  expect(withdrawals.transactions[0]?.fees).toMatchObject([
    { amount: '0.000000000000000001', kind: 'withdrawal' },
  ]);
});

it.each(['valid', 'missing', 'mismatched'] as const)(
  'reconciles Kraken actual native fees (%s evidence)',
  async (evidence) => {
    const { client } = fixture();
    client.safeCurrencyCode = (code) => ({ XXBT: 'BTC', ZUSD: 'USD' })[code] ?? code;
    const ledgerLookup = vi.fn().mockResolvedValue({
      result:
        evidence === 'missing'
          ? {}
          : {
              debit: {
                refid: 'one',
                type: 'trade',
                subtype: '',
                aclass: 'currency',
                asset: 'ZUSD',
                amount: evidence === 'mismatched' ? '-3' : '-2',
                fee: '0',
              },
              credit: {
                refid: 'one',
                type: 'trade',
                subtype: '',
                aclass: 'currency',
                asset: 'XXBT',
                amount: '1',
                fee: '0.000000000000000001',
              },
            },
    });
    client.privatePostQueryLedgers = ledgerLookup;
    const tradeLookup = vi.spyOn(client, 'privatePostTradesHistory').mockResolvedValue({
      result: {
        trades: {
          one: {
            symbol: 'BTC/USD',
            timestamp: 1700000000000,
            side: 'buy',
            amount: '1',
            cost: '2',
            fee: { currency: 'USD', cost: '0.2' },
            info: { margin: '0' },
            ledgers: ['debit', 'credit'],
          },
        },
        cursor: { next: null },
      },
    });
    const result = await new CcxtProvider('kraken', credentials, client).history(wallet, request);
    expect(ledgerLookup).toHaveBeenCalledWith({ id: 'debit,credit' });
    expect(tradeLookup).toHaveBeenCalledWith(
      expect.objectContaining({ ledgers: true, consolidate_taker: false }),
    );
    if (evidence === 'valid')
      expect(result.transactions[0]).toMatchObject({
        fee_evidence: 'ledger',
        fees: [{ asset_id: 'exchange:kraken/asset:XXBT', amount: '0.000000000000000001' }],
      });
    else expect(result.transactions[0]?.fee_evidence).toBeUndefined();
  },
);
