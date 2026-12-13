import { Type } from '@sinclair/typebox';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import type { SpacesService } from '../access/spaces.js';
import {
  createPriceObservation,
  historicalValuation,
  listPriceObservations,
  readHistoricalRatePolicy,
  setHistoricalRatePolicy,
  HISTORICAL_INSTANT_PATTERN,
  OBSERVATION_SOURCE_PATTERN,
} from '../assets/historical-rates.js';
import { RATE_PATTERN } from '../assets/rates.js';
import { OPENING_QUANTITY_PATTERN, OPENING_QUANTITY_MAX_LENGTH } from '../ledger/opening-amount.js';
import type { createConfigurationRunner } from './personal-setup.js';
import {
  IdempotencyHeadersSchema,
  SpaceIdParamsSchema,
  ReferenceQuoteSchema,
  problemResponses,
} from './schemas.js';

const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const instant = Type.String({ pattern: HISTORICAL_INSTANT_PATTERN, maxLength: 24 });
const quantity = Type.String({
  pattern: OPENING_QUANTITY_PATTERN,
  maxLength: OPENING_QUANTITY_MAX_LENGTH,
});
const observation = Type.Object(
  {
    id,
    base_asset_id: id,
    quote_asset_id: id,
    rate: Type.String({ pattern: RATE_PATTERN }),
    observed_at: instant,
    source: Type.String({ pattern: OBSERVATION_SOURCE_PATTERN }),
    priority: Type.Integer({ minimum: 0, maximum: 1000 }),
    rate_version: Type.String({ pattern: '^[1-9][0-9]*$' }),
  },
  closed,
);
const security = [{ sessionCookie: [] }, { personalAccessToken: [] }];
const errors = problemResponses(400, 401, 403, 404, 409, 412, 422);
const params = Type.Object({ space_id: id, asset_id: id }, closed);
const position = Type.Object({ asset_id: id, quantity }, closed);
const valued = Type.Object(
  {
    asset_id: id,
    quantity,
    value: Type.Union([Type.String(), Type.Null()]),
    reason: Type.Union([Type.Literal('missing'), Type.Literal('stale'), Type.Null()]),
    max_age_seconds: Type.Integer({ minimum: 1 }),
    observation: Type.Union([observation, Type.Null()]),
    market_quote: Type.Optional(Type.Union([ReferenceQuoteSchema, Type.Null()])),
    orientation: Type.Union([
      Type.Literal('identity'),
      Type.Literal('direct'),
      Type.Literal('inverse'),
      Type.Null(),
    ]),
  },
  closed,
);
export function historicalRateRoutes(
  server: FastifyInstance,
  spaces: SpacesService,
  run: ReturnType<typeof createConfigurationRunner>,
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  routes.post(
    '/spaces/:space_id/price-observations/:observation_id',
    {
      config: { bearerScopes: ['configuration:write'] },
      schema: {
        operationId: 'createPriceObservation',
        summary: 'Record one immutable exact historical price observation.',
        description:
          'Requires configuration:write. Stable client UUID and Idempotency-Key; exact replay returns the original observation and its committed rate_version. Orientation is 1 base = rate quote. Canonical UTC instants require millisecond precision and years 0001–9999. Lower priority numbers win; timestamp descending then immutable ID ascending. Observations never update current display rates or journal amounts. Each commit atomically emits one internal rate.updated invalidation containing only schema version and space rate_version.',
        tags: ['assets'],
        security,
        params: Type.Object({ space_id: id, observation_id: id }, closed),
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          {
            base_asset_id: id,
            quote_asset_id: id,
            rate: Type.String({ pattern: RATE_PATTERN, maxLength: 79 }),
            observed_at: instant,
            source: Type.String({ pattern: OBSERVATION_SOURCE_PATTERN, maxLength: 64 }),
            priority: Type.Integer({ minimum: 0, maximum: 1000 }),
          },
          closed,
        ),
        response: { 200: observation, ...errors },
      },
    },
    (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        ['configuration:write'],
        (trx, actorId, authentication) =>
          createPriceObservation(
            trx,
            spaces,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.observation_id,
              idempotencyKey: request.headers['idempotency-key'],
              baseAssetId: request.body.base_asset_id,
              quoteAssetId: request.body.quote_asset_id,
              rate: request.body.rate,
              observedAt: request.body.observed_at,
              source: request.body.source,
              priority: request.body.priority,
            },
            authentication,
          ),
      ),
  );
  routes.get(
    '/spaces/:space_id/price-observations',
    {
      config: { bearerScopes: ['configuration:read'] },
      preValidation(request, _reply, done) {
        const limit = request.query.limit;
        if (typeof limit === 'string' && /^(?:[1-9][0-9]?|100)$/.test(limit))
          request.query.limit = Number(limit);
        done();
      },
      schema: {
        operationId: 'listPriceObservations',
        summary: 'Page immutable observations of one exact oriented pair by ID.',
        description:
          'Requires configuration:read. Returns immutable exact prices for the selected base and quote asset pair; continue using the returned observation ID.',
        tags: ['assets'],
        security,
        params: SpaceIdParamsSchema,
        querystring: Type.Object(
          {
            base_asset_id: id,
            quote_asset_id: id,
            cursor: Type.Optional(id),
            limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 50 })),
          },
          closed,
        ),
        response: {
          200: Type.Object(
            {
              observations: Type.Array(observation, { maxItems: 100 }),
              next_cursor: Type.Union([id, Type.Null()]),
            },
            closed,
          ),
          ...errors,
        },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, ['configuration:read'], (trx) =>
        listPriceObservations(
          trx,
          request.params.space_id,
          request.query.base_asset_id,
          request.query.quote_asset_id,
          request.query.cursor,
          request.query.limit,
        ),
      ),
  );
  routes.get(
    '/spaces/:space_id/assets/:asset_id/historical-rate-policy',
    {
      config: { bearerScopes: ['configuration:read'] },
      schema: {
        operationId: 'getHistoricalRatePolicy',
        summary: 'Read historical freshness policy for one asset.',
        description:
          'Requires configuration:read. Returns the current policy version and effective freshness limit for historical valuation of this asset.',
        tags: ['assets'],
        security,
        params,
        response: {
          200: Type.Object(
            {
              asset_id: id,
              version: Type.Integer({ minimum: 1 }),
              max_age_seconds: Type.Union([
                Type.Integer({ minimum: 1, maximum: 604800 }),
                Type.Null(),
              ]),
              default_max_age_seconds: Type.Integer(),
            },
            closed,
          ),
          ...errors,
        },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, ['configuration:read'], (trx) =>
        readHistoricalRatePolicy(trx, request.params.space_id, request.params.asset_id),
      ),
  );
  routes.post(
    '/spaces/:space_id/assets/:asset_id/historical-rate-policy',
    {
      config: { bearerScopes: ['configuration:write'] },
      schema: {
        operationId: 'setHistoricalRatePolicy',
        summary: 'Tighten historical freshness or restore the asset default.',
        description:
          'Requires configuration:write and expected_version. Fiat defaults to 604800 seconds, crypto to 86400; only stricter values are accepted. null restores the default. A pair uses the stricter of both asset policies, including when inverted. Updating policy advances the space rate_version and emits one minimized internal rate.updated event; current display rates are unchanged.',
        tags: ['assets'],
        security,
        params,
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          {
            expected_version: Type.Integer({ minimum: 1 }),
            max_age_seconds: Type.Union([
              Type.Integer({ minimum: 1, maximum: 604800 }),
              Type.Null(),
            ]),
          },
          closed,
        ),
        response: { 200: Type.Object({ resource_id: id }, closed), ...errors },
      },
    },
    (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        ['configuration:write'],
        (trx, actorId, authentication) =>
          setHistoricalRatePolicy(
            trx,
            spaces,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.asset_id,
              idempotencyKey: request.headers['idempotency-key'],
              expectedVersion: request.body.expected_version,
              maxAgeSeconds: request.body.max_age_seconds,
            },
            authentication,
          ),
      ),
  );
  routes.post(
    '/spaces/:space_id/historical-valuation',
    {
      config: { bearerScopes: ['configuration:read'] },
      schema: {
        operationId: 'calculateHistoricalValuation',
        summary: 'Value up to 100 supplied positions at a frozen historical cutoff.',
        description:
          'Read-only; requires configuration:read. Supply either at (inclusive exact UTC instant), or effective_date plus explicit frozen IANA timezone (exclusive next local midnight); unused selectors are null. Effective dates range from 0001-01-01 through 9999-12-30. Candidates are first restricted by cutoff and inclusive maximum age, then priority ascending, observed_at descending, ID ascending across direct and inverse pairs. If no space-owned observation qualifies, system-mode assets can use stored daily market observations triangulated through USD, returned as market_quote; no provider request is made. rate_version covers space-owned settings and observations, not catalogue additions. Inverse and cross conversions use the exact rational; half-even rounds each position once to target decimal_places, then sums. Missing or stale positions have null values and remain separately unvalued. Does not read journal positions or provide a combined financial snapshot; current reports use their existing rate policy.',
        tags: ['assets'],
        security,
        params: SpaceIdParamsSchema,
        body: Type.Object(
          {
            target_asset_id: id,
            at: Type.Union([instant, Type.Null()]),
            effective_date: Type.Union([Type.String({ format: 'date' }), Type.Null()]),
            timezone: Type.Union([Type.String({ minLength: 1, maxLength: 100 }), Type.Null()]),
            positions: Type.Array(position, { minItems: 1, maxItems: 100 }),
          },
          closed,
        ),
        response: {
          200: Type.Object(
            {
              target_asset_id: id,
              rate_version: Type.String({ pattern: '^[0-9]+$' }),
              cutoff: instant,
              cutoff_exclusive: Type.Boolean(),
              effective_date: Type.Union([Type.String(), Type.Null()]),
              timezone: Type.Union([Type.String(), Type.Null()]),
              rounding: Type.Literal('half_even'),
              aggregation: Type.Literal('convert_each_position_then_sum'),
              known_subtotal: Type.String(),
              incomplete: Type.Boolean(),
              positions: Type.Array(valued, { maxItems: 100 }),
              unvalued_positions: Type.Array(valued, { maxItems: 100 }),
            },
            closed,
          ),
          ...errors,
        },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, ['configuration:read'], (trx) =>
        historicalValuation(trx, request.params.space_id, request.body),
      ),
  );
}
