import { createHash, createHmac } from 'node:crypto';

export function canonicalImportValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalImportValue);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonicalImportValue(item)]),
    );
  return value;
}

export interface ImportRange {
  readonly rows: number;
  readonly recordStart?: number;
  readonly sourceRows?: number;
}
export type ImportManifest = readonly (ImportRange & { readonly identity: string })[];

export function validImportRange(file: ImportRange): boolean {
  if (!Number.isSafeInteger(file.rows) || file.rows < 1 || file.rows > 100000) return false;
  if (file.recordStart === undefined && file.sourceRows === undefined) return true;
  return (
    Number.isSafeInteger(file.recordStart) &&
    Number.isSafeInteger(file.sourceRows) &&
    file.recordStart !== undefined &&
    file.recordStart >= 1 &&
    file.sourceRows !== undefined &&
    file.sourceRows <= 100000 &&
    file.recordStart + file.rows - 1 <= file.sourceRows
  );
}

export function validImportRanges(files: readonly ImportRange[]): boolean {
  return (
    files.every(validImportRange) &&
    new Set(files.map((file) => file.recordStart !== undefined)).size === 1 &&
    files.reduce((sum, file) => sum + file.rows, 0) <=
      (files[0]?.recordStart === undefined ? 100000 : 500)
  );
}

/** Omit absent fields to preserve historical whole-file hashes. */
export function importFileRange(file: {
  readonly row_count: number;
  readonly record_start?: number;
  readonly source_row_count?: number;
}): ImportRange {
  return {
    rows: file.row_count,
    ...(file.record_start === undefined ? {} : { recordStart: file.record_start }),
    ...(file.source_row_count === undefined ? {} : { sourceRows: file.source_row_count }),
  };
}

/** Each call erases its derived, space-bound key; only keyed identities survive staging. */
export function createImportIdentity(
  masterKey: Buffer,
  spaceId: string,
  adapterVersion = 'easyfinance-csv.v1',
) {
  return (purpose: string, value: unknown): string => {
    const key = createHmac('sha256', masterKey)
      .update(`valtally/${adapterVersion}/${spaceId}`)
      .digest();
    try {
      return createHmac('sha256', key)
        .update(JSON.stringify([purpose, canonicalImportValue(value)]))
        .digest('hex');
    } finally {
      key.fill(0);
    }
  };
}

export function addedImportFiles(
  current: ImportManifest,
  previous: readonly ImportManifest[],
): Set<string> {
  if (!validImportRanges(current)) throw new Error('idempotency_conflict');
  if (current[0]?.recordStart !== undefined) {
    if (new Set(current.map((file) => file.identity)).size !== current.length)
      throw new Error('idempotency_conflict');
    for (const file of current) {
      const start = file.recordStart!;
      for (const old of previous.flat()) {
        if (old.identity !== file.identity) continue;
        const oldStart = old.recordStart ?? 1;
        if (
          !validImportRange(old) ||
          file.sourceRows !== (old.sourceRows ?? old.rows) ||
          (start < oldStart + old.rows && oldStart < start + file.rows)
        )
          throw new Error('idempotency_conflict');
      }
    }
    return new Set(current.map((file) => file.identity));
  }
  if (previous.some((manifest) => manifest.some((file) => file.recordStart !== undefined)))
    throw new Error('idempotency_conflict');
  const counts = (manifest: ImportManifest) => {
    const result = new Map<string, number>();
    for (const file of manifest) {
      const key = JSON.stringify([file.identity, file.rows]);
      result.set(key, (result.get(key) ?? 0) + 1);
    }
    return result;
  };
  const selected = counts(current);
  const added = new Set(current.map((file) => file.identity));
  for (const manifest of previous) {
    for (const [key, count] of counts(manifest)) {
      if ((selected.get(key) ?? 0) < count) throw new Error('idempotency_conflict');
    }
    for (const file of manifest) added.delete(file.identity);
  }
  return added;
}

/** Preserve legacy identities; bind new interpretations to exact source bytes. */
export function importFileDigest(file: {
  readonly file_sha256: string;
  readonly profile_sha256?: string;
}): string {
  return file.profile_sha256 === undefined
    ? file.file_sha256
    : createHash('sha256')
        .update(JSON.stringify([file.file_sha256, file.profile_sha256]))
        .digest('hex');
}
export function importAdapterVersion(
  files: readonly { readonly adapter_version?: string }[],
): string {
  return files[0]?.adapter_version ?? 'easyfinance-csv.v1';
}
