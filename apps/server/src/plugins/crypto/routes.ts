import { cryptoReviewRoutes } from './review.js';
import type { CryptoReviewService } from '../../ingestion/crypto/review.js';
import { delegation } from '../../access/delegation.js';
import type { CryptoDataOwner } from '../../ingestion/crypto/authority.js';
import {
  CryptoPageFailure,
  type CryptoPortfolioQuery,
  type CryptoPageQuery,
} from '../../ingestion/crypto/pages.js';
import type { CryptoSenderCache } from '../../ingestion/crypto/sender-cache.js';
import type { CryptoImportService } from '../../ingestion/crypto/import.js';
import { ImportLedgerError } from '../../ledger/import-batch.js';
import { Type, type Static } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthenticatedSession } from '../../access/sessions.js';
import {
  IdempotencyHeadersSchema,
  SpaceIdParamsSchema,
  problemResponses,
} from '../../http/schemas.js';
import { sendProblem } from '../../http/problem.js';
import {
  CryptoConnectionFailure,
  type CryptoConnectionsService,
} from '../../ingestion/crypto/connections.js';
import { CryptoProviderFailure } from '../../ingestion/crypto/provider.js';

const closed = { additionalProperties: false } as const;
const id = Type.String({ format: 'uuid' });
const text = Type.String({ maxLength: 256 });
const nullableText = Type.Union([text, Type.Null()]);
const date = Type.String({ format: 'date-time' });
const name = Type.String({ minLength: 1, maxLength: 80 });
const metadata = Type.Object(
  {
    id,
    provider: Type.Union([Type.Literal('debank'), Type.Literal('ccxt')]),
    kind: Type.Union([Type.Literal('blockchain'), Type.Literal('exchange')]),
    chain: text,
    exchange: nullableText,
    name,
    address: nullableText,
    created_at: date,
    revoked_at: Type.Union([date, Type.Null()]),
  },
  closed,
);
const params = Type.Object({ space_id: id, connection_id: id }, closed);
const input = Type.Object(
  {
    provider: Type.Union([Type.Literal('debank'), Type.Literal('ccxt')]),
    kind: Type.Union([Type.Literal('blockchain'), Type.Literal('exchange')]),
    chain: text,
    exchange: nullableText,
    name,
    address: nullableText,
    replace_connection_id: Type.Optional(id),
    same_account_confirmed: Type.Optional(Type.Literal(true)),
    credentials: Type.Object(
      {
        access_key: Type.Optional(Type.String({ minLength: 1, maxLength: 512, writeOnly: true })),
        api_key: Type.Optional(Type.String({ minLength: 1, maxLength: 512, writeOnly: true })),
        secret: Type.Optional(Type.String({ minLength: 1, maxLength: 512, writeOnly: true })),
        password: Type.Optional(Type.String({ minLength: 1, maxLength: 512, writeOnly: true })),
      },
      closed,
    ),
  },
  closed,
);
const checkpoint = Type.Object(
  {
    cursor: Type.Optional(Type.Union([Type.String({ maxLength: 8192 }), Type.Null()])),
    since: Type.Optional(nullableText),
    until: Type.Optional(date),
    watermark: Type.Optional(nullableText),
    initial_full_complete: Type.Optional(Type.Boolean()),
    mode: Type.Optional(
      Type.Union([Type.Literal('initial'), Type.Literal('incremental'), Type.Literal('rescan')]),
    ),
    pending: Type.Optional(Type.Boolean()),
    coverage_limited: Type.Optional(Type.Boolean()),
    retry_after: Type.Optional(date),
    snapshot_ready: Type.Optional(Type.Boolean()),
    range: Type.Optional(Type.Boolean()),
    range_coverage_limited: Type.Optional(Type.Boolean()),
  },
  closed,
);
const syncInput = Type.Object(
  {
    mode: Type.Union([
      Type.Literal('initial'),
      Type.Literal('incremental'),
      Type.Literal('rescan'),
    ]),
    refresh_if_stale: Type.Optional(Type.Boolean()),
    history_from: Type.Optional(date),
    history_to: Type.Optional(date),
  },
  closed,
);
const syncResult = Type.Object(
  {
    status: Type.Union(
      ['busy', 'backoff', 'fresh', 'partial', 'complete', 'failed'].map((value) =>
        Type.Literal(value),
      ),
    ),
    needs_continue: Type.Boolean(),
    pages: Type.Integer({ minimum: 0 }),
    inserted: Type.Integer({ minimum: 0 }),
    revised: Type.Integer({ minimum: 0 }),
    checkpoint,
    warnings: Type.Array(text),
  },
  closed,
);
const decimal = Type.String({ pattern: '^-?\\d+(?:\\.\\d+)?$', maxLength: 256 });
const nullableDecimal = Type.Union([decimal, Type.Null()]);
const amount = Type.Object({ asset_id: text, amount: decimal }, closed);
const asset = Type.Object(
  {
    id: text,
    chain: text,
    contract_address: nullableText,
    symbol: nullableText,
    name: nullableText,
    decimals: Type.Union([Type.Integer({ minimum: 0, maximum: 255 }), Type.Null()]),
    coingecko_id: nullableText,
    logo_url: nullableText,
  },
  closed,
);
const price = Type.Object(
  {
    asset_id: text,
    quote_currency: Type.Literal('USD'),
    price: decimal,
    observed_at: date,
    provider: text,
    market_cap: nullableDecimal,
    volume_24h: nullableDecimal,
  },
  closed,
);
const reward = Type.Object({ asset_id: text, amount: decimal, claimed: Type.Boolean() }, closed);
const fee = Type.Object(
  {
    asset_id: text,
    amount: decimal,
    kind: Type.Union(
      ['network', 'trading', 'withdrawal', 'other'].map((value) => Type.Literal(value)),
    ),
  },
  closed,
);
const snapshot = Type.Object(
  {
    observed_at: date,
    assets: Type.Array(asset),
    balances: Type.Array(
      Type.Object(
        {
          asset_id: text,
          total: decimal,
          available: nullableDecimal,
          locked: nullableDecimal,
          observed_at: date,
        },
        closed,
      ),
    ),
    positions: Type.Array(
      Type.Object(
        {
          id: text,
          chain: text,
          protocol_id: text,
          protocol_name: nullableText,
          name: text,
          kind: Type.Union(
            ['lending', 'staking', 'liquidity_pool', 'farming', 'other'].map((value) =>
              Type.Literal(value),
            ),
          ),
          assets: Type.Array(amount),
          debts: Type.Array(
            Type.Object(
              {
                asset_id: text,
                amount: decimal,
                kind: Type.Union(
                  ['borrowed', 'margin', 'other'].map((value) => Type.Literal(value)),
                ),
              },
              closed,
            ),
          ),
          rewards: Type.Array(reward),
          net_usd: nullableDecimal,
          updated_at: Type.Union([date, Type.Null()]),
          unsupported_details: Type.Array(text),
        },
        closed,
      ),
    ),
    prices: Type.Array(price),
    total_usd: nullableDecimal,
    warnings: Type.Array(text),
  },
  closed,
);
const pageQuery = {
  offset: Type.Optional(Type.String({ pattern: '^(0|[1-9][0-9]{0,5}|1000000)$' })),
  limit: Type.Optional(Type.String({ pattern: '^([1-9]|[1-9][0-9]|100)$' })),
  version: Type.Optional(Type.String({ pattern: '^[a-f0-9]{64}$' })),
};
type PageQueryWire = Omit<CryptoPageQuery, 'offset' | 'limit'> & {
  readonly offset?: string;
  readonly limit?: string;
};
type PortfolioQueryWire = Omit<CryptoPortfolioQuery, 'offset' | 'limit'> & PageQueryWire;
function pageNumbers<T extends PageQueryWire>(query: T) {
  const { offset, limit, ...rest } = query;
  return {
    ...rest,
    ...(offset === undefined ? {} : { offset: Number(offset) }),
    ...(limit === undefined ? {} : { limit: Number(limit) }),
  };
}
const dataPage = Type.Object(
  {
    version: Type.String({ pattern: '^[a-f0-9]{64}$' }),
    offset: Type.Integer({ minimum: 0 }),
    next_offset: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
  },
  closed,
);
const portfolioView = Type.Union(
  ['summary', 'assets', 'balances', 'positions', 'prices'].map((value) => Type.Literal(value)),
);
const transaction = Type.Object(
  {
    fee_evidence: Type.Optional(Type.Literal('ledger')),
    id: text,
    source_id: text,
    chain: text,
    hash: nullableText,
    block_number: nullableText,
    block_hash: nullableText,
    network: Type.Optional(nullableText),
    memo: Type.Optional(nullableText),
    internal: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
    updated_at: Type.Optional(Type.Union([date, Type.Null()])),
    occurred_at: date,
    status: Type.Union(
      ['pending', 'confirmed', 'failed', 'reversed'].map((value) => Type.Literal(value)),
    ),
    kind: Type.Union(
      ['transfer', 'trade', 'reward', 'fee', 'unknown'].map((value) => Type.Literal(value)),
    ),
    transfers: Type.Array(
      Type.Object(
        {
          asset_id: text,
          amount: decimal,
          from: nullableText,
          to: nullableText,
          direction: Type.Union(['in', 'out', 'self'].map((value) => Type.Literal(value))),
        },
        closed,
      ),
    ),
    trades: Type.Array(Type.Object({ sold: amount, bought: amount, venue: nullableText }, closed)),
    rewards: Type.Array(reward),
    fees: Type.Array(fee),
  },
  closed,
);
const portfolio = Type.Object(
  {
    view: Type.Optional(portfolioView),
    next_cursor: Type.Optional(Type.Union([id, Type.Null()])),
    page: Type.Optional(dataPage),
    connections: Type.Array(
      Type.Object(
        {
          connection: metadata,
          snapshot: Type.Union([snapshot, Type.Null()]),
          synced_at: Type.Union([date, Type.Null()]),
          next_due: Type.Union([date, Type.Null()]),
          stale: Type.Boolean(),
          checkpoint,
          status: text,
          error: nullableText,
        },
        closed,
      ),
    ),
    warnings: Type.Array(text),
  },
  closed,
);

export function cryptoConnectionRoutes(
  server: FastifyInstance,
  service: CryptoConnectionsService | undefined,
  sessionOf: (request: FastifyRequest, reply: FastifyReply) => AuthenticatedSession | undefined,
  importer?: CryptoImportService,
  sender?: CryptoSenderCache,
  reviewService?: CryptoReviewService,
) {
  function dataOwner(
    request: FastifyRequest,
    reply: FastifyReply,
    write = false,
  ): CryptoDataOwner | undefined {
    const financialSpaceId = (request.params as { space_id: string }).space_id;
    const granted = delegation(request);
    if (granted) {
      if (granted.principal.financialSpaceId !== financialSpaceId) {
        void sendProblem(reply, 404, 'not_found');
        return;
      }
      if (granted.principal.pat || (write && !granted.principal.canWrite)) {
        void sendProblem(reply, 403, 'insufficient_scope');
        return;
      }
      return { actorId: granted.principal.actorId, financialSpaceId };
    }
    const session = sessionOf(request, reply);
    return session
      ? { actorId: session.userId, sessionId: session.sessionId, financialSpaceId }
      : undefined;
  }
  const root = '/spaces/:space_id/crypto-connections';
  const common = {
    tags: ['crypto connections'],
    security: [{ sessionCookie: [] }],
    description:
      'Personal browser-session connection, isolated by actor and financial space. Data workflows also accept a request-bound OAuth MCP grant for this actor and space; no PAT access. Credential creation/revocation require a browser session. Cached source data does not change Ledger. Saved keys are write-only.',
  };
  const guard = async (reply: FastifyReply, action: () => Promise<unknown>) => {
    reply.header('cache-control', 'no-store');
    if (!service) return sendProblem(reply, 503, 'crypto_service_unavailable');
    try {
      return await action();
    } catch (error) {
      if (error instanceof CryptoPageFailure)
        return sendProblem(
          reply,
          error.code === 'precondition_failed'
            ? 412
            : error.code === 'payload_too_large'
              ? 413
              : 400,
          error.code,
        );
      if (error instanceof CryptoProviderFailure)
        return sendProblem(
          reply,
          error.code === 'crypto_provider_rate_limited'
            ? 429
            : error.code === 'crypto_provider_rejected'
              ? 422
              : 503,
          error.code,
        );
      if (error instanceof ImportLedgerError)
        return sendProblem(reply, error.code === 'precondition_failed' ? 412 : 422, error.code);
      if (!(error instanceof CryptoConnectionFailure)) throw error;
      if (error.code === 'idempotency_in_progress') reply.header('retry-after', '1');
      return sendProblem(
        reply,
        error.code === 'not_found'
          ? 404
          : error.code === 'authentication_required'
            ? 401
            : error.code === 'validation_failed'
              ? 422
              : 409,
        error.code,
      );
    }
  };
  cryptoReviewRoutes(server, reviewService, dataOwner, guard);

  const senderLookup = Type.Object(
    {
      status: Type.Union(
        ['resolved', 'unsupported', 'unavailable', 'ambiguous', 'internal'].map((value) =>
          Type.Literal(value),
        ),
      ),
      sender: nullableText,
      network: Type.Union([Type.Literal('tron'), Type.Literal('solana'), Type.Null()]),
    },
    closed,
  );
  server.post<{
    Params: { space_id: string; connection_id: string };
    Body: { transaction_id: string };
  }>(
    root + '/:connection_id/sender',
    {
      schema: {
        ...common,
        operationId: 'lookupCryptoTransactionSender',
        summary:
          'Resolve and cache a sender wallet for supported finalized KuCoin deposits; source observations are unchanged.',
        params,
        body: Type.Object({ transaction_id: text }, closed),
        response: { 200: senderLookup, ...problemResponses(400, 401, 403, 404, 409, 503) },
      },
    },
    async (request, reply) => {
      const owner = dataOwner(request, reply, true);
      if (!owner) return reply;
      return guard(reply, async () => {
        if (!sender) return sendProblem(reply, 503, 'crypto_service_unavailable');
        return sender.lookup(
          {
            actorId: owner.actorId,
            sessionId: owner.sessionId,
            financialSpaceId: request.params.space_id,
          },
          request.params.connection_id,
          request.body.transaction_id,
        );
      });
    },
  );
  const preview = Type.Object(
    {
      transaction,
      revision: Type.Integer({ minimum: 1 }),
      ledger_version: Type.String({ pattern: '^\\d+$' }),
      effective_date: Type.String({ format: 'date' }),
      supported: Type.Boolean(),
      source_asset: Type.Union([asset, Type.Null()]),
      imported_journal_entry_id: Type.Union([id, Type.Null()]),
    },
    closed,
  );
  const approval = Type.Object(
    {
      transaction_id: text,
      revision: Type.Integer({ minimum: 1 }),
      ledger_version: Type.String({ pattern: '^\\d+$' }),
      kind: Type.Union([Type.Literal('income'), Type.Literal('expense'), Type.Literal('transfer')]),
      account_id: id,
      asset_id: id,
      category_id: Type.Optional(id),
      other_account_id: Type.Optional(id),
      effective_date: Type.String({ format: 'date' }),
      reviewed: Type.Literal(true),
      mapping_confirmed: Type.Literal(true),
    },
    closed,
  );
  server.get<{
    Params: { space_id: string; connection_id: string };
    Querystring: { transaction_id: string };
  }>(
    root + '/:connection_id/import-preview',
    {
      schema: {
        ...common,
        operationId: 'previewCryptoTransactionImport',
        summary: 'Review one saved crypto observation before explicit journal import.',
        params,
        querystring: Type.Object({ transaction_id: text }, closed),
        response: { 200: preview, ...problemResponses(400, 401, 403, 404, 503) },
      },
    },
    async (request, reply) => {
      const owner = dataOwner(request, reply, false);
      if (!owner) return reply;
      return guard(reply, async () => {
        if (!importer) return sendProblem(reply, 503, 'crypto_service_unavailable');
        return importer.preview(
          {
            actorId: owner.actorId,
            sessionId: owner.sessionId,
            financialSpaceId: request.params.space_id,
          },
          request.params.connection_id,
          request.query.transaction_id,
        );
      });
    },
  );
  server.post<{
    Params: { space_id: string; connection_id: string };
    Body: Static<typeof approval>;
    Headers: { 'idempotency-key': string };
  }>(
    root + '/:connection_id/import',
    {
      schema: {
        ...common,
        operationId: 'importCryptoTransaction',
        description:
          'Explicit reviewed browser-session or OAuth-delegated journal import through the Ledger owner; source observations remain separate from cached portfolios.',
        summary:
          'Import a reviewed confirmed fee-free KuCoin transfer through Ledger with explicit account and type selection.',
        params,
        body: approval,
        headers: IdempotencyHeadersSchema,
        response: {
          201: Type.Object({ journal_entry_id: id }, closed),
          ...problemResponses(400, 401, 403, 404, 409, 412, 422, 503),
        },
      },
    },
    async (request, reply) => {
      const owner = dataOwner(request, reply, true);
      if (!owner) return reply;
      return guard(reply, async () => {
        if (!importer) return sendProblem(reply, 503, 'crypto_service_unavailable');
        const result = await importer.apply(
          {
            actorId: owner.actorId,
            sessionId: owner.sessionId,
            financialSpaceId: request.params.space_id,
            idempotencyKey: request.headers['idempotency-key'],
          },
          request.params.connection_id,
          request.body,
        );
        reply.status(201);
        return result;
      });
    },
  );
  server.get<{ Params: { space_id: string }; Querystring: { cursor?: string } }>(
    root,
    {
      schema: {
        ...common,
        operationId: 'listCryptoConnections',
        summary: 'List own active redacted crypto connections.',
        params: SpaceIdParamsSchema,
        querystring: Type.Object({ cursor: Type.Optional(id) }, closed),
        response: {
          200: Type.Object(
            {
              items: Type.Array(metadata, { maxItems: 50 }),
              next_cursor: Type.Union([id, Type.Null()]),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404, 503),
        },
      },
    },
    async (request, reply) => {
      const owner = dataOwner(request, reply, false);
      if (!owner) return reply;
      return guard(reply, () =>
        service!.list(
          { actorId: owner.actorId, financialSpaceId: request.params.space_id },
          request.query.cursor,
        ),
      );
    },
  );
  server.post<{
    Params: { space_id: string };
    Body: Static<typeof input>;
    Headers: { 'idempotency-key': string };
  }>(
    root,
    {
      schema: {
        ...common,
        operationId: 'createCryptoConnection',
        summary:
          'Save encrypted read-only crypto credentials and a chain wallet or exchange account; requires an active authenticated session.',
        params: SpaceIdParamsSchema,
        body: input,
        headers: IdempotencyHeadersSchema,
        response: { 201: metadata, ...problemResponses(400, 401, 403, 404, 409, 422, 503) },
      },
    },
    async (request, reply) => {
      const session = sessionOf(request, reply);
      if (!session) return reply;
      return guard(reply, async () => {
        const result = await service!.create(
          {
            actorId: session.userId,
            financialSpaceId: request.params.space_id,
            sessionId: session.sessionId,
            idempotencyKey: request.headers['idempotency-key'],
          },
          request.body,
        );
        reply.status(201);
        return result;
      });
    },
  );
  server.delete<{ Params: { space_id: string; connection_id: string } }>(
    root + '/:connection_id',
    {
      schema: {
        ...common,
        operationId: 'revokeCryptoConnection',
        summary:
          'Delete this connection and its cached provider observations and saved credentials; journal entries and their provenance remain; requires an active authenticated session. Minimal identity is retained for audit references. Does not revoke upstream credentials.',
        params,
        response: { 204: Type.Null(), ...problemResponses(400, 401, 403, 404, 503) },
      },
    },
    async (request, reply) => {
      const session = sessionOf(request, reply);
      if (!session) return reply;
      return guard(reply, async () => {
        await service!.revoke(
          {
            actorId: session.userId,
            financialSpaceId: request.params.space_id,
            sessionId: session.sessionId,
          },
          request.params.connection_id,
        );
        return reply.status(204).send();
      });
    },
  );
  server.get<{ Params: { space_id: string }; Querystring: PortfolioQueryWire }>(
    root + '/portfolio',
    {
      schema: {
        ...common,
        operationId: 'readCryptoPortfolio',
        summary:
          'Read cached provider observations; balances and inclusive totals must not be added together.',
        description:
          common.description +
          ' With view=summary, read up to 50 connection headers using cursor; snapshot collection arrays are empty placeholders in this projection, not evidence of an empty portfolio. For a collection view (assets, balances, positions, prices), supply connection_id, then follow page.next_offset with page.version and unchanged view/limit. Offset pages require the same snapshot version; 412 means restart. Omit view for the legacy full browser response. MCP requires a bounded view.',
        params: SpaceIdParamsSchema,
        querystring: Type.Object(
          {
            view: Type.Optional(portfolioView),
            connection_id: Type.Optional(id),
            cursor: Type.Optional(id),
            ...pageQuery,
          },
          closed,
        ),
        response: { 200: portfolio, ...problemResponses(400, 401, 403, 404, 412, 413, 503) },
      },
    },
    async (request, reply) => {
      const owner = dataOwner(request, reply, false);
      if (!owner) return reply;
      return guard(reply, () =>
        service!.portfolio(
          { actorId: owner.actorId, financialSpaceId: request.params.space_id },
          pageNumbers(request.query),
        ),
      );
    },
  );
  server.post<{
    Params: { space_id: string; connection_id: string };
    Body: Static<typeof syncInput>;
  }>(
    root + '/:connection_id/sync',
    {
      schema: {
        ...common,
        operationId: 'syncCryptoConnection',
        summary:
          'Run bounded resumable history and snapshot sync. Explicit rescan never deletes unseen history.',
        params,
        body: syncInput,
        response: { 200: syncResult, ...problemResponses(400, 401, 403, 404, 409, 422, 429, 503) },
      },
    },
    async (request, reply) => {
      const owner = dataOwner(request, reply, true);
      if (!owner) return reply;
      return guard(reply, () =>
        service!.sync(
          { actorId: owner.actorId, financialSpaceId: request.params.space_id },
          request.params.connection_id,
          request.body,
        ),
      );
    },
  );
  server.get<{
    Params: { space_id: string; connection_id: string };
    Querystring: { cursor?: string };
  }>(
    root + '/:connection_id/transactions',
    {
      schema: {
        ...common,
        operationId: 'listCryptoTransactions',
        summary: 'Read latest normalized source history revisions; no Ledger postings.',
        params,
        querystring: Type.Object({ cursor: Type.Optional(text) }, closed),
        response: {
          200: Type.Object(
            {
              items: Type.Array(
                Type.Object(
                  {
                    transaction,
                    revision: Type.Integer(),
                    changed: Type.Boolean(),
                    sender_lookup: Type.Optional(Type.Union([senderLookup, Type.Null()])),
                  },
                  closed,
                ),
              ),
              next_cursor: nullableText,
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404, 503),
        },
      },
    },
    async (request, reply) => {
      const owner = dataOwner(request, reply, false);
      if (!owner) return reply;
      return guard(reply, () =>
        service!.transactions(
          { actorId: owner.actorId, financialSpaceId: request.params.space_id },
          request.params.connection_id,
          request.query.cursor,
        ),
      );
    },
  );

  server.post<{
    Params: { space_id: string; connection_id: string };
    Querystring: { asset_id: string; from: string; to: string } & PageQueryWire;
  }>(
    root + '/:connection_id/prices',
    {
      schema: {
        ...common,
        operationId: 'readCryptoPriceHistory',
        summary:
          'Read and refresh bounded historical market prices, with cached observations retained on market failure.',
        description:
          common.description +
          ' Optional limit (1–100) pages the series. Continue with page.next_offset and page.version, preserving asset/range/limit. A changed series returns 412; restart from offset zero. MCP requires limit. Legacy browser calls may omit pagination.',
        params,
        querystring: Type.Object({ asset_id: text, from: date, to: date, ...pageQuery }, closed),
        response: {
          200: Type.Object(
            { items: Type.Array(price), warnings: Type.Array(text), page: Type.Optional(dataPage) },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404, 412, 413, 422, 503),
        },
      },
    },
    async (request, reply) => {
      const owner = dataOwner(request, reply, true);
      if (!owner) return reply;
      return guard(reply, () =>
        service!.priceHistory(
          { actorId: owner.actorId, financialSpaceId: request.params.space_id },
          request.params.connection_id,
          request.query.asset_id,
          request.query.from,
          request.query.to,
          request.query.limit !== undefined ||
            request.query.offset !== undefined ||
            request.query.version !== undefined
            ? pageNumbers(request.query)
            : undefined,
        ),
      );
    },
  );
}
