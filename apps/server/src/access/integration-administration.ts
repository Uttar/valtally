// tenancy-family: foundation
import { sql, type Kysely, type Transaction } from 'kysely';
import type { IdentityProvider } from '../../identity-provider.js';
import type { DatabaseSchema } from '../database.js';
import { enterActorContext } from '../tenancy.js';
import { LIMITS } from '../limits.js';
import type { AuthenticatedSession } from './sessions.js';
import { createOperatorMonitoring, OperatorRefused } from './operator-monitoring.js';
import type { IntegrationCommand, IntegrationSettings } from './integration-settings.js';

export class IntegrationReauthentication extends Error {}
export function createIntegrationAdministration(
  db: Kysely<DatabaseSchema>,
  provider: IdentityProvider | undefined,
  settings: IntegrationSettings | undefined,
) {
  const monitoring = createOperatorMonitoring(db, provider);
  async function authorized<T>(
    session: AuthenticatedSession | undefined,
    write: boolean,
    run: (trx: Transaction<DatabaseSchema>, actor: string) => Promise<T>,
  ): Promise<T> {
    if (!session) throw new OperatorRefused('authentication_required');
    if (!settings) throw new OperatorRefused('not_found');
    const check = async (trx: Transaction<DatabaseSchema>) => {
      let query = trx
        .selectFrom('sessions')
        .innerJoin('users', 'users.id', 'sessions.user_id')
        .select([
          'sessions.id',
          sql<boolean>`COALESCE(${provider ? sql.ref('recent_identity_authenticated_at') : sql.ref('recent_password_authenticated_at')} > clock_timestamp() - make_interval(secs => ${LIMITS.session.recentPasswordSeconds}), false)`.as(
            'recent',
          ),
        ])
        .where('sessions.id', '=', session.sessionId)
        .where('sessions.user_id', '=', session.userId)
        .where('sessions.revoked_at', 'is', null)
        .where('users.deleted_at', 'is', null)
        .where('sessions.absolute_expires_at', '>', sql<Date>`clock_timestamp()`)
        .where(
          'sessions.last_seen_at',
          '>',
          sql<Date>`clock_timestamp() - make_interval(secs => ${LIMITS.session.idleSeconds})`,
        );
      query = provider
        ? query.where('sessions.identity_issuer', '=', provider.issuer)
        : query
            .where('sessions.identity_issuer', 'is', null)
            .where('users.identity_issuer', 'is', null)
            .where('users.is_owner', '=', true);
      const row = await query.forShare('sessions').executeTakeFirst();
      if (!row) throw new OperatorRefused('insufficient_scope');
      if (write && !row.recent) throw new IntegrationReauthentication();
    };
    const action = async (trx: Transaction<DatabaseSchema>) => {
      await enterActorContext(trx, session.userId);
      const live = await sql<{
        live: boolean;
      }>`select public.valtally_lock_live_actor(${session.userId}::uuid,false) as live`.execute(
        trx,
      );
      if (!live.rows[0]?.live) throw new OperatorRefused('insufficient_scope');
      await check(trx);
      const result = await run(trx, session.userId);
      await check(trx);
      return result;
    };
    if (provider) await monitoring.authorize(session);
    else if (session.identityIssuer) throw new OperatorRefused('insufficient_scope');
    return db.transaction().execute(async (trx) => {
      await sql`SET LOCAL transaction_timeout = '5s'`.execute(trx);
      return action(trx);
    });
  }
  return {
    async available(session: AuthenticatedSession | undefined) {
      try {
        return await authorized(session, false, () => Promise.resolve(true));
      } catch (error) {
        if (error instanceof OperatorRefused) return false;
        throw error;
      }
    },
    list(session: AuthenticatedSession | undefined) {
      return authorized(session, false, (trx) => settings!.list(trx));
    },
    async write(
      session: AuthenticatedSession | undefined,
      id: string,
      command: IntegrationCommand,
      expected: number,
    ) {
      const prepared = await authorized(session, true, (trx) =>
        settings!.prepare(trx, id, command, expected),
      );
      await settings!.validate(prepared);
      return authorized(session, true, (trx, actor) => settings!.commit(trx, actor, prepared));
    },
  };
}
export type IntegrationAdministration = ReturnType<typeof createIntegrationAdministration>;
