import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEasyFinance, readSelectedFile, type Candidate } from './easyfinance.ts';
import { parseMigration, type MigrationProfile } from './migration.ts';

// The native client owns JSON-RPC IDs/_meta. Reserve 4 KiB for that envelope.
export const REQUEST_BYTES = 1024 * 1024 - 4096;
export function requireImport(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error(code);
}
export function canonicalDecimal(value: string): string {
  requireImport(
    typeof value === 'string' && /^-?[0-9]+(?:\.[0-9]+)?$/.test(value) && value.length <= 110,
    'invalid_decimal',
  );
  const negative = value.startsWith('-');
  const [whole = '', fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const integer = whole.replace(/^0+/, '') || '0';
  const tail = fraction.replace(/0+$/, '');
  const result = integer + (tail ? `.${tail}` : '');
  return negative && result !== '0' ? `-${result}` : result;
}
export function addDecimal(left: string, right: string): string {
  const values = [left, right].map(canonicalDecimal);
  const scale = Math.max(...values.map((value) => value.split('.')[1]?.length ?? 0));
  const atoms = values.map((value) => {
    const [whole = '', fraction = ''] = value.replace('-', '').split('.');
    return BigInt(whole + fraction.padEnd(scale, '0')) * (value.startsWith('-') ? -1n : 1n);
  });
  const total = atoms[0]! + atoms[1]!;
  const digits = (total < 0n ? -total : total).toString().padStart(scale + 1, '0');
  return canonicalDecimal(
    (total < 0n ? '-' : '') +
      (scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits),
  );
}
export function packCandidates<T>(
  rows: readonly T[],
  envelope: (rows: T[]) => unknown,
  maximum = REQUEST_BYTES,
): T[] {
  requireImport(
    Number.isSafeInteger(maximum) && maximum > 0 && maximum <= REQUEST_BYTES,
    'invalid_request_limit',
  );
  // appendImportCandidates embeds the array once in an otherwise fixed RPC request.
  // Count UTF-8 bytes after JSON escaping, including the comma between adjacent rows.
  let bytes = Buffer.byteLength(JSON.stringify(envelope([])));
  const selected: T[] = [];
  for (const row of rows.slice(0, 200)) {
    const size = Buffer.byteLength(JSON.stringify(row));
    requireImport(size <= 49152, 'candidate_too_large');
    bytes += size + (selected.length ? 1 : 0);
    if (bytes > maximum) break;
    selected.push(row);
  }
  requireImport(
    selected.length > 0 && Buffer.byteLength(JSON.stringify(envelope(selected))) <= maximum,
    'request_too_large',
  );
  return selected;
}
export const digest = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('hex');
export interface Binding {
  kind: 'asset' | 'account' | 'category' | 'tag';
  source_name: string;
  source_currency?: string | null;
  direction?: 'expense' | 'income' | null;
  id: string;
  target_name?: string;
}
export interface ImportPlan {
  version: 1;
  space_id: string;
  instance_origin: string;
  files: {
    path: string;
    sha256: string;
    profile?: MigrationProfile;
    ranges?: { start: number; count: number }[];
  }[];
  bindings: Binding[];
  accepted_warnings: string[];
  target_balances?: { account_id: string; asset_id: string; quantity: string }[];
  request_bytes?: number;
}
export interface Operation {
  id?: string;
  effective_date: string;
  kind: string;
  category: { id: string } | null;
  merchant?: string | null;
  comment: string | null;
  tags: string[];
  legs: { account_id: string; asset: { id: string }; quantity: string }[];
}
export function operationKey(operation: Operation): string {
  return JSON.stringify([
    operation.effective_date,
    operation.kind,
    operation.category?.id ?? null,
    operation.merchant ?? '',
    operation.comment ?? '',
    [...operation.tags].sort(),
    operation.legs
      .map((leg) => [leg.account_id, leg.asset.id, canonicalDecimal(leg.quantity)])
      .sort(),
  ]);
}
export function sameOperations(actual: Operation[], expected: Operation[]): void {
  requireImport(actual.length === expected.length, 'operation_count_mismatch');
  const counts = new Map<string, number>();
  for (const operation of expected) {
    const key = operationKey(operation);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const operation of actual) {
    const key = operationKey(operation),
      count = counts.get(key) ?? 0;
    requireImport(count > 0, 'operation_mismatch');
    counts.set(key, count - 1);
  }
}
export function binding(
  plan: ImportPlan,
  kind: Binding['kind'],
  name: string,
  currency: string | null = null,
  direction: string | null = null,
): Binding {
  const matches = plan.bindings.filter(
    (item) =>
      item.kind === kind &&
      item.source_name === name &&
      (item.source_currency ?? null) === currency &&
      (item.direction ?? null) === direction,
  );
  requireImport(matches.length === 1, 'ambiguous_binding');
  return matches[0]!;
}
export function expectedOperation(plan: ImportPlan, candidate: Candidate): Operation {
  const leg = (name: string, currency: string, quantity: string) => ({
    account_id: binding(plan, 'account', name, currency).id,
    asset: { id: binding(plan, 'asset', currency).id },
    quantity: canonicalDecimal(quantity),
  });
  const legs = [
    leg(
      candidate.source_account,
      candidate.source_currency,
      (candidate.operation === 'income' ? '' : '-') + candidate.source_quantity,
    ),
  ];
  if (candidate.destination)
    legs.push(
      leg(
        candidate.destination.account,
        candidate.destination.currency,
        candidate.destination.quantity,
      ),
    );
  return {
    effective_date: candidate.effective_date,
    kind: candidate.destination ? 'transfer' : candidate.operation,
    category: candidate.category
      ? {
          id: binding(plan, 'category', candidate.category.name, null, candidate.category.direction)
            .id,
        }
      : null,
    ...(candidate.merchant === undefined ? {} : { merchant: candidate.merchant }),
    comment: candidate.comment,
    tags: candidate.tag ? [binding(plan, 'tag', candidate.tag).target_name!] : [],
    legs,
  };
}
export interface Batch {
  files: {
    file_handle: string;
    file_sha256: string;
    bytes: number;
    row_count: number;
    record_start: number;
    source_row_count: number;
    adapter_version?: string;
    profile_sha256?: string;
  }[];
  candidates: Candidate[];
}
/** Parse owner-selected files locally; callers receive only one bounded batch. */
export function prepareImport(planPath: string): {
  plan: ImportPlan;
  hash: string;
  batches: Batch[];
} {
  const raw = readFileSync(planPath, 'utf8');
  const plan = JSON.parse(raw) as ImportPlan;
  requireImport(
    plan.version === 1 &&
      typeof plan.space_id === 'string' &&
      typeof plan.instance_origin === 'string' &&
      Array.isArray(plan.files) &&
      plan.files.length > 0 &&
      Array.isArray(plan.bindings) &&
      Array.isArray(plan.accepted_warnings),
    'invalid_plan',
  );
  requireImport(
    plan.bindings
      .filter((item) => item.kind === 'tag')
      .every((item) => typeof item.target_name === 'string' && item.target_name.length > 0),
    'tag_target_name_required',
  );
  const ids = plan.bindings.filter((item) => item.kind === 'account').map((item) => item.id);
  requireImport(
    ids.length > 0 && new Set(ids).size === ids.length && ids.length <= 200,
    'invalid_accounts',
  );
  const batches: Batch[] = [];
  const hashes = new Set<string>();
  for (const file of plan.files) {
    const bytes = readSelectedFile(resolve(planPath, '..', file.path), 'source');
    requireImport(
      digest(bytes) === file.sha256 && !hashes.has(file.sha256),
      'source_changed_or_duplicate',
    );
    hashes.add(file.sha256);
    const parsed = file.profile ? parseMigration(bytes, file.profile) : parseEasyFinance(bytes);
    bytes.fill(0);
    const ranges = file.ranges ?? [{ start: 1, count: parsed.candidates.length }];
    let previousEnd = 0;
    for (const range of ranges) {
      requireImport(
        Number.isSafeInteger(range.start) &&
          Number.isSafeInteger(range.count) &&
          range.start > previousEnd &&
          range.count > 0 &&
          range.start + range.count - 1 <= parsed.candidates.length,
        'invalid_source_range',
      );
      previousEnd = range.start + range.count - 1;
      for (let start = range.start; start <= previousEnd;) {
        const capacity = [20, 100, 250][batches.length] ?? 500;
        const count = Math.min(capacity, previousEnd - start + 1);
        const candidates = parsed.candidates
          .slice(start - 1, start - 1 + count)
          .map((candidate) => ({
            ...candidate,
            source_quantity: canonicalDecimal(candidate.source_quantity),
            destination: candidate.destination
              ? {
                  ...candidate.destination,
                  quantity: canonicalDecimal(candidate.destination.quantity),
                }
              : null,
          }));
        for (const candidate of candidates) {
          requireImport(
            candidate.warnings.every((warning) => plan.accepted_warnings.includes(warning.code)),
            'unapproved_warning',
          );
          expectedOperation(plan, candidate);
        }
        batches.push({
          files: [
            {
              file_handle: 'f1',
              file_sha256: parsed.file_sha256,
              bytes: parsed.bytes,
              record_start: start,
              row_count: count,
              source_row_count: parsed.candidates.length,
              ...(parsed.adapter_version
                ? {
                    adapter_version: parsed.adapter_version,
                    profile_sha256: parsed.profile_sha256!,
                  }
                : {}),
            },
          ],
          candidates,
        });
        start += count;
      }
    }
  }
  requireImport(batches.length > 0, 'empty_import');
  return { plan, hash: digest(raw), batches };
}
