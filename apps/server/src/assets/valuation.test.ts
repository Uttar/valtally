import { expect, test, vi } from 'vitest';
import { convertAtoms, parseFiatRates, publicRates } from './valuation.js';

test('valuation preserves large exact amounts and rounds half even once to the target scale', () => {
  expect(convertAtoms(900719925474099301n, 2, 2, '0.5')).toBe(450359962737049650n);
  expect(convertAtoms(103n, 2, 2, '0.5')).toBe(52n);
  expect(convertAtoms(-103n, 2, 2, '0.5')).toBe(-52n);
  expect(convertAtoms(100000000n, 8, 2, '67001.0319089366228267585')).toBe(6700103n);
});
test('fiat rates retain exact decimal text and reject stale, future and wrong-base observations', () => {
  const csv = 'date,base,quote,rate\n2026-09-11,EUR,USD,1.123456789123456789\n';
  expect(parseFiatRates(csv, 'EUR', '2026-09-13')).toEqual([
    { code: 'USD', rate: '1.123456789123456789', date: '2026-09-11', source: 'Frankfurter' },
  ]);
  expect(parseFiatRates(csv, 'USD', '2026-09-13')).toEqual([]);
  expect(parseFiatRates(csv, 'EUR', '2026-09-10')).toEqual([]);
  expect(parseFiatRates(csv, 'EUR', '2026-09-20')).toEqual([]);
  expect(parseFiatRates(csv.replace('1.123456789123456789', '-1'), 'EUR', '2026-09-13')).toEqual(
    [],
  );
});

test('server coalesces concurrent requests and caches reference rates for one hour', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-11T12:00:00Z'));
  const fetcher = vi.fn(() =>
    Promise.resolve(new Response('date,base,quote,rate\n2026-10-11,EUR,USD,2\n')),
  );
  vi.stubGlobal('fetch', fetcher);
  const target = {
    id: 'eur',
    code: 'EUR',
    kind: 'fiat' as const,
    decimalPlaces: 2,
    displayPrecision: 2,
    network: null,
    contractAddress: null,
  };
  try {
    const requests = () =>
      publicRates([{ ...target, id: 'usd', code: 'USD' }], target, '2026-10-11');
    await Promise.all([requests(), requests(), requests()]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date('2026-10-11T12:59:59Z'));
    await requests();
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date('2026-10-11T13:00:01Z'));
    await requests();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(convertAtoms(101n, 2, 2, '2', true)).toBe(50n);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test('provider failures are cached and token lookalikes never receive native crypto prices', async () => {
  const target = {
    id: 'gbp',
    code: 'GBP',
    kind: 'fiat' as const,
    decimalPlaces: 2,
    displayPrecision: 2,
    network: null,
    contractAddress: null,
  };
  const fetcher = vi.fn(() => Promise.reject(new Error('synthetic provider outage')));
  vi.stubGlobal('fetch', fetcher);
  try {
    const source = { ...target, id: 'usd', code: 'USD' };
    expect(await publicRates([source], target, '2026-11-01')).toEqual([]);
    expect(await publicRates([source], target, '2026-11-01')).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockClear();
    expect(
      await publicRates(
        [
          {
            ...target,
            id: 'fake-btc',
            code: 'BTC',
            kind: 'crypto',
            network: 'ethereum',
            contractAddress: 'synthetic-token',
          },
        ],
        target,
        '2026-11-01',
      ),
    ).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('native crypto targets invert fiat quotes exactly and exclude token lookalikes', async () => {
  const btc = {
    id: 'btc',
    code: 'BTC',
    kind: 'crypto' as const,
    decimalPlaces: 8,
    displayPrecision: 8,
    network: 'bitcoin',
    contractAddress: null,
  };
  const eur = {
    ...btc,
    id: 'eur',
    code: 'EUR',
    kind: 'fiat' as const,
    decimalPlaces: 2,
    displayPrecision: 2,
    network: null,
  };
  const eth = { ...btc, id: 'eth', code: 'ETH', network: 'ethereum' };
  const fake = { ...btc, id: 'fake', network: 'ethereum', contractAddress: 'fake-token' };
  const fetcher = vi.fn((url: string) =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          data: url.includes('BTC-EUR')
            ? { base: 'BTC', currency: 'EUR', amount: '50000' }
            : { base: 'ETH', currency: 'BTC', amount: '0.04' },
        }),
      ),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  try {
    const quotes = await publicRates([btc, eur, eth, fake], btc, '2026-12-01');
    expect(quotes).toEqual([
      { code: 'EUR', rate: '50000', inverse: true, date: '2026-12-01', source: 'Coinbase' },
      { code: 'ETH', rate: '0.04', inverse: false, date: '2026-12-01', source: 'Coinbase' },
    ]);
    expect(convertAtoms(5000000n, 2, 8, quotes[0]!.rate, quotes[0]!.inverse)).toBe(100000000n);
    expect(convertAtoms(100000000n, 8, 8, quotes[1]!.rate)).toBe(4000000n);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await publicRates([eur], fake, '2026-12-01')).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
