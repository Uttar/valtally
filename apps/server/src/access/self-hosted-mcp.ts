// tenancy-family: foundation
import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { McpIdentity } from '../../identity-provider.js';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from './spaces.js';
import {
  AiConnectionFailure,
  createAiConnections,
  type AiConnectionProvider,
  type AiConnections,
} from './ai-connections.js';
import { createMcpOAuth, type McpOAuth } from './mcp-oauth.js';
import { PAT_SCOPES, parsePatCredential } from './personal-access-token.js';
import type { PersonalAccessTokensService } from './personal-access-tokens.js';

/** Local MCP is separate from browser identity: local login and bootstrap stay local. */
export function createSelfHostedMcp(
  db: Kysely<DatabaseSchema>,
  spaces: SpacesService,
  tokens: PersonalAccessTokensService,
  origin: string,
) {
  const credentials = new WeakMap<McpIdentity, string>();
  const provider: AiConnectionProvider = {
    local: true,
    issuer: origin,
    publicOrigin: origin,
    mcp: {
      resource: `${origin}/mcp`,
      clients: [
        { id: 'valtally-chatgpt', name: 'ChatGPT' },
        { id: 'valtally-claude', name: 'Claude' },
        { id: 'valtally-cli', name: 'Other compatible agents' },
      ],
      async verify(raw) {
        const parsed = parsePatCredential(raw);
        let identity: McpIdentity;
        if (parsed) {
          parsed.secret.fill(0);
          const result = await tokens.authorize(
            { credential: raw, financialSpaceId: parsed.spaceId, requiredScopes: ['space:read'] },
            (_trx, principal) =>
              Promise.resolve({
                issuer: origin,
                subject: principal.ownerUserId,
                clientId: 'valtally-cli',
                sessionId: principal.personalAccessTokenId,
                issuedAt: 0,
                expiresAt: Infinity,
                scopes: ['valtally.read'],
              }),
          );
          if (!result.ok)
            throw new AiConnectionFailure(
              result.failure.kind === 'insufficient_scope'
                ? 'insufficient_scope'
                : 'authentication_required',
            );
          identity = result.value;
        } else identity = await oauth.verifyAccess(raw);
        credentials.set(identity, raw);
        return identity;
      },
    },
  };
  const grants = createAiConnections(db, spaces, provider);
  const oauth: McpOAuth = createMcpOAuth(db, origin, grants);
  const authorize: AiConnections['authorize'] = async (identity, write, run) => {
    const raw = credentials.get(identity);
    if (!raw) throw new AiConnectionFailure('authentication_required');
    const parsed = parsePatCredential(raw);
    if (!parsed)
      return grants.authorize(identity, write, async (trx, principal) => {
        const credentialId = await oauth.checkAccess(
          trx,
          raw,
          principal.financialSpaceId,
          principal.connectionId,
        );
        return run(trx, { ...principal, credentialId });
      });
    parsed.secret.fill(0);
    const outcome = await tokens.authorize(
      { credential: raw, financialSpaceId: parsed.spaceId, requiredScopes: ['space:read'] },
      async (trx, pat) => {
        const local = await trx
          .selectFrom('users')
          .select('id')
          .where('id', '=', pat.ownerUserId)
          .where('identity_issuer', 'is', null)
          .executeTakeFirst();
        if (!local) throw new AiConnectionFailure('authentication_required');
        const canWrite = PAT_SCOPES.some((scope) => !scope.endsWith(':read') && pat.allows(scope));
        if (write && !canWrite) throw new AiConnectionFailure('insufficient_scope');
        // Each token owns a stable preview namespace. This row supplies no authority.
        await sql`select pg_advisory_xact_lock(hashtextextended(${`mcp_pat:${pat.personalAccessTokenId}`}, 0))`.execute(
          trx,
        );
        let connection = await trx
          .selectFrom('ai_connections')
          .select('id')
          .where('financial_space_id', '=', parsed.spaceId)
          .where('actor_id', '=', pat.ownerUserId)
          .where('personal_access_token_id', '=', pat.personalAccessTokenId)
          .executeTakeFirst();
        if (!connection)
          connection = await trx
            .insertInto('ai_connections')
            .values({
              id: randomUUID(),
              financial_space_id: parsed.spaceId,
              actor_id: pat.ownerUserId,
              client_id: 'valtally-cli',
              issuer: origin,
              can_write: false,
              personal_access_token_id: pat.personalAccessTokenId,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
        return run(trx, {
          actorId: pat.ownerUserId,
          financialSpaceId: parsed.spaceId,
          connectionId: connection.id,
          clientId: 'valtally-cli',
          canWrite,
          pat,
        });
      },
    );
    if (!outcome.ok)
      throw new AiConnectionFailure(
        outcome.failure.kind === 'insufficient_scope'
          ? 'insufficient_scope'
          : 'authentication_required',
      );
    return outcome.value;
  };
  return { provider, connections: { ...grants, authorize }, oauth };
}
export type SelfHostedMcp = ReturnType<typeof createSelfHostedMcp>;
