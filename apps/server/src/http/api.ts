import { registerSpaceBillingRoutes } from './space-billing.js';
import { DEMO_SESSION_SECONDS, type DemoSessions } from '../access/demo-sessions.js';
import { allowsDemoRequest, demoRequests } from './demo-policy.js';
import { createSpaceBillingService } from '../access/space-billing.js';
import type { CryptoReviewService } from '../ingestion/crypto/review.js';
import {
  correctionCommand,
  correctionScopes,
  correctionFailureStatus,
} from './journal-correction.js';
import { CorrectionBatchFailure } from '../ledger/corrections.js';
import { readValuation, resolveValuation } from '../reporting/valuation.js';
import { resolveJournalSummary } from '../reporting/journal-summary.js';
import { hasBudgetScope, prepareBudgetJournalQuery } from '../plugins/budgets/journal-scope.js';
import { registerAccountDeletionRoutes } from './account-deletion.js';
import { createAccountDeletion } from '../access/account-deletion.js';
import type { CryptoSenderCache } from '../ingestion/crypto/sender-cache.js';
import type { CryptoImportService } from '../ingestion/crypto/import.js';
import type { CryptoConnectionsService } from '../ingestion/crypto/connections.js';
import { registerInvitationRoutes } from './invitations.js';
import { registerFeedbackRoutes } from './feedback.js';
import { registerBillingRoutes } from './billing.js';
import { createIntegrationAdministration } from '../access/integration-administration.js';
import type { IntegrationSettings } from '../access/integration-settings.js';
import { createPluginAccessService, type PluginAccessService } from '../access/plugin-access.js';
import { createOperatorAccess } from '../access/operator-access.js';
import { registerOperatorAccess } from './operator-access.js';
import type { BillingService } from '../access/billing.js';
import { bindDelegation, delegatedActor, delegation } from '../access/delegation.js';
import { createOperatorMonitoring } from '../access/operator-monitoring.js';
import { createAiConnections } from '../access/ai-connections.js';
import { registerAiConnectionRoutes } from './ai-connections.js';
import { registerMcpConsent } from './mcp-oauth.js';
import type { SelfHostedMcp } from '../access/self-hosted-mcp.js';
import { registerOperatorMonitoring } from './operator-monitoring.js';
import type { IdentityProvider } from '../../identity-provider.js';
import { registerFederationRoutes } from './federation.js';
import type { BankWorkflowService } from '../ingestion/banking/workflow.js';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import {
  createPluginPreferencesService,
  type PluginPreferencesService,
} from '../access/plugin-preferences.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import type { DatabaseSchema } from '../database.js';
import type { BankConnectionsService } from '../ingestion/banking/connections.js';
import type { BankCredentialsService } from '../ingestion/banking/credentials.js';
import type { BankHistoryService } from '../ingestion/banking/history.js';
import type { ImportStagingService } from '../ingestion/staging.js';
import type { CorrectionFailure, JournalCorrectionsService } from '../ledger/corrections.js';
import { bundledPlugins } from '../plugins/bundled.js';
import { registerPluginHost } from '../plugins/host.js';
import type { InstalledPlugin } from '../plugins/sdk.js';
import { coreFinancialRoutes } from './financial-reads.js';
import { installPromotionDeadline } from './import-promotion.js';
import { personalSetupRoutes } from './personal-setup.js';
import { pluginSettingsRoutes } from './plugins.js';
import { createSpaceAuthorizer, sendAuthorizationFailure } from './principal.js';
import { sendProblem } from './problem.js';
import {
  CommitJournalCorrectionSchema,
  JournalCorrectionCommandSchema,
  JournalCorrectionPreviewSchema,
  JournalHistoryParamsSchema,
  JournalHistoryQuerySchema,
  JournalHistorySchema,
  JournalListSchema,
  JournalQuerySchema,
  TagListSchema,
  type JournalCorrectionBody,
} from './schemas.js';
import {
  assetBody,
  accountBalanceBody,
  accountBody,
  categoryBody,
  currentTransactionBody,
  currentTransferBody,
  openingPreviewBody,
  overviewBody,
  personalAccessTokenBody,
  spaceBody,
  transactionPreviewBody,
  transferPreviewBody,
} from './views.js';

import type { PatScope } from '../access/personal-access-token.js';
import type { PersonalAccessTokensService } from '../access/personal-access-tokens.js';
import type { PreferencesService } from '../access/preferences.js';
import type { AccessService, BootstrapFailure, LoginFailure } from '../access/service.js';
import type { AuthenticatedSession } from '../access/sessions.js';
import type { SpaceField, SpacesService } from '../access/spaces.js';
import { generateToken, hashToken, tokensMatch } from '../access/tokens.js';
import type {
  AccountField,
  AccountsService,
  CreateAccountCommand,
  CreateAccountOutcome,
} from '../ledger/accounts.js';
import type {
  CategoriesService,
  CategoryFailure,
  CreateCategoryOutcome,
} from '../ledger/categories.js';
import type {
  AccountBalance,
  AccountOpeningsService,
  CommitOpeningOutcome,
  OpeningFailure,
  OpeningField,
  OpeningPreviewOutcome,
} from '../ledger/openings.js';
import type {
  CommitTransactionOutcome,
  TransactionCommand,
  TransactionFailure,
  TransactionField,
  TransactionPreviewOutcome,
  TransactionsService,
} from '../ledger/transactions.js';
import type {
  CommitTransferOutcome,
  TransferCommand,
  TransferFailure,
  TransferField,
  TransferPreviewOutcome,
  TransfersService,
} from '../ledger/transfers.js';
import { LIMITS } from '../limits.js';
import type { OverviewService } from '../reporting/overview.js';
import {
  CLEARED_COOKIE_OPTIONS,
  CREDENTIAL_COOKIE_OPTIONS,
  CSRF_COOKIE,
  CSRF_HEADER,
  DEMO_SESSION_COOKIE,
  SESSION_COOKIE,
} from './cookies.js';
import { readPrecondition, versionTag } from './preconditions.js';
import { type FieldIssue } from './problem.js';
import {
  AccountBalanceSchema,
  AccountGroupSchema,
  AccountIdParamsSchema,
  AccountListSchema,
  AccountOpeningCommandSchema,
  AccountOpeningPreviewSchema,
  AccountPageQuerySchema,
  AccountSchema,
  BootstrapRequestSchema,
  CategoryListSchema,
  CategoryPageQuerySchema,
  CategorySchema,
  CommitAccountOpeningRequestSchema,
  CommitAccountOpeningResultSchema,
  CommitTransactionRequestSchema,
  CommitTransactionResultSchema,
  CommitTransferRequestSchema,
  CommitTransferResultSchema,
  CreateAccountRequestSchema,
  CreateAccountResultSchema,
  CreateCategoryRequestSchema,
  CreateSpaceRequestSchema,
  EstablishedSessionSchema,
  FeeTransferPreviewSchema,
  IdempotencyHeadersSchema,
  IssuePersonalAccessTokenRequestSchema,
  IssuedPersonalAccessTokenSchema,
  ItemizedTransactionPreviewSchema,
  LoginRequestSchema,
  OverviewQuerySchema,
  OverviewSchema,
  PersonalAccessTokenIdParamsSchema,
  PersonalAccessTokenListSchema,
  PersonalAccessTokenPageQuerySchema,
  PreconditionHeadersSchema,
  PreferencesSchema,
  ReauthenticateRequestSchema,
  ReferencePageQuerySchema,
  SHARED_SCHEMAS,
  SessionStateSchema,
  SpaceIdParamsSchema,
  SpaceListSchema,
  SpacePageQuerySchema,
  SpaceSchema,
  TransactionCommandSchema,
  TransactionListSchema,
  TransactionPageQuerySchema,
  TransactionPreviewSchema,
  TransferCommandSchema,
  TransferListSchema,
  TransferPageQuerySchema,
  TransferPreviewSchema,
  UpdatePreferencesRequestSchema,
  UpdateSpaceRequestSchema,
  problemResponses,
  retryAfterProblemResponse,
  taggedResponse,
  type AccountOpeningCommandRequest,
  type CommitAccountOpeningRequest,
  type CommitTransactionRequest as CommitTransactionBody,
  type CommitTransferRequest as CommitTransferBody,
  type TransactionCommandRequest,
  type TransferCommandRequest,
} from './schemas.js';
import { STATE_CHANGING_METHODS, isLoopbackAddress, originMatchesHost } from './security.js';

/**
 * The `/api/v1` surface. Every operation identifier here is part of the public
 * contract and is what the generated client is named after.
 */

export interface ApiOptions {
  readonly integrationSettings?: IntegrationSettings | undefined;
  readonly billing?: BillingService | undefined;
  readonly identityProvider?: IdentityProvider | undefined;
  readonly demoSessions?: DemoSessions | undefined;
  readonly selfHostedMcp?: SelfHostedMcp | undefined;
  readonly localPlugins?: readonly InstalledPlugin[] | undefined;
  readonly pluginPreferences?: PluginPreferencesService | undefined;
  readonly pluginAccess?: PluginAccessService | undefined;
  readonly bankWorkflow?: BankWorkflowService | undefined;
  readonly bankHistory?: BankHistoryService | undefined;
  readonly bankConnections?: BankConnectionsService | undefined;
  readonly cryptoSender?: CryptoSenderCache | undefined;
  readonly cryptoImport?: CryptoImportService | undefined;
  readonly cryptoReview?: CryptoReviewService | undefined;
  readonly cryptoConnections?: CryptoConnectionsService | undefined;
  readonly bankCredentials?: BankCredentialsService | undefined;
  readonly db: Kysely<DatabaseSchema>;
  readonly readReplica?: import('../read-replica.js').ReadReplica | undefined;
  readonly imports: ImportStagingService;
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
}

/** Resolved once per request by the plugin's own hook, never by a handler. */
const resolvedSessions = new WeakMap<FastifyRequest, AuthenticatedSession>();
const presentedBearers = new WeakMap<FastifyRequest, string>();

declare module 'fastify' {
  interface FastifyContextConfig {
    readonly bearerScopes?: readonly PatScope[];
    readonly identityBackchannel?: boolean;
    readonly billingWebhook?: boolean;
  }
}

function establishCredentials(
  reply: FastifyReply,
  credentials: { readonly sessionToken: string; readonly csrfToken: string },
): void {
  reply.setCookie(SESSION_COOKIE, credentials.sessionToken, CREDENTIAL_COOKIE_OPTIONS);
  reply.setCookie(CSRF_COOKIE, credentials.csrfToken, CREDENTIAL_COOKIE_OPTIONS);
}

function clearCredentials(reply: FastifyReply): void {
  reply.setCookie(SESSION_COOKIE, '', CLEARED_COOKIE_OPTIONS);
  reply.setCookie(CSRF_COOKIE, '', CLEARED_COOKIE_OPTIONS);
}

const BOOTSTRAP_PROBLEMS: Readonly<Record<BootstrapFailure['kind'], { status: number }>> = {
  validation_failed: { status: 422 },
  setup_authority_required: { status: 401 },
  setup_authority_invalid: { status: 401 },
  bootstrap_closed: { status: 409 },
};

/** The wire shape of a space. Instants are serialized; a stored value is never localized. */

/** Domain field names become JSON Pointers into the request the caller actually sent. */
function spaceFieldPointers(fields: readonly SpaceField[]): FieldIssue[] {
  return fields.map((field) => ({
    pointer: `/${field.replace('.', '/')}`,
    code: 'invalid' as const,
  }));
}

function accountFieldPointers(fields: readonly AccountField[]): FieldIssue[] {
  return fields.map((field) => ({
    pointer: `/${field.replaceAll('.', '/')}`,
    code: 'invalid' as const,
  }));
}

function openingFieldPointers(
  fields: readonly OpeningField[],
  prefix: '' | '/command',
): FieldIssue[] {
  return fields.map((field) => ({
    pointer: `${prefix}/${field.replaceAll('.', '/')}`,
    code: 'invalid' as const,
  }));
}

function transactionFieldPointers(
  fields: readonly TransactionField[],
  prefix: '' | '/command',
): FieldIssue[] {
  return fields.map((field) => ({
    pointer: `${prefix}/${field.replaceAll('.', '/')}`,
    code: 'invalid' as const,
  }));
}

function transferFieldPointers(fields: readonly TransferField[], prefix: '' | '/command') {
  return fields.map((field) => ({
    pointer: `${prefix}/${field.replaceAll('.', '/')}`,
    code: 'invalid' as const,
  }));
}

function sendOpeningFailure(
  reply: FastifyReply,
  failure: OpeningFailure,
  pointerPrefix: '' | '/command',
): FastifyReply {
  if (failure.kind === 'not_found') {
    return sendProblem(reply, 404, 'not_found');
  }
  if (failure.kind === 'validation_failed') {
    return sendProblem(
      reply,
      422,
      'validation_failed',
      openingFieldPointers(failure.fields, pointerPrefix),
    );
  }
  if (failure.kind === 'idempotency_in_progress') {
    reply.header(
      'retry-after',
      String(Math.max(1, Math.ceil(LIMITS.idempotencyWaitMilliseconds / 1_000))),
    );
  }
  return sendProblem(reply, 409, failure.kind);
}

function sendCategoryFailure(reply: FastifyReply, failure: CategoryFailure): FastifyReply {
  if (failure.kind === 'not_found') return sendProblem(reply, 404, 'not_found');
  if (failure.kind === 'validation_failed') {
    return sendProblem(
      reply,
      422,
      'validation_failed',
      failure.fields.map((field) => ({ pointer: `/${field}`, code: 'invalid' })),
    );
  }
  if (failure.kind === 'idempotency_in_progress') {
    reply.header(
      'retry-after',
      String(Math.max(1, Math.ceil(LIMITS.idempotencyWaitMilliseconds / 1_000))),
    );
  }
  return sendProblem(reply, 409, failure.kind);
}

function sendCorrectionFailure(reply: FastifyReply, failure: CorrectionFailure) {
  if (failure.kind === 'idempotency_in_progress')
    reply.header(
      'retry-after',
      String(Math.max(1, Math.ceil(LIMITS.idempotencyWaitMilliseconds / 1000))),
    );
  return sendProblem(reply, correctionFailureStatus(failure), failure.kind);
}

function sendTransactionFailure(
  reply: FastifyReply,
  failure: TransactionFailure,
  prefix: '' | '/command',
): FastifyReply {
  if (failure.kind === 'not_found') return sendProblem(reply, 404, 'not_found');
  if (failure.kind === 'validation_failed') {
    return sendProblem(
      reply,
      422,
      'validation_failed',
      transactionFieldPointers(failure.fields, prefix),
    );
  }
  if (failure.kind === 'idempotency_in_progress') {
    reply.header(
      'retry-after',
      String(Math.max(1, Math.ceil(LIMITS.idempotencyWaitMilliseconds / 1_000))),
    );
  }
  return sendProblem(reply, 409, failure.kind);
}

function sendTransferFailure(
  reply: FastifyReply,
  failure: TransferFailure,
  prefix: '' | '/command',
): FastifyReply {
  if (failure.kind === 'not_found') return sendProblem(reply, 404, 'not_found');
  if (failure.kind === 'validation_failed') {
    return sendProblem(
      reply,
      422,
      'validation_failed',
      transferFieldPointers(failure.fields, prefix),
    );
  }
  if (failure.kind === 'idempotency_in_progress') {
    reply.header(
      'retry-after',
      String(Math.max(1, Math.ceil(LIMITS.idempotencyWaitMilliseconds / 1_000))),
    );
  }
  return sendProblem(reply, 409, failure.kind);
}

export function apiRoutes(
  server: FastifyInstance,
  {
    integrationSettings,
    identityProvider,
    demoSessions,
    selfHostedMcp,
    billing,
    localPlugins = [],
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
  }: ApiOptions,
  done: (error?: Error) => void,
): void {
  for (const schema of SHARED_SCHEMAS) {
    server.addSchema(schema);
  }

  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  const authorizeSpace = createSpaceAuthorizer({
    db,
    readReplica,
    spaces,
    personalAccessTokens,
    owner: (request) => delegatedActor(request) ?? resolvedSessions.get(request)?.userId,
    bearer: (request) => presentedBearers.get(request),
  });

  // OpenAPI booleans in a query are serialized as canonical text. Decode these
  // declared flags explicitly; bodies and all other query values stay uncoerced.
  server.addHook('preValidation', (request, _reply, next) => {
    const query = request.query as Record<string, unknown>;
    for (const key of [
      'include_subcategories',
      'roots_only',
      'uncategorized',
      'include_transfer_fees',
      'report_flows',
      'report_untagged',
      'report_other',
      'active_only',
      'value_summary',
    ]) {
      if (query[key] === 'true') query[key] = true;
      else if (query[key] === 'false') query[key] = false;
    }
    next();
  });

  // A request carrying both credential kinds is refused before anything reads either,
  // so no route can be reached under an ambiguous identity.
  installPromotionDeadline(server);
  server.addHook('onRequest', async (request, reply) => {
    if (bindDelegation(request)) return undefined;
    const ordinary = request.cookies[SESSION_COOKIE] !== undefined;
    const demo = request.cookies[DEMO_SESSION_COOKIE] !== undefined;
    if ((ordinary && demo) || ((ordinary || demo) && request.headers.authorization !== undefined)) {
      if (
        ordinary &&
        demo &&
        !request.headers.authorization &&
        request.method === 'GET' &&
        request.routeOptions.url === '/api/v1/auth/session'
      )
        reply.setCookie(DEMO_SESSION_COOKIE, '', CLEARED_COOKIE_OPTIONS);
      return sendProblem(reply, 400, 'credential_confusion');
    }
    const authorization = request.headers.authorization;
    if (authorization !== undefined) {
      if (request.routeOptions.config.bearerScopes === undefined) {
        return sendProblem(reply, 401, 'authentication_required');
      }
      const bearer = /^Bearer ([^\s]+)$/.exec(authorization);
      if (bearer === null) {
        return sendProblem(reply, 401, 'authentication_required', undefined, 'Bearer');
      }
      presentedBearers.set(request, bearer[1] ?? '');
    }
    return undefined;
  });

  server.addHook('onRequest', async (request, reply) => {
    if (delegation(request)) return undefined;
    if (
      request.routeOptions.config.identityBackchannel === true ||
      request.routeOptions.config.billingWebhook === true
    ) {
      if (request.headers.cookie || request.headers.authorization)
        return sendProblem(reply, 401, 'authentication_failed');
      return undefined;
    }
    const demoToken = request.cookies[DEMO_SESSION_COOKIE];
    const demo = demoToken === undefined ? undefined : await demoSessions?.authenticate(demoToken);
    if (demo) {
      if (!allowsDemoRequest(request, demo.spaceId))
        return sendProblem(reply, 403, 'insufficient_scope');
      demoRequests.set(request, demo);
    } else if (demoToken !== undefined) {
      reply.setCookie(DEMO_SESSION_COOKIE, '', CLEARED_COOKIE_OPTIONS);
    }
    const token = request.cookies[SESSION_COOKIE];
    const candidate = token === undefined ? undefined : await access.authenticate(token);
    const session =
      demo?.session ??
      (candidate?.identityIssuer && candidate.identityIssuer !== identityProvider?.issuer
        ? undefined
        : candidate);
    if (session !== undefined) {
      resolvedSessions.set(request, session);
    }

    if (!STATE_CHANGING_METHODS.has(request.method)) {
      return undefined;
    }
    if (presentedBearers.has(request)) {
      return undefined;
    }
    if (!originMatchesHost(request.headers.origin, request.host)) {
      return sendProblem(reply, 403, 'origin_not_allowed');
    }

    const presented = request.headers[CSRF_HEADER];
    const stored = request.cookies[CSRF_COOKIE];
    if (typeof presented !== 'string' || stored === undefined || !tokensMatch(presented, stored)) {
      return sendProblem(reply, 403, 'csrf_token_invalid');
    }
    // Once a session exists the token must also be the one bound to it, so a token
    // minted before sign-in cannot be replayed against the session that replaced it.
    if (session !== undefined && !tokensMatch(hashToken(presented), session.csrfTokenHash)) {
      return sendProblem(reply, 403, 'csrf_token_invalid');
    }
    return undefined;
  });

  routes.get(
    '/auth/session',
    {
      schema: {
        operationId: 'getSession',
        summary: 'Read the current session state.',
        description:
          'Reports whether the instance still needs an owner, whether this client is signed in, and the CSRF token to use for state-changing requests.',
        tags: ['authentication'],
        response: { 200: SessionStateSchema },
      },
    },
    async (request, reply) => {
      const session = resolvedSessions.get(request);
      const setupRequired = identityProvider ? false : await access.isSetupRequired();
      const presented = request.cookies[CSRF_COOKIE];

      let csrfToken: string;
      if (session === undefined) {
        csrfToken = presented ?? generateToken();
      } else if (
        presented !== undefined &&
        tokensMatch(hashToken(presented), session.csrfTokenHash)
      ) {
        csrfToken = presented;
      } else {
        // The browser lost the cookie the session was bound to; binding a fresh one is
        // what lets a reloaded tab keep working without signing in again.
        csrfToken = await access.rotateCsrfToken(session.sessionId);
      }
      reply.setCookie(CSRF_COOKIE, csrfToken, CREDENTIAL_COOKIE_OPTIONS);

      const demo = demoRequests.get(request);
      const user = demo
        ? { id: demo.session.userId, username: demo.username }
        : session === undefined
          ? undefined
          : await access.describeUser(session.userId);
      return {
        authenticated: session !== undefined,
        setup_required: setupRequired,
        csrf_token: csrfToken,
        ...(user === undefined ? {} : { user }),
        ...(demo ? { read_only: true } : {}),
        ...(demoSessions && session === undefined ? { demo_available: true } : {}),
        ...(identityProvider && !demo
          ? {
              identity_provider: {
                managed_account: session?.identityIssuer === identityProvider.issuer,
                recent_authentication: session?.recentIdentityAuthentication ?? false,
                account_url: identityProvider.accountUrl,
                ...(identityProvider.accountLinks
                  ? { account_links: identityProvider.accountLinks }
                  : {}),
                logout_url: identityProvider.logoutUrl,
              },
            }
          : {}),
      };
    },
  );

  registerInvitationRoutes(server, db, identityProvider, (request) =>
    resolvedSessions.get(request),
  );
  registerAccountDeletionRoutes(
    server,
    createAccountDeletion(db, identityProvider, billing),
    (request) => resolvedSessions.get(request),
  );
  registerFeedbackRoutes(server, identityProvider, (request) => resolvedSessions.get(request));
  const accountAccess = pluginAccess ?? createPluginAccessService(db, billing?.priceId);
  registerBillingRoutes(
    server,
    billing,
    (request) => resolvedSessions.get(request)?.userId,
    accountAccess,
  );
  registerSpaceBillingRoutes(
    server,
    billing?.spaces ?? createSpaceBillingService(db),
    (request) => resolvedSessions.get(request)?.userId,
  );
  const integrationAdministration = createIntegrationAdministration(
    db,
    identityProvider,
    integrationSettings,
  );
  const pluginOptions: ApiOptions = {
    identityProvider,
    integrationSettings,
    pluginAccess: accountAccess,
    billing,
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
    cryptoConnections,
    cryptoImport,
    cryptoReview,
    cryptoSender,
    bankCredentials,
    bankConnections,
    bankWorkflow,
    bankHistory,
  };
  const pluginAuth = {
    session: (request: FastifyRequest) => resolvedSessions.get(request),
    administrator: (request: FastifyRequest) =>
      integrationAdministration.available(resolvedSessions.get(request)),
    ownerOf: actorOf,
    sessionOf: ownerOf,
    owner: (request: FastifyRequest) =>
      delegatedActor(request) ?? resolvedSessions.get(request)?.userId,
    bearer: (request: FastifyRequest) => presentedBearers.get(request),
  };
  const installed = [...bundledPlugins(pluginOptions, pluginAuth), ...localPlugins];
  registerAiConnectionRoutes(server, {
    provider: identityProvider ?? selfHostedMcp?.provider,
    connections:
      selfHostedMcp?.connections ??
      (identityProvider?.mcp ? createAiConnections(db, spaces, identityProvider) : undefined),
    session: (request) => resolvedSessions.get(request),
  });
  registerMcpConsent(server, selfHostedMcp?.oauth, (request) => resolvedSessions.get(request));
  const monitoring = createOperatorMonitoring(
    db,
    identityProvider,
    installed.filter((plugin) => !plugin.administratorOnly).map((plugin) => plugin.manifest),
    accountAccess,
  );
  registerOperatorMonitoring(server, {
    monitoring,
    session: (request) => resolvedSessions.get(request),
  });
  registerOperatorAccess(server, {
    management: createOperatorAccess(
      monitoring,
      accountAccess,
      installed.filter((plugin) => !plugin.administratorOnly),
    ),
    session: (request) => resolvedSessions.get(request),
  });

  registerFederationRoutes(server, {
    provider: identityProvider,
    db,
    session: (request) => resolvedSessions.get(request),
    establish: establishCredentials,
  });

  routes.post(
    '/setup/owner',
    {
      schema: {
        operationId: 'bootstrapOwner',
        summary: 'Create the single instance owner.',
        description:
          'Available until the owner exists, after which it is closed permanently. Requires the one-time setup secret unless the client is on loopback.',
        tags: ['setup'],
        body: BootstrapRequestSchema,
        response: {
          201: EstablishedSessionSchema,
          ...problemResponses(400, 401, 403, 409, 422, 429),
        },
      },
    },
    async (request, reply) => {
      if (identityProvider) return sendProblem(reply, 409, 'bootstrap_closed');
      const outcome = await access.bootstrapOwner({
        username: request.body.username,
        password: request.body.password,
        setupSecret: request.body.setup_secret,
        loopback: isLoopbackAddress(request.ip),
      });

      if (!outcome.ok) {
        const { status } = BOOTSTRAP_PROBLEMS[outcome.failure.kind];
        const errors =
          outcome.failure.kind === 'validation_failed'
            ? outcome.failure.issues.map((issue) => ({
                pointer: `/${issue.field}`,
                code: 'invalid' as const,
              }))
            : undefined;
        const code =
          outcome.failure.kind === 'validation_failed' ? 'validation_failed' : outcome.failure.kind;
        return sendProblem(reply, status, code, errors);
      }

      establishCredentials(reply, outcome.credentials);
      reply.status(201);
      return { user: outcome.user, csrf_token: outcome.credentials.csrfToken };
    },
  );

  routes.post(
    '/auth/session',
    {
      schema: {
        operationId: 'logIn',
        summary: 'Sign in with owner credentials.',
        description:
          'Replaces any session the client already holds, so a fixed session cannot survive sign-in.',
        tags: ['authentication'],
        body: LoginRequestSchema,
        response: {
          200: EstablishedSessionSchema,
          ...problemResponses(400, 401, 403, 429),
        },
      },
    },
    async (request, reply) => {
      const current = resolvedSessions.get(request);
      const outcome = await access.logIn({
        username: request.body.username,
        password: request.body.password,
        clientAddress: request.ip,
        replacesSessionId: current?.sessionId,
      });

      if (!outcome.ok) {
        return respondToLoginFailure(reply, outcome.failure);
      }

      establishCredentials(reply, outcome.credentials);
      return { user: outcome.user, csrf_token: outcome.credentials.csrfToken };
    },
  );

  routes.post(
    '/auth/demo-session',
    {
      schema: {
        operationId: 'logInToDemo',
        summary: 'Open a read-only session for a configured public demo.',
        description:
          'Uses a separate session cookie bound to one synthetic space. Requires same-origin CSRF and a signed-out browser.',
        tags: ['authentication'],
        body: LoginRequestSchema,
        response: { 200: EstablishedSessionSchema, ...problemResponses(400, 401, 403, 404, 429) },
      },
    },
    async (request, reply) => {
      if (!demoSessions) return sendProblem(reply, 404, 'not_found');
      if (resolvedSessions.has(request)) return sendProblem(reply, 403, 'insufficient_scope');
      const outcome = await demoSessions.logIn({ ...request.body, clientAddress: request.ip });
      if (!outcome.ok) return respondToLoginFailure(reply, outcome.failure);
      if (request.cookies[SESSION_COOKIE] !== undefined)
        reply.setCookie(SESSION_COOKIE, '', CLEARED_COOKIE_OPTIONS);
      reply.setCookie(DEMO_SESSION_COOKIE, outcome.credentials.sessionToken, {
        ...CREDENTIAL_COOKIE_OPTIONS,
        maxAge: DEMO_SESSION_SECONDS,
      });
      reply.setCookie(CSRF_COOKIE, outcome.credentials.csrfToken, CREDENTIAL_COOKIE_OPTIONS);
      return { user: outcome.user, csrf_token: outcome.credentials.csrfToken };
    },
  );

  routes.post(
    '/auth/reauthenticate',
    {
      schema: {
        operationId: 'reauthenticate',
        summary: 'Refresh recent password authentication for this session.',
        description:
          'Verifies the current owner password over the existing origin- and CSRF-protected session boundary.',
        tags: ['authentication'],
        security: [{ sessionCookie: [] }],
        body: ReauthenticateRequestSchema,
        response: { 204: Type.Null(), ...problemResponses(400, 401, 403, 429) },
      },
    },
    async (request, reply) => {
      const current = resolvedSessions.get(request);
      if (current === undefined) {
        return sendProblem(reply, 401, 'authentication_required');
      }
      const outcome = await access.reauthenticate({
        sessionId: current.sessionId,
        userId: current.userId,
        password: request.body.password,
        clientAddress: request.ip,
      });
      if (!outcome.ok) {
        return respondToLoginFailure(reply, outcome.failure);
      }
      return reply.status(204).send(null);
    },
  );

  routes.delete(
    '/auth/session',
    {
      schema: {
        operationId: 'logOut',
        summary: 'Sign out and revoke the current session.',
        description: 'Revokes the session server-side and clears both credential cookies.',
        tags: ['authentication'],
        response: { 204: Type.Null(), ...problemResponses(400, 403) },
      },
    },
    async (request, reply) => {
      const current = resolvedSessions.get(request);
      if (current !== undefined) {
        await access.logOut(current.sessionId);
      }
      clearCredentials(reply);
      if (request.cookies[DEMO_SESSION_COOKIE] !== undefined)
        reply.setCookie(DEMO_SESSION_COOKIE, '', CLEARED_COOKIE_OPTIONS);
      return reply.status(204).send(null);
    },
  );

  /**
   * Every route below is for the signed-in owner. The session was already resolved by
   * the plugin's hook; this only turns its absence into the one refusal the contract
   * describes, so no handler has to remember to.
   */
  function actorOf(request: FastifyRequest, reply: FastifyReply): { userId: string } | undefined {
    const userId = delegatedActor(request) ?? resolvedSessions.get(request)?.userId;
    if (userId) return { userId };
    void sendProblem(reply, 401, 'authentication_required');
    return undefined;
  }

  function ownerOf(request: FastifyRequest, reply: FastifyReply): AuthenticatedSession | undefined {
    const session = resolvedSessions.get(request);
    if (session === undefined) {
      void sendProblem(reply, 401, 'authentication_required');
      return undefined;
    }
    return session;
  }

  routes.get(
    '/preferences',
    {
      schema: {
        operationId: 'getPreferences',
        summary: 'Read the signed-in owner’s interface preference.',
        description:
          'A null locale means none was stated, and the browser’s own languages decide instead. Report presets returned to delegated clients and public demos contain only the granted financial space; browser sessions retain their full account view.',
        tags: ['preferences'],
        response: { 200: taggedResponse(PreferencesSchema), ...problemResponses(401) },
      },
    },
    async (request, reply) => {
      const owner = actorOf(request, reply);
      if (owner === undefined) {
        return reply;
      }
      const stored = await preferences.read(owner.userId);
      const selected =
        demoRequests.get(request)?.spaceId ?? delegation(request)?.principal.financialSpaceId;
      reply.header('etag', versionTag(stored.version));
      return {
        ui_locale: stored.uiLocale,
        appearance: stored.appearance ?? null,
        budget_baseline: stored.budget_baseline ?? null,
        report_presets: (stored.reportPresets ?? []).filter(
          (preset) => selected === undefined || preset.space_id === selected,
        ),
        transaction_itemization: stored.transactionItemization ?? false,
        historical_rates: stored.historical_rates ?? false,
        fx_fees: stored.fx_fees ?? false,
        category_appearance: stored.category_appearance ?? false,
        quick_undo: stored.quick_undo ?? false,
        journal_url_state: stored.journal_url_state ?? false,
      };
    },
  );

  routes.put(
    '/preferences',
    {
      schema: {
        operationId: 'updatePreferences',
        summary: 'Update account language, appearance, optional features and report presets.',
        description:
          'Independent of the space’s default locale, its timezone, and its reporting asset. Omitted report_presets are preserved. Delegated report_presets replace only the granted space selection, preserve other spaces, reject foreign-space IDs and use the same account ETag.',
        tags: ['preferences'],
        headers: PreconditionHeadersSchema,
        body: UpdatePreferencesRequestSchema,
        response: {
          200: taggedResponse(PreferencesSchema),
          ...problemResponses(400, 401, 403, 412, 428),
        },
      },
    },
    async (request, reply) => {
      const owner = actorOf(request, reply);
      if (owner === undefined) {
        return reply;
      }
      const precondition = readPrecondition(request.headers['if-match']);
      if (precondition.kind === 'absent') {
        return sendProblem(reply, 428, 'precondition_required');
      }
      if (precondition.kind === 'unusable') {
        return sendProblem(reply, 412, 'precondition_failed');
      }

      let presets = request.body.report_presets;
      const grant = delegation(request)?.principal;
      const grantedSpace = grant?.financialSpaceId;
      const presetsOnly = grant !== undefined && !grant.accountSettingsWrite;
      if (
        presetsOnly &&
        (presets === undefined ||
          Object.keys(request.body).some(
            (field) => field !== 'ui_locale' && field !== 'report_presets',
          ))
      )
        return sendProblem(reply, 403, 'insufficient_scope');
      if (presets !== undefined && grantedSpace) {
        if (presets.some((preset) => preset.space_id !== grantedSpace))
          return sendProblem(reply, 403, 'insufficient_scope');
        const current = await preferences.read(owner.userId);
        if (current.version !== precondition.version)
          return sendProblem(reply, 412, 'precondition_failed');
        if (presetsOnly && request.body.ui_locale !== current.uiLocale)
          return sendProblem(reply, 403, 'insufficient_scope');
        const foreign = (current.reportPresets ?? []).filter(
          (preset) => preset.space_id !== grantedSpace,
        );
        if (presets.some((preset) => foreign.some((other) => other.id === preset.id)))
          return sendProblem(reply, 403, 'insufficient_scope');
        presets = [...foreign, ...presets];
      }
      if (
        presets &&
        (presets.length > 30 ||
          new Set(presets.map((preset) => preset.id)).size !== presets.length ||
          presets.some(
            (preset) =>
              !preset.name.trim() ||
              preset.name.includes('\u0000') ||
              /[\p{Cs}]/u.test(preset.name) ||
              (preset.filters.option_id && !preset.filters.field_id) ||
              (preset.filters.from &&
                preset.filters.to &&
                preset.filters.from > preset.filters.to) ||
              (preset.settings?.comparison === 'custom' &&
                (!preset.settings.compare_from ||
                  !preset.settings.compare_to ||
                  preset.settings.compare_from > preset.settings.compare_to)),
          ))
      )
        return sendProblem(reply, 400, 'validation_failed');
      const outcome = await preferences.write(
        owner.userId,
        request.body.ui_locale,
        precondition.version,
        request.body.transaction_itemization,
        {
          ...(request.body.budget_baseline === undefined
            ? {}
            : { budget_baseline: request.body.budget_baseline }),
          ...(request.body.fx_fees === undefined ? {} : { fx_fees: request.body.fx_fees }),
          ...(request.body.historical_rates === undefined
            ? {}
            : { historical_rates: request.body.historical_rates }),
          ...(request.body.category_appearance === undefined
            ? {}
            : { category_appearance: request.body.category_appearance }),
          ...(request.body.quick_undo === undefined ? {} : { quick_undo: request.body.quick_undo }),
          ...(request.body.journal_url_state === undefined
            ? {}
            : { journal_url_state: request.body.journal_url_state }),
        },
        presets,
        request.body.appearance,
      );
      if (!outcome.ok) {
        return sendProblem(reply, 412, 'precondition_failed');
      }
      reply.header('etag', versionTag(outcome.preferences.version));
      return {
        ui_locale: outcome.preferences.uiLocale,
        appearance: outcome.preferences.appearance ?? null,
        budget_baseline: outcome.preferences.budget_baseline ?? null,
        report_presets: (outcome.preferences.reportPresets ?? []).filter(
          (preset) => !grantedSpace || preset.space_id === grantedSpace,
        ),
        transaction_itemization: outcome.preferences.transactionItemization ?? false,
        historical_rates: outcome.preferences.historical_rates ?? false,
        fx_fees: outcome.preferences.fx_fees ?? false,
        category_appearance: outcome.preferences.category_appearance ?? false,
        quick_undo: outcome.preferences.quick_undo ?? false,
        journal_url_state: outcome.preferences.journal_url_state ?? false,
      };
    },
  );

  routes.get(
    '/spaces/:space_id/tags',
    {
      config: { bearerScopes: ['configuration:read'] },
      schema: {
        operationId: 'listTags',
        summary: 'List reusable tags in bounded identity pages.',
        description:
          'Requires configuration:read. Returns exact existing tag identities and names, bounded by count and encoded response bytes.',
        tags: ['categories'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        querystring: ReferencePageQuerySchema,
        response: {
          200: TagListSchema,
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) => {
      const page = {
        state: request.query.state,
        search: request.query.search,
        limit:
          request.query.limit === undefined
            ? LIMITS.list.maximumPageSize
            : Number.parseInt(request.query.limit, 10),
        ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
      };

      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes: ['configuration:read'],
        },
        (trx, principal) =>
          transactions.tagsInContext(trx, principal.ownerUserId, request.params.space_id, page),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      return authorized.value === undefined
        ? sendProblem(reply, 404, 'not_found')
        : authorized.value;
    },
  );

  routes.get(
    '/spaces/:space_id/categories',
    {
      config: { bearerScopes: ['configuration:read'] },
      schema: {
        operationId: 'listCategories',
        summary: 'List shared expense and income categories with optional parent identities.',
        description:
          'Accepts the owner session or a space-bound Bearer PAT with configuration:read. Categories are independent of asset identity and page by ascending UUID by default. Optional direction=expense|income applies before pagination and combines with state, search and parent filters. Optional order=manual uses display order then UUID; restart pagination after changing filters or reordering.',
        tags: ['categories'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        querystring: CategoryPageQuerySchema,
        response: {
          200: CategoryListSchema,
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) => {
      const page = {
        order: request.query.order,
        direction: request.query.direction,
        roots_only: request.query.roots_only,
        parent_id: request.query.parent_id,
        state: request.query.state,
        search: request.query.search,
        limit:
          request.query.limit === undefined
            ? LIMITS.list.maximumPageSize
            : Number.parseInt(request.query.limit, 10),
        ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
      };

      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes: ['configuration:read'],
        },
        (trx, principal) =>
          categories.listInContext(trx, principal.ownerUserId, request.params.space_id, page),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      return authorized.value === undefined
        ? sendProblem(reply, 404, 'not_found')
        : {
            categories: authorized.value.categories.map(categoryBody),
            next_cursor: authorized.value.nextCursor,
          };
    },
  );

  routes.post(
    '/spaces/:space_id/categories',
    {
      config: { bearerScopes: ['configuration:write'] },
      schema: {
        operationId: 'createCategory',
        summary: 'Create one reusable directional category in a tree of up to four levels.',
        description:
          'Accepts the owner session or a space-bound Bearer PAT with configuration:write. The category is independent of assets; hidden per-asset backing accounts are created only when needed.',
        tags: ['categories'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        headers: IdempotencyHeadersSchema,
        body: CreateCategoryRequestSchema,
        response: {
          201: Type.Ref(CategorySchema),
          ...problemResponses(400, 401, 403, 404, 422),
          409: retryAfterProblemResponse(),
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const requestFor = (actorId: string) => ({
        actorId,
        financialSpaceId: request.params.space_id,
        idempotencyKey: request.headers['idempotency-key'],
        name: body.name,
        direction: body.direction,
        ...(body.parent_id === undefined ? {} : { parentId: body.parent_id }),
        ...(body.icon === undefined ? {} : { icon: body.icon }),
        ...(body.color === undefined ? {} : { color: body.color }),
        ...(body.sort_order === undefined ? {} : { sort_order: body.sort_order }),
      });

      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes: ['configuration:write'],
        },
        (trx, principal) =>
          categories.createInContext(
            trx,
            requestFor(principal.ownerUserId),
            principal.authentication,
          ),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      const outcome: CreateCategoryOutcome = authorized.value;

      if (!outcome.ok) return sendCategoryFailure(reply, outcome.failure);
      reply.status(201);
      return categoryBody(outcome.result);
    },
  );

  for (const mode of ['preview', 'commit'] as const) {
    const batchCommand = Type.Object(
      { commands: Type.Array(JournalCorrectionCommandSchema, { minItems: 1, maxItems: 20 }) },
      { additionalProperties: false },
    );
    routes.post(
      `/spaces/:space_id/journal/corrections/batch/${mode}`,
      {
        config: { bearerScopes: ['transactions:read', 'transactions:write'] },
        schema: {
          operationId:
            mode === 'preview' ? 'previewJournalCorrectionBatch' : 'commitJournalCorrectionBatch',
          summary:
            mode === 'preview'
              ? 'Preview up to 20 corrections at one snapshot with combined balances.'
              : 'Atomically commit the approved correction batch.',
          description:
            'Requires transactions:read+write and configuration:write for new tags. All corrections succeed together or roll back. Preserve the command, receipt and idempotency key after uncertain delivery. Item before/after balances use the shared snapshot; balance_changes contains the combined result.',
          tags: ['transactions'],
          security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
          params: SpaceIdParamsSchema,
          ...(mode === 'commit' ? { headers: IdempotencyHeadersSchema } : {}),
          body:
            mode === 'preview'
              ? batchCommand
              : Type.Object(
                  {
                    command: batchCommand,
                    receipt: JournalCorrectionPreviewSchema.properties.receipt,
                  },
                  { additionalProperties: false },
                ),
          response: {
            200:
              mode === 'preview'
                ? Type.Object({
                    corrections: Type.Array(
                      Type.Omit(JournalCorrectionPreviewSchema, ['receipt', 'receipt_expires_at']),
                      { maxItems: 20 },
                    ),
                    balance_changes: Type.Array(
                      JournalCorrectionPreviewSchema.properties.balance_changes.items,
                      { maxItems: 80 },
                    ),
                    receipt: JournalCorrectionPreviewSchema.properties.receipt,
                    receipt_expires_at:
                      JournalCorrectionPreviewSchema.properties.receipt_expires_at,
                  })
                : Type.Object({
                    results: Type.Array(Type.Ref(CommitTransactionResultSchema), { maxItems: 20 }),
                  }),
            ...problemResponses(400, 401, 403, 404, 409, 422),
          },
        },
      },
      async (request, reply) => {
        const body = request.body as {
          commands?: JournalCorrectionBody[];
          command?: { commands: JournalCorrectionBody[] };
          receipt?: string;
        };
        const commands = (mode === 'preview' ? body.commands! : body.command!.commands).map(
          correctionCommand,
        );
        try {
          const outcome = await authorizeSpace(
            {
              request,
              financialSpaceId: request.params.space_id,
              requiredScopes: correctionScopes(commands),
            },
            (trx, principal) =>
              transactions.corrections.batchInContext(
                trx,
                {
                  actorId: principal.ownerUserId,
                  financialSpaceId: request.params.space_id,
                  commands,
                  receipt: body.receipt,
                  idempotencyKey: request.headers['idempotency-key'] as string | undefined,
                },
                principal.authentication,
              ),
          );
          if (!outcome.ok) return sendAuthorizationFailure(reply, request, outcome.failure);
          const result = outcome.value;
          if (result.kind === 'preview') {
            const { kind: _kind, ...value } = result;
            void _kind;
            return value;
          }
          return {
            results: result.results.map((item) => ({
              journal_entry_id: item.journalEntryId,
              journal_entry_revision_id: item.journalEntryRevisionId,
              ledger_version: item.ledgerVersion,
            })),
          };
        } catch (error) {
          if (error instanceof CorrectionBatchFailure)
            return sendCorrectionFailure(reply, error.failure);
          throw error;
        }
      },
    );
  }

  routes.post(
    '/spaces/:space_id/journal/corrections/preview',
    {
      config: { bearerScopes: ['transactions:read', 'transactions:write'] },
      schema: {
        operationId: 'previewJournalCorrection',
        summary: 'Preview an immutable journal correction with an expected revision.',
        description:
          'Requires transactions:read and transactions:write. Explicit new tag names also require configuration:write, including exact replay. Stable identity and import links remain unchanged. Only current non-deleted revisions affect finances.',
        tags: ['transactions'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        body: JournalCorrectionCommandSchema,
        response: {
          200: JournalCorrectionPreviewSchema,
          ...problemResponses(400, 401, 403, 404, 422),
          409: retryAfterProblemResponse(),
        },
      },
    },
    async (request, reply) => {
      const command = correctionCommand(request.body as JournalCorrectionBody);
      const requestFor = (actorId: string) => ({
        actorId,
        financialSpaceId: request.params.space_id,
        command,
      });

      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes: correctionScopes([command]),
        },
        (trx, principal) =>
          transactions.corrections.previewInContext(trx, requestFor(principal.ownerUserId)),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      const outcome: Awaited<ReturnType<JournalCorrectionsService['preview']>> = authorized.value;

      if (!outcome.ok) return sendCorrectionFailure(reply, outcome.failure);
      return outcome.result;
    },
  );

  routes.post(
    '/spaces/:space_id/journal/corrections/commit',
    {
      config: { bearerScopes: ['transactions:read', 'transactions:write'] },
      schema: {
        operationId: 'commitJournalCorrection',
        summary: 'Commit an immutable journal correction with an expected revision.',
        description:
          'Requires transactions:read and transactions:write. Explicit new tag names also require configuration:write, including exact replay. Stable identity and import links remain unchanged. Only current non-deleted revisions affect finances.',
        tags: ['transactions'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        headers: IdempotencyHeadersSchema,
        body: CommitJournalCorrectionSchema,
        response: {
          201: Type.Ref(CommitTransactionResultSchema),
          ...problemResponses(400, 401, 403, 404, 422),
          409: retryAfterProblemResponse(),
        },
      },
    },
    async (request, reply) => {
      const command = correctionCommand(request.body.command as JournalCorrectionBody);
      const requestFor = (actorId: string) => ({
        actorId,
        financialSpaceId: request.params.space_id,
        command,
        receipt: request.body.receipt,
        idempotencyKey: request.headers['idempotency-key'],
      });

      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes: correctionScopes([command]),
        },
        (trx, principal) =>
          transactions.corrections.commitInContext(
            trx,
            requestFor(principal.ownerUserId),
            principal.authentication,
          ),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      const outcome: Awaited<ReturnType<JournalCorrectionsService['commit']>> = authorized.value;

      if (!outcome.ok) return sendCorrectionFailure(reply, outcome.failure);
      reply.status(201);
      return {
        journal_entry_id: outcome.result.journalEntryId,
        journal_entry_revision_id: outcome.result.journalEntryRevisionId,
        ledger_version: outcome.result.ledgerVersion,
      };
    },
  );

  routes.get(
    '/spaces/:space_id/journal/:entry_id/history',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'listJournalHistory',
        summary: 'Read bounded complete immutable snapshots, newest first.',
        description:
          'Requires transactions:read. Returns up to 20 complete immutable revisions and a descending revision-number cursor, including posting-free deletions. The stable current revision identifies the expected revision for corrections; historical snapshots never contribute to current balances.',
        tags: ['transactions'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: JournalHistoryParamsSchema,
        querystring: JournalHistoryQuerySchema,
        response: { 200: JournalHistorySchema, ...problemResponses(400, 401, 403, 404) },
      },
    },
    async (request, reply) => {
      const page = {
        limit: request.query.limit ? Number(request.query.limit) : 20,
        ...(request.query.cursor ? { cursor: Number(request.query.cursor) } : {}),
      };
      if (page.cursor !== undefined && page.cursor > 2147483647)
        return sendProblem(reply, 400, 'validation_failed');

      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          replicaRead: 'financial',
          requiredScopes: ['transactions:read'],
        },
        (trx, principal) =>
          transactions.corrections.historyInContext(
            trx,
            principal.ownerUserId,
            request.params.space_id,
            request.params.entry_id,
            page,
          ),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      return authorized.value ?? sendProblem(reply, 404, 'not_found');
    },
  );

  routes.get(
    '/spaces/:space_id/journal',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'listJournal',
        summary: 'Read the unified bounded journal and scoped exact period totals.',
        description:
          'Requires transactions:read. Filters apply to all current posted logical operations before date/identity keyset paging (default 50, maximum 200). Opening/change/closing totals depend only on account and period; matching flow totals additionally honor every filter. Units remain separate; summary units have independent bounded pagination. Optional value_summary adds a complete default-currency valued_summary, independent of both cursors, using current reference rates and half-even conversion per account. Valued closing includes Money-group accounts only, or the explicitly selected account; valued income and expense preserve every existing flow filter. Missing nonzero quotes set valuation_complete=false. FX quantities never establish valuation prices. For either cursor, preserve the initial ledger_version and selection_version with unchanged filters; 412 means discard all collected pages and restart. Legacy cursor-only HTTP reads remain best effort and cannot establish completeness. MCP and the helper require both versions for continuation.',
        tags: ['transactions'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        querystring: JournalQuerySchema,
        response: {
          200: JournalListSchema,
          ...problemResponses(400, 401, 403, 404, 412),
        },
      },
    },
    async (request, reply) => {
      const page = {
        ...request.query,
        limit: request.query.limit === undefined ? 50 : Number.parseInt(request.query.limit, 10),
      };
      const { from: fromDate, to: toDate } = page;
      if (fromDate !== undefined && toDate !== undefined && fromDate > toDate)
        return sendProblem(reply, 400, 'validation_failed');
      const cursorDate = page.cursor?.slice(0, 10);
      for (const date of [fromDate, toDate, cursorDate]) {
        if (
          date !== undefined &&
          (date.startsWith('0000') ||
            !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
            new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)
        )
          return sendProblem(reply, 400, 'validation_failed');
      }

      try {
        const authorized = await authorizeSpace(
          {
            request,
            financialSpaceId: request.params.space_id,
            replicaRead: hasBudgetScope(page)
              ? undefined
              : page.value_summary
                ? 'market'
                : 'financial',
            requiredScopes: hasBudgetScope(page)
              ? ['transactions:read', 'budgets:read']
              : ['transactions:read'],
          },
          async (trx, principal) => {
            const journal = await transactions.journalInContext(
              trx,
              principal.ownerUserId,
              request.params.space_id,
              await prepareBudgetJournalQuery(
                trx,
                principal.ownerUserId,
                request.params.space_id,
                page,
                accountAccess,
              ),
            );
            if (!journal) return undefined;
            const valuation = page.value_summary
              ? await readValuation(trx, spaces, principal.ownerUserId, request.params.space_id)
              : undefined;
            return { journal, valuation };
          },
        );
        if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
        if (!authorized.value) return sendProblem(reply, 404, 'not_found');
        const { summary_positions, ...journal } = authorized.value.journal;
        if (!page.value_summary) return journal;
        // Reference network work starts only after the authorized snapshot commits.
        const valuation = await resolveValuation(authorized.value.valuation);
        if (!valuation || !summary_positions) return sendProblem(reply, 404, 'not_found');
        const summary = resolveJournalSummary(summary_positions, valuation, !!page.account_id);
        return { ...journal, valued_summary: { ...summary, asset: assetBody(summary.asset) } };
      } catch (error) {
        if (error instanceof ConfigurationFailure)
          return sendProblem(
            reply,
            error.code === 'precondition_failed' ? 412 : error.code === 'not_found' ? 404 : 400,
            error.code,
          );
        throw error;
      }
    },
  );

  routes.get(
    '/spaces/:space_id/transactions',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'listTransactions',
        summary: 'List current categorized transactions.',
        description:
          'Accepts the owner session or a space-bound Bearer PAT with transactions:read. Only current non-deleted posted revisions appear, newest committed first in version-checked pages; the cursor captures the snapshot and boundary, and a Ledger change returns 412 requiring a restart. An optional account_id applies before pagination.',
        tags: ['transactions'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        querystring: TransactionPageQuerySchema,
        response: {
          200: TransactionListSchema,
          ...problemResponses(400, 401, 403, 404, 412),
        },
      },
    },
    async (request, reply) => {
      try {
        const page = {
          limit:
            request.query.limit === undefined
              ? LIMITS.list.maximumPageSize
              : Number.parseInt(request.query.limit, 10),
          ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
          ...(request.query.account_id === undefined
            ? {}
            : { accountId: request.query.account_id }),
        };

        const authorized = await authorizeSpace(
          {
            request,
            financialSpaceId: request.params.space_id,
            replicaRead: 'financial',
            requiredScopes: ['transactions:read'],
          },
          (trx, principal) =>
            transactions.listInContext(trx, principal.ownerUserId, request.params.space_id, page),
        );
        if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
        return authorized.value === undefined
          ? sendProblem(reply, 404, 'not_found')
          : {
              transactions: authorized.value.transactions.map(currentTransactionBody),
              next_cursor: authorized.value.nextCursor,
            };
      } catch (error) {
        if (error instanceof ConfigurationFailure)
          return sendProblem(reply, error.code === 'precondition_failed' ? 412 : 400, error.code);
        throw error;
      }
    },
  );

  for (const itemized of [false, true]) {
    routes.post(
      `/spaces/:space_id/${itemized ? 'itemized-transactions' : 'transactions'}/preview`,
      {
        config: { bearerScopes: ['transactions:read', 'transactions:write'] },
        schema: {
          operationId: itemized ? 'previewItemizedTransaction' : 'previewTransaction',
          summary: 'Preview one categorized expense or income.',
          description:
            'Returns the exact balanced account and category legs plus the projected account balance without changing financial state. The opaque receipt binds the complete preview.',
          tags: ['transactions'],
          security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
          params: SpaceIdParamsSchema,
          body: Type.Ref(TransactionCommandSchema),
          response: {
            200: Type.Ref(itemized ? ItemizedTransactionPreviewSchema : TransactionPreviewSchema),
            ...problemResponses(400, 401, 403, 404, 409, 422),
          },
        },
      },
      async (request, reply) => {
        const body = request.body as TransactionCommandRequest;
        const command: TransactionCommand = {
          ...(body.items === undefined ? {} : { items: body.items }),
          direction: body.direction,
          accountId: body.account_id,
          categoryId: body.category_id,
          ...(body.merchant === undefined ? {} : { merchant: body.merchant }),
          ...(body.comment === undefined ? {} : { comment: body.comment }),
          ...(body.tags === undefined ? {} : { tags: body.tags }),
          ...(body.tag_ids === undefined ? {} : { tagIds: body.tag_ids }),
          ...(body.participant_id === undefined ? {} : { participantId: body.participant_id }),
          ...(body.custom_fields === undefined ? {} : { customFields: body.custom_fields }),
          amount: { assetId: body.amount.asset_id, quantity: body.amount.quantity },
          effectiveDate: body.effective_date,
        };
        if (!itemized && command.items?.length)
          return sendProblem(reply, 422, 'validation_failed', [
            { pointer: '/items', code: 'invalid' },
          ]);
        const requestFor = (actorId: string) => ({
          actorId,
          financialSpaceId: request.params.space_id,
          command,
        });

        const authorized = await authorizeSpace(
          {
            request,
            financialSpaceId: request.params.space_id,
            requiredScopes: [
              'transactions:read',
              'transactions:write',
              ...(command.tags?.length ? ['configuration:write' as const] : []),
            ],
          },
          (trx, principal) => transactions.previewInContext(trx, requestFor(principal.ownerUserId)),
        );
        if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
        const outcome: TransactionPreviewOutcome = authorized.value;

        return outcome.ok
          ? transactionPreviewBody(outcome.result)
          : sendTransactionFailure(reply, outcome.failure, '');
      },
    );

    routes.post(
      `/spaces/:space_id/${itemized ? 'itemized-transactions' : 'transactions'}/commit`,
      {
        config: { bearerScopes: ['transactions:read', 'transactions:write'] },
        schema: {
          operationId: itemized ? 'commitItemizedTransaction' : 'commitTransaction',
          summary: 'Commit one unchanged categorized transaction.',
          description:
            'Requires the unchanged preview command, its opaque receipt, and an idempotency key. The entry, immutable revision, balanced postings, audit, result, and outbox commit atomically.',
          tags: ['transactions'],
          security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
          params: SpaceIdParamsSchema,
          headers: IdempotencyHeadersSchema,
          body: CommitTransactionRequestSchema,
          response: {
            201: Type.Ref(CommitTransactionResultSchema),
            ...problemResponses(400, 401, 403, 404, 422),
            409: retryAfterProblemResponse(),
          },
        },
      },
      async (request, reply) => {
        const body = request.body as CommitTransactionBody;
        const command: TransactionCommand = {
          ...(body.command.items === undefined ? {} : { items: body.command.items }),
          direction: body.command.direction,
          accountId: body.command.account_id,
          categoryId: body.command.category_id,
          ...(body.command.merchant === undefined ? {} : { merchant: body.command.merchant }),
          ...(body.command.comment === undefined ? {} : { comment: body.command.comment }),
          ...(body.command.tags === undefined ? {} : { tags: body.command.tags }),
          ...(body.command.tag_ids === undefined ? {} : { tagIds: body.command.tag_ids }),
          ...(body.command.participant_id === undefined
            ? {}
            : { participantId: body.command.participant_id }),
          ...(body.command.custom_fields === undefined
            ? {}
            : { customFields: body.command.custom_fields }),
          amount: {
            assetId: body.command.amount.asset_id,
            quantity: body.command.amount.quantity,
          },
          effectiveDate: body.command.effective_date,
        };
        if (!itemized && command.items?.length)
          return sendProblem(reply, 422, 'validation_failed', [
            { pointer: '/items', code: 'invalid' },
          ]);
        const requestFor = (actorId: string) => ({
          actorId,
          financialSpaceId: request.params.space_id,
          command,
          idempotencyKey: request.headers['idempotency-key'],
          receipt: body.receipt,
        });

        const authorized = await authorizeSpace(
          {
            request,
            financialSpaceId: request.params.space_id,
            requiredScopes: [
              'transactions:read',
              'transactions:write',
              ...(command.tags?.length ? ['configuration:write' as const] : []),
            ],
          },
          (trx, principal) =>
            transactions.commitInContext(
              trx,
              requestFor(principal.ownerUserId),
              principal.authentication,
            ),
        );
        if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
        const outcome: CommitTransactionOutcome = authorized.value;

        if (!outcome.ok) return sendTransactionFailure(reply, outcome.failure, '/command');
        reply.status(201);
        return {
          journal_entry_id: outcome.result.journalEntryId,
          journal_entry_revision_id: outcome.result.journalEntryRevisionId,
          ledger_version: outcome.result.ledgerVersion,
        };
      },
    );
  }

  routes.get(
    '/spaces/:space_id/transfers',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'listTransfers',
        summary: 'List current transfers.',
        description:
          'Accepts the owner session or a space-bound Bearer PAT with transactions:read. Returns one stable current transfer per entry in deterministic ledger-version pages; account_id matches either side.',
        tags: ['transactions'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        querystring: TransferPageQuerySchema,
        response: { 200: TransferListSchema, ...problemResponses(400, 401, 403, 404, 412) },
      },
    },
    async (request, reply) => {
      try {
        const page = {
          limit:
            request.query.limit === undefined
              ? LIMITS.list.maximumPageSize
              : Number.parseInt(request.query.limit, 10),
          ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
          ...(request.query.account_id === undefined
            ? {}
            : { accountId: request.query.account_id }),
        };

        const authorized = await authorizeSpace(
          {
            request,
            financialSpaceId: request.params.space_id,
            replicaRead: 'financial',
            requiredScopes: ['transactions:read'],
          },
          (trx, principal) =>
            transfers.listInContext(trx, principal.ownerUserId, request.params.space_id, page),
        );
        if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
        return authorized.value === undefined
          ? sendProblem(reply, 404, 'not_found')
          : {
              transfers: authorized.value.transfers.map(currentTransferBody),
              next_cursor: authorized.value.nextCursor,
            };
      } catch (error) {
        if (error instanceof ConfigurationFailure)
          return sendProblem(reply, error.code === 'precondition_failed' ? 412 : 400, error.code);
        throw error;
      }
    },
  );

  for (const feeRoute of [false, true]) {
    routes.post(
      `/spaces/:space_id/${feeRoute ? 'fee-transfers' : 'transfers'}/preview`,
      {
        config: { bearerScopes: ['transactions:read', 'transactions:write'] },
        schema: {
          operationId: feeRoute ? 'previewFeeTransfer' : 'previewTransfer',
          summary: 'Preview one same-asset or FX transfer.',
          description:
            'Requires transactions:read and transactions:write. Returns every exact balanced leg, both projected balances and journal-local execution provenance without changing state.',
          tags: ['transactions'],
          security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
          params: SpaceIdParamsSchema,
          body: Type.Ref(TransferCommandSchema),
          response: {
            200: Type.Ref(feeRoute ? FeeTransferPreviewSchema : TransferPreviewSchema),
            ...problemResponses(400, 401, 403, 404, 409, 422),
          },
        },
      },
      async (request, reply) => {
        const body = request.body as TransferCommandRequest;
        if (!feeRoute && body.fee != null)
          return sendTransferFailure(reply, { kind: 'validation_failed', fields: ['fee'] }, '');
        const command: TransferCommand = {
          ...(body.fee === undefined ? {} : { fee: body.fee }),
          sourceAccountId: body.source_account_id,
          destinationAccountId: body.destination_account_id,
          ...(body.merchant === undefined ? {} : { merchant: body.merchant }),
          ...(body.comment === undefined ? {} : { comment: body.comment }),
          ...(body.tags === undefined ? {} : { tags: body.tags }),
          ...(body.tag_ids === undefined ? {} : { tagIds: body.tag_ids }),
          ...(body.participant_id === undefined ? {} : { participantId: body.participant_id }),
          ...(body.custom_fields === undefined ? {} : { customFields: body.custom_fields }),
          sourceAmount: {
            assetId: body.source_amount.asset_id,
            quantity: body.source_amount.quantity,
          },
          destinationAmount: {
            assetId: body.destination_amount.asset_id,
            quantity: body.destination_amount.quantity,
          },
          effectiveDate: body.effective_date,
        };
        const requestFor = (actorId: string) => ({
          actorId,
          financialSpaceId: request.params.space_id,
          command,
        });

        const authorized = await authorizeSpace(
          {
            request,
            financialSpaceId: request.params.space_id,
            requiredScopes: [
              'transactions:read',
              'transactions:write',
              ...(command.tags?.length ? ['configuration:write' as const] : []),
            ],
          },
          (trx, principal) => transfers.previewInContext(trx, requestFor(principal.ownerUserId)),
        );
        if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
        const outcome: TransferPreviewOutcome = authorized.value;

        return outcome.ok
          ? transferPreviewBody(outcome.result, feeRoute)
          : sendTransferFailure(reply, outcome.failure, '');
      },
    );

    routes.post(
      `/spaces/:space_id/${feeRoute ? 'fee-transfers' : 'transfers'}/commit`,
      {
        config: { bearerScopes: ['transactions:read', 'transactions:write'] },
        schema: {
          operationId: feeRoute ? 'commitFeeTransfer' : 'commitTransfer',
          summary: 'Commit one unchanged transfer.',
          description:
            'Requires transactions:read and transactions:write plus the unchanged preview receipt and an idempotency key. Transfer postings, FX provenance, result, audit and outbox commit atomically.',
          tags: ['transactions'],
          security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
          params: SpaceIdParamsSchema,
          headers: IdempotencyHeadersSchema,
          body: CommitTransferRequestSchema,
          response: {
            201: Type.Ref(CommitTransferResultSchema),
            ...problemResponses(400, 401, 403, 404, 422),
            409: retryAfterProblemResponse(),
          },
        },
      },
      async (request, reply) => {
        const body = request.body as CommitTransferBody;
        if (!feeRoute && body.command.fee != null)
          return sendTransferFailure(
            reply,
            { kind: 'validation_failed', fields: ['fee'] },
            '/command',
          );
        const command: TransferCommand = {
          ...(body.command.fee === undefined ? {} : { fee: body.command.fee }),
          sourceAccountId: body.command.source_account_id,
          destinationAccountId: body.command.destination_account_id,
          ...(body.command.merchant === undefined ? {} : { merchant: body.command.merchant }),
          ...(body.command.comment === undefined ? {} : { comment: body.command.comment }),
          ...(body.command.tags === undefined ? {} : { tags: body.command.tags }),
          ...(body.command.tag_ids === undefined ? {} : { tagIds: body.command.tag_ids }),
          ...(body.command.participant_id === undefined
            ? {}
            : { participantId: body.command.participant_id }),
          ...(body.command.custom_fields === undefined
            ? {}
            : { customFields: body.command.custom_fields }),
          sourceAmount: {
            assetId: body.command.source_amount.asset_id,
            quantity: body.command.source_amount.quantity,
          },
          destinationAmount: {
            assetId: body.command.destination_amount.asset_id,
            quantity: body.command.destination_amount.quantity,
          },
          effectiveDate: body.command.effective_date,
        };
        const requestFor = (actorId: string) => ({
          actorId,
          financialSpaceId: request.params.space_id,
          command,
          receipt: body.receipt,
          idempotencyKey: request.headers['idempotency-key'],
        });

        const authorized = await authorizeSpace(
          {
            request,
            financialSpaceId: request.params.space_id,
            requiredScopes: [
              'transactions:read',
              'transactions:write',
              ...(command.tags?.length ? ['configuration:write' as const] : []),
            ],
          },
          (trx, principal) =>
            transfers.commitInContext(
              trx,
              requestFor(principal.ownerUserId),
              principal.authentication,
            ),
        );
        if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
        const outcome: CommitTransferOutcome = authorized.value;

        if (!outcome.ok) return sendTransferFailure(reply, outcome.failure, '/command');
        reply.status(201);
        return {
          journal_entry_id: outcome.result.journalEntryId,
          journal_entry_revision_id: outcome.result.journalEntryRevisionId,
          ledger_version: outcome.result.ledgerVersion,
        };
      },
    );
  }

  routes.get(
    '/spaces/:space_id/overview',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'getOverview',
        summary: 'Read a truthful version-pinned financial overview.',
        description:
          'Requires transactions:read. Reports exact user asset/liability positions, the reporting-asset known subtotal, explicit nonzero foreign unvalued positions, and bounded recent current activity from one ledger version.',
        tags: ['transactions'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        querystring: OverviewQuerySchema,
        response: { 200: Type.Ref(OverviewSchema), ...problemResponses(400, 401, 403, 404) },
      },
    },
    async (request, reply) => {
      const options = {
        activityLimit:
          request.query.activity_limit === undefined
            ? 20
            : Number.parseInt(request.query.activity_limit, 10),
      };

      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          replicaRead: 'financial',
          requiredScopes: ['transactions:read'],
        },
        (trx, principal) =>
          overview.readInContext(trx, principal.ownerUserId, request.params.space_id, options),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      return authorized.value === undefined
        ? sendProblem(reply, 404, 'not_found')
        : overviewBody(authorized.value);
    },
  );

  routes.get(
    '/spaces/:space_id/accounts',
    {
      config: { bearerScopes: ['accounts:read'] },
      schema: {
        operationId: 'listAccounts',
        summary: 'List exact accounts in one financial space.',
        description:
          'Accepts the owner session or a space-bound Bearer PAT with accounts:read. Returns one row per account in stable ascending UUID pages by default. Optional order=usage additionally requires transactions:read and sorts favorites first, then current posted non-opening operation frequency over the last 30 days by confirmation time, then case-insensitive name and UUID. Sorting applies before pagination; restart after account or history changes. next_cursor is null on the final page.',
        tags: ['accounts'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        querystring: Type.Object(
          {
            ...AccountPageQuerySchema.properties,
            state: Type.Optional(Type.Union([Type.Literal('active'), Type.Literal('archived')])),
            search: Type.Optional(Type.String({ maxLength: 120 })),
            account_group: Type.Optional(AccountGroupSchema),
            group_name: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
            favorite: Type.Optional(Type.Union([Type.Literal('true'), Type.Literal('false')])),
            order: Type.Optional(Type.Literal('usage')),
          },
          { additionalProperties: false },
        ),
        response: { 200: AccountListSchema, ...problemResponses(400, 401, 403, 404) },
      },
    },
    async (request, reply) => {
      const limit =
        request.query.limit === undefined
          ? LIMITS.list.maximumPageSize
          : Number.parseInt(request.query.limit, 10);
      const pageRequest = {
        order: request.query.order,
        state: request.query.state,
        search: request.query.search,
        groupName: request.query.group_name,
        accountGroup: request.query.account_group,
        favorite:
          request.query.favorite === undefined ? undefined : request.query.favorite === 'true',
        limit,
        ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
      };

      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes:
            request.query.order === 'usage'
              ? ['accounts:read', 'transactions:read']
              : ['accounts:read'],
        },
        (trx, principal) =>
          accounts.listInContext(trx, principal.ownerUserId, request.params.space_id, pageRequest),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      if (authorized.value === undefined) {
        return sendProblem(reply, 404, 'not_found');
      }
      return {
        accounts: authorized.value.accounts.map(accountBody),
        next_cursor: authorized.value.nextCursor,
      };
    },
  );

  routes.get(
    '/spaces',
    {
      schema: {
        operationId: 'listSpaces',
        summary: 'List the financial spaces this owner belongs to.',
        description:
          'Empty until onboarding creates one. Pages are read forward with `cursor`; `next_cursor` is null on the last page.',
        tags: ['spaces'],
        querystring: SpacePageQuerySchema,
        response: { 200: SpaceListSchema, ...problemResponses(400, 401) },
      },
    },
    async (request, reply) => {
      const owner = actorOf(request, reply);
      if (owner === undefined) {
        return reply;
      }
      const selected = delegation(request);
      if (selected) {
        const space = await spaces.readInContext(selected.trx, selected.principal.financialSpaceId);
        return { spaces: space ? [spaceBody(space)] : [], next_cursor: null };
      }
      const demo = demoRequests.get(request);
      if (demo) {
        const space = await spaces.readForActor(owner.userId, demo.spaceId);
        return { spaces: space ? [spaceBody(space)] : [], next_cursor: null };
      }
      // The bounds are the schema's; by the time a value arrives here it is one of them.
      const limit =
        request.query.limit === undefined
          ? LIMITS.list.maximumPageSize
          : Number.parseInt(request.query.limit, 10);
      const page = await spaces.listForActor(owner.userId, {
        limit,
        ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
      });
      return { spaces: page.spaces.map(spaceBody), next_cursor: page.nextCursor };
    },
  );

  routes.post(
    '/spaces',
    {
      schema: {
        operationId: 'createSpace',
        summary: 'Create the instance’s financial space.',
        description:
          'The timezone, the base fiat reporting asset, and the default locale are chosen independently. A second active space is refused.',
        tags: ['spaces'],
        body: CreateSpaceRequestSchema,
        response: {
          201: Type.Ref(SpaceSchema),
          ...problemResponses(400, 401, 403, 409, 422),
        },
      },
    },
    async (request, reply) => {
      const owner = actorOf(request, reply);
      if (owner === undefined) {
        return reply;
      }
      const outcome = await spaces.create({
        userId: owner.userId,
        name: request.body.name,
        timezone: request.body.timezone,
        defaultLocale: request.body.default_locale,
        baseAssetCode: request.body.base_asset.code,
      });

      if (!outcome.ok) {
        if (outcome.failure.kind === 'space_exists') {
          return sendProblem(reply, 409, 'space_exists');
        }
        return sendProblem(
          reply,
          422,
          'validation_failed',
          spaceFieldPointers(outcome.failure.fields),
        );
      }

      reply.status(201);
      return spaceBody(outcome.space);
    },
  );

  const accountPlugins = pluginPreferences ?? createPluginPreferencesService(db);
  pluginSettingsRoutes(
    server,
    installed,
    accountPlugins,
    pluginAuth.owner,
    billing,
    accountAccess,
    pluginAuth.administrator,
  );
  registerPluginHost(server, installed, accountPlugins, pluginOptions, pluginAuth);

  routes.get(
    '/spaces/:space_id/personal-access-tokens',
    {
      schema: {
        operationId: 'listPersonalAccessTokens',
        summary: 'List personal access token metadata for one owned space.',
        description:
          'Never returns a raw credential or its stored digest. Pages are read forward with `cursor`; `next_cursor` is null on the last page.',
        tags: ['personal access tokens'],
        security: [{ sessionCookie: [] }],
        params: SpaceIdParamsSchema,
        querystring: PersonalAccessTokenPageQuerySchema,
        response: {
          200: PersonalAccessTokenListSchema,
          ...problemResponses(400, 401, 404),
        },
      },
    },
    async (request, reply) => {
      const owner = actorOf(request, reply);
      if (owner === undefined) return reply;
      const limit =
        request.query.limit === undefined
          ? LIMITS.list.maximumPageSize
          : Number.parseInt(request.query.limit, 10);
      const outcome = await personalAccessTokens.list({
        actorId: owner.userId,
        financialSpaceId: request.params.space_id,
        limit,
        ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
      });
      return outcome.ok
        ? {
            personal_access_tokens: outcome.tokens.map(personalAccessTokenBody),
            next_cursor: outcome.nextCursor,
          }
        : sendProblem(reply, 404, 'not_found');
    },
  );

  routes.post(
    '/spaces/:space_id/personal-access-tokens',
    {
      schema: {
        operationId: 'issuePersonalAccessToken',
        summary: 'Issue a personal access token for one owned space.',
        description:
          'Requires an active authenticated session. The opaque credential appears only in this response.',
        tags: ['personal access tokens'],
        security: [{ sessionCookie: [] }],
        params: SpaceIdParamsSchema,
        body: IssuePersonalAccessTokenRequestSchema,
        response: {
          201: IssuedPersonalAccessTokenSchema,
          ...problemResponses(400, 401, 403, 404, 422),
        },
      },
    },
    async (request, reply) => {
      const owner = ownerOf(request, reply);
      if (owner === undefined) return reply;
      const outcome = await personalAccessTokens.issue({
        actorId: owner.userId,
        sessionId: owner.sessionId,
        financialSpaceId: request.params.space_id,
        scopes: request.body.scopes,
        expiresAt:
          request.body.expires_at === undefined ? undefined : new Date(request.body.expires_at),
        correlationId: request.id,
      });
      if (!outcome.ok) {
        if (outcome.failure.kind === 'not_found') {
          return sendProblem(reply, 404, 'not_found');
        }
        if (outcome.failure.kind === 'authentication_required') {
          return sendProblem(reply, 401, 'authentication_required');
        }
        return sendProblem(
          reply,
          422,
          'validation_failed',
          outcome.failure.fields.map((field) => ({ pointer: `/${field}`, code: 'invalid' })),
        );
      }
      reply.status(201);
      return {
        token: outcome.token.credential,
        personal_access_token: personalAccessTokenBody(outcome.token.metadata),
      };
    },
  );

  routes.delete(
    '/spaces/:space_id/personal-access-tokens/:token_id',
    {
      schema: {
        operationId: 'revokePersonalAccessToken',
        summary: 'Revoke one personal access token in an owned space.',
        description:
          'Requires an active authenticated session. Repeating a revoke returns not found.',
        tags: ['personal access tokens'],
        security: [{ sessionCookie: [] }],
        params: PersonalAccessTokenIdParamsSchema,
        response: { 204: Type.Null(), ...problemResponses(400, 401, 403, 404) },
      },
    },
    async (request, reply) => {
      const owner = ownerOf(request, reply);
      if (owner === undefined) return reply;
      const outcome = await personalAccessTokens.revoke({
        actorId: owner.userId,
        sessionId: owner.sessionId,
        financialSpaceId: request.params.space_id,
        tokenId: request.params.token_id,
        correlationId: request.id,
      });
      if (!outcome.ok) {
        return outcome.failure.kind === 'authentication_required'
          ? sendProblem(reply, 401, 'authentication_required')
          : sendProblem(reply, 404, 'not_found');
      }
      return reply.status(204).send(null);
    },
  );

  routes.get(
    '/spaces/:space_id',
    {
      config: { bearerScopes: ['space:read'] },
      schema: {
        operationId: 'getSpace',
        summary: 'Read one financial space.',
        description:
          'Accepts the owner session cookie or a space-bound Bearer PAT with space:read. Carries the strong entity tag a settings change must present as its precondition.',
        tags: ['spaces'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        response: {
          200: taggedResponse(Type.Ref(SpaceSchema)),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) => {
      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes: ['space:read'],
        },
        (trx) => spaces.readInContext(trx, request.params.space_id),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      if (authorized.value === undefined) {
        return sendProblem(reply, 404, 'not_found');
      }
      reply.header('etag', versionTag(authorized.value.version));
      return spaceBody(authorized.value);
    },
  );

  routes.post(
    '/spaces/:space_id/accounts',
    {
      config: { bearerScopes: ['accounts:write'] },
      schema: {
        operationId: 'createAccount',
        summary: 'Create one exact account.',
        description:
          'Accepts the owner session or a space-bound Bearer PAT with accounts:write. Creates one allowed generic, cash, or bank account under the debit-positive single-asset contract. Set service_id to create the account directly in an active service. Direct service placement or an inline asset definition additionally requires configuration:write for a Bearer PAT.',
        tags: ['accounts'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: SpaceIdParamsSchema,
        headers: IdempotencyHeadersSchema,
        body: CreateAccountRequestSchema,
        response: {
          201: Type.Ref(CreateAccountResultSchema),
          ...problemResponses(400, 401, 403, 404, 422),
          409: retryAfterProblemResponse(),
        },
      },
    },
    async (request, reply) => {
      const commandFor = (actorId: string): CreateAccountCommand => ({
        ...(request.body.service_id === undefined ? {} : { serviceId: request.body.service_id }),
        actorId,
        financialSpaceId: request.params.space_id,
        idempotencyKey: request.headers['idempotency-key'],
        name: request.body.name,
        accountType: request.body.account_type,
        accountGroup: request.body.account_group,
        accountingRole: request.body.accounting_role,
        assetPolicy: {
          kind: request.body.asset_policy.kind,
          asset:
            'id' in request.body.asset_policy.asset
              ? { id: request.body.asset_policy.asset.id }
              : {
                  code: request.body.asset_policy.asset.code,
                  kind: request.body.asset_policy.asset.kind,
                  decimalPlaces: request.body.asset_policy.asset.decimal_places,
                  displayPrecision: request.body.asset_policy.asset.display_precision,
                  network: request.body.asset_policy.asset.network,
                  contractAddress: request.body.asset_policy.asset.contract_address,
                },
        },
      });

      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes:
            !request.body.service_id && 'id' in request.body.asset_policy.asset
              ? ['accounts:write']
              : ['accounts:write', 'configuration:write'],
        },
        (trx, principal) =>
          accounts.createInContext(
            trx,
            commandFor(principal.ownerUserId),
            principal.authentication,
          ),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      const accountOutcome: CreateAccountOutcome = authorized.value;

      if (!accountOutcome.ok) {
        if (accountOutcome.failure.kind === 'not_found') {
          return sendProblem(reply, 404, 'not_found');
        }
        if (accountOutcome.failure.kind === 'idempotency_conflict') {
          return sendProblem(reply, 409, 'idempotency_conflict');
        }
        if (accountOutcome.failure.kind === 'idempotency_in_progress') {
          reply.header(
            'retry-after',
            String(Math.max(1, Math.ceil(LIMITS.idempotencyWaitMilliseconds / 1_000))),
          );
          return sendProblem(reply, 409, 'idempotency_in_progress');
        }
        return sendProblem(
          reply,
          422,
          'validation_failed',
          accountFieldPointers(accountOutcome.failure.fields),
        );
      }
      reply.status(201);
      return { account_id: accountOutcome.result.accountId };
    },
  );

  routes.get(
    '/spaces/:space_id/accounts/:account_id',
    {
      config: { bearerScopes: ['accounts:read'] },
      schema: {
        operationId: 'getAccount',
        summary: 'Read one exact account.',
        description:
          'Accepts the owner session or a space-bound Bearer PAT with accounts:read. Absent and cross-space accounts are indistinguishable.',
        tags: ['accounts'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: AccountIdParamsSchema,
        response: { 200: Type.Ref(AccountSchema), ...problemResponses(400, 401, 403, 404) },
      },
    },
    async (request, reply) => {
      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes: ['accounts:read'],
        },
        (trx, principal) =>
          accounts.readInContext(
            trx,
            principal.ownerUserId,
            request.params.space_id,
            request.params.account_id,
          ),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      return authorized.value === undefined
        ? sendProblem(reply, 404, 'not_found')
        : accountBody(authorized.value);
    },
  );

  routes.get(
    '/spaces/:space_id/accounts/:account_id/balance',
    {
      config: { bearerScopes: ['transactions:read'] },
      schema: {
        operationId: 'getAccountBalance',
        summary: 'Read one account’s exact current balance.',
        description:
          'Accepts the owner session or a space-bound Bearer PAT with transactions:read. Returns debit-positive and account-natural quantities without storing a mutable balance.',
        tags: ['accounts'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: AccountIdParamsSchema,
        response: {
          200: Type.Ref(AccountBalanceSchema),
          ...problemResponses(400, 401, 403, 404),
        },
      },
    },
    async (request, reply) => {
      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes: ['transactions:read'],
        },
        (trx, principal) =>
          openings.getBalanceInContext(
            trx,
            principal.ownerUserId,
            request.params.space_id,
            request.params.account_id,
          ),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      const balance: AccountBalance | undefined = authorized.value;

      return balance === undefined
        ? sendProblem(reply, 404, 'not_found')
        : accountBalanceBody(balance);
    },
  );

  routes.post(
    '/spaces/:space_id/accounts/:account_id/opening/preview',
    {
      config: { bearerScopes: ['transactions:read', 'transactions:write'] },
      schema: {
        operationId: 'previewAccountOpening',
        summary: 'Preview one optional account opening.',
        description:
          'Accepts the owner session or a space-bound Bearer PAT with transactions:read and transactions:write. Returns complete balanced consequences without a financial write; a nonzero preview carries a short-lived opaque receipt.',
        tags: ['accounts'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: AccountIdParamsSchema,
        body: Type.Ref(AccountOpeningCommandSchema),
        response: {
          200: Type.Ref(AccountOpeningPreviewSchema),
          ...problemResponses(400, 401, 403, 404, 409, 422),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as AccountOpeningCommandRequest;
      const requestFor = (actorId: string) => ({
        actorId,
        financialSpaceId: request.params.space_id,
        accountId: request.params.account_id,
        command: {
          amount: {
            assetId: body.amount.asset_id,
            quantity: body.amount.quantity,
          },
          effectiveDate: body.effective_date,
          ...(body.expected_revision_id ? { expectedRevisionId: body.expected_revision_id } : {}),
        },
      });

      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes: ['transactions:read', 'transactions:write'],
        },
        (trx, principal) => openings.previewInContext(trx, requestFor(principal.ownerUserId)),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      const outcome: OpeningPreviewOutcome = authorized.value;

      return outcome.ok
        ? openingPreviewBody(outcome.result)
        : sendOpeningFailure(reply, outcome.failure, '');
    },
  );

  routes.post(
    '/spaces/:space_id/accounts/:account_id/opening/commit',
    {
      config: { bearerScopes: ['transactions:read', 'transactions:write'] },
      schema: {
        operationId: 'commitAccountOpening',
        summary: 'Commit a previewed account opening or revision.',
        description:
          'Accepts the owner session or a space-bound Bearer PAT with transactions:read and transactions:write. Requires the unchanged preview command, its opaque receipt, and an idempotency key.',
        tags: ['accounts'],
        security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
        params: AccountIdParamsSchema,
        headers: IdempotencyHeadersSchema,
        body: CommitAccountOpeningRequestSchema,
        response: {
          201: Type.Ref(CommitAccountOpeningResultSchema),
          ...problemResponses(400, 401, 403, 404, 422),
          409: retryAfterProblemResponse(),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as CommitAccountOpeningRequest;
      const requestFor = (actorId: string) => ({
        actorId,
        financialSpaceId: request.params.space_id,
        accountId: request.params.account_id,
        idempotencyKey: request.headers['idempotency-key'],
        receipt: body.receipt,
        command: {
          amount: {
            assetId: body.command.amount.asset_id,
            quantity: body.command.amount.quantity,
          },
          effectiveDate: body.command.effective_date,
          ...(body.command.expected_revision_id
            ? { expectedRevisionId: body.command.expected_revision_id }
            : {}),
        },
      });

      const authorized = await authorizeSpace(
        {
          request,
          financialSpaceId: request.params.space_id,
          requiredScopes: ['transactions:read', 'transactions:write'],
        },
        (trx, principal) =>
          openings.commitInContext(
            trx,
            requestFor(principal.ownerUserId),
            principal.authentication,
          ),
      );
      if (!authorized.ok) return sendAuthorizationFailure(reply, request, authorized.failure);
      const outcome: CommitOpeningOutcome = authorized.value;

      if (!outcome.ok) {
        return sendOpeningFailure(reply, outcome.failure, '/command');
      }
      reply.status(201);
      return {
        journal_entry_id: outcome.result.journalEntryId,
        journal_entry_revision_id: outcome.result.journalEntryRevisionId,
        ledger_version: outcome.result.ledgerVersion,
      };
    },
  );

  routes.patch(
    '/spaces/:space_id',
    {
      schema: {
        operationId: 'updateSpaceSettings',
        summary: 'Change a space’s name, timezone, default locale or base reporting currency.',
        description:
          'Requires If-Match with the space’s current entity tag. Each setting is independent of the others and of the interface language.',
        tags: ['spaces'],
        params: SpaceIdParamsSchema,
        headers: PreconditionHeadersSchema,
        body: UpdateSpaceRequestSchema,
        response: {
          200: taggedResponse(Type.Ref(SpaceSchema)),
          ...problemResponses(400, 401, 403, 404, 412, 422, 428),
        },
      },
    },
    async (request, reply) => {
      const owner = actorOf(request, reply);
      if (owner === undefined) {
        return reply;
      }
      const precondition = readPrecondition(request.headers['if-match']);
      if (precondition.kind === 'absent') {
        return sendProblem(reply, 428, 'precondition_required');
      }
      if (precondition.kind === 'unusable') {
        return sendProblem(reply, 412, 'precondition_failed');
      }

      const outcome = await spaces.updateSettings({
        userId: owner.userId,
        spaceId: request.params.space_id,
        expectedVersion: precondition.version,
        baseAssetId: request.body.base_asset_id,
        name: request.body.name,
        timezone: request.body.timezone,
        defaultLocale: request.body.default_locale,
      });

      if (!outcome.ok) {
        if (outcome.failure.kind === 'not_found') {
          return sendProblem(reply, 404, 'not_found');
        }
        if (outcome.failure.kind === 'precondition_failed') {
          return sendProblem(reply, 412, 'precondition_failed');
        }
        return sendProblem(
          reply,
          422,
          'validation_failed',
          spaceFieldPointers(outcome.failure.fields),
        );
      }

      reply.header('etag', versionTag(outcome.space.version));
      return spaceBody(outcome.space);
    },
  );

  coreFinancialRoutes(server, {
    db,
    readReplica,
    pluginAccess: accountAccess,
    spaces,
    overview,
    personalAccessTokens,
    owner: (request) => delegatedActor(request) ?? resolvedSessions.get(request)?.userId,
    bearer: (request) => presentedBearers.get(request),
  });
  personalSetupRoutes(server, {
    accounts,
    openings,
    db,
    spaces,
    personalAccessTokens,
    owner: (request) => delegatedActor(request) ?? resolvedSessions.get(request)?.userId,
    bearer: (request) => presentedBearers.get(request),
  });
  done();
}

function respondToLoginFailure(reply: FastifyReply, failure: LoginFailure): FastifyReply {
  if (failure.kind === 'rate_limited') {
    reply.header('retry-after', String(failure.retryAfterSeconds));
    return sendProblem(reply, 429, 'login_rate_limited');
  }
  return sendProblem(reply, 401, 'authentication_failed');
}
