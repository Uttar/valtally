import { Type, type Static } from '@sinclair/typebox';
import { ImportCandidateSchema, SessionBindingIssueSchema } from './candidate.js';

const closed = { additionalProperties: false } as const;
export const ImportId = Type.String({
  pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
});
const name = Type.String({ minLength: 1, maxLength: 80 });
const hash = Type.String({ pattern: '^[0-9a-f]{64}$' });
export const ImportFileSchema = Type.Object(
  {
    file_handle: Type.String({ pattern: '^f(?:[1-9]|1[0-6])$' }),
    file_sha256: hash,
    adapter_version: Type.Optional(
      Type.String({ pattern: '^migration\\.[a-z][a-z0-9-]{0,47}\\.v1$' }),
    ),
    profile_sha256: Type.Optional(hash),
    row_count: Type.Integer({
      minimum: 1,
      maximum: 100000,
      description: 'Selected record count. Range drafts accept at most 500 records in total.',
    }),
    record_start: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: 100000,
        description:
          'First original 1-based data record, excluding the CSV header. Supply with source_row_count on every file for progressive atomic batches; never renumber records or hash a slice.',
      }),
    ),
    source_row_count: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: 100000,
        description:
          'Total data records in the unchanged original file. file_sha256, bytes and profile_sha256 always describe the full source.',
      }),
    ),
    bytes: Type.Integer({ minimum: 1, maximum: 16777216 }),
  },
  closed,
);
export type ImportFile = Static<typeof ImportFileSchema>;
export const ImportCreateSchema = Type.Object(
  {
    files: Type.Array(ImportFileSchema, { minItems: 1, maxItems: 16 }),
    session_id: Type.Optional(ImportId),
  },
  closed,
);
export const ImportAppendSchema = Type.Object(
  {
    offset: Type.Integer({ minimum: 0, maximum: 99999 }),
    candidates: Type.Array(Type.Ref(ImportCandidateSchema), { minItems: 1, maxItems: 200 }),
  },
  closed,
);
const definition = Type.Object(
  {
    code: Type.String({ pattern: '^[A-Z][A-Z0-9]{2,11}$' }),
    kind: Type.Union([Type.Literal('fiat'), Type.Literal('crypto')]),
    decimalPlaces: Type.Integer({ minimum: 0, maximum: 30 }),
    displayPrecision: Type.Integer({ minimum: 0, maximum: 30 }),
    network: Type.Union([Type.Null(), Type.String({ maxLength: 64 })]),
    contractAddress: Type.Union([Type.Null(), Type.String({ maxLength: 128 })]),
  },
  closed,
);
const opening = Type.Union([
  Type.Object({ mode: Type.Literal('none') }, closed),
  Type.Object(
    {
      mode: Type.Literal('amount'),
      quantity: Type.String({
        maxLength: 110,
        pattern: '^(?:0|-?(?:[1-9][0-9]*(?:\\.[0-9]*[1-9])?|0\\.[0-9]*[1-9]))$',
      }),
      effective_date: Type.String({ pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }),
    },
    closed,
  ),
]);
const acknowledged = { confirm_warnings: Type.Boolean() };
export const ImportDecisionSchema = Type.Union(
  [
    Type.Object({ kind: Type.Literal('new_asset'), definition, ...acknowledged }, closed),
    Type.Object({ kind: Type.Literal('existing_asset'), id: ImportId, ...acknowledged }, closed),
    Type.Object(
      {
        kind: Type.Literal('new_account'),
        name,
        role: Type.Union([Type.Literal('asset'), Type.Literal('liability')]),
        opening,
        ...acknowledged,
      },
      closed,
    ),
    Type.Object(
      { kind: Type.Literal('existing_account'), id: ImportId, opening, ...acknowledged },
      closed,
    ),
    Type.Object({ kind: Type.Literal('new_category'), name, ...acknowledged }, closed),
    Type.Object({ kind: Type.Literal('existing_category'), id: ImportId, ...acknowledged }, closed),
    Type.Object(
      {
        kind: Type.Literal('new_tag'),
        name: Type.String({ minLength: 1, maxLength: 160 }),
        ...acknowledged,
      },
      closed,
    ),
    Type.Object({ kind: Type.Literal('existing_tag'), id: ImportId, ...acknowledged }, closed),
  ],
  { $id: 'ImportDecision' },
);
export type ImportDecision = Static<typeof ImportDecisionSchema>;
export const ImportReviseSchema = Type.Object(
  { proposal_id: ImportId, decision: Type.Union([Type.Ref(ImportDecisionSchema), Type.Null()]) },
  closed,
);
export const ImportMetadataSchema = Type.Object(
  {
    id: ImportId,
    etag: Type.String(),
    version: Type.Integer(),
    status: Type.Union(
      (['uploading', 'resolving', 'ready', 'failed', 'cancelled'] as const).map((value) =>
        Type.Literal(value),
      ),
    ),
    candidate_count: Type.Integer(),
    received_count: Type.Integer(),
    proposal_count: Type.Integer(),
    resolved_count: Type.Integer(),
    expires_at: Type.String(),
    created_at: Type.Optional(Type.String({ description: 'Actual draft creation timestamp.' })),
    created_via: Type.Optional(
      Type.Union(
        (['web', 'mcp', 'api', 'unknown'] as const).map((value) => Type.Literal(value)),
        {
          description:
            'Creation channel derived from authenticated authority, never caller-supplied.',
        },
      ),
    ),
    file_count: Type.Optional(Type.Integer({ minimum: 0, maximum: 16 })),
  },
  { ...closed, $id: 'ImportDraftMetadata' },
);
export type ImportMetadata = Static<typeof ImportMetadataSchema>;
export const ImportDraftSchema = Type.Object(
  { ...ImportMetadataSchema.properties, files: Type.Array(ImportFileSchema, { maxItems: 16 }) },
  { ...closed, $id: 'ImportDraft' },
);
export const ImportProposalSchema = Type.Object(
  {
    session_binding_issue: Type.Optional(SessionBindingIssueSchema),
    id: ImportId,
    kind: Type.Union(
      (['asset', 'account', 'category', 'tag'] as const).map((value) => Type.Literal(value)),
    ),
    source_name: Type.String(),
    source_currency: Type.Union([Type.Null(), Type.String()]),
    direction: Type.Union([Type.Null(), Type.Literal('expense'), Type.Literal('income')]),
    currency_proposal_id: Type.Union([Type.Null(), ImportId]),
    warnings: Type.Array(
      Type.Union([
        Type.Literal('destination_only_currency'),
        Type.Literal('conflicting_source_currency'),
      ]),
    ),
    decision: Type.Union([Type.Ref(ImportDecisionSchema), Type.Null()]),
  },
  { ...closed, $id: 'ImportProposal' },
);
export const ImportParamsSchema = Type.Object({ space_id: ImportId, draft_id: ImportId }, closed);
export const ImportPageQuerySchema = Type.Object(
  { offset: Type.Optional(Type.String({ pattern: '^(?:0|[1-9][0-9]{0,5})$' })) },
  closed,
);
export const ImportCandidatePageSchema = Type.Object(
  {
    etag: Type.String(),
    offset: Type.Integer(),
    next_offset: Type.Union([Type.Null(), Type.Integer()]),
    candidates: Type.Array(Type.Ref(ImportCandidateSchema), { maxItems: 200 }),
  },
  closed,
);
export const ImportProposalPageSchema = Type.Object(
  {
    etag: Type.String(),
    offset: Type.Integer(),
    next_offset: Type.Union([Type.Null(), Type.Integer()]),
    proposals: Type.Array(Type.Ref(ImportProposalSchema), { maxItems: 200 }),
  },
  closed,
);
export const IMPORT_SCHEMAS = [
  ImportCandidateSchema,
  ImportDecisionSchema,
  ImportMetadataSchema,
  ImportDraftSchema,
  ImportProposalSchema,
];

export const ImportSessionSchema = Type.Object(
  {
    files: Type.Array(ImportFileSchema, { minItems: 1, maxItems: 16 }),
    bindings: Type.Array(
      Type.Object(
        {
          kind: Type.Union(
            ['asset', 'account', 'category', 'tag'].map((kind) => Type.Literal(kind)),
          ),
          source_name: Type.String({ minLength: 1, maxLength: 2000 }),
          source_currency: Type.Optional(Type.Union([Type.String({ maxLength: 80 }), Type.Null()])),
          direction: Type.Optional(
            Type.Union([Type.Literal('expense'), Type.Literal('income'), Type.Null()]),
          ),
          id: ImportId,
        },
        closed,
      ),
      { minItems: 1, maxItems: 2000 },
    ),
    accepted_warnings: Type.Array(Type.String({ maxLength: 80 }), {
      maxItems: 20,
      uniqueItems: true,
    }),
  },
  closed,
);
export type ImportSessionPlan = Static<typeof ImportSessionSchema>;
export const ImportBulkReviseSchema = Type.Object(
  {
    decisions: Type.Array(ImportReviseSchema, { minItems: 1, maxItems: 200 }),
  },
  closed,
);
