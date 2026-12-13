import { ConfigurationFailure } from './commands/configuration.js';
/** Retain complete rows and leave transport-envelope room; callers expose the next cursor. */
export function boundedJsonPage<T>(rows: readonly T[], maximumBytes = 65536): T[] {
  const page: T[] = [];
  let bytes = 2048;
  for (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes + size > maximumBytes) break;
    bytes += size;
    page.push(row);
  }
  return page;
}

/** Immutable boundary; readers reject a changed Ledger snapshot before continuing. */
export function ledgerPageCursor(value: string | undefined) {
  if (value === undefined) return undefined;
  const parts = /^(0|[1-9][0-9]{0,18}):(0|[1-9][0-9]{0,18})$/.exec(value);
  if (!parts || BigInt(parts[2]!) > BigInt(parts[1]!))
    throw new ConfigurationFailure('validation_failed');
  return { snapshot: parts[1]!, before: parts[2]! };
}
