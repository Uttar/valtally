// tenancy-family: foundation
import { sql, type ExpressionBuilder, type Kysely, type Transaction } from 'kysely';
import type { IdentityProvider, McpIdentity } from '../../identity-provider.js';
import type { DatabaseSchema } from '../database.js';
import { enterSpaceContext, withTenantContext } from '../tenancy.js';
import { sessionAuthenticated } from './personal-access-tokens.js';
import type { SpacesService } from './spaces.js';
import type { PatPrincipal } from './personal-access-tokens.js';

export type AiConnectionProvider = Pick<IdentityProvider, 'issuer' | 'publicOrigin' | 'mcp'> & {
  readonly local?: true;
};

export class AiConnectionFailure extends Error {
  constructor(readonly code: 'authentication_required' | 'not_found' | 'insufficient_scope') {
    super(code);
  }
}
export interface AiPrincipal {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly connectionId: string;
  readonly clientId: string;
  readonly canWrite: boolean;
  readonly accountSettingsWrite?: boolean;
  readonly pat?: PatPrincipal;
  readonly credentialId?: string;
}
type Context = Transaction<DatabaseSchema>;
type OwnerCommand = {
  actorId: string;
  financialSpaceId: string;
  sessionId: string;
  clientId: string;
  correlationId: string;
};

export function grantHasTimeRemaining(eb: ExpressionBuilder<DatabaseSchema, 'ai_connections'>) {
  return eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', sql<Date>`clock_timestamp()`)]);
}

export function createAiConnections(
  db: Kysely<DatabaseSchema>,
  spaces: SpacesService,
  provider: AiConnectionProvider,
) {
  const event = (
    trx: Context,
    command: OwnerCommand,
    connectionId: string,
    action: 'connected' | 'revoked',
  ) =>
    trx
      .insertInto('ai_connection_events')
      .values({
        financial_space_id: command.financialSpaceId,
        actor_id: command.actorId,
        connection_id: connectionId,
        action,
        correlation_id: command.correlationId,
      })
      .execute();
  async function owner<T>(command: OwnerCommand, run: (trx: Context) => Promise<T>) {
    if (!provider.mcp?.clients.some((client) => client.id === command.clientId))
      throw new AiConnectionFailure('not_found');
    return withTenantContext(db, command, async (trx) => {
      const actor = await trx
        .selectFrom('users')
        .select('id')
        .where('id', '=', command.actorId)
        .where(
          'identity_issuer',
          provider.local ? 'is' : '=',
          provider.local ? null : provider.issuer,
        )
        .executeTakeFirst();
      if (!actor || !(await spaces.isMember(trx, command.actorId, command.financialSpaceId)))
        throw new AiConnectionFailure('not_found');
      if (!(await sessionAuthenticated(trx, command.sessionId, command.actorId)))
        throw new AiConnectionFailure('authentication_required');
      // Serialize grant replacement/revocation for this actor and client, even across spaces.
      await sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([command.actorId, command.clientId])}, 0))`.execute(
        trx,
      );
      return run(trx);
    });
  }
  return {
    async list(actorId: string, financialSpaceId: string) {
      return withTenantContext(db, { actorId, financialSpaceId }, async (trx) => {
        if (!(await spaces.isMember(trx, actorId, financialSpaceId)))
          throw new AiConnectionFailure('not_found');
        return trx
          .selectFrom('ai_connections')
          .select([
            'id',
            'client_id',
            'can_write',
            'account_settings_write',
            'created_at',
            'expires_at',
            'last_used_at',
          ])
          .where('actor_id', '=', actorId)
          .where('financial_space_id', '=', financialSpaceId)
          .where('issuer', '=', provider.issuer)
          .where('personal_access_token_id', 'is', null)
          .where('revoked_at', 'is', null)
          .orderBy('client_id')
          .execute();
      });
    },
    async connect(
      command: OwnerCommand & {
        canWrite: boolean;
        accountSettingsWrite?: boolean;
        untilRevoked?: boolean;
      },
    ) {
      const accountSettingsWrite = command.canWrite && command.accountSettingsWrite === true;
      return owner(command, async (trx) => {
        const existing = await trx
          .selectFrom('ai_connections')
          .selectAll()
          .select((eb) => grantHasTimeRemaining(eb).as('unexpired'))
          .where('actor_id', '=', command.actorId)
          .where('client_id', '=', command.clientId)
          .where('personal_access_token_id', 'is', null)
          .where('revoked_at', 'is', null)
          .forUpdate()
          .executeTakeFirst();
        if (existing && existing.financial_space_id !== command.financialSpaceId)
          throw new AiConnectionFailure('not_found');
        if (
          existing &&
          existing.can_write === command.canWrite &&
          existing.account_settings_write === accountSettingsWrite &&
          existing.issuer === provider.issuer &&
          existing.unexpired &&
          (existing.expires_at === null) === (command.untilRevoked === true)
        )
          return existing.id;
        if (existing) {
          await trx
            .updateTable('ai_connections')
            .set({ revoked_at: sql<Date>`clock_timestamp()` })
            .where('id', '=', existing.id)
            .where('financial_space_id', '=', command.financialSpaceId)
            .execute();
          await event(trx, command, existing.id, 'revoked');
        }
        const created = await trx
          .insertInto('ai_connections')
          .values({
            financial_space_id: command.financialSpaceId,
            actor_id: command.actorId,
            client_id: command.clientId,
            issuer: provider.issuer,
            can_write: command.canWrite,
            account_settings_write: accountSettingsWrite,
            ...(command.untilRevoked ? { expires_at: null } : {}),
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await event(trx, command, created.id, 'connected');
        return created.id;
      });
    },
    async revoke(command: OwnerCommand) {
      return owner(command, async (trx) => {
        const revoked = await trx
          .updateTable('ai_connections')
          .set({ revoked_at: sql<Date>`clock_timestamp()` })
          .where('financial_space_id', '=', command.financialSpaceId)
          .where('actor_id', '=', command.actorId)
          .where('client_id', '=', command.clientId)
          .where('personal_access_token_id', 'is', null)
          .where('revoked_at', 'is', null)
          .returning('id')
          .executeTakeFirst();
        if (revoked) await event(trx, command, revoked.id, 'revoked');
      });
    },
    async authorize<T>(
      identity: McpIdentity,
      write: boolean,
      run: (trx: Context, principal: AiPrincipal) => Promise<T>,
    ): Promise<T> {
      if (
        identity.issuer !== provider.issuer ||
        !provider.mcp?.clients.some((c) => c.id === identity.clientId)
      )
        throw new AiConnectionFailure('authentication_required');
      const query = db.selectFrom('users').select('id');
      const actor = await (
        provider.local
          ? query.where('identity_issuer', 'is', null).where('id', '=', identity.subject)
          : query
              .where('identity_issuer', '=', identity.issuer)
              .where('identity_subject', '=', identity.subject)
      ).executeTakeFirst();
      if (!actor) throw new AiConnectionFailure('authentication_required');
      return withTenantContext(db, { actorId: actor.id }, async (trx) => {
        // Lock grant until the domain action commits. Revoke cannot race a financial write.
        const grant = await trx
          .selectFrom('ai_connections')
          .selectAll()
          .where('actor_id', '=', actor.id)
          .where('client_id', '=', identity.clientId)
          .where('issuer', '=', identity.issuer)
          .where('personal_access_token_id', 'is', null)
          .where('revoked_at', 'is', null)
          .where(grantHasTimeRemaining)
          .forUpdate()
          .executeTakeFirst();
        if (
          !grant ||
          identity.expiresAt <= Date.now() / 1000 ||
          identity.issuedAt * 1000 < grant.created_at.getTime()
        )
          throw new AiConnectionFailure('authentication_required');
        if (
          !identity.scopes.includes('valtally.read') ||
          (write && (!grant.can_write || !identity.scopes.includes('valtally.write')))
        )
          throw new AiConnectionFailure('insufficient_scope');
        await enterSpaceContext(trx, grant.financial_space_id);
        if (
          !(await spaces.isMember(trx, actor.id, grant.financial_space_id)) ||
          !(await spaces.readInContext(trx, grant.financial_space_id))
        )
          throw new AiConnectionFailure('not_found');
        await trx
          .updateTable('ai_connections')
          .set({ last_used_at: sql<Date>`clock_timestamp()` })
          .where('financial_space_id', '=', grant.financial_space_id)
          .where('id', '=', grant.id)
          .execute();
        return run(trx, {
          actorId: actor.id,
          financialSpaceId: grant.financial_space_id,
          connectionId: grant.id,
          clientId: grant.client_id,
          canWrite: grant.can_write && identity.scopes.includes('valtally.write'),
          accountSettingsWrite:
            grant.can_write &&
            identity.scopes.includes('valtally.write') &&
            (provider.local === true || grant.account_settings_write),
        });
      });
    },
  };
}
export type AiConnections = ReturnType<typeof createAiConnections>;
