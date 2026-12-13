import { Type, type Static } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { CryptoDataOwner } from '../../ingestion/crypto/authority.js';
import type { CryptoReviewService } from '../../ingestion/crypto/review.js';
import { IdempotencyHeadersSchema, problemResponses } from '../../http/schemas.js';
import { sendProblem } from '../../http/problem.js';

const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const text = Type.String({ maxLength: 256 });
const nullableText = Type.Union([text, Type.Null()]);
const nullableId = Type.Union([id, Type.Null()]);
const interval = Type.Union([
  Type.Literal(6),
  Type.Literal(12),
  Type.Literal(24),
  Type.Literal(168),
  Type.Null(),
]);
const feeBasis = Type.Union([Type.Literal('separate'), Type.Literal('included')]);
const params = Type.Object({ space_id: id, connection_id: id }, closed);
const errors = problemResponses(400, 401, 403, 404, 409, 412, 422, 503);
const result = Type.Object({ id }, closed);
const asset = Type.Object(
  {
    id: text,
    chain: text,
    contract_address: nullableText,
    symbol: nullableText,
    name: nullableText,
    decimals: Type.Union([Type.Integer(), Type.Null()]),
    coingecko_id: nullableText,
    logo_url: nullableText,
    account_id: nullableId,
    account_name: nullableText,
  },
  closed,
);
const settings = Type.Object(
  {
    id,
    name: text,
    version: Type.Integer(),
    sync_interval_hours: interval,
    last_synced_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    sync_failed: Type.Boolean(),
    history_incomplete: Type.Boolean(),
    history_supported: Type.Boolean(),
    assets: Type.Array(asset, { maxItems: 50 }),
    next_cursor: nullableText,
  },
  closed,
);
const configure = Type.Object(
  {
    expected_version: Type.Integer({ minimum: 1 }),
    sync_interval_hours: Type.Optional(interval),
    mapping_confirmed: Type.Optional(Type.Literal(true)),
    binding: Type.Optional(Type.Object({ source_asset_id: text, account_id: id }, closed)),
  },
  closed,
);
const link = Type.Object({ component_id: text, journal_entry_id: id, revision_id: id }, closed);
const decision = Type.Object(
  {
    transaction_id: text,
    revision: Type.Integer({ minimum: 1 }),
    kind: Type.Union((['import', 'transfer', 'link', 'skip'] as const).map((v) => Type.Literal(v))),
    category_id: Type.Optional(id),
    fee_category_id: Type.Optional(id),
    other_account_id: Type.Optional(id),
    fee_basis: Type.Optional(feeBasis),
    comment: Type.Optional(Type.String({ maxLength: 12000 })),
    tag_ids: Type.Optional(Type.Array(id, { maxItems: 16, uniqueItems: true })),
    tags: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { maxItems: 16, uniqueItems: true }),
    ),
    links: Type.Optional(Type.Array(link, { maxItems: 9 })),
  },
  closed,
);
const approval = Type.Object(
  {
    ledger_version: Type.String({ pattern: '^\\d+$' }),
    settings_version: Type.Integer({ minimum: 1 }),
    timezone: Type.String({ maxLength: 100 }),
    reviewed: Type.Literal(true),
    decisions: Type.Array(decision, { minItems: 1, maxItems: 50 }),
  },
  closed,
);
const component = Type.Object(
  {
    id: text,
    kind: Type.Union(['income', 'expense', 'swap', 'fee'].map((v) => Type.Literal(v))),
    asset_id: text,
    amount: Type.String({ maxLength: 110 }),
    destination_asset_id: Type.Optional(text),
    destination_amount: Type.Optional(Type.String({ maxLength: 110 })),
    account_id: nullableId,
    account_name: nullableText,
    destination_account_id: nullableId,
    destination_account_name: nullableText,
    mapped: Type.Boolean(),
    next_matches_offset: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
    matches: Type.Array(
      Type.Object(
        {
          journal_entry_id: id,
          revision_id: id,
          kind: text,
          comment: Type.Union([Type.String({ maxLength: 160 }), Type.Null()]),
        },
        closed,
      ),
      { maxItems: 10 },
    ),
  },
  closed,
);
const review = Type.Object(
  {
    sync_failed: Type.Boolean(),
    ledger_version: Type.String(),
    settings_version: Type.Integer(),
    timezone: Type.String({ maxLength: 100 }),
    next_cursor: nullableText,
    history_incomplete: Type.Boolean(),
    items: Type.Array(
      Type.Object(
        {
          id: text,
          revision: Type.Integer(),
          date: Type.String({ format: 'date' }),
          description: text,
          state: Type.Union(
            ['unreviewed', 'imported', 'linked', 'skipped', 'changed', 'legacy_imported'].map((v) =>
              Type.Literal(v),
            ),
          ),
          reason: Type.Union([
            Type.Null(),
            ...[
              'not_confirmed',
              'unsupported_shape',
              'fee_basis_required',
              'fee_evidence_required',
            ].map((v) => Type.Literal(v)),
          ]),
          fee_basis_required: Type.Boolean(),
          source_amounts: Type.Optional(
            Type.Array(
              Type.Object(
                {
                  kind: Type.Union(['income', 'expense', 'fee'].map((v) => Type.Literal(v))),
                  asset_id: text,
                  amount: Type.String({ maxLength: 110 }),
                },
                closed,
              ),
              {
                maxItems: 10,
                description:
                  'Original source principal and actual fee quantities for display, before any fee interpretation. These are not executable review components. Empty for unsupported source shapes.',
              },
            ),
          ),
          components: Type.Array(component, { maxItems: 9 }),
        },
        closed,
      ),
      { maxItems: 50 },
    ),
  },
  closed,
);

export function cryptoReviewRoutes(
  server: FastifyInstance,
  service: CryptoReviewService | undefined,
  dataOwner: (
    request: FastifyRequest,
    reply: FastifyReply,
    write?: boolean,
  ) => CryptoDataOwner | undefined,
  guard: (reply: FastifyReply, action: () => Promise<unknown>) => Promise<unknown>,
) {
  const root = '/spaces/:space_id/crypto-connections/:connection_id';
  const common = {
    tags: ['crypto connections'],
    security: [{ sessionCookie: [] }],
    params,
    description:
      'Owner-scoped review of saved source observations. Exact principal, swap and fee components are confirmed atomically through Ledger. No automatic posting or provider trading.',
  };
  const run = (
    req: FastifyRequest,
    reply: FastifyReply,
    write: boolean,
    action: (owner: CryptoDataOwner, s: CryptoReviewService) => Promise<unknown>,
  ) => {
    const owner = dataOwner(req, reply, write);
    if (!owner) return Promise.resolve(reply);
    return guard(reply, () =>
      service
        ? action(owner, service)
        : Promise.resolve(sendProblem(reply, 503, 'crypto_service_unavailable')),
    );
  };
  server.get<{
    Params: { space_id: string; connection_id: string };
    Querystring: { cursor?: string };
  }>(
    root + '/review-settings',
    {
      schema: {
        ...common,
        operationId: 'readCryptoReviewSettings',
        summary: 'Read source asset mappings and loading settings.',
        querystring: Type.Object({ cursor: Type.Optional(text) }, closed),
        response: { 200: settings, ...errors },
      },
    },
    (req, reply) =>
      run(req, reply, false, (o, s) => s.settings(o, req.params.connection_id, req.query.cursor)),
  );
  server.put<{
    Params: { space_id: string; connection_id: string };
    Body: Static<typeof configure>;
  }>(
    root + '/review-settings',
    {
      schema: {
        ...common,
        operationId: 'setCryptoReviewSettings',
        summary: 'Explicitly bind a source asset or configure loading frequency.',
        body: configure,
        response: { 200: Type.Object({ version: Type.Integer() }, closed), ...errors },
      },
    },
    (req, reply) =>
      run(req, reply, true, (o, s) => s.configure(o, req.params.connection_id, req.body)),
  );
  server.get<{
    Params: { space_id: string; connection_id: string };
    Querystring: {
      cursor?: string;
      transaction_id?: string;
      fee_basis?: 'separate' | 'included';
      match_component_id?: string;
      matches_offset?: string;
    };
  }>(
    root + '/review',
    {
      schema: {
        ...common,
        operationId: 'readCryptoReview',
        summary:
          'Preview a bounded page of grouped crypto journal operations and exact matching entries.',
        querystring: Type.Object(
          {
            cursor: Type.Optional(text),
            transaction_id: Type.Optional(text),
            fee_basis: Type.Optional(feeBasis),
            match_component_id: Type.Optional(text),
            matches_offset: Type.Optional(Type.String({ pattern: '^(0|[1-9]\\d{0,5})$' })),
          },
          closed,
        ),
        response: { 200: review, ...errors },
      },
    },
    (req, reply) =>
      run(req, reply, false, (o, s) => s.read(o, req.params.connection_id, req.query)),
  );
  server.post<{
    Params: { space_id: string; connection_id: string };
    Body: Static<typeof approval>;
    Headers: { 'idempotency-key': string };
  }>(
    root + '/review',
    {
      schema: {
        ...common,
        operationId: 'applyCryptoReview',
        summary:
          'Confirm all principal/swap/fee components, link existing entries or exclude selected source operations.',
        description:
          common.description +
          ' Requires the unchanged displayed source revisions, settings_version and ledger_version. Import and transfer decisions may include up to 16 combined existing tag_ids and exact new tag names in tags (1–80 characters). New names are created atomically with the entries; blank, duplicate or archived-only names are rejected. Explicitly select fee_basis where required. Supply a principal link and links for any existing fees; unlinked fees require fee_category_id. Retry uncertain delivery with the same body and idempotency key.',
        headers: IdempotencyHeadersSchema,
        body: approval,
        response: { 200: result, ...errors },
      },
    },
    (req, reply) =>
      run(req, reply, true, (o, s) =>
        s.apply(
          { ...o, idempotencyKey: req.headers['idempotency-key'] },
          req.params.connection_id,
          req.body,
        ),
      ),
  );
}
