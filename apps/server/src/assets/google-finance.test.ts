import { afterEach, expect, test, vi } from 'vitest';
import { fetchGoogleRate, parseGoogleRate } from './google-finance.js';
import { publicRates } from './valuation.js';

const now = new Date('2026-09-21T12:00:00Z');
const at = Math.floor(now.getTime() / 1000) - 60;
function page(
  base = 'USD',
  quote = 'RUB',
  rate = '83.123456789012345678901234567890',
  timestamp = at,
) {
  // The provider tuple uses numeric JSON tokens. These synthetic digits must survive unchanged.
  const tuple: unknown[] = Array.from({ length: 25 }, () => null);
  tuple[0] = tuple[14] = '/g/synthetic';
  tuple[2] = `${base} / ${quote}`;
  tuple[3] = 3;
  tuple[5] = ['RATE_TOKEN', 0, 0, 4, 4, 2];
  tuple[15] = [base, quote];
  tuple[17] = [timestamp];
  tuple[21] = `${base}-${quote}`;
  const json = JSON.stringify([[[tuple]]]).replace('"RATE_TOKEN"', rate);
  return `<title>${base}/${quote} Currency Exchange Rate &amp; News - Google Finance</title><script>AF_initDataCallback({key: 'ds:14', hash: '6', data:${json}, sideChannel: {}});</script>`;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
test('reads exact source digits and validates all requested fiat pairs without using display rounding', () => {
  for (const code of ['RUB', 'USD', 'KZT']) {
    expect(parseGoogleRate(page(code, 'EUR'), code, 'EUR', now)).toEqual({
      code,
      rate: '83.123456789012345678901234567890',
      date: '2026-09-21',
      source: 'Google Finance',
      observedAt: new Date(at * 1000).toISOString(),
      inverse: false,
    });
  }
});
test('rejects unsupported, changed, stale, future, nonpositive and conflicting Google pages', () => {
  expect(parseGoogleRate('<title>Unsupported</title>', 'USD', 'RUB', now)).toBeNull();
  expect(parseGoogleRate(page(), 'USD', 'KZT', now)).toBeNull();
  expect(
    parseGoogleRate(page().replace('["USD","RUB"]', '["USD","KZT"]'), 'USD', 'RUB', now),
  ).toBeNull();
  for (const value of ['0', '-1', '1e99'])
    expect(parseGoogleRate(page('USD', 'RUB', value), 'USD', 'RUB', now)).toBeNull();
  expect(parseGoogleRate(page('USD', 'RUB', '1', at - 7 * 86400), 'USD', 'RUB', now)).toBeNull();
  expect(parseGoogleRate(page('USD', 'RUB', '1', at + 120), 'USD', 'RUB', now)).toBeNull();
  expect(parseGoogleRate(page() + page('USD', 'RUB', '2'), 'USD', 'RUB', now)).toBeNull();
  expect(parseGoogleRate(page() + page(), 'USD', 'RUB', now)?.rate).toBe(
    '83.123456789012345678901234567890',
  );
  expect(
    parseGoogleRate(page().replace('AF_initDataCallback', 'evilCallback'), 'USD', 'RUB', now),
  ).toBeNull();
});
test('follows only fixed same-pair Google redirects and rejects oversized responses', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: '/finance/beta/quote/USD-RUB?ucbcb=1' },
      }),
    )
    .mockResolvedValueOnce(
      new Response(page(), { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    );
  vi.stubGlobal('fetch', fetcher);
  expect(await fetchGoogleRate('USD', 'RUB')).toHaveLength(1);
  expect((fetcher.mock.calls[1]![0] as URL).href).toBe(
    'https://www.google.com/finance/beta/quote/USD-RUB?ucbcb=1',
  );
  for (const location of [
    'http://www.google.com/finance/quote/USD-RUB',
    'https://example.test/finance/quote/USD-RUB',
    '/finance/beta/quote/USD-KZT',
    'https://user@www.google.com/finance/quote/USD-RUB',
    '/finance/beta/unsupported',
  ]) {
    fetcher
      .mockReset()
      .mockResolvedValue(new Response(null, { status: 302, headers: { location } }));
    expect(await fetchGoogleRate('USD', 'RUB')).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
  fetcher
    .mockReset()
    .mockResolvedValue(
      new Response('x'.repeat(2_000_001), { headers: { 'content-type': 'text/html' } }),
    );
  expect(await fetchGoogleRate('USD', 'RUB')).toEqual([]);
});
test('coalesces selected Google rates and never prices token lookalikes or falls back to another source', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const asset = {
    id: 'usd',
    code: 'USD',
    kind: 'fiat' as const,
    decimalPlaces: 2,
    displayPrecision: 2,
    network: null,
    contractAddress: null,
  };
  const target = { ...asset, id: 'eur', code: 'EUR' };
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      new Response(page('USD', 'EUR'), { headers: { 'content-type': 'text/html' } }),
    );
  vi.stubGlobal('fetch', fetcher);
  const run = () =>
    publicRates([asset, { ...asset, id: 'legacy' }], target, '2026-09-21', 'google');
  expect((await Promise.all([run(), run()]))[0]).toHaveLength(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(
    await publicRates(
      [{ ...asset, kind: 'crypto', network: 'ethereum', contractAddress: 'token' }],
      target,
      '2026-09-21',
      'google',
    ),
  ).toEqual([]);
  fetcher.mockReset().mockRejectedValue(new Error('synthetic provider failure'));
  expect(await publicRates([{ ...asset, code: 'RUB' }], target, '2026-09-21', 'google')).toEqual(
    [],
  );
  expect(await publicRates([{ ...asset, code: 'RUB' }], target, '2026-09-21', 'google')).toEqual(
    [],
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
});
