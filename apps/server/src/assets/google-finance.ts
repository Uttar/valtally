/** Public Google Finance page data; no account, cookie, key or financial payload. */
import type { MarketRate } from './valuation.js';

const MAX_BYTES = 2_000_000;
const positiveRate = /^(?:0|[1-9]\d{0,47})(?:\.\d{1,30})?$/;

/** Read JSON number tokens as strings before JSON.parse, preserving every rate digit. */
function exactJson(text: string): unknown {
  return JSON.parse(
    text.replace(
      /"(?:\\.|[^"\\])*"|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
      (token: string, numeric: string | undefined) =>
        numeric === undefined ? token : JSON.stringify(numeric),
    ),
  );
}

export function parseGoogleRate(
  html: string,
  base: string,
  quote: string,
  now: Date,
): MarketRate | null {
  if (
    !/^[A-Z]{3}$/.test(base) ||
    !/^[A-Z]{3}$/.test(quote) ||
    html.length > MAX_BYTES ||
    !html.includes(`<title>${base}/${quote} Currency Exchange Rate`)
  )
    return null;
  const observations = new Map<string, MarketRate>();
  for (const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    const content = script[1]!;
    if (content.length > 16_000 || !content.startsWith('AF_initDataCallback(')) continue;
    const data = /\bdata:([\s\S]*), sideChannel: \{\}\}\);$/.exec(content)?.[1];
    if (!data) continue;
    let parsed: unknown;
    try {
      parsed = exactJson(data);
    } catch {
      continue;
    }
    const visit = (value: unknown, depth: number): void => {
      if (!Array.isArray(value) || depth > 8) return;
      // The currency quote tuple is duplicated in several page components. Require
      // the exact pair in all identity fields, and use market time, not fetch time.
      if (
        value.length === 25 &&
        value[2] === `${base} / ${quote}` &&
        value[3] === '3' &&
        value[21] === `${base}-${quote}` &&
        typeof value[0] === 'string' &&
        value[0] === value[14] &&
        Array.isArray(value[15]) &&
        value[15][0] === base &&
        value[15][1] === quote &&
        Array.isArray(value[5]) &&
        Array.isArray(value[17]) &&
        value[17].length === 1
      ) {
        const rate: unknown = value[5][0];
        const timestamp: unknown = value[17][0];
        if (
          typeof rate !== 'string' ||
          !positiveRate.test(rate) ||
          !/[1-9]/.test(rate) ||
          typeof timestamp !== 'string' ||
          !/^\d{10}$/.test(timestamp)
        )
          return;
        const observed = Number(timestamp) * 1000; // Timestamp only; rates remain strings.
        const age = now.getTime() - observed;
        if (!Number.isFinite(age) || age < 0 || age > 7 * 86400000) return;
        observations.set(`${timestamp}:${rate}`, {
          code: base,
          rate,
          date: new Date(observed).toISOString().slice(0, 10),
          observedAt: new Date(observed).toISOString(),
          source: 'Google Finance',
          inverse: false,
        });
        return;
      }
      for (const child of value) visit(child, depth + 1);
    };
    visit(parsed, 0);
  }
  // Conflicting duplicates indicate a format change or inconsistent snapshot.
  return observations.size === 1 ? [...observations.values()][0]! : null;
}

export async function fetchGoogleRate(base: string, quote: string): Promise<readonly MarketRate[]> {
  if (!/^[A-Z]{3}$/.test(base) || !/^[A-Z]{3}$/.test(quote)) return [];
  const pair = `${base}-${quote}`;
  let url = new URL(`https://www.google.com/finance/quote/${pair}?ucbcb=1`);
  const signal = AbortSignal.timeout(5000);
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetch(url, {
      signal,
      redirect: 'manual',
      headers: {
        Accept: 'text/html',
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent': 'Mozilla/5.0 (compatible; Valtally/0.1)',
      },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location) return [];
      const next = new URL(location, url);
      if (
        next.origin !== 'https://www.google.com' ||
        next.username ||
        next.password ||
        ![`/finance/quote/${pair}`, `/finance/beta/quote/${pair}`].includes(next.pathname) ||
        [...next.searchParams].some(([key, value]) => key !== 'ucbcb' || value !== '1')
      )
        return [];
      url = next;
      continue;
    }
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get('content-type')?.startsWith('text/html')
    ) {
      await response.body?.cancel();
      return [];
    }
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let html = '';
    let bytes = 0;
    try {
      for (let chunks = 0; chunks < 4096; chunks++) {
        const { done, value } = await reader.read();
        if (done) {
          const rate = parseGoogleRate(html + decoder.decode(), base, quote, new Date());
          return rate ? [rate] : [];
        }
        bytes += value.byteLength;
        if (bytes > MAX_BYTES) return [];
        html += decoder.decode(value, { stream: true });
      }
      return [];
    } finally {
      await reader.cancel();
    }
  }
  return [];
}
