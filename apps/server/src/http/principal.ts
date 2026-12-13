import type { AiPrincipal } from '../access/ai-connections.js';
import { enrollSpaceMarketAssets } from '../assets/market-repository.js';
import type { ReadReplica } from '../read-replica.js';
import { delegation } from '../access/delegation.js';
import { armImportTransactionDeadline } from '../ingestion/promotion-budget.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Kysely, Transaction } from 'kysely';
import type { PatScope } from '../access/personal-access-token.js';
import type {
  PatAuthorizationFailure,
  PersonalAccessTokensService,
} from '../access/personal-access-tokens.js';
import type { SpacesService } from '../access/spaces.js';
import type { DatabaseSchema } from '../database.js';
import type { AccountAuthentication } from '../ledger/accounts.js';
import { withTenantContext } from '../tenancy.js';
import { SESSION_COOKIE } from './cookies.js';
import { sendProblem } from './problem.js';
import { demoRequests } from './demo-policy.js';

export interface SpacePrincipal {
  readonly ownerUserId: string;
  readonly authentication: AccountAuthentication;
  readonly allows: (scope: PatScope) => boolean;
}
export function delegatedSpacePrincipal(principal: AiPrincipal): SpacePrincipal {
  return {
    ownerUserId: principal.actorId,
    allows: principal.pat?.allows ?? ((scope) => scope.endsWith(':read') || principal.canWrite),
    authentication: principal.pat
      ? {
          mechanism: 'personal_access_token',
          personalAccessTokenId: principal.pat.personalAccessTokenId,
        }
      : { mechanism: 'oauth_connection', aiConnectionId: principal.connectionId },
  };
}

export interface PrincipalOptions {
  readonly db: Kysely<DatabaseSchema>;
  readonly readReplica?: ReadReplica | undefined;
  readonly spaces: Pick<SpacesService, 'isMember'>;
  readonly personalAccessTokens: PersonalAccessTokensService;
  owner(request: FastifyRequest): string | undefined;
  bearer(request: FastifyRequest): string | undefined;
}
type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: PatAuthorizationFailure };

/** Authorization and action share a tenant transaction; no cached authority escapes it. */
export function createSpaceAuthorizer(options: PrincipalOptions) {
  return async function authorize<T>(
    command: {
      request: FastifyRequest;
      financialSpaceId: string;
      requiredScopes: readonly PatScope[];
      promotionDeadline?: number | undefined;
      replicaRead?: 'financial' | 'market' | undefined;
    },
    action: (trx: Transaction<DatabaseSchema>, principal: SpacePrincipal) => Promise<T>,
  ): Promise<Outcome<T>> {
    const delegated = delegation(command.request);
    if (delegated) {
      const { principal, trx } = delegated;
      if (command.financialSpaceId !== principal.financialSpaceId)
        return { ok: false, failure: { kind: 'not_found' } };
      const actor = delegatedSpacePrincipal(principal);
      if (!command.requiredScopes.every(actor.allows))
        return { ok: false, failure: { kind: 'insufficient_scope' } };
      if (command.promotionDeadline !== undefined)
        await armImportTransactionDeadline(trx, command.promotionDeadline);
      return {
        ok: true,
        value: await action(trx, actor),
      };
    }
    const bearer = options.bearer(command.request);
    if (bearer !== undefined) {
      return options.personalAccessTokens.authorize(
        { ...command, credential: bearer },
        (trx, principal) =>
          action(trx, {
            ownerUserId: principal.ownerUserId,
            allows: principal.allows,
            authentication: {
              mechanism: 'personal_access_token',
              personalAccessTokenId: principal.personalAccessTokenId,
            },
          }),
      );
    }
    const actorId = options.owner(command.request);
    if (!actorId) return { ok: false, failure: { kind: 'invalid_credential' } };
    const readOnly = demoRequests.has(command.request);
    const allows = (scope: PatScope) => !readOnly || scope.endsWith(':read');
    if (!command.requiredScopes.every(allows))
      return { ok: false, failure: { kind: 'insufficient_scope' } };
    return withTenantContext(
      options.db,
      {
        actorId,
        readOnly,
        financialSpaceId: command.financialSpaceId,
        promotionDeadline: command.promotionDeadline,
      },
      async (trx) => {
        if (!(await options.spaces.isMember(trx, actorId, command.financialSpaceId)))
          return { ok: false, failure: { kind: 'not_found' } };
        const principal: SpacePrincipal = {
          ownerUserId: actorId,
          authentication: { mechanism: 'owner_session' },
          allows,
        };
        const run = (data: Transaction<DatabaseSchema>) => action(data, principal);
        if (options.readReplica && command.replicaRead && command.request.method === 'GET') {
          if (!readOnly && command.replicaRead === 'market')
            await enrollSpaceMarketAssets(trx, command.financialSpaceId);
          return {
            ok: true,
            value: await options.readReplica.read(
              trx,
              { actorId, financialSpaceId: command.financialSpaceId },
              run,
            ),
          };
        }
        return { ok: true, value: await run(trx) };
      },
    );
  };
}

export function sendAuthorizationFailure(
  reply: FastifyReply,
  request: FastifyRequest,
  failure: PatAuthorizationFailure,
) {
  if (failure.kind === 'not_found') return sendProblem(reply, 404, 'not_found');
  if (failure.kind === 'insufficient_scope') return sendProblem(reply, 403, 'insufficient_scope');
  const challenge =
    request.headers.authorization !== undefined
      ? 'Bearer'
      : request.cookies[SESSION_COOKIE] === undefined
        ? 'Session, Bearer'
        : 'Session';
  return sendProblem(reply, 401, 'authentication_required', undefined, challenge);
}
