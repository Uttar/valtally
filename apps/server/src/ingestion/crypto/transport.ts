import { CryptoProviderFailure } from './provider.js';
const invalid = (): never => {
  throw new CryptoProviderFailure('crypto_provider_invalid_response');
};
/** Expand the original JSON numeric lexeme without a binary floating-point round trip. */
export function exactCryptoDecimal(value: unknown): string {
  if (typeof value !== 'string' || value.length > 256) return invalid();
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!m) return invalid();
  const exponent = Number(m[4] ?? 0);
  if (!Number.isInteger(exponent) || Math.abs(exponent) > 255) return invalid();
  const digits = m[2]! + (m[3] ?? '');
  const point = m[2]!.length + exponent;
  const expanded =
    point <= 0
      ? '0.' + '0'.repeat(-point) + digits
      : point >= digits.length
        ? digits + '0'.repeat(point - digits.length)
        : digits.slice(0, point) + '.' + digits.slice(point);
  const [whole = '', fraction = ''] = expanded.split('.');
  const canonical =
    (whole.replace(/^0+(?=\d)/, '') || '0') +
    (fraction.replace(/0+$/, '') ? '.' + fraction.replace(/0+$/, '') : '');
  if (canonical.length + (m[1] && canonical !== '0' ? 1 : 0) > 110) return invalid();
  return (m[1] && canonical !== '0' ? '-' : '') + canonical;
}

export async function readExactCryptoJson(response: Response): Promise<unknown> {
  if (!response.body) return invalid();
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
    // Node 24 supplies source for primitive values, including unsafe integers.
    return parseExactCryptoJson(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (error instanceof CryptoProviderFailure) throw error;
    return invalid();
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function parseExactCryptoJson(source: string): unknown {
  if (Buffer.byteLength(source) > 4 * 1024 * 1024) return invalid();
  try {
    return JSON.parse(source, (_key: string, value: unknown, context?: { source?: string }) =>
      typeof value === 'number' ? exactCryptoDecimal(context?.source) : value,
    );
  } catch {
    return invalid();
  }
}
