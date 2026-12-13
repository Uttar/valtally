import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import type { SpacesService } from '../access/spaces.js';
import {
  getPropertyOwners,
  setPropertyOwners,
  listPropertyObjects,
  listPropertyValuations,
  saveProperty,
} from '../property/objects.js';
import { IdempotencyHeadersSchema, SpaceIdParamsSchema, problemResponses } from './schemas.js';
import type { createConfigurationRunner } from './personal-setup.js';

const closed = { additionalProperties: false } as const;
const id = SpaceIdParamsSchema.properties.space_id;
const date = Type.String({ format: 'date' });
const quantity = Type.String({
  pattern: '^(?:0|[1-9][0-9]*(?:\\.[0-9]*[1-9])?|0\\.[0-9]*[1-9])$',
  maxLength: 110,
});
const details = {
  name: Type.String({ minLength: 1, maxLength: 80 }),
  category: Type.String({
    minLength: 1,
    maxLength: 40,
    description: 'Preset code real_estate, transport, precious_metals or other, or a custom label.',
  }),
  icon: Type.Union([
    Type.Literal('house'),
    Type.Literal('building'),
    Type.Literal('car'),
    Type.Literal('sailboat'),
    Type.Literal('gem'),
    Type.Literal('coins'),
    Type.Literal('watch'),
    Type.Literal('box'),
  ]),
  asset_id: id,
};
const valuation = { effective_date: date, quantity };
export const CreatePropertyObjectSchema = Type.Object({ ...details, ...valuation }, closed);
export const SetPropertyValuationSchema = Type.Object(
  { expected_version: Type.Integer({ minimum: 1, maximum: 2147483646 }), ...valuation },
  closed,
);
export const SetPropertyOwnersSchema = Type.Object(
  {
    expected_version: Type.Integer({ minimum: 1, maximum: 2147483646 }),
    person_ids: Type.Array(id, { maxItems: 16, uniqueItems: true }),
  },
  closed,
);
const params = Type.Object({ space_id: id, object_id: id }, closed);
const common = {
  tags: ['property'],
  security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
};
const write = {
  ...common,
  params,
  headers: IdempotencyHeadersSchema,
  response: {
    200: Type.Object({ object_id: id }, closed),
    ...problemResponses(400, 401, 403, 404, 409, 412, 422),
  },
};

export function propertyRoutes(
  server: FastifyInstance,
  spaces: SpacesService,
  run: ReturnType<typeof createConfigurationRunner>,
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  routes.get(
    '/spaces/:space_id/property-objects',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        ...common,
        operationId: 'listPropertyObjects',
        summary: 'List property and the latest recorded value of each object.',
        description:
          'Requires transactions:read. Returns at most 200 independent property objects and their latest dated values in their original currencies.',
        params: SpaceIdParamsSchema,
        response: {
          200: Type.Object(
            {
              objects: Type.Array(
                Type.Object(
                  {
                    id,
                    ...details,
                    version: Type.Integer({ minimum: 1 }),
                    latest: Type.Object(valuation, closed),
                  },
                  closed,
                ),
                { maxItems: 200 },
              ),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, ['transactions:read'], (trx, actorId) =>
        listPropertyObjects(trx, spaces, actorId, request.params.space_id),
      ),
  );
  routes.get(
    '/spaces/:space_id/property-objects/:object_id/valuations',
    {
      config: { bearerScopes: ['transactions:read'] },
      preValidation(request, _reply, done) {
        const limit = request.query.limit;
        if (typeof limit === 'string' && /^(?:[1-9][0-9]?|100)$/.test(limit))
          request.query.limit = Number(limit);
        done();
      },
      schema: {
        ...common,
        operationId: 'listPropertyValuations',
        summary: 'Read dated manual estimates, most recent first.',
        description:
          'Requires transactions:read. The cursor is an exclusive effective date for the next page; each date has one recorded value.',
        params,
        querystring: Type.Object(
          {
            cursor: Type.Optional(date),
            limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 50 })),
          },
          closed,
        ),
        response: {
          200: Type.Object(
            {
              valuations: Type.Array(Type.Object(valuation, closed), { maxItems: 100 }),
              next_cursor: Type.Union([date, Type.Null()]),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404, 422),
        },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, ['transactions:read'], (trx, actorId) =>
        listPropertyValuations(
          trx,
          spaces,
          actorId,
          request.params.space_id,
          request.params.object_id,
          request.query.cursor,
          request.query.limit ?? 50,
        ),
      ),
  );
  routes.get(
    '/spaces/:space_id/property-objects/:object_id/owners',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        ...common,
        params,
        operationId: 'getPropertyOwners',
        summary: 'Read the current household owners of a property object.',
        description:
          'Requires transactions:read. An unassigned object has an empty selection. Joint owners share the same recorded value.',
        response: {
          200: Type.Object(
            {
              version: Type.Integer({ minimum: 1 }),
              person_ids: Type.Array(id, { maxItems: 16 }),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, ['transactions:read'], (trx, actorId) =>
        getPropertyOwners(trx, spaces, actorId, request.params.space_id, request.params.object_id),
      ),
  );
  routes.post(
    '/spaces/:space_id/property-objects/:object_id',
    {
      config: { bearerScopes: ['transactions:write'] },
      schema: {
        ...write,
        operationId: 'createPropertyObject',
        summary: 'Create a property object and its first estimate.',
        description:
          'Requires transactions:write and an idempotency key. Use a new client UUID and the current reporting currency. The value contributes to capital from the effective date and does not post a transaction.',
        body: CreatePropertyObjectSchema,
      },
    },
    (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        ['transactions:write'],
        (trx, actorId, authentication) =>
          saveProperty(
            trx,
            spaces,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.object_id,
              expectedVersion: 0,
              idempotencyKey: request.headers['idempotency-key'],
            },
            request.body,
            authentication,
          ),
      ),
  );
  routes.post(
    '/spaces/:space_id/property-objects/:object_id/valuations',
    {
      config: { bearerScopes: ['transactions:write'] },
      schema: {
        ...write,
        operationId: 'setPropertyValuation',
        summary: 'Record or correct a dated estimate of property.',
        description:
          'Requires transactions:write, the current object version and an idempotency key. A value replaces the estimate on the same date. Submit a nonnegative exact quantity in the original currency and an effective date no later than today in this space.',
        body: SetPropertyValuationSchema,
      },
    },
    (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        ['transactions:write'],
        (trx, actorId, authentication) =>
          saveProperty(
            trx,
            spaces,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.object_id,
              expectedVersion: request.body.expected_version,
              idempotencyKey: request.headers['idempotency-key'],
            },
            request.body,
            authentication,
          ),
      ),
  );
  routes.post(
    '/spaces/:space_id/property-objects/:object_id/owners',
    {
      config: { bearerScopes: ['transactions:write'] },
      schema: {
        ...write,
        operationId: 'setPropertyOwners',
        summary: 'Replace the current household owners of a property object.',
        description:
          'Requires transactions:write, the current object version and an idempotency key. Select up to 16 household participants or clear with an empty list. Archived owners may be retained. Ownership changes preserve valuations and access rights.',
        body: SetPropertyOwnersSchema,
      },
    },
    (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        ['transactions:write'],
        (trx, actorId, authentication) =>
          setPropertyOwners(
            trx,
            spaces,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.object_id,
              expectedVersion: request.body.expected_version,
              idempotencyKey: request.headers['idempotency-key'],
            },
            request.body.person_ids,
            authentication,
          ),
      ),
  );
}
