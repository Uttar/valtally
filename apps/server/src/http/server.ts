import { OperationLimitReached } from '../ledger/operation-quota.js';
import type { CryptoReviewService } from '../ingestion/crypto/review.js';
import type { CryptoImportService } from '../ingestion/crypto/import.js';
import type { CryptoSenderCache } from '../ingestion/crypto/sender-cache.js';
import type { CryptoConnectionsService } from '../ingestion/crypto/connections.js';
import type { BillingService } from '../access/billing.js';
import type { IntegrationSettings } from '../access/integration-settings.js';
import type { PluginAccessService } from '../access/plugin-access.js';
import { createMcpApiTools } from '../mcp/api-tools.js';
import type { IdentityProvider } from '../../identity-provider.js';
import { createAiConnections } from '../access/ai-connections.js';
import type { AiConnectionProvider } from '../access/ai-connections.js';
import { createMcpTools, MCP_TOOLS } from '../mcp/tools.js';
import { describeMcpContract } from '../mcp/contract.js';
import { registerMcp } from './mcp.js';
import { createSelfHostedMcp } from '../access/self-hosted-mcp.js';
import { registerMcpOAuth } from './mcp-oauth.js';
import type { BankWorkflowService } from '../ingestion/banking/workflow.js';
import { randomUUID } from 'node:crypto';
import type { PluginPreferencesService } from '../access/plugin-preferences.js';
import type { BankConnectionsService } from '../ingestion/banking/connections.js';
import type { BankCredentialsService } from '../ingestion/banking/credentials.js';
import type { BankHistoryService } from '../ingestion/banking/history.js';
import type { ImportStagingService } from '../ingestion/staging.js';
import type { InstalledPlugin } from '../plugins/sdk.js';

import cookie from '@fastify/cookie';
import Fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
} from 'fastify';
import type { Kysely } from 'kysely';

import type { PersonalAccessTokensService } from '../access/personal-access-tokens.js';
import type { PreferencesService } from '../access/preferences.js';
import type { AccessService } from '../access/service.js';
import type { SpacesService } from '../access/spaces.js';
import type { DatabaseSchema } from '../database.js';
import type { AccountsService } from '../ledger/accounts.js';
import type { CategoriesService } from '../ledger/categories.js';
import type { AccountOpeningsService } from '../ledger/openings.js';
import type { TransactionsService } from '../ledger/transactions.js';
import type { TransfersService } from '../ledger/transfers.js';
import { LIMITS } from '../limits.js';
import type { KnownMigration } from '../migration/catalog.js';
import { probeReadiness } from '../readiness.js';
import type { OverviewService } from '../reporting/overview.js';
import { apiRoutes } from './api.js';
import { fieldIssues, responseProblemCode, sendProblem } from './problem.js';
import { SECURITY_HEADERS } from './security-headers.js';
import type { Shell, ShellAsset } from './shell.js';

export const API_PREFIX = '/api/v1';

export interface ServerOptions {
  readonly metrics?: import('../metrics.js').Metrics | undefined;
  readonly integrationSettings?: IntegrationSettings | undefined;
  readonly publicOrigin?: string | undefined;
  readonly billing?: BillingService | undefined;
  readonly identityProvider?: IdentityProvider | undefined;
  readonly demoSessions?: import('../access/demo-sessions.js').DemoSessions | undefined;
  readonly localPlugins?: readonly InstalledPlugin[] | undefined;
  readonly pluginPreferences?: PluginPreferencesService | undefined;
  readonly pluginAccess?: PluginAccessService | undefined;
  readonly bankWorkflow?: BankWorkflowService | undefined;
  readonly bankHistory?: BankHistoryService | undefined;
  readonly bankConnections?: BankConnectionsService | undefined;
  readonly cryptoReview?: CryptoReviewService | undefined;
  readonly cryptoImport?: CryptoImportService | undefined;
  readonly cryptoSender?: CryptoSenderCache | undefined;
  readonly cryptoConnections?: CryptoConnectionsService | undefined;
  readonly bankCredentials?: BankCredentialsService | undefined;
  readonly imports: ImportStagingService;
  readonly db: Kysely<DatabaseSchema>;
  readonly readReplica?: import('../read-replica.js').ReadReplica | undefined;
  readonly knownMigrations: readonly KnownMigration[];
  readonly logger: FastifyBaseLogger;
  readonly access: AccessService;
  readonly personalAccessTokens: PersonalAccessTokensService;
  readonly spaces: SpacesService;
  readonly accounts: AccountsService;
  readonly categories: CategoriesService;
  readonly openings: AccountOpeningsService;
  readonly transactions: TransactionsService;
  readonly transfers: TransfersService;
  readonly overview: OverviewService;
  readonly preferences: PreferencesService;
  readonly shell: Shell;
  readonly trustedProxies: readonly string[];
}

// Opt in only on an explicit gzip offer. Respect a zero quality or a
// stronger explicit preference for identity. Unknown encodings use plain bytes.
function acceptsGzip(header: string | undefined) {
  let gzip = 0;
  let identity = 0;
  for (const token of header?.split(',') ?? []) {
    const offer = /^(gzip|identity)(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(
      token.trim(),
    );
    if (!offer) continue;
    const quality = Number(offer[2] ?? 1);
    if (offer[1]!.toLowerCase() === 'gzip') gzip = quality;
    else identity = quality;
  }
  return gzip > 0 && gzip >= identity;
}

function sendAsset(reply: FastifyReply, asset: ShellAsset): FastifyReply {
  reply.type(asset.contentType).header('cache-control', asset.cacheControl);
  if (asset.gzip) {
    reply.header('vary', 'Accept-Encoding');
    if (acceptsGzip(reply.request.headers['accept-encoding'])) {
      return reply.header('content-encoding', 'gzip').send(asset.gzip);
    }
  }
  return reply.send(asset.body);
}

/**
 * The deployed surface: two health probes, the versioned API, and the application
 * shell, all on one origin. Cross-origin sharing is not configured at all, so no
 * response can carry an allowance a browser would act on.
 */
export function buildServer({
  metrics,
  integrationSettings,
  billing,
  identityProvider,
  demoSessions,
  publicOrigin,
  localPlugins,
  pluginPreferences,
  pluginAccess,
  bankWorkflow,
  bankHistory,
  bankConnections,
  cryptoConnections,
  cryptoImport,
  cryptoReview,
  cryptoSender,
  bankCredentials,
  imports,
  db,
  readReplica,
  knownMigrations,
  logger,
  access,
  personalAccessTokens,
  spaces,
  accounts,
  categories,
  openings,
  transactions,
  transfers,
  overview,
  preferences,
  shell,
  trustedProxies,
}: ServerOptions): FastifyInstance {
  const server = Fastify({
    loggerInstance: logger,
    logController: new LogController({ disableRequestLogging: true }),
    requestIdHeader: false,
    // The request identifier is the correlation identifier the contract returns, so a
    // caller reporting a failure names the exact log record.
    genReqId: () => randomUUID(),
    bodyLimit: LIMITS.requestBodyBytes,
    // Forwarded client addresses are honoured only from configured peers; with none
    // configured, the connecting socket is the only source of a client address.
    trustProxy: trustedProxies.length > 0 ? [...trustedProxies] : false,
    ajv: {
      customOptions: {
        // A property the contract does not declare is a rejected request, not one the
        // validator quietly deletes: a misspelled field must fail loudly rather than
        // be dropped and treated as absent.
        removeAdditional: false,
        // Nor is a value of the wrong type quietly converted into the declared one.
        coerceTypes: false,
      },
    },
  });

  // This API speaks JSON. Fastify also parses `text/plain` out of the box, which would
  // turn an unsupported media type into a body that reaches schema validation and is
  // answered as a malformed request; removing that parser keeps the status honest.
  server.removeContentTypeParser('text/plain');
  metrics?.attach(server);

  void server.register(cookie);

  server.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions.url;
    if ((route === '/health/live' || route === '/health/ready') && reply.statusCode < 400) return;
    const level = reply.statusCode >= 500 ? 'error' : reply.statusCode >= 400 ? 'warn' : 'info';
    const fields = {
      event: 'http_request_completed',
      req: request,
      status: reply.statusCode,
      duration_ms: reply.elapsedTime,
      error_code: responseProblemCode(reply),
    };
    if (level === 'error') request.log.error(fields);
    else if (level === 'warn') request.log.warn(fields);
    else request.log.info(fields);
  });

  server.addHook('onSend', async (request, reply) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      reply.header(name, value);
    }
    // Everything is uncacheable unless a handler deliberately said otherwise, which
    // only the fingerprinted shell assets do.
    if (reply.getHeader('cache-control') === undefined) {
      reply.header('cache-control', 'no-store');
    }
    reply.header('x-correlation-id', request.id);
  });

  server.get('/health/live', () => ({ status: 'live' }));
  const selfHostedMcp =
    !identityProvider && publicOrigin
      ? createSelfHostedMcp(db, spaces, personalAccessTokens, publicOrigin)
      : undefined;
  const mcpProvider: AiConnectionProvider | undefined = identityProvider?.mcp
    ? identityProvider
    : selfHostedMcp?.provider;
  if (selfHostedMcp) registerMcpOAuth(server, selfHostedMcp.oauth);
  if (mcpProvider?.mcp) {
    const connections = selfHostedMcp?.connections ?? createAiConnections(db, spaces, mcpProvider);
    const apiTools = createMcpApiTools(
      server,
      connections,
      transactions,
      mcpProvider.publicOrigin,
      mcpProvider.mcp.toolProfile,
    );
    let contract: ReturnType<typeof describeMcpContract> | undefined;
    const resource = mcpProvider.mcp.resource;
    const legacy = createMcpTools({
      connections,
      spaces,
      accounts,
      categories,
      transactions,
      contract: () =>
        (contract ??= describeMcpContract(
          resource,
          [...MCP_TOOLS, ...apiTools.tools()],
          mcpProvider.local === true,
          mcpProvider.mcp,
        )),
    });
    registerMcp(
      server,
      mcpProvider,
      connections,
      (identity, name, args) =>
        apiTools.has(name) ? apiTools.call(identity, name, args) : legacy(identity, name, args),
      () => apiTools.tools(),
      metrics,
    );
  }

  server.get('/health/ready', async (request, reply) => {
    const readiness = await probeReadiness(db, knownMigrations, request.log);
    if (readiness.ready) {
      return { status: 'ready' };
    }
    return reply.status(503).send({ status: 'not_ready', reason: readiness.reason });
  });

  void server.register(apiRoutes, {
    integrationSettings,
    prefix: API_PREFIX,
    billing,
    identityProvider,
    demoSessions,
    selfHostedMcp,
    localPlugins,
    pluginPreferences,
    pluginAccess,
    cryptoConnections,
    cryptoImport,
    cryptoReview,
    cryptoSender,
    bankCredentials,
    bankWorkflow,
    bankHistory,
    bankConnections,
    db,
    readReplica,
    imports,
    access,
    personalAccessTokens,
    spaces,
    accounts,
    categories,
    openings,
    transactions,
    transfers,
    overview,
    preferences,
  });

  const serveShell = (
    request: { readonly url: string; readonly method: string },
    reply: FastifyReply,
  ): FastifyReply => {
    const path = request.url.split('?')[0] ?? '/';
    // Only a readable navigation resolves to the shell. A write to a path that exists
    // nowhere is a mistake, and answering it with a page would hide that.
    if (path.startsWith('/api/') || (request.method !== 'GET' && request.method !== 'HEAD')) {
      return sendProblem(reply, 404, 'not_found');
    }
    const asset = shell.asset(path);
    // Anything else is a client-side route, which the shell resolves itself.
    return sendAsset(reply, asset ?? shell.index);
  };

  server.get('/', (request, reply) => serveShell(request, reply));
  server.get('/*', (request, reply) => serveShell(request, reply));
  server.setNotFoundHandler((request, reply) => serveShell(request, reply));

  server.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof OperationLimitReached)
      return sendProblem(reply, 409, 'operation_limit_reached', undefined, 'Session, Bearer', {
        quota: error.quota,
      });
    if (error.validation !== undefined) {
      // A shape violation is a malformed request. Domain rules answer 422 from their
      // own handler, with the same pointer vocabulary.
      return sendProblem(reply, 400, 'malformed_request', fieldIssues(error.validation));
    }
    const status = error.statusCode ?? 500;
    if (status === 413) {
      return sendProblem(reply, 413, 'payload_too_large');
    }
    if (status === 415) {
      return sendProblem(reply, 415, 'unsupported_media_type');
    }
    if (status < 500) {
      return sendProblem(reply, 400, 'malformed_request');
    }
    // The completion hook emits one correlated failure without the exception.
    return sendProblem(reply, 500, 'internal_error');
  });

  return server;
}
