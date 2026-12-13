import { createHash } from 'node:crypto';
import type { CryptoSnapshot } from './model.js';

export class CryptoPageFailure extends Error {
  constructor(readonly code: 'validation_failed' | 'precondition_failed' | 'payload_too_large') {
    super(code);
  }
}
export interface CryptoPageQuery {
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
  readonly version?: string | undefined;
}
export type CryptoCollection = 'assets' | 'balances' | 'positions' | 'prices';
export interface CryptoPortfolioQuery extends CryptoPageQuery {
  readonly view?: 'summary' | CryptoCollection | undefined;
  readonly connection_id?: string | undefined;
  readonly cursor?: string | undefined;
}

/** Stable source digest, count and UTF-8 bound; no item is silently truncated. */
export function cryptoDataPage<T>(
  items: readonly T[],
  query: CryptoPageQuery,
  source: unknown = items,
) {
  const offset = query.offset ?? 0,
    limit = query.limit ?? 50;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new CryptoPageFailure('validation_failed');
  const version = createHash('sha256').update(JSON.stringify(source)).digest('hex');
  if ((offset > 0 && !query.version) || (query.version !== undefined && query.version !== version))
    throw new CryptoPageFailure('precondition_failed');
  if (offset > items.length) throw new CryptoPageFailure('validation_failed');
  const selected: T[] = [];
  let bytes = 2;
  for (const item of items.slice(offset, offset + limit)) {
    const size = Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
    if (bytes + size > 750000) {
      if (!selected.length) throw new CryptoPageFailure('payload_too_large');
      break;
    }
    bytes += size;
    selected.push(item);
  }
  return {
    items: selected,
    page: {
      version,
      offset,
      next_offset: offset + selected.length < items.length ? offset + selected.length : null,
    },
  };
}

export function cryptoSnapshotPage(
  snapshot: CryptoSnapshot | null,
  view: CryptoCollection,
  query: CryptoPageQuery,
) {
  const selected = cryptoDataPage<unknown>(snapshot?.[view] ?? [], query, snapshot);
  return {
    page: selected.page,
    snapshot:
      snapshot === null
        ? null
        : {
            ...snapshot,
            assets: view === 'assets' ? (selected.items as CryptoSnapshot['assets']) : [],
            balances: view === 'balances' ? (selected.items as CryptoSnapshot['balances']) : [],
            positions: view === 'positions' ? (selected.items as CryptoSnapshot['positions']) : [],
            prices: view === 'prices' ? (selected.items as CryptoSnapshot['prices']) : [],
          },
  };
}
