import { listServiceProviders } from '../ledger/service-catalog.js';
import type { AccountsService } from '../ledger/accounts.js';
import type {} from '@fastify/swagger';
import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import type { PatScope } from '../access/personal-access-token.js';
import type { AccountCreatedAuditReference } from '../audit/service.js';
import {
  listStructure,
  readStructure,
  setStructure,
  setAccountWallet,
  createWalletAccount,
  type StructureInput,
  type ServiceInput,
  type WalletInput,
  type ReferenceInput,
  type ProviderInput,
} from '../ledger/structure.js';
import {
  CreateAccountRequestSchema,
  CreateAccountResultSchema,
  type CreateAccountRequest,
  IdempotencyHeadersSchema,
  SpaceIdParamsSchema,
  problemResponses,
} from './schemas.js';

const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const nullableId = Type.Union([id, Type.Null()]);
const name = Type.String({ minLength: 1, maxLength: 80 });
const network = Type.String({ pattern: '^[a-z0-9][a-z0-9._-]{0,63}$', maxLength: 64 });
const base = { name, archived: Type.Boolean() };
const service = Type.Object(
  {
    ...base,
    provider: network,
    kind: Type.Union(['bank', 'exchange', 'fintech', 'other'].map((v) => Type.Literal(v))),
  },
  closed,
);
const customProvider = Type.Object({ ...base, kind: service.properties.kind }, closed);
const icon = Type.Union([
  Type.String({ pattern: '^/assets/service-icons/[a-f0-9]{64}\\.png$' }),
  Type.Null(),
]);
const wallet = Type.Object(
  {
    ...base,
    service_id: nullableId,
    kind: Type.Union(
      ['custodial', 'self_custody', 'bank', 'cash', 'other'].map((v) => Type.Literal(v)),
    ),
  },
  closed,
);
const reference = Type.Object(
  {
    ...base,
    wallet_id: id,
    kind: Type.Union([Type.Literal('address'), Type.Literal('card')]),
    network: Type.Union([network, Type.Null()]),
    address: Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]),
    last_four: Type.Union([Type.String({ pattern: '^[0-9]{4}$', maxLength: 4 }), Type.Null()]),
  },
  closed,
);
const params = Type.Object({ space_id: id, resource_id: id }, closed);
const page = Type.Object(
  {
    cursor: Type.Optional(id),
    limit: Type.Optional(Type.String({ pattern: '^(?:[1-9]|[1-9][0-9]|1[0-9]{2}|200)$' })),
  },
  closed,
);
const security = [{ sessionCookie: [] }, { personalAccessToken: [] }];
export type Run = <T>(
  request: FastifyRequest,
  reply: FastifyReply,
  space: string,
  scopes: readonly PatScope[],
  action: (
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    authentication: AccountCreatedAuditReference['authentication'],
  ) => Promise<T>,
) => Promise<T | FastifyReply>;

export function structureRoutes(
  server: FastifyInstance,
  spaces: SpacesService,
  accounts: AccountsService,
  run: Run,
) {
  const routes = server;
  const provider = Type.Object(
    {
      id: nullableId,
      code: network,
      name: Type.String({ maxLength: 200 }),
      kind: service.properties.kind,
      version: Type.Integer({ minimum: 0 }),
      archived: Type.Boolean(),
      custom: Type.Boolean(),
      category: Type.String(),
      subtype: Type.String(),
      region: Type.String(),
      domain: Type.String(),
      website: Type.String(),
      aliases: Type.Array(Type.String()),
      priority: Type.String(),
      icon_url: icon,
    },
    closed,
  );
  routes.get<{
    Params: { space_id: string };
    Querystring: { cursor?: string; limit?: string; search?: string };
  }>(
    '/spaces/:space_id/service-providers',
    {
      config: { bearerScopes: ['accounts:read'] },
      schema: {
        operationId: 'listServiceProviders',
        summary: 'Search the bundled catalog and this space’s custom providers.',
        description:
          'Requires accounts:read. Stable code cursor, up to 200 records. Search matches catalog names, aliases, codes and regions. Icons use local immutable URLs; no external fetch. Custom providers belong only to this space.',
        tags: ['accounts'],
        security,
        params: SpaceIdParamsSchema,
        querystring: Type.Object(
          {
            cursor: Type.Optional(network),
            limit: page.properties.limit,
            search: Type.Optional(Type.String({ maxLength: 80, pattern: '^[^\\u0000]*$' })),
          },
          closed,
        ),
        response: {
          200: Type.Object(
            {
              items: Type.Array(provider, { maxItems: 200 }),
              next_cursor: Type.Union([network, Type.Null()]),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) =>
      run(request, reply, request.params.space_id, ['accounts:read'], (trx) =>
        listServiceProviders(trx, request.params.space_id, {
          limit: Number(request.query.limit ?? '50'),
          ...(request.query.cursor ? { cursor: request.query.cursor } : {}),
          ...(request.query.search ? { search: request.query.search } : {}),
        }),
      ),
  );
  routes.post<{
    Params: { space_id: string; resource_id: string };
    Body: CreateAccountRequest;
    Headers: { 'idempotency-key': string };
  }>(
    '/spaces/:space_id/wallets/:resource_id/accounts',
    {
      config: { bearerScopes: ['accounts:write', 'configuration:write'] },
      schema: {
        operationId: 'createWalletAccount',
        summary: 'Create one asset account inside a wallet atomically.',
        description:
          'Requires accounts:write and configuration:write. Account and optional asset creation, wallet membership, idempotency result, audit and outbox all commit together. Retry the exact request/key on uncertain delivery.',
        tags: ['accounts'],
        security,
        params,
        headers: IdempotencyHeadersSchema,
        body: Type.Omit(CreateAccountRequestSchema, ['service_id']),
        response: {
          201: CreateAccountResultSchema,
          ...problemResponses(400, 401, 403, 404, 409, 412, 422),
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const asset = body.asset_policy.asset;
      const result = await run(
        request,
        reply,
        request.params.space_id,
        ['accounts:write', 'configuration:write'],
        (trx, actorId, authentication) =>
          createWalletAccount(
            trx,
            accounts,
            request.params.resource_id,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              idempotencyKey: request.headers['idempotency-key'],
              name: body.name,
              accountType: body.account_type,
              accountGroup: body.account_group,
              accountingRole: body.accounting_role,
              assetPolicy: {
                kind: 'single_asset',
                asset:
                  'id' in asset
                    ? asset
                    : {
                        code: asset.code,
                        kind: asset.kind,
                        decimalPlaces: asset.decimal_places,
                        displayPrecision: asset.display_precision,
                        network: asset.network,
                        contractAddress: asset.contract_address,
                      },
              },
            },
            authentication,
          ),
      );
      if (reply.sent) return result;
      return reply.code(201).send(result);
    },
  );
  for (const definition of [
    {
      kind: 'service_provider',
      path: 'service-providers',
      title: 'CustomServiceProvider',
      schema: customProvider,
    },
    { kind: 'service', path: 'services', title: 'Service', schema: service },
    { kind: 'wallet', path: 'wallets', title: 'Wallet', schema: wallet },
    {
      kind: 'wallet_reference',
      path: 'wallet-references',
      title: 'WalletReference',
      schema: reference,
    },
  ] as const) {
    const item = Type.Object(
      {
        id,
        version: Type.Integer({ minimum: 1 }),
        ...definition.schema.properties,
        ...(definition.kind === 'service'
          ? { provider_name: Type.Optional(Type.String()), provider_icon_url: Type.Optional(icon) }
          : {}),
      },
      closed,
    );
    const path = `/spaces/:space_id/${definition.path}`;
    if (definition.kind !== 'service_provider')
      routes.get<{
        Params: { space_id: string };
        Querystring: { cursor?: string; limit?: string };
      }>(
        path,
        {
          config: { bearerScopes: ['accounts:read'] },
          schema: {
            operationId: `list${definition.title}s`,
            summary: 'List saved structure, including archived records, in bounded pages.',
            description:
              'Requires accounts:read. References do not hold balances. No external connection is performed.',
            tags: ['accounts'],
            security,
            params: SpaceIdParamsSchema,
            querystring: page,
            response: {
              200: Type.Object(
                { items: Type.Array(item, { maxItems: 200 }), next_cursor: nullableId },
                closed,
              ),
              ...problemResponses(400, 401, 403, 404),
            },
          },
        },
        async (request, reply) =>
          run(request, reply, request.params.space_id, ['accounts:read'], (trx) =>
            listStructure(trx, request.params.space_id, definition.kind, {
              limit: Number(request.query.limit ?? '50'),
              ...(request.query.cursor ? { cursor: request.query.cursor } : {}),
            }),
          ),
      );
    routes.get<{ Params: { space_id: string; resource_id: string } }>(
      `${path}/:resource_id`,
      {
        config: { bearerScopes: ['accounts:read'] },
        schema: {
          operationId: `get${definition.title}`,
          summary: 'Read a saved structural resource and its current version.',
          description:
            'Requires accounts:read. Archived resources remain readable for conflict recovery and history.',
          tags: ['accounts'],
          security,
          params,
          response: { 200: item, ...problemResponses(400, 401, 403, 404) },
        },
      },
      async (request, reply) =>
        run(request, reply, request.params.space_id, ['accounts:read'], (trx) =>
          readStructure(trx, request.params.space_id, definition.kind, request.params.resource_id),
        ),
    );
    routes.post<{
      Params: { space_id: string; resource_id: string };
      Body: { expected_version: number } & Record<string, unknown>;
      Headers: { 'idempotency-key': string };
    }>(
      `${path}/:resource_id/configuration`,
      {
        config: { bearerScopes: ['accounts:write'] },
        schema: {
          operationId: `set${definition.title}`,
          summary: 'Create or update a structural resource without changing financial history.',
          description:
            'Requires accounts:write and idempotency key. Use a client-generated UUID and expected_version=0 to create; otherwise supply the current version. Replay precedes stale checks. No credentials or external synchronization. Cards accept only a label and optional last four digits. Address references are opaque public metadata, not proof of ownership or protocol validation.',
          tags: ['accounts'],
          security,
          params,
          headers: IdempotencyHeadersSchema,
          body: Type.Object(
            {
              expected_version: Type.Integer({ minimum: 0, maximum: 2147483646 }),
              ...definition.schema.properties,
            },
            closed,
          ),
          response: {
            200: Type.Object({ resource_id: id }, closed),
            ...problemResponses(400, 401, 403, 404, 409, 412, 422),
          },
        },
      },
      async (request, reply) =>
        run(
          request,
          reply,
          request.params.space_id,
          ['accounts:write'],
          (trx, actorId, authentication) => {
            const { expected_version, ...value } = request.body;
            const input: StructureInput =
              definition.kind === 'service_provider'
                ? { kind: 'service_provider', value: value as unknown as ProviderInput }
                : definition.kind === 'service'
                  ? { kind: 'service', value: value as unknown as ServiceInput }
                  : definition.kind === 'wallet'
                    ? { kind: 'wallet', value: value as unknown as WalletInput }
                    : { kind: 'wallet_reference', value: value as unknown as ReferenceInput };
            return setStructure(
              trx,
              spaces,
              {
                actorId,
                financialSpaceId: request.params.space_id,
                id: request.params.resource_id,
                expectedVersion: expected_version,
                idempotencyKey: request.headers['idempotency-key'],
              },
              input,
              authentication,
            );
          },
        ),
    );
  }
  routes.post<{
    Params: { space_id: string; resource_id: string };
    Body: { expected_version: number; wallet_id: string | null };
    Headers: { 'idempotency-key': string };
  }>(
    '/spaces/:space_id/accounts/:resource_id/wallet',
    {
      config: { bearerScopes: ['accounts:write'] },
      schema: {
        operationId: 'setAccountWallet',
        summary: 'Attach or detach an existing single-asset account.',
        description:
          'Requires accounts:write, the current account version and idempotency key. Null wallet_id detaches. Account identity, asset, financial role and postings stay unchanged. One asset/role account per wallet; a liability remains separately identified.',
        tags: ['accounts'],
        security,
        params,
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          {
            expected_version: Type.Integer({ minimum: 1, maximum: 2147483646 }),
            wallet_id: nullableId,
          },
          closed,
        ),
        response: {
          200: Type.Object({ resource_id: id }, closed),
          ...problemResponses(400, 401, 403, 404, 409, 412, 422),
        },
      },
    },
    async (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        ['accounts:write'],
        (trx, actorId, authentication) =>
          setAccountWallet(
            trx,
            spaces,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.resource_id,
              expectedVersion: request.body.expected_version,
              idempotencyKey: request.headers['idempotency-key'],
              walletId: request.body.wallet_id,
            },
            authentication,
          ),
      ),
  );
}
