import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type, type Static } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Kysely, Transaction } from 'kysely';
import type { PatScope } from '../access/personal-access-token.js';
import type { PersonalAccessTokensService } from '../access/personal-access-tokens.js';
import type { SpacesService } from '../access/spaces.js';
import { currencyCatalog } from '../assets/catalog.js';
import { listAssets, setAssetPresentation } from '../assets/presentation.js';
import { RATE_PATTERN, setAssetRate } from '../assets/rates.js';
import type { AssetIdentity } from '../assets/service.js';
import type { AccountCreatedAuditReference } from '../audit/service.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import type { DatabaseSchema } from '../database.js';
import { readAccountEditability } from '../ledger/account-editability.js';
import { deleteUnusedAccount } from '../ledger/account-deletion.js';
import { setAccountArchived } from '../ledger/account-archive.js';
import {
  OpeningConfigurationFailure,
  setAccountOrganization,
} from '../ledger/account-organization.js';
import type { AccountsService } from '../ledger/accounts.js';
import type { AccountOpeningsService } from '../ledger/openings.js';
import { readEntryChoices } from '../ledger/entry-choices.js';
import {
  readReferenceConfiguration,
  setReferenceConfiguration,
} from '../ledger/reference-configuration.js';
import { historicalRateRoutes } from './historical-rates.js';
import { spaceDisplayRoutes } from './display-preferences.js';
import { householdRoutes } from './household.js';
import { createSpaceAuthorizer, sendAuthorizationFailure } from './principal.js';
import { sendProblem } from './problem.js';
import {
  AccountAssetSchema,
  AccountAssetSelectionSchema,
  AccountGroupSchema,
  AccountPageQuerySchema,
  CommitAccountOpeningRequestSchema,
  AccountOpeningCommandSchema,
  CategoryAppearanceProperties,
  IdempotencyHeadersSchema,
  RateSourceSchema,
  SpaceIdParamsSchema,
  problemResponses,
} from './schemas.js';
import { structureRoutes } from './structure.js';

const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const nullableText = (maxLength: number) =>
  Type.Union([Type.String({ minLength: 1, maxLength }), Type.Null()]);
const reference = Type.Object({ resource_id: id }, closed);
const item = Type.Object(
  {
    id,
    name: Type.String({ maxLength: 65536 }),
    category_name: Type.Optional(Type.String({ maxLength: 65536 })),
    depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 4 })),
    section: Type.Union([
      Type.Literal('recent'),
      Type.Literal('frequent'),
      Type.Literal('matches'),
    ]),
    uses: Type.String({ pattern: '^[0-9]+$' }),
    last_used: Type.Union([Type.String(), Type.Null()]),
  },
  closed,
);
function assetBody(a: AssetIdentity) {
  return {
    id: a.id,
    code: a.code,
    kind: a.kind,
    decimal_places: a.decimalPlaces,
    display_precision: a.displayPrecision,
    network: a.network,
    contract_address: a.contractAddress,
    display_name: a.displayName ?? null,
    short_designation: a.shortDesignation ?? null,
    presentation_version: a.presentationVersion ?? 1,
  };
}

export function createConfigurationRunner(options: {
  db: Kysely<DatabaseSchema>;
  spaces: SpacesService;
  accounts: AccountsService;
  personalAccessTokens: PersonalAccessTokensService;
  owner(request: FastifyRequest): string | undefined;
  bearer(request: FastifyRequest): string | undefined;
}) {
  const authorize = createSpaceAuthorizer(options);
  async function run<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    space: string,
    scopes: readonly PatScope[],
    action: (
      trx: Transaction<DatabaseSchema>,
      actorId: string,
      authentication: AccountCreatedAuditReference['authentication'],
    ) => Promise<T>,
  ) {
    try {
      const result = await authorize(
        { request, financialSpaceId: space, requiredScopes: scopes },
        (trx, principal) => action(trx, principal.ownerUserId, principal.authentication),
      );
      if (!result.ok) return sendAuthorizationFailure(reply, request, result.failure);
      return result.value;
    } catch (error) {
      if (error instanceof OpeningConfigurationFailure) {
        const code = error.failure.kind;
        return sendProblem(
          reply,
          code === 'not_found' ? 404 : code === 'validation_failed' ? 422 : 409,
          code,
        );
      }
      if (error instanceof ConfigurationFailure)
        return sendProblem(
          reply,
          error.code === 'not_found'
            ? 404
            : error.code === 'precondition_failed'
              ? 412
              : error.code === 'validation_failed'
                ? 422
                : 409,
          error.code,
        );
      throw error;
    }
  }
  return run;
}

export function personalSetupRoutes(
  server: FastifyInstance,
  options: {
    db: Kysely<DatabaseSchema>;
    spaces: SpacesService;
    accounts: AccountsService;
    openings: AccountOpeningsService;
    personalAccessTokens: PersonalAccessTokensService;
    owner(request: FastifyRequest): string | undefined;
    bearer(request: FastifyRequest): string | undefined;
  },
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  const run = createConfigurationRunner(options);
  structureRoutes(server, options.spaces, options.accounts, run);
  spaceDisplayRoutes(server, run);
  householdRoutes(server, options.spaces, run);
  historicalRateRoutes(server, options.spaces, run);
  const security = [{ sessionCookie: [] }, { personalAccessToken: [] }];
  for (const kind of ['category', 'tag'] as const) {
    const path = kind === 'category' ? 'categories' : 'tags';
    const params = Type.Object({ space_id: id, resource_id: id }, closed);
    const commonRead = {
      id,
      name: Type.String({ maxLength: 65536 }),
      version: Type.Integer({ minimum: 1 }),
      archived: Type.Boolean(),
      parent_id: Type.Optional(Type.Union([id, Type.Null()])),
      direction: Type.Optional(Type.Union([Type.Literal('expense'), Type.Literal('income')])),
    };
    const schema =
      kind === 'category'
        ? Type.Object(
            { ...commonRead, ...CategoryAppearanceProperties, path: Type.Optional(Type.String()) },
            closed,
          )
        : Type.Object(commonRead, closed);
    const commonWrite = {
      expected_version: Type.Integer({ minimum: 1 }),
      name: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
      parent_id: Type.Optional(Type.Union([id, Type.Null()])),
      archived: Type.Boolean(),
    };
    const categoryWrite = Type.Object({ ...commonWrite, ...CategoryAppearanceProperties }, closed);
    const writeSchema = kind === 'category' ? categoryWrite : Type.Object(commonWrite, closed);
    routes.get(
      `/spaces/:space_id/${path}/:resource_id`,
      {
        config: { bearerScopes: ['configuration:read'] },
        schema: {
          operationId: kind === 'category' ? 'getCategory' : 'getTag',
          summary: 'Read one reference, including archived references.',
          description:
            'Requires configuration:read in the selected space. Returns the current version for explicit conflict recovery; historical references remain readable.',
          tags: ['categories'],
          security,
          params,
          response: { 200: schema, ...problemResponses(400, 401, 403, 404) },
        },
      },
      async (request, reply) =>
        run(request, reply, request.params.space_id, ['configuration:read'], (trx) =>
          readReferenceConfiguration(
            trx,
            request.params.space_id,
            kind,
            request.params.resource_id,
          ),
        ),
    );
    routes.post(
      `/spaces/:space_id/${path}/:resource_id/configuration`,
      {
        config: { bearerScopes: ['configuration:write'] },
        schema: {
          operationId: kind === 'category' ? 'setCategory' : 'setTag',
          summary: 'Rename or archive a stable reference without rewriting history.',
          description:
            'Requires configuration:write, an expected version and an idempotency key. Omit name to retain an existing imported name. Category direction and historical links never change. Archived references remain readable; new entry choices exclude them.',
          tags: ['categories'],
          security,
          params,
          headers: IdempotencyHeadersSchema,
          body: writeSchema,
          response: { 200: reference, ...problemResponses(400, 401, 403, 404, 409, 412, 422) },
        },
      },
      async (request, reply) => {
        // This route's selected runtime schema has already validated the body;
        // the category branch alone consumes its optional presentation fields.
        const body = request.body as Static<typeof categoryWrite>;
        return run(
          request,
          reply,
          request.params.space_id,
          ['configuration:write'],
          (trx, actorId, authentication) =>
            setReferenceConfiguration(
              trx,
              options.spaces,
              {
                actorId,
                financialSpaceId: request.params.space_id,
                id: request.params.resource_id,
                expectedVersion: body.expected_version,
                idempotencyKey: request.headers['idempotency-key'],
                kind,
                ...(body.name === undefined ? {} : { name: body.name }),
                archived: body.archived,
                ...(kind === 'category' && body.icon !== undefined ? { icon: body.icon } : {}),
                ...(kind === 'category' && body.color !== undefined ? { color: body.color } : {}),
                ...(kind === 'category' && body.sort_order !== undefined
                  ? { sort_order: body.sort_order }
                  : {}),
                ...(kind === 'category' && body.parent_id !== undefined
                  ? { parentId: body.parent_id }
                  : {}),
              },
              authentication,
            ),
        );
      },
    );
  }
  routes.post(
    '/spaces/:space_id/accounts/:account_id/organization',
    {
      config: { bearerScopes: ['accounts:write'] },
      schema: {
        operationId: 'setAccountOrganization',
        summary: 'Save account settings and safely correct an unused account currency.',
        description:
          'Requires accounts:write and the expected account version. account_group is a role-compatible fixed classification; omitting it preserves the current classification. group_name remains an optional custom label; comment is an optional account note (null clears it, omission preserves it). Favorites never duplicate balances. Exact replay returns the immutable resource reference before checking the version. Roles are unchanged. Optional service_id or wallet_id moves the account directly into one active parent, clearing the other. Null clears just that placement. Wallet ownership and uniqueness rules apply only to wallets. Optional asset (the same exact selection as creation) or asset_id changes the saved currency only without retained history or business links; zero balance is insufficient. All supplied fields commit atomically; omitting placement and asset fields preserves current values and legacy replay identity. Optional opening commits a previewed opening in the same transaction and additionally requires transactions:read and transactions:write; its receipt must precede the account version update.',
        tags: ['accounts'],
        security,
        params: Type.Object({ space_id: id, account_id: id }, closed),
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          {
            expected_version: Type.Integer({ minimum: 1 }),
            name: Type.String({ minLength: 1, maxLength: 80 }),
            group_name: nullableText(80),
            comment: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
            account_group: Type.Optional(AccountGroupSchema),
            favorite: Type.Boolean(),
            service_id: Type.Optional(Type.Union([id, Type.Null()])),
            wallet_id: Type.Optional(Type.Union([id, Type.Null()])),
            asset_id: Type.Optional(id),
            asset: Type.Optional(AccountAssetSelectionSchema),
            opening: Type.Optional(
              Type.Object(
                {
                  command: AccountOpeningCommandSchema,
                  receipt: CommitAccountOpeningRequestSchema.properties.receipt,
                },
                closed,
              ),
            ),
          },
          closed,
        ),
        response: { 200: reference, ...problemResponses(400, 401, 403, 404, 409, 412, 422) },
      },
    },
    async (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        request.body.opening
          ? ['accounts:write', 'transactions:read', 'transactions:write']
          : ['accounts:write'],
        (trx, actorId, authentication) =>
          setAccountOrganization(
            trx,
            options.spaces,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.account_id,
              expectedVersion: request.body.expected_version,
              idempotencyKey: request.headers['idempotency-key'],
              name: request.body.name,
              groupName: request.body.group_name,
              comment: request.body.comment,
              accountGroup: request.body.account_group,
              favorite: request.body.favorite,
              ...(request.body.service_id === undefined
                ? {}
                : { serviceId: request.body.service_id }),
              ...(request.body.wallet_id === undefined ? {} : { walletId: request.body.wallet_id }),
              ...(request.body.asset_id === undefined ? {} : { assetId: request.body.asset_id }),
              ...(request.body.asset === undefined
                ? {}
                : {
                    asset:
                      'id' in request.body.asset
                        ? request.body.asset
                        : {
                            code: request.body.asset.code,
                            kind: request.body.asset.kind,
                            decimalPlaces: request.body.asset.decimal_places,
                            displayPrecision: request.body.asset.display_precision,
                            network: request.body.asset.network,
                            contractAddress: request.body.asset.contract_address,
                          },
                  }),
              ...(request.body.opening
                ? {
                    opening: {
                      command: {
                        amount: {
                          assetId: request.body.opening.command.amount.asset_id,
                          quantity: request.body.opening.command.amount.quantity,
                        },
                        effectiveDate: request.body.opening.command.effective_date,
                        ...(request.body.opening.command.expected_revision_id
                          ? {
                              expectedRevisionId: request.body.opening.command.expected_revision_id,
                            }
                          : {}),
                      },
                      receipt: request.body.opening.receipt,
                    },
                  }
                : {}),
            },
            authentication,
            options.openings,
          ),
      ),
  );
  routes.get(
    '/spaces/:space_id/accounts/:account_id/editability',
    {
      config: { bearerScopes: ['accounts:read'] },
      schema: {
        operationId: 'getAccountEditability',
        summary: 'Read authoritative unused-account correction and deletion eligibility.',
        description:
          'Requires accounts:read. Checks all retained postings/revisions and integration/business references. This advisory read does not reserve eligibility: mutations recheck under the Ledger lock and expected version. reason is history or linked; zero current balance never proves unused. has_explicit_owners explains why wallet assignment may require an explicit ownership change.',
        tags: ['accounts'],
        security,
        params: Type.Object({ space_id: id, account_id: id }, closed),
        response: {
          200: Type.Object(
            {
              version: Type.Integer({ minimum: 1 }),
              can_change_currency: Type.Boolean(),
              can_delete: Type.Boolean(),
              has_explicit_owners: Type.Boolean(),
              reason: Type.Union([Type.Literal('history'), Type.Literal('linked'), Type.Null()]),
            },
            closed,
          ),
          ...problemResponses(401, 403, 404),
        },
      },
    },
    async (request, reply) =>
      run(request, reply, request.params.space_id, ['accounts:read'], (trx) =>
        readAccountEditability(trx, request.params.space_id, request.params.account_id),
      ),
  );
  routes.post(
    '/spaces/:space_id/accounts/:account_id/delete',
    {
      config: { bearerScopes: ['accounts:write'] },
      schema: {
        operationId: 'deleteUnusedAccount',
        summary: 'Logically delete an unused financial account without deleting audit or history.',
        description:
          'Requires accounts:write, current expected_version and Idempotency-Key. Deletes only user accounts with no retained journal history or integration/business references, rechecked under the Ledger lock. Retains a terminal tombstone for immutable audit/result references, detaches wallet membership and hides the account from ordinary reads. Exact creation/deletion retries remain valid and never revive the account. Used accounts must be archived instead.',
        tags: ['accounts'],
        security,
        params: Type.Object({ space_id: id, account_id: id }, closed),
        headers: IdempotencyHeadersSchema,
        body: Type.Object({ expected_version: Type.Integer({ minimum: 1 }) }, closed),
        response: { 200: reference, ...problemResponses(400, 401, 403, 404, 409, 412, 422) },
      },
    },
    async (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        ['accounts:write'],
        (trx, actorId, authentication) =>
          deleteUnusedAccount(
            trx,
            options.spaces,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.account_id,
              expectedVersion: request.body.expected_version,
              idempotencyKey: request.headers['idempotency-key'],
            },
            authentication,
          ),
      ),
  );
  routes.get(
    '/spaces/:space_id/currency-catalog',
    {
      config: { bearerScopes: ['configuration:read'] },
      schema: {
        operationId: 'getCurrencyCatalog',
        summary: 'Read currency definitions available for inline account creation.',
        description:
          'Requires configuration:read. Returns all fiat codes and minor-unit scales known to the server CLDR runtime, plus native BTC and ETH. Definitions are reference data, not space assets or exchange rates. Reuse an existing asset by ID when its code already exists; preserve its exact identity and scale.',
        tags: ['assets'],
        security,
        params: SpaceIdParamsSchema,
        response: {
          200: Type.Object(
            {
              currencies: Type.Array(
                Type.Object(
                  {
                    code: Type.String(),
                    kind: Type.Union([Type.Literal('fiat'), Type.Literal('crypto')]),
                    decimal_places: Type.Integer({ minimum: 0, maximum: 30 }),
                    display_precision: Type.Integer({ minimum: 0, maximum: 30 }),
                    network: Type.Union([Type.String(), Type.Null()]),
                    contract_address: Type.Null(),
                  },
                  closed,
                ),
              ),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) =>
      run(request, reply, request.params.space_id, ['configuration:read'], () =>
        Promise.resolve({
          currencies: currencyCatalog(),
        }),
      ),
  );
  routes.get(
    '/spaces/:space_id/assets',
    {
      config: { bearerScopes: ['configuration:read'] },
      schema: {
        operationId: 'listAssets',
        summary: 'List asset identities and owner-configured presentation.',
        description:
          'Requires configuration:read. Returns at most 50 exact identities with optional owner-supplied display labels; no price or conversion authority is implied.',
        tags: ['assets'],
        security,
        params: SpaceIdParamsSchema,
        querystring: AccountPageQuerySchema,
        response: {
          200: Type.Object(
            {
              assets: Type.Array(Type.Ref(AccountAssetSchema), { maxItems: 50 }),
              next_cursor: Type.Union([id, Type.Null()]),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) =>
      run(request, reply, request.params.space_id, ['configuration:read'], async (trx) => {
        const page = await listAssets(trx, request.params.space_id, {
          limit: Math.min(50, Number(request.query.limit ?? 50)),
          cursor: request.query.cursor,
        });
        return {
          ...page,
          assets: page.assets.map((a) => {
            if (!a) throw new Error('asset unavailable');
            return assetBody(a);
          }),
        };
      }),
  );
  routes.post(
    '/spaces/:space_id/assets/:asset_id/rate',
    {
      config: { bearerScopes: ['configuration:write'] },
      schema: {
        operationId: 'setAssetRate',
        summary: 'Use the system rate or set an exact custom rate.',
        description:
          'Requires configuration:write. Read configuration.version from getValuation. quote_asset_id must be the current primary currency. Manual orientation: 1 asset = rate quote asset. Manual rates expire after seven days for fiat pairs or 24 hours otherwise and never silently fall back; changing primary currency requires a new manual rate. Use automatic for the shared daily system rate; legacy google/frankfurter/coinbase values are accepted as automatic aliases. Non-manual sources require rate=null. Stable idempotency key and expected_version protect replay and concurrent changes. Ledger amounts are unchanged.',
        tags: ['assets'],
        security,
        params: Type.Object({ space_id: id, asset_id: id }, closed),
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          {
            expected_version: Type.Integer({ minimum: 1 }),
            source: RateSourceSchema,
            quote_asset_id: id,
            rate: Type.Union([Type.String({ pattern: RATE_PATTERN, maxLength: 79 }), Type.Null()]),
          },
          closed,
        ),
        response: { 200: reference, ...problemResponses(400, 401, 403, 404, 409, 412, 422) },
      },
    },
    async (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        ['configuration:write'],
        (trx, actorId, authentication) =>
          setAssetRate(
            trx,
            options.spaces,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.asset_id,
              expectedVersion: request.body.expected_version,
              idempotencyKey: request.headers['idempotency-key'],
              source: request.body.source,
              quoteAssetId: request.body.quote_asset_id,
              rate: request.body.rate,
            },
            authentication,
          ),
      ),
  );
  routes.post(
    '/spaces/:space_id/assets/:asset_id/presentation',
    {
      config: { bearerScopes: ['configuration:write'] },
      schema: {
        operationId: 'setAssetPresentation',
        summary: 'Set display labels without changing asset identity, scale or valuation.',
        description:
          'Requires configuration:write and an expected presentation version. Exact replay returns the immutable resource reference; stale commands have no side effects.',
        tags: ['assets'],
        security,
        params: Type.Object({ space_id: id, asset_id: id }, closed),
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          {
            expected_version: Type.Integer({ minimum: 1 }),
            display_name: nullableText(120),
            short_designation: nullableText(24),
          },
          closed,
        ),
        response: { 200: reference, ...problemResponses(400, 401, 403, 404, 409, 412, 422) },
      },
    },
    async (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        ['configuration:write'],
        (trx, actorId, authentication) =>
          setAssetPresentation(
            trx,
            options.spaces,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.asset_id,
              expectedVersion: request.body.expected_version,
              idempotencyKey: request.headers['idempotency-key'],
              displayName: request.body.display_name,
              shortDesignation: request.body.short_designation,
            },
            authentication,
          ),
      ),
  );
  routes.post(
    '/spaces/:space_id/accounts/:account_id/archive',
    {
      config: { bearerScopes: ['accounts:write'] },
      schema: {
        operationId: 'setAccountArchived',
        summary:
          'Reversibly archive an account while retaining all financial history and balances.',
        description:
          'Requires accounts:write and the expected account version. All balances and history remain in scope. Exact replay has no additional effect.',
        tags: ['accounts'],
        security,
        params: Type.Object({ space_id: id, account_id: id }, closed),
        headers: IdempotencyHeadersSchema,
        body: Type.Object(
          { expected_version: Type.Integer({ minimum: 1 }), archived: Type.Boolean() },
          closed,
        ),
        response: { 200: reference, ...problemResponses(400, 401, 403, 404, 409, 412, 422) },
      },
    },
    async (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        ['accounts:write'],
        (trx, actorId, authentication) =>
          setAccountArchived(
            trx,
            options.spaces,
            {
              actorId,
              financialSpaceId: request.params.space_id,
              id: request.params.account_id,
              expectedVersion: request.body.expected_version,
              idempotencyKey: request.headers['idempotency-key'],
              archived: request.body.archived,
            },
            authentication,
          ),
      ),
  );
  routes.get(
    '/spaces/:space_id/entry-choices',
    {
      config: { bearerScopes: ['transactions:read', 'configuration:read'] },
      schema: {
        operationId: 'listEntryChoices',
        summary:
          'Search exact categories or tags with bounded current-history recent/frequent suggestions.',
        description:
          'Requires both transactions:read and configuration:read. Usage counts only current posted revisions in this space; recent uses confirmation time, with ledger version then exact identity breaking historical-import ties. No data is stored as telemetry.',
        tags: ['transactions'],
        security,
        params: SpaceIdParamsSchema,
        querystring: Type.Object(
          {
            ...AccountPageQuerySchema.properties,
            roots_only: Type.Optional(Type.Boolean()),
            max_depth: Type.Optional(Type.String({ pattern: '^[1-4]$' })),
            kind: Type.Union([
              Type.Literal('tag'),
              Type.Literal('expense'),
              Type.Literal('income'),
            ]),
            search: Type.Optional(Type.String({ maxLength: 120 })),
          },
          closed,
        ),
        response: {
          200: Type.Object(
            {
              recent: Type.Array(item, { maxItems: 5 }),
              frequent: Type.Array(item, { maxItems: 5 }),
              matches: Type.Array(item, { maxItems: 50 }),
              next_cursor: Type.Union([id, Type.Null()]),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) =>
      run(
        request,
        reply,
        request.params.space_id,
        ['transactions:read', 'configuration:read'],
        (trx) =>
          readEntryChoices(trx, request.params.space_id, {
            ...request.query,
            limit: Math.min(50, Number(request.query.limit ?? 50)),
          }),
      ),
  );
}
