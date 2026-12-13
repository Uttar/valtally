import Fastify from 'fastify';
import { AnalysisSchema, SHARED_SCHEMAS } from '../../src/http/schemas.js';
import { afterEach, expect, it, vi } from 'vitest';
import {
  reportValuationSnapshot,
  requireReportValuationSnapshot,
  resolveValuation,
} from '../../src/reporting/valuation.js';
import { resolveAnalysis } from '../../src/reporting/analysis.js';
import { otherCategoryIds, reportAmountRates } from '../../src/reporting/report-operations.js';
import { resolveReportTagExpenses } from '../../src/reporting/tag-expenses.js';

it('selects only positive valued categories represented in the other slice', () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({
    id: `category-${index}`,
    income: '0',
    expense: String(10 - index),
  }));
  rows.push({ id: 'unvalued-or-rounded-zero', income: '0', expense: '0' });
  expect(otherCategoryIds(rows, 'expense', 2)).toEqual(['category-8', 'category-9']);
});

it('keeps exact cross-rate bases and missing valuations for report amount ordering', () => {
  const eur = {
    id: 'eur',
    code: 'EUR',
    kind: 'fiat' as const,
    decimalPlaces: 2,
    displayPrecision: 2,
    network: null,
    contractAddress: null,
  };
  const usd = { ...eur, id: 'usd', code: 'USD', decimalPlaces: 0 };
  const missing = { ...eur, id: 'missing', code: 'XXX' };
  const configuration = {
    source: 'automatic' as const,
    version: 1,
    quote_asset_id: null,
    rate: null,
    observed_at: null,
  };
  const rates = reportAmountRates({
    asset: eur,
    date: '2026-10-12',
    rates: [
      {
        asset: eur,
        pricing_code: 'EUR',
        configuration,
        quote: { rate: '1', date: '2026-10-12', source: 'Identity' },
      },
      {
        asset: usd,
        pricing_code: 'USD',
        configuration,
        quote: {
          rate: '2.5',
          inverse: true,
          basis: { numerator: '5', denominator: '2' },
          date: '2026-10-12',
          source: 'Synthetic',
        },
      },
      { asset: missing, pricing_code: 'XXX', configuration, quote: null },
    ],
  });
  expect(rates?.rates).toEqual([
    { assetId: 'eur', numerator: '100', denominator: '100' },
    { assetId: 'usd', numerator: '200', denominator: '5' },
  ]);
  expect(rates?.fingerprint).toContainEqual(['missing', null, null]);
});

it('values overlapping and unvalued expense tag groups independently', async () => {
  const usd = {
    id: 'usd',
    code: 'USD',
    kind: 'fiat' as const,
    decimalPlaces: 2,
    displayPrecision: 2,
    network: null,
    contractAddress: null,
  };
  const eur = { ...usd, id: 'eur', code: 'EUR' };
  const missing = { ...usd, id: 'missing', code: 'XXX' };
  const tagRow = (id: string | null, name: string | null, month: string, atoms: string) => ({
    id,
    name,
    month,
    asset_id: 'usd',
    category_id: 'food',
    atoms,
  });
  const input = {
    query: {},
    selectionVersion: 'synthetic',
    version: '9',
    valuationInput: {
      assets: [usd, missing],
      target: eur,
      marketRates: [],
      configurations: new Map(),
      date: '2026-10-12',
      now: new Date('2026-10-12T12:00:00Z'),
    },
    page: {
      rows: [
        tagRow('a', 'Synthetic A', '2024-12', '-1'),
        tagRow('a', 'Synthetic A', '2025-01', '-3'),
        tagRow('b', 'Synthetic B', '2025-01', '-3'),
        tagRow(null, null, '2024-12', '-1'),
        { ...tagRow('c', 'Synthetic missing', '2024-12', '-100'), asset_id: 'missing' },
      ],
      nextCursor: null,
    },
  };
  const valuation: NonNullable<Awaited<ReturnType<typeof resolveValuation>>> = {
    asset: eur,
    date: '2026-10-12',
    rates: [
      {
        asset: usd,
        pricing_code: 'USD',
        configuration: {
          source: 'automatic',
          version: 1,
          quote_asset_id: null,
          rate: null,
          observed_at: null,
        },
        quote: { rate: '0.5', inverse: false, date: '2026-10-12', source: 'Synthetic' },
      },
      {
        asset: missing,
        pricing_code: 'XXX',
        configuration: {
          source: 'automatic',
          version: 1,
          quote_asset_id: null,
          rate: null,
          observed_at: null,
        },
        quote: null,
      },
    ],
  };
  const result = await resolveReportTagExpenses(input, valuation);
  const reportSnapshot = reportValuationSnapshot('9', eur, valuation);
  expect(() => requireReportValuationSnapshot(reportSnapshot, '9', eur, valuation)).not.toThrow();
  expect(() => requireReportValuationSnapshot(reportSnapshot, '10', eur, valuation)).toThrow();
  expect(() =>
    requireReportValuationSnapshot(reportSnapshot, '9', eur, {
      ...valuation,
      rates: valuation.rates.map((rate) =>
        rate.asset.id === usd.id && rate.quote
          ? { ...rate, quote: { ...rate.quote, rate: '0.6' } }
          : rate,
      ),
    }),
  ).toThrow();
  expect(result).toMatchObject({
    tag_expenses: [
      { id: 'a', name: 'Synthetic A', expense: '0.02', incomplete: false },
      { id: 'b', name: 'Synthetic B', expense: '0.02', incomplete: false },
      { id: null, name: null, expense: '0', incomplete: false },
      { id: 'c', name: 'Synthetic missing', expense: null, incomplete: true },
    ],
  });
  await expect(
    resolveReportTagExpenses(
      {
        ...input,
        query: { ...input.query, tag_snapshot: result!.tag_snapshot },
      },
      { ...valuation, asset: { ...eur, id: 'other-target' } },
    ),
  ).rejects.toMatchObject({
    code: 'precondition_failed',
  });
  await expect(
    resolveReportTagExpenses(
      {
        ...input,
        query: { report_valuation_snapshot: '0'.repeat(64) },
      },
      valuation,
    ),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
});

it('reconciles report matrix cells and comparison using the supplied exact rate snapshot', async () => {
  const usd = {
    id: 'usd',
    code: 'USD',
    kind: 'fiat' as const,
    decimalPlaces: 2,
    displayPrecision: 2,
    network: null,
    contractAddress: null,
  };
  const eur = { ...usd, id: 'eur', code: 'EUR' };
  const row = (date: string, atoms: string) => ({
    date,
    month: date.slice(0, 7),
    id: 'food',
    name: 'Synthetic food',
    asset_id: 'usd',
    entry_kind: 'expense' as const,
    atoms,
  });
  const query = { from: '2024-12-01', compare_from: '2024-11-01', compare_to: '2024-11-30' };
  const input = {
    query,
    valuationInput: {
      assets: [usd],
      target: eur,
      marketRates: [],
      configurations: new Map(),
      date: '2026-10-12',
      now: new Date('2026-10-12T12:00:00Z'),
    },
    data: {
      ledgerVersion: '9',
      rows: [row('2024-12-30', '-1'), row('2024-12-31', '-1'), row('2025-01-01', '-3')],
    },
    comparison: { ledgerVersion: '9', rows: [row('2024-11-03', '-7')] },
  };
  const report = await resolveAnalysis(input, {
    asset: eur,
    date: '2026-10-12',
    rates: [
      {
        asset: usd,
        pricing_code: 'USD',
        configuration: {
          source: 'automatic',
          version: 1,
          quote_asset_id: null,
          rate: null,
          observed_at: null,
        },
        quote: { rate: '0.5', inverse: false, date: '2026-10-12', source: 'Synthetic' },
      },
    ],
  });
  expect(report).toMatchObject({
    ledger_version: '9',
    totals: { expense: '0.03' },
    category_months: [
      { category_id: 'food', month: '2024-12', income: '0', expense: '0.01' },
      { category_id: 'food', month: '2025-01', income: '0', expense: '0.02' },
    ],
    comparison: {
      from: '2024-11-01',
      to: '2024-11-30',
      totals: { expense: '0.04' },
      days: [{ date: '2024-11-03', income: '0', expense: '0.04' }],
      months: [{ month: '2024-11', income: '0', expense: '0.04' }],
      category_months: [{ category_id: 'food', month: '2024-11', income: '0', expense: '0.04' }],
    },
  });
  const app = Fastify();
  for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
  app.get(
    '/synthetic-comparison',
    { schema: { response: { 200: AnalysisSchema.properties.comparison } } },
    () => report!.comparison!,
  );
  try {
    const response = await app.inject('/synthetic-comparison');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(report!.comparison);
  } finally {
    await app.close();
  }
  const empty = await resolveAnalysis(
    {
      ...input,
      data: { ledgerVersion: '9', rows: [] },
      comparison: { ledgerVersion: '9', rows: [] },
    },
    {
      asset: eur,
      date: '2026-10-12',
      rates: [],
    },
  );
  expect(empty?.comparison).toMatchObject({ days: [], months: [], category_months: [] });
});

afterEach(() => vi.unstubAllGlobals());

function requestUrl(value: string | URL | Request | undefined): string {
  return value instanceof URL ? value.href : value instanceof Request ? value.url : (value ?? '');
}

it('returns an explicit missing system rate without fetching from a user request', async () => {
  const fetcher = vi.fn(() =>
    Promise.resolve(new Response('date,base,quote,rate\n2026-10-07,USD,EUR,0.9\n')),
  );
  vi.stubGlobal('fetch', fetcher);
  const usd = {
    id: 'usd',
    code: 'USD',
    kind: 'fiat' as const,
    decimalPlaces: 2,
    displayPrecision: 2,
    network: null,
    contractAddress: null,
  };
  const eur = { ...usd, id: 'eur', code: 'EUR' };
  const input = {
    assets: [usd, eur],
    target: usd,
    now: new Date('2026-10-07T12:00:00Z'),
    date: '2026-10-07',
    configurations: new Map(
      [usd, eur].map((a) => [
        a.id,
        {
          id: a.id,
          rate_source: 'automatic' as const,
          rate_version: 1,
          manual_quote_asset_id: null,
          manual_rate_atoms: null,
          manual_rate_scale: null,
          manual_rate_at: null,
        },
      ]),
    ),
    marketRates: [],
  };
  const result = await resolveValuation(input);
  expect(fetcher).not.toHaveBeenCalled();
  expect(result?.rates.find((r) => r.asset.id === eur.id)?.quote).toBeNull();
  expect(result?.rates.find((r) => r.asset.id === usd.id)?.quote?.rate).toBe('1');
});

import { convertAtoms } from '../../src/assets/valuation.js';
import {
  marketInstrument,
  marketQuote,
  type MarketObservation,
} from '../../src/assets/market-model.js';
import { marketLoader, refreshMarketBatch } from '../../src/assets/market-refresh.js';
import type { MarketJob, MarketStore, MarketContext } from '../../src/assets/market-repository.js';
import { CoinGeckoMarketDataProvider } from '../../src/ingestion/crypto/coingecko.js';

const now = new Date('2026-10-07T12:00:00.000Z');
const fiat = (code: string) => ({
  id: code,
  code,
  kind: 'fiat' as const,
  decimalPlaces: 2,
  displayPrecision: 2,
  network: null,
  contractAddress: null,
});
const native = (code: string) => ({ ...fiat(code), kind: 'crypto' as const });
const observation = (
  code: string,
  rate: string,
  extra: Partial<MarketObservation> = {},
): MarketObservation => ({
  instrumentId: `fiat:${code}`,
  series: 'current',
  day: '2026-10-07',
  rate,
  inverse: false,
  observedAt: new Date('2026-10-07T00:00:00.000Z'),
  fetchedAt: now,
  source: 'Google Finance',
  ...extra,
});
const job = (code: string, series: MarketJob['series'] = 'current', crypto = false): MarketJob => ({
  instrument: marketInstrument(crypto ? native(code) : fiat(code))!,
  series,
  cursor: crypto ? '2025-10-08' : '2021-10-07',
  token: `synthetic-${code}`,
});

it('converts through USD with one rounding even when the cross rate is a repeating decimal', () => {
  const quote = marketQuote(
    fiat('GBP'),
    fiat('EUR'),
    [observation('GBP', '1'), observation('EUR', '3')],
    now,
    'current',
  )!;
  const amount = 3n * 10n ** 30n;
  expect(quote.rate).toBe('0.333333333333333333333333333333');
  expect(convertAtoms(amount, 0, 0, quote.rate, false, quote.basis)).toBe(10n ** 30n);
  expect(convertAtoms(amount, 0, 0, quote.rate)).not.toBe(10n ** 30n);
  const inverse = marketQuote(
    fiat('EUR'),
    fiat('GBP'),
    [observation('GBP', '1'), observation('EUR', '3')],
    now,
    'current',
  )!;
  expect(convertAtoms(1n, 0, 2, inverse.rate, false, inverse.basis)).toBe(300n);
});

it.each(['10', '100', '3000', '0.01', '1.25'])(
  'preserves meaningful digits in displayed system rate %s',
  (rate) => {
    const quote = marketQuote(
      fiat('EUR'),
      fiat('USD'),
      [observation('EUR', rate)],
      now,
      'current',
    )!;
    expect(quote.rate).toBe(rate);
    expect(convertAtoms(100n, 2, 2, quote.rate, false, quote.basis)).toBe(
      convertAtoms(100n, 2, 2, rate),
    );
  },
);

it('preserves inverse provider decimals, weekend dates and strict historical cutoffs', () => {
  const friday = observation('EUR', '0.8', {
    inverse: true,
    series: 'historical',
    day: '2026-10-02',
    observedAt: new Date('2026-10-02T00:00:00.000Z'),
    source: 'Frankfurter',
  });
  const future = { ...friday, rate: '100', observedAt: new Date('2026-10-05T00:00:00Z') };
  const quote = marketQuote(
    fiat('EUR'),
    fiat('USD'),
    [future, friday],
    new Date('2026-10-05T00:00:00Z'),
    'historical',
    7 * 86400,
    true,
  )!;
  expect(quote).toMatchObject({ rate: '1.25', date: '2026-10-02', source: 'Frankfurter' });
  expect(marketQuote(fiat('EUR'), fiat('USD'), [friday], now, 'current')).toBeNull();
  expect(
    marketQuote(fiat('EUR'), fiat('USD'), [friday], new Date('2026-10-10'), 'historical'),
  ).toBeNull();
});

it('does not price ticker lookalikes as native cryptocurrency', () => {
  expect(marketInstrument({ ...native('BTC'), network: 'ethereum' })).toBeNull();
  const token = marketInstrument({
    ...native('BTC'),
    network: 'ethereum',
    contractAddress: '0x' + '1'.repeat(40),
  })!;
  expect(token.coinId).toBeNull();
  expect(token.id).not.toBe(marketInstrument(native('BTC'))?.id);
  expect(marketInstrument({ ...fiat('EUR'), contractAddress: 'private-unit' })).toBeNull();
});

it('uses shared observations for legacy provider selections and preserves a custom override', async () => {
  for (const source of ['automatic', 'google', 'frankfurter', 'coinbase', 'manual'] as const) {
    const eur = fiat('EUR'),
      usd = fiat('USD');
    const result = await resolveValuation({
      assets: [eur],
      target: usd,
      now,
      date: '2026-10-07',
      marketRates: [observation('EUR', '1.25')],
      configurations: new Map([
        [
          eur.id,
          {
            id: eur.id,
            rate_source: source,
            rate_version: 1,
            manual_quote_asset_id: usd.id,
            manual_rate_atoms: '2',
            manual_rate_scale: 0,
            manual_rate_at: now,
          },
        ],
      ]),
    });
    expect(result?.rates[0]?.quote?.rate).toBe(source === 'manual' ? '2' : '1.25');
    expect(result?.rates[0]?.configuration.source).toBe(
      source === 'manual' ? 'manual' : 'automatic',
    );
  }
});

it('keeps history progress on failure and advances a successful bounded range', async () => {
  const finish = vi.fn<MarketStore['finish']>(() => Promise.resolve(true));
  const store: MarketStore = { claim: () => Promise.resolve([]), finish };
  const history = job('EUR', 'historical');
  const load = vi.fn(() => Promise.resolve({ observations: [] }));
  expect(await refreshMarketBatch(store, [history], load, () => now)).toEqual({
    completed: 1,
    failed: 0,
  });
  expect(load).toHaveBeenCalledWith(history, '2021-10-07', '2021-11-05');
  expect(finish.mock.calls[0]?.[2]).toBe('2021-11-06');
  await refreshMarketBatch(
    store,
    [history],
    () => Promise.reject(new Error('synthetic failure')),
    () => now,
  );
  expect(finish.mock.calls[1]?.slice(2, 5)).toEqual([
    history.cursor,
    new Date(now.getTime() + 3600000),
    true,
  ]);
});

it('falls back from Google to one shared Frankfurter response for multiple currencies', async () => {
  const jobs = [job('EUR'), job('GBP')];
  const fetcher = vi.fn((url: string | URL | Request) =>
    Promise.resolve(
      new Response(
        requestUrl(url).includes('google.com')
          ? ''
          : 'date,base,quote,rate\n2026-10-07,USD,EUR,0.8\n2026-10-07,USD,GBP,0.7\n',
        { status: requestUrl(url).includes('google.com') ? 404 : 200 },
      ),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  const load = marketLoader(jobs, new CoinGeckoMarketDataProvider(), () => now);
  const results = await Promise.all(jobs.map((j) => load(j, '2026-10-07', '2026-10-07')));
  expect(results.map((r) => r.observations[0]?.source)).toEqual(['Frankfurter', 'Frankfurter']);
  expect(results[0]?.observations[0]).toMatchObject({ rate: '0.8', inverse: true });
  expect(fetcher.mock.calls.filter((c) => requestUrl(c[0]).includes('frankfurter'))).toHaveLength(
    1,
  );
});

it('does not treat an unavailable historical provider as successfully completed history', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response('', { status: 503 }))),
  );
  const history = job('EUR', 'historical');
  await expect(
    marketLoader([history], new CoinGeckoMarketDataProvider(), () => now)(
      history,
      '2021-10-07',
      '2021-11-05',
    ),
  ).rejects.toThrow();
});

it('collects today’s midnight crypto history for yesterday’s negative-offset cutoff', async () => {
  const history = { ...job('BTC', 'historical', true), cursor: '2026-10-07' };
  const load = vi.fn(() => Promise.resolve({ observations: [] }));
  await refreshMarketBatch(
    { claim: () => Promise.resolve([]), finish: () => Promise.resolve(true) },
    [history],
    load,
    () => now,
  );
  expect(load).toHaveBeenCalledWith(history, '2026-09-30', '2026-10-07');
  const fetcher = vi.fn<typeof fetch>(() =>
    Promise.resolve(
      new Response(
        `{"prices":[[${Date.parse('2026-10-07')},100]],"market_caps":[],"total_volumes":[]}`,
      ),
    ),
  );
  const provider = new CoinGeckoMarketDataProvider({ fetch: fetcher, now: () => now.getTime() });
  const loaded = await marketLoader([history], provider, () => now)(
    history,
    '2026-09-30',
    '2026-10-07',
  );
  expect(loaded.observations[0]?.day).toBe('2026-10-07');
  expect(new URL(requestUrl(fetcher.mock.calls[0]?.[0])).searchParams.get('to')).toBe(
    String(now.getTime() / 1000),
  );

  const record = observation('BTC', '100', {
    instrumentId: 'native:bitcoin',
    series: 'historical',
  });
  const cutoff = new Date('2026-10-07T04:00:00Z'); // Oct 6, America/New_York.
  expect(
    marketQuote(native('BTC'), fiat('USD'), [record], cutoff, 'historical', 86400, true)?.rate,
  ).toBe('100');
  expect(
    marketQuote(
      native('BTC'),
      fiat('USD'),
      [{ ...record, observedAt: new Date('2026-10-06') }],
      cutoff,
      'historical',
      86400,
      true,
    ),
  ).toBeNull();
});

it('batches CoinGecko prices and requests canonical daily history using exact numeric tokens', async () => {
  const timestamp = Date.parse('2026-10-07T00:00:00Z');
  const fetcher = vi.fn((url: string | URL | Request) =>
    Promise.resolve(
      new Response(
        requestUrl(url).includes('simple/price')
          ? `{"bitcoin":{"usd":9007199254740993.123456789,"last_updated_at":${timestamp / 1000}},"ethereum":{"usd":3000.01,"last_updated_at":${timestamp / 1000}}}`
          : `{"prices":[[${timestamp - 86400000},100.123456789]],"market_caps":[],"total_volumes":[]}`,
      ),
    ),
  );
  const provider = new CoinGeckoMarketDataProvider({ fetch: fetcher, now: () => now.getTime() });
  const jobs = [job('BTC', 'current', true), job('ETH', 'current', true)];
  const load = marketLoader(jobs, provider, () => now);
  const results = await Promise.all(jobs.map((j) => load(j, '2026-10-07', '2026-10-07')));
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(results[0]?.observations[0]?.rate).toBe('9007199254740993.123456789');
  const historic = job('BTC', 'historical', true);
  const result = await marketLoader([historic], provider, () => now)(
    historic,
    '2026-10-01',
    '2026-10-06',
  );
  expect(result.observations[0]?.day).toBe('2026-10-06');
  expect(requestUrl(fetcher.mock.calls[1]?.[0])).toContain('interval=daily');
});

it('wallet pricing reuses stored prices, keeps metadata fields and never calls the price provider', async () => {
  const repository = await import('../../src/assets/market-repository.js');
  const { catalogueCryptoMarket } = await import('../../src/assets/market-crypto.js');
  const enroll = vi.spyOn(repository, 'enrollMarketInstruments').mockResolvedValue();
  const read = vi.spyOn(repository, 'readMarketObservations').mockResolvedValue([
    observation('BTC', '123.00000000000000001', {
      instrumentId: 'native:bitcoin',
      source: 'CoinGecko',
      marketCap: '9007199254740993',
      volume24h: '7.25',
    }),
  ]);
  const provider = {
    id: 'synthetic',
    resolveAssets: vi.fn(
      (assets: readonly import('../../src/ingestion/crypto/model.js').CryptoAsset[]) =>
        Promise.resolve(assets),
    ),
    currentPrices: vi.fn(() => Promise.resolve([])),
    historicalPrices: vi.fn(() => Promise.resolve([])),
  };
  try {
    const market = catalogueCryptoMarket({} as MarketContext, provider);
    const asset = {
      id: 'exchange:synthetic:BTC',
      chain: 'exchange:synthetic',
      contract_address: null,
      coingecko_id: 'bitcoin',
      symbol: 'BTC',
      name: null,
      decimals: 8,
      logo_url: null,
    };
    const prices = await market.currentPrices([asset]);
    expect(prices[0]).toMatchObject({
      asset_id: asset.id,
      price: '123.00000000000000001',
      market_cap: '9007199254740993',
      volume_24h: '7.25',
    });
    expect(enroll.mock.calls[0]?.[1][0]?.id).toBe('native:bitcoin');
    await market.historicalPrices(asset, '2026-10-01', '2026-10-06');
    expect(provider.currentPrices).not.toHaveBeenCalled();
    expect(provider.historicalPrices).not.toHaveBeenCalled();
    expect(provider.resolveAssets).not.toHaveBeenCalled();
    read.mockResolvedValue([]);
    expect(await market.currentPrices([asset])).toEqual([]);
  } finally {
    enroll.mockRestore();
    read.mockRestore();
  }
});
