// tenancy-family: foundation
import { createHash, randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { McpIdentity } from '../../identity-provider.js';
import type { DatabaseSchema } from '../database.js';
import { withTenantContext } from '../tenancy.js';
import { generateToken, hashToken, tokensMatch } from './tokens.js';
import { sessionAuthenticated } from './personal-access-tokens.js';
import {
  AiConnectionFailure,
  grantHasTimeRemaining,
  type AiConnections,
} from './ai-connections.js';

export class McpOAuthFailure extends Error {
  constructor(
    readonly code:
      | 'invalid_client_metadata'
      | 'invalid_client'
      | 'invalid_request'
      | 'invalid_scope'
      | 'invalid_grant'
      | 'temporarily_unavailable',
  ) {
    super(code);
  }
}

export interface McpAuthorizationRequest {
  client_id: string;
  redirect_uri: string;
  response_type: string;
  code_challenge: string;
  code_challenge_method: string;
  resource: string;
  scope?: string;
  state?: string;
}

export function isMcpRedirect(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      value.length <= 2048 &&
      !url.username &&
      !url.password &&
      !value.includes('#') &&
      !url.searchParams.has('code') &&
      !url.searchParams.has('state') &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

export function pkceMatches(verifier: string, challenge: string): boolean {
  return (
    /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) &&
    tokensMatch(createHash('sha256').update(verifier).digest('base64url'), challenge)
  );
}

export function parseMcpCredential(value: string, kind: 'access' | 'refresh' | 'code') {
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const matched = new RegExp(
    `^vlt_mcp_${kind}\\.(${uuid})\\.(${uuid})\\.([A-Za-z0-9_-]{43})$`,
  ).exec(value);
  return matched ? { spaceId: matched[1]!, id: matched[2]! } : undefined;
}

type Context = Transaction<DatabaseSchema>;
export function createMcpOAuth(
  db: Kysely<DatabaseSchema>,
  origin: string,
  connections: AiConnections,
) {
  const resource = `${origin}/mcp`;
  const credential = (kind: string, space: string, id: string) =>
    `vlt_mcp_${kind}.${space}.${id}.${generateToken()}`;
  async function grant(trx: Context, space: string, id: string) {
    const row = await trx
      .selectFrom('ai_connections')
      .selectAll()
      .where('financial_space_id', '=', space)
      .where('id', '=', id)
      .where('issuer', '=', origin)
      .where('personal_access_token_id', 'is', null)
      .where('revoked_at', 'is', null)
      .where(grantHasTimeRemaining)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new McpOAuthFailure('invalid_grant');
    return row;
  }
  async function now(trx: Context) {
    return (await sql<{ now: Date }>`select clock_timestamp() as now`.execute(trx)).rows[0]!.now;
  }
  async function issue(
    trx: Context,
    space: string,
    connectionId: string,
    clientId: string,
    scopes: readonly string[],
    expiresBy: Date | null,
    id: string = randomUUID(),
  ) {
    const access = credential('access', space, id);
    const refresh = credential('refresh', space, id);
    const time = await now(trx);
    const refreshExpiresAt = expiresBy ?? new Date(time.getTime() + 30 * 24 * 60 * 60_000);
    const accessExpiresAt = new Date(
      Math.min(time.getTime() + 3600_000, refreshExpiresAt.getTime()),
    );
    if (accessExpiresAt <= time) throw new McpOAuthFailure('invalid_grant');
    const values = {
      id,
      financial_space_id: space,
      connection_id: connectionId,
      client_id: clientId,
      scopes,
      access_hash: hashToken(access),
      refresh_hash: hashToken(refresh),
      issued_at: time,
      access_expires_at: accessExpiresAt,
      refresh_expires_at: refreshExpiresAt,
    };
    await trx
      .insertInto('mcp_oauth_tokens')
      .values(values)
      .onConflict((oc) => oc.column('id').doUpdateSet(values))
      .execute();
    return {
      access_token: access,
      token_type: 'Bearer' as const,
      expires_in: Math.floor((accessExpiresAt.getTime() - time.getTime()) / 1000),
      scope: scopes.join(' '),
      ...(scopes.includes('offline_access') ? { refresh_token: refresh } : {}),
    };
  }
  const service = {
    metadata: {
      issuer: origin,
      authorization_endpoint: `${origin}/mcp/authorize`,
      token_endpoint: `${origin}/mcp/oauth/token`,
      registration_endpoint: `${origin}/mcp/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['valtally.read', 'valtally.write', 'offline_access'],
    },
    async register(input: {
      client_name?: string;
      redirect_uris: readonly string[];
      token_endpoint_auth_method?: string;
      grant_types?: readonly string[];
      response_types?: readonly string[];
    }) {
      const name = input.client_name?.trim() || 'MCP application';
      if (
        name.length > 100 ||
        input.redirect_uris.length === 0 ||
        input.redirect_uris.length > 8 ||
        !input.redirect_uris.every(isMcpRedirect) ||
        (input.token_endpoint_auth_method !== undefined &&
          input.token_endpoint_auth_method !== 'none') ||
        input.grant_types?.some((g) => !['authorization_code', 'refresh_token'].includes(g)) ||
        input.response_types?.some((r) => r !== 'code')
      )
        throw new McpOAuthFailure('invalid_client_metadata');
      const origins = input.redirect_uris.map((uri) => new URL(uri).origin);
      const grantClientId = origins.every((o) => o === 'https://chatgpt.com')
        ? 'valtally-chatgpt'
        : origins.every((o) => o === 'https://claude.ai')
          ? 'valtally-claude'
          : 'valtally-cli';
      const id = `mcp_${randomUUID()}`;
      await db.transaction().execute(async (trx) => {
        // Bound anonymous registration in every process, without retaining client IPs.
        await sql`select pg_advisory_xact_lock(hashtextextended('mcp_oauth_registration', 0))`.execute(
          trx,
        );
        await trx
          .deleteFrom('mcp_oauth_clients')
          .where('approved_at', 'is', null)
          .where('created_at', '<=', sql<Date>`clock_timestamp() - interval '1 hour'`)
          .execute();
        const counts = await trx
          .selectFrom('mcp_oauth_clients')
          .select((eb) => [
            eb.fn.count<string>('id').filterWhere('approved_at', 'is', null).as('pending'),
            eb.fn
              .count<string>('id')
              .filterWhere('created_at', '>', sql<Date>`now() - interval '1 minute'`)
              .as('recent'),
          ])
          .executeTakeFirstOrThrow();
        if (BigInt(counts.pending) >= 1000n || BigInt(counts.recent) >= 20n)
          throw new McpOAuthFailure('temporarily_unavailable');
        await trx
          .insertInto('mcp_oauth_clients')
          .values({
            id,
            name,
            redirect_uris: [...new Set(input.redirect_uris)],
            grant_client_id: grantClientId,
          })
          .execute();
      });
      return {
        client_id: id,
        client_name: name,
        redirect_uris: [...input.redirect_uris],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      };
    },
    async request(input: McpAuthorizationRequest) {
      if (
        input.response_type !== 'code' ||
        input.resource !== resource ||
        input.code_challenge_method !== 'S256' ||
        !/^[A-Za-z0-9_-]{43}$/.test(input.code_challenge) ||
        (input.state?.length ?? 0) > 2048
      )
        throw new McpOAuthFailure('invalid_request');
      const scopes = (input.scope ?? 'valtally.read').split(' ');
      if (
        !scopes.includes('valtally.read') ||
        new Set(scopes).size !== scopes.length ||
        scopes.some((s) => !service.metadata.scopes_supported.includes(s))
      )
        throw new McpOAuthFailure('invalid_scope');
      const client = await db
        .selectFrom('mcp_oauth_clients')
        .selectAll()
        .where('id', '=', input.client_id)
        .where((eb) =>
          eb.or([
            eb('approved_at', 'is not', null),
            eb('created_at', '>', sql<Date>`clock_timestamp() - interval '1 hour'`),
          ]),
        )
        .executeTakeFirst();
      if (!client) throw new McpOAuthFailure('invalid_client');
      if (!client.redirect_uris.includes(input.redirect_uri))
        throw new McpOAuthFailure('invalid_request');
      return { client, scopes };
    },
    async authorize(
      input: McpAuthorizationRequest,
      owner: {
        actorId: string;
        sessionId: string;
        financialSpaceId?: string | undefined;
        correlationId: string;
        canWrite: boolean;
        approved: boolean;
        untilRevoked?: boolean;
      },
    ) {
      const { client, scopes } = await service.request(input);
      if (!owner.approved) {
        const redirect = new URL(input.redirect_uri);
        redirect.searchParams.set('error', 'access_denied');
        if (input.state !== undefined) redirect.searchParams.set('state', input.state);
        return redirect.href;
      }
      if (!owner.financialSpaceId) throw new McpOAuthFailure('invalid_request');
      const command = { ...owner, financialSpaceId: owner.financialSpaceId };
      const canWrite = owner.canWrite && scopes.includes('valtally.write');
      const connectionId = await connections.connect({
        ...command,
        clientId: client.grant_client_id,
        canWrite,
      });
      return withTenantContext(db, command, async (trx) => {
        if (!(await sessionAuthenticated(trx, owner.sessionId, owner.actorId)))
          throw new AiConnectionFailure('authentication_required');
        const connection = await grant(trx, command.financialSpaceId, connectionId);
        const approved = await trx
          .updateTable('mcp_oauth_clients')
          .set({ approved_at: sql<Date>`clock_timestamp()` })
          .where('id', '=', input.client_id)
          .where((eb) =>
            eb.or([
              eb('approved_at', 'is not', null),
              eb('created_at', '>', sql<Date>`clock_timestamp() - interval '1 hour'`),
            ]),
          )
          .returning('id')
          .executeTakeFirst();
        if (!approved) throw new McpOAuthFailure('invalid_client');
        const codeId = randomUUID();
        const code = credential('code', command.financialSpaceId, codeId);
        await trx
          .deleteFrom('mcp_oauth_codes')
          .where('financial_space_id', '=', command.financialSpaceId)
          .where('expires_at', '<=', sql<Date>`clock_timestamp()`)
          .execute();
        await trx
          .insertInto('mcp_oauth_codes')
          .values({
            id: codeId,
            financial_space_id: command.financialSpaceId,
            code_hash: hashToken(code),
            connection_id: connection.id,
            client_id: input.client_id,
            redirect_uri: input.redirect_uri,
            challenge: input.code_challenge,
            scopes: scopes.filter((s) => s !== 'valtally.write' || canWrite),
            expires_at: new Date((await now(trx)).getTime() + 300_000),
          })
          .execute();
        const redirect = new URL(input.redirect_uri);
        redirect.searchParams.set('code', code);
        if (input.state !== undefined) redirect.searchParams.set('state', input.state);
        return redirect.href;
      });
    },
    async exchange(input: {
      grant_type: string;
      client_id: string;
      resource: string;
      code?: string;
      code_verifier?: string;
      redirect_uri?: string;
      refresh_token?: string;
      scope?: string;
    }) {
      if (input.resource !== resource) throw new McpOAuthFailure('invalid_request');
      const kind =
        input.grant_type === 'authorization_code'
          ? 'code'
          : input.grant_type === 'refresh_token'
            ? 'refresh'
            : undefined;
      const raw = kind === 'code' ? input.code : input.refresh_token;
      const parsed = kind && raw ? parseMcpCredential(raw, kind) : undefined;
      if (!parsed || !raw || !kind) throw new McpOAuthFailure('invalid_grant');
      return withTenantContext(db, { financialSpaceId: parsed.spaceId }, async (trx) => {
        if (kind === 'code') {
          const query = trx
            .selectFrom('mcp_oauth_codes')
            .selectAll()
            .where('financial_space_id', '=', parsed.spaceId)
            .where('code_hash', '=', hashToken(raw));
          const initial = await query.executeTakeFirst();
          if (!initial) throw new McpOAuthFailure('invalid_grant');
          const connection = await grant(trx, parsed.spaceId, initial.connection_id);
          // Consume under the connection lock with the existing DELETE grant. Invalid
          // exchanges roll the transaction back, retaining the authorization code.
          const code = await trx
            .deleteFrom('mcp_oauth_codes')
            .where('financial_space_id', '=', parsed.spaceId)
            .where('code_hash', '=', hashToken(raw))
            .returningAll()
            .executeTakeFirst();
          if (
            !code ||
            code.client_id !== input.client_id ||
            code.redirect_uri !== input.redirect_uri ||
            code.expires_at <= (await now(trx)) ||
            !pkceMatches(input.code_verifier ?? '', code.challenge) ||
            (code.scopes.includes('valtally.write') && !connection.can_write)
          )
            throw new McpOAuthFailure('invalid_grant');
          return issue(
            trx,
            parsed.spaceId,
            connection.id,
            code.client_id,
            code.scopes,
            connection.expires_at,
          );
        }
        const query = trx
          .selectFrom('mcp_oauth_tokens')
          .selectAll()
          .where('financial_space_id', '=', parsed.spaceId)
          .where('id', '=', parsed.id);
        const initial = await query.executeTakeFirst();
        if (!initial) throw new McpOAuthFailure('invalid_grant');
        const connection = await grant(trx, parsed.spaceId, initial.connection_id);
        const token = await query.forUpdate().executeTakeFirst();
        if (
          !token ||
          !tokensMatch(token.refresh_hash, hashToken(raw)) ||
          token.client_id !== input.client_id ||
          token.refresh_expires_at <= (await now(trx)) ||
          !token.scopes.includes('offline_access') ||
          (token.scopes.includes('valtally.write') && !connection.can_write)
        )
          throw new McpOAuthFailure('invalid_grant');
        const scopes = input.scope?.split(' ') ?? token.scopes;
        if (
          !scopes.includes('valtally.read') ||
          scopes.some((s) => !token.scopes.includes(s)) ||
          new Set(scopes).size !== scopes.length
        )
          throw new McpOAuthFailure('invalid_scope');
        return issue(
          trx,
          parsed.spaceId,
          connection.id,
          token.client_id,
          scopes,
          connection.expires_at && connection.expires_at < token.refresh_expires_at
            ? connection.expires_at
            : token.refresh_expires_at,
          token.id,
        );
      });
    },
    async verifyAccess(raw: string): Promise<McpIdentity> {
      const parsed = parseMcpCredential(raw, 'access');
      if (!parsed) throw new AiConnectionFailure('authentication_required');
      return withTenantContext(db, { financialSpaceId: parsed.spaceId }, async (trx) => {
        const token = await trx
          .selectFrom('mcp_oauth_tokens')
          .innerJoin('ai_connections', (join) =>
            join
              .onRef('ai_connections.id', '=', 'mcp_oauth_tokens.connection_id')
              .onRef(
                'ai_connections.financial_space_id',
                '=',
                'mcp_oauth_tokens.financial_space_id',
              ),
          )
          .select([
            'mcp_oauth_tokens.id',
            'access_hash',
            'scopes',
            'issued_at',
            'access_expires_at',
            'actor_id',
            'ai_connections.client_id',
          ])
          .where('mcp_oauth_tokens.financial_space_id', '=', parsed.spaceId)
          .where('mcp_oauth_tokens.id', '=', parsed.id)
          .where('issuer', '=', origin)
          .where('revoked_at', 'is', null)
          .where('personal_access_token_id', 'is', null)
          .executeTakeFirst();
        if (
          !token ||
          token.access_expires_at <= (await now(trx)) ||
          !tokensMatch(token.access_hash, hashToken(raw))
        )
          throw new AiConnectionFailure('authentication_required');
        return {
          issuer: origin,
          subject: token.actor_id,
          clientId: token.client_id,
          sessionId: token.id,
          issuedAt: token.issued_at.getTime() / 1000,
          expiresAt: token.access_expires_at.getTime() / 1000,
          scopes: token.scopes,
        };
      });
    },
    async checkAccess(trx: Context, raw: string, space: string, connection: string) {
      const parsed = parseMcpCredential(raw, 'access');
      if (!parsed || parsed.spaceId !== space)
        throw new AiConnectionFailure('authentication_required');
      const row = await trx
        .selectFrom('mcp_oauth_tokens')
        .select('id')
        .where('financial_space_id', '=', space)
        .where('connection_id', '=', connection)
        .where('id', '=', parsed.id)
        .where('access_hash', '=', hashToken(raw))
        .where('access_expires_at', '>', sql<Date>`clock_timestamp()`)
        .forKeyShare()
        .executeTakeFirst();
      if (!row) throw new AiConnectionFailure('authentication_required');
      return row.id;
    },
  };
  return service;
}
export type McpOAuth = ReturnType<typeof createMcpOAuth>;
