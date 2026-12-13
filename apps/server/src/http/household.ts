import { Type } from '@sinclair/typebox';
import type { FastifyInstance } from 'fastify';
import type { SpacesService } from '../access/spaces.js';
import type { Run } from './structure.js';
import {
  listHousehold,
  setPerson,
  setTransactionField,
  readOwners,
  setOwners,
  type FieldInput,
  type PersonInput,
} from '../ledger/household.js';
import { IdempotencyHeadersSchema, SpaceIdParamsSchema, problemResponses } from './schemas.js';
const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const name = Type.String({ minLength: 1, maxLength: 80 });
const version = Type.Integer({ minimum: 0, maximum: 2147483646 });
const base = { name, archived: Type.Boolean() };
const field = {
  ...base,
  applies_to: Type.Array(
    Type.Union([Type.Literal('expense'), Type.Literal('income'), Type.Literal('transfer')]),
    { minItems: 1, maxItems: 3, uniqueItems: true },
  ),
  options: Type.Array(Type.Object({ id, ...base }, closed), { minItems: 1, maxItems: 32 }),
};
const params = Type.Object({ space_id: id, resource_id: id }, closed);
const security = [{ sessionCookie: [] }, { personalAccessToken: [] }];
export function householdRoutes(server: FastifyInstance, spaces: SpacesService, run: Run) {
  server.get<{ Params: { space_id: string } }>(
    '/spaces/:space_id/household',
    {
      config: { bearerScopes: ['configuration:read'] },
      schema: {
        operationId: 'getHousehold',
        summary: 'Read household people and optional transaction fields.',
        description:
          'Requires configuration:read. At most 200 people and 64 fields, each with at most 32 options, including archives. People never grant access. Existing records have no implicit owner or field values.',
        tags: ['configuration'],
        security,
        params: SpaceIdParamsSchema,
        response: {
          200: Type.Object(
            {
              people: Type.Array(Type.Object({ id, version, ...base }, closed), { maxItems: 200 }),
              fields: Type.Array(
                Type.Object({ id, version, kind: Type.Literal('single_choice'), ...field }, closed),
                { maxItems: 64 },
              ),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, ['configuration:read'], (trx) =>
        listHousehold(trx, request.params.space_id),
      ),
  );
  for (const kind of ['person', 'transaction-field'] as const) {
    server.post<{
      Params: { space_id: string; resource_id: string };
      Body: { expected_version: number } & (PersonInput | FieldInput);
      Headers: { 'idempotency-key': string };
    }>(
      `/spaces/:space_id/${kind === 'person' ? 'people' : 'transaction-fields'}/:resource_id/configuration`,
      {
        config: { bearerScopes: ['configuration:write'] },
        schema: {
          operationId: kind === 'person' ? 'setPerson' : 'setTransactionField',
          summary: 'Create or update household configuration.',
          description:
            'Requires configuration:write and idempotency key. Client UUID and expected_version=0 create; updates require current version. Exact replay precedes version checks. Archive used fields/options; used labels and applicability cannot change and options cannot be removed. This changes no login authority.',
          tags: ['configuration'],
          security,
          params,
          headers: IdempotencyHeadersSchema,
          body: Type.Object(
            { expected_version: version, ...(kind === 'person' ? base : field) },
            closed,
          ),
          response: {
            200: Type.Object({ resource_id: id }, closed),
            ...problemResponses(400, 401, 403, 404, 409, 412, 422),
          },
        },
      },
      (request, reply) =>
        run(
          request,
          reply,
          request.params.space_id,
          ['configuration:write'],
          (trx, actorId, authentication) => {
            const { expected_version, ...v } = request.body;
            const c = {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.resource_id,
              expectedVersion: expected_version,
              idempotencyKey: request.headers['idempotency-key'],
            };
            return kind === 'person'
              ? setPerson(trx, spaces, c, v, authentication)
              : setTransactionField(trx, spaces, c, v as FieldInput, authentication);
          },
        ),
    );
  }
  for (const kind of ['account', 'wallet'] as const) {
    const path = `/spaces/:space_id/${kind}s/:resource_id/owners`;
    server.get<{ Params: { space_id: string; resource_id: string } }>(
      path,
      {
        config: { bearerScopes: ['accounts:read'] },
        schema: {
          operationId: kind === 'account' ? 'getAccountOwners' : 'getWalletOwners',
          summary: 'Read current owners, inheriting wallet ownership for attached accounts.',
          description:
            'Requires accounts:read. Ownership is organizational, not access control or historical allocation. Joint owners do not multiply balances.',
          tags: ['accounts'],
          security,
          params,
          response: {
            200: Type.Object(
              {
                version,
                person_ids: Type.Array(id, { maxItems: 16 }),
                inherited_from_wallet: Type.Union([id, Type.Null()]),
              },
              closed,
            ),
            ...problemResponses(400, 401, 403, 404),
          },
        },
      },
      (request, reply) =>
        run(request, reply, request.params.space_id, ['accounts:read'], (trx) =>
          readOwners(trx, request.params.space_id, kind, request.params.resource_id),
        ),
    );
    server.post<{
      Params: { space_id: string; resource_id: string };
      Body: { expected_version: number; person_ids: string[] };
      Headers: { 'idempotency-key': string };
    }>(
      path,
      {
        config: { bearerScopes: ['accounts:write'] },
        schema: {
          operationId: kind === 'account' ? 'setAccountOwners' : 'setWalletOwners',
          summary: 'Replace current account or wallet owners atomically.',
          description:
            'Requires accounts:write and idempotency key. Empty selection clears ownership. Attached accounts inherit wallet owners and cannot be assigned separately. Archived people may be retained, but not newly assigned. Clear explicit account owners before attaching a wallet; detached accounts become unassigned. No login or access grants.',
          tags: ['accounts'],
          security,
          params,
          headers: IdempotencyHeadersSchema,
          body: Type.Object(
            {
              expected_version: Type.Integer({ minimum: 1, maximum: 2147483646 }),
              person_ids: Type.Array(id, { maxItems: 16, uniqueItems: true }),
            },
            closed,
          ),
          response: {
            200: Type.Object({ resource_id: id }, closed),
            ...problemResponses(400, 401, 403, 404, 409, 412, 422),
          },
        },
      },
      (request, reply) =>
        run(
          request,
          reply,
          request.params.space_id,
          ['accounts:write'],
          (trx, actorId, authentication) =>
            setOwners(
              trx,
              spaces,
              {
                actorId,
                financialSpaceId: request.params.space_id,
                id: request.params.resource_id,
                expectedVersion: request.body.expected_version,
                idempotencyKey: request.headers['idempotency-key'],
              },
              kind,
              request.body.person_ids,
              authentication,
            ),
        ),
    );
  }
}
