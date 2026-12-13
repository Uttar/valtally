// Ingestion's pure normalized-source boundary. The local filesystem parser is not imported.
import { randomUUID } from 'node:crypto';
import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

const text = Type.String({ maxLength: 65536 });
const requiredText = Type.String({ minLength: 1, maxLength: 65536 });
const quantity = Type.String({
  maxLength: 110,
  pattern: '^(?:[1-9][0-9]*(?:\\.[0-9]*[1-9])?|0\\.[0-9]*[1-9])$',
});
const currency = Type.String({ minLength: 1, maxLength: 64 });
const closed = { additionalProperties: false } as const;
export const ImportCandidateSchema = Type.Object(
  {
    file_handle: Type.String({ pattern: '^f(?:[1-9]|1[0-6])$' }),
    file_sha256: Type.String({ pattern: '^[0-9a-f]{64}$' }),
    record: Type.Integer({ minimum: 1, maximum: 100000 }),
    effective_date: Type.String({ pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }),
    operation: Type.Union(
      (['expense', 'income', 'same_asset_transfer', 'fx_transfer'] as const).map((value) =>
        Type.Literal(value),
      ),
    ),
    source_account: requiredText,
    source_currency: currency,
    source_quantity: quantity,
    destination: Type.Union([
      Type.Null(),
      Type.Object({ account: requiredText, currency, quantity }, closed),
    ]),
    category: Type.Union([
      Type.Null(),
      Type.Object(
        {
          name: requiredText,
          direction: Type.Union([Type.Literal('expense'), Type.Literal('income')]),
        },
        closed,
      ),
    ]),
    tag: Type.Union([Type.Null(), requiredText]),
    merchant: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
    comment: text,
    provenance: Type.Object(
      {
        reporting_quantity: quantity,
        reporting_currency: currency,
        advisory_rate: Type.Union([Type.Null(), quantity]),
        source_precision: Type.Integer({ minimum: 0, maximum: 65536 }),
        comparison_precision: Type.Integer({ minimum: 0, maximum: 65536 }),
        system_category: text,
        transfer_category: Type.Union([Type.Null(), requiredText]),
      },
      closed,
    ),
    warnings: Type.Array(
      Type.Object(
        {
          code: Type.Literal('source_rate_mismatch'),
          file_handle: Type.String({ pattern: '^f(?:[1-9]|1[0-6])$' }),
          record: Type.Integer({ minimum: 1, maximum: 100000 }),
          column: Type.Literal(9),
        },
        closed,
      ),
      { maxItems: 1 },
    ),
  },
  { ...closed, $id: 'ImportCandidate' },
);
export type StagedCandidate = Static<typeof ImportCandidateSchema>;
function validCurrency(value: string): boolean {
  return (
    value === value.replace(/^ +| +$/g, '') &&
    [...value].length <= 32 &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  );
}
function fraction(value: string): number {
  return value.split('.')[1]?.length ?? 0;
}
/** Safe location and scales only. Records retain their original one-based ordinals. */
export const ImportPrecisionSchema = Type.Object(
  {
    file_handle: ImportCandidateSchema.properties.file_handle,
    record: ImportCandidateSchema.properties.record,
    field: Type.Union([
      Type.Literal('source_quantity'),
      Type.Literal('destination.quantity'),
      Type.Literal('provenance.reporting_quantity'),
    ]),
    allowed_precision: Type.Integer({ minimum: 0, maximum: 107 }),
    actual_precision: Type.Integer({ minimum: 1, maximum: 108 }),
  },
  {
    ...closed,
    description:
      'First import precision failure. Append checks declared source scales. Finalization and decision changes check account asset scales. Available with imports:read and configuration:read.',
  },
);
export type ImportPrecision = Static<typeof ImportPrecisionSchema>;

export function precisionExcess(
  candidate: StagedCandidate,
  field: ImportPrecision['field'],
  quantity: string,
  allowed: number,
): ImportPrecision | undefined {
  const actual = fraction(quantity);
  if (actual <= allowed) return undefined;
  return {
    file_handle: candidate.file_handle,
    record: candidate.record,
    field,
    allowed_precision: allowed,
    actual_precision: actual,
  };
}

function rational(value: string) {
  const [whole = '', tail = ''] = value.split('.');
  return { atoms: BigInt(whole + tail), scale: 10n ** BigInt(tail.length) };
}
function rateMismatch(candidate: StagedCandidate): boolean {
  const rate = candidate.provenance.advisory_rate;
  if (rate === null) return false;
  const a = rational(candidate.source_quantity),
    r = rational(rate);
  const b = rational(
    candidate.operation === 'fx_transfer'
      ? candidate.destination!.quantity
      : candidate.provenance.reporting_quantity,
  );
  const difference = a.atoms * r.atoms * b.scale - b.atoms * a.scale * r.scale;
  return (
    (difference < 0n ? -difference : difference) *
      2n *
      10n ** BigInt(candidate.provenance.comparison_precision) >
    a.scale * r.scale * b.scale
  );
}
export function validateCandidate(
  value: unknown,
):
  | { readonly ok: false; readonly precision?: ImportPrecision }
  | { readonly ok: true; readonly candidate: StagedCandidate } {
  if (
    !Value.Check(ImportCandidateSchema, value) ||
    Buffer.byteLength(JSON.stringify(value)) > 48 * 1024
  )
    return { ok: false };
  const texts = [
    value.source_account,
    value.merchant ?? '',
    value.comment,
    value.tag ?? '',
    value.category?.name ?? '',
    value.destination?.account ?? '',
    value.provenance.system_category,
    value.provenance.transfer_category ?? '',
  ];
  if (texts.some((text) => text.includes('\u0000') || /[\p{Cs}]/u.test(text))) return { ok: false };
  const date = new Date(`${value.effective_date}T00:00:00Z`);
  if (
    value.effective_date.startsWith('0000') ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value.effective_date
  )
    return { ok: false };
  if (
    ![
      value.source_currency,
      value.provenance.reporting_currency,
      ...(value.destination === null ? [] : [value.destination.currency]),
    ].every(validCurrency)
  )
    return { ok: false };
  const financial = value.operation === 'expense' || value.operation === 'income';
  if (financial) {
    if (
      value.destination !== null ||
      value.category?.direction !== value.operation ||
      value.provenance.system_category.length === 0 ||
      value.provenance.transfer_category !== null
    )
      return { ok: false };
  } else {
    if (
      value.destination === null ||
      value.category !== null ||
      value.provenance.system_category !== '' ||
      value.provenance.transfer_category === null
    )
      return { ok: false };
    if (
      value.operation === 'same_asset_transfer' &&
      (value.destination.currency !== value.source_currency ||
        value.destination.quantity !== value.source_quantity ||
        value.provenance.advisory_rate !== null)
    )
      return { ok: false };
    if (
      value.destination.account === value.source_account &&
      value.destination.currency === value.source_currency
    )
      return { ok: false };
    // Some exports contain authoritative FX legs without a quoted advisory rate.
  }
  const compared =
    value.operation === 'fx_transfer'
      ? value.destination!.quantity
      : value.provenance.reporting_quantity;
  const precision =
    precisionExcess(
      value,
      'source_quantity',
      value.source_quantity,
      value.provenance.source_precision,
    ) ??
    precisionExcess(
      value,
      value.operation === 'fx_transfer' ? 'destination.quantity' : 'provenance.reporting_quantity',
      compared,
      value.provenance.comparison_precision,
    );
  if (precision) return { ok: false, precision };
  // The server derives warnings; it never approves an inference supplied by the helper.
  const warnings: StagedCandidate['warnings'] = rateMismatch(value)
    ? [
        {
          code: 'source_rate_mismatch',
          file_handle: value.file_handle,
          record: value.record,
          column: 9,
        },
      ]
    : [];
  return { ok: true, candidate: { ...value, warnings } };
}
export const ImportCategorySchema = Type.Union(
  [Type.Literal('category_not_found'), Type.Literal('category_direction_mismatch')],
  {
    description:
      'Reason for a rejected import category ID. Read the indicated binding or decision, then verify its exact target and direction with listCategories.',
  },
);
export type ImportCategoryIssue = Static<typeof ImportCategorySchema>;

export const SessionBindingIssueSchema = Type.Object(
  {
    code: Type.Literal('invalid_category_id'),
    file_handle: ImportCandidateSchema.properties.file_handle,
    record: ImportCandidateSchema.properties.record,
  },
  {
    ...closed,
    description:
      'The pinned category was unavailable or had the wrong direction at finalization. First affected source record. Resolve this proposal explicitly in the current draft.',
  },
);
export interface ImportProposal {
  readonly session_binding_issue?: Static<typeof SessionBindingIssueSchema>;
  readonly id: string;
  readonly kind: 'asset' | 'account' | 'category' | 'tag';
  readonly source_name: string;
  readonly source_currency: string | null;
  readonly direction: 'expense' | 'income' | null;
  readonly currency_proposal_id: string | null;
  readonly warnings: readonly ('destination_only_currency' | 'conflicting_source_currency')[];
  readonly decision: null;
}
export function proposalsFor(candidates: readonly StagedCandidate[]): ImportProposal[] {
  const proposals = new Map<string, ImportProposal>();
  const observations = new Map<string, Set<string>>();
  const sourceAccounts = new Set<string>();
  const inferredDestinations = new Set<string>();
  function asset(name: string): ImportProposal {
    const key = JSON.stringify(['asset', name]);
    let item = proposals.get(key);
    if (item === undefined) {
      item = {
        id: randomUUID(),
        kind: 'asset',
        source_name: name,
        source_currency: null,
        direction: null,
        currency_proposal_id: null,
        warnings: [],
        decision: null,
      };
      proposals.set(key, item);
    }
    return item;
  }
  for (const candidate of candidates) {
    if (proposals.size > 20000) return [...proposals.values()]; // Caller rejects the bounded overflow sentinel.
    if (candidate.operation === 'same_asset_transfer' && candidate.destination !== null)
      inferredDestinations.add(candidate.destination.account);
    for (const label of [
      candidate.source_currency,
      candidate.provenance.reporting_currency,
      ...(candidate.destination === null ? [] : [candidate.destination.currency]),
    ])
      asset(label);
    sourceAccounts.add(candidate.source_account);
    for (const account of [
      { name: candidate.source_account, currency: candidate.source_currency },
      ...(candidate.destination === null
        ? []
        : [{ name: candidate.destination.account, currency: candidate.destination.currency }]),
    ]) {
      const seen = observations.get(account.name) ?? new Set<string>();
      seen.add(account.currency);
      observations.set(account.name, seen);
      const key = JSON.stringify(['account', account.name, account.currency]);
      if (!proposals.has(key))
        proposals.set(key, {
          id: randomUUID(),
          kind: 'account',
          source_name: account.name,
          source_currency: account.currency,
          direction: null,
          currency_proposal_id: asset(account.currency).id,
          warnings: [],
          decision: null,
        });
    }
    for (const item of [
      candidate.category === null
        ? null
        : {
            kind: 'category' as const,
            name: candidate.category.name,
            direction: candidate.category.direction,
          },
      candidate.tag === null
        ? null
        : { kind: 'tag' as const, name: candidate.tag, direction: null },
    ]) {
      if (item === null) continue;
      const key = JSON.stringify([item.kind, item.name, item.direction]);
      if (!proposals.has(key))
        proposals.set(key, {
          id: randomUUID(),
          kind: item.kind,
          source_name: item.name,
          source_currency: null,
          direction: item.direction,
          currency_proposal_id: null,
          warnings: [],
          decision: null,
        });
    }
  }
  return [...proposals.values()].map((item) =>
    item.kind !== 'account'
      ? item
      : {
          ...item,
          warnings: [
            ...(inferredDestinations.has(item.source_name) && !sourceAccounts.has(item.source_name)
              ? ['destination_only_currency' as const]
              : []),
            ...((observations.get(item.source_name)?.size ?? 0) > 1
              ? ['conflicting_source_currency' as const]
              : []),
          ],
        },
  );
}
