// tenancy-family: imports
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { withTenantContext } from '../../tenancy.js';
import { cryptoDataAuthenticated, type CryptoDataOwner } from './authority.js';
import { CryptoConnectionFailure } from './connections.js';
import type { CryptoTransaction } from './model.js';
import type { SenderLookup } from './sender.js';
type Owner = CryptoDataOwner;
export function createCryptoSenderCache(
  db: Kysely<DatabaseSchema>,
  resolver: (
    transaction: CryptoTransaction,
    context: Transaction<DatabaseSchema>,
  ) => Promise<SenderLookup>,
) {
  return {
    async lookup(owner: Owner, id: string, transactionId: string) {
      try {
        return await withTenantContext(db, owner, async (trx) => {
          if (!(await cryptoDataAuthenticated(trx, owner, true)))
            throw new CryptoConnectionFailure('authentication_required');
          const member = await trx
            .selectFrom('financial_space_members')
            .select('id')
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('user_id', '=', owner.actorId)
            .executeTakeFirst();
          if (!member) throw new CryptoConnectionFailure('not_found');
          await sql`set local lock_timeout='3s'`.execute(trx);
          // This share lock fences deletion and resync while resolving the current observation.
          const connection = await trx
            .selectFrom('crypto_connections')
            .select(['id', 'provider', 'exchange'])
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('id', '=', id)
            .where('revoked_at', 'is', null)
            .forShare()
            .executeTakeFirst();
          if (!connection) throw new CryptoConnectionFailure('not_found');
          await sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([owner.financialSpaceId, id, transactionId])},0))`.execute(
            trx,
          );
          const source = await trx
            .selectFrom('crypto_history')
            .select(['observation', 'revision'])
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('connection_id', '=', id)
            .where('transaction_id', '=', transactionId)
            .orderBy('revision', 'desc')
            .limit(1)
            .executeTakeFirst();
          if (!source) throw new CryptoConnectionFailure('not_found');
          const cached = await trx
            .selectFrom('crypto_sender_lookups')
            .select(['observation', 'expires_at'])
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('connection_id', '=', id)
            .where('transaction_id', '=', transactionId)
            .where('revision', '=', source.revision)
            .executeTakeFirst();
          if (cached && cached.expires_at.getTime() > Date.now()) return cached.observation;
          const observation =
            connection.provider === 'ccxt' && connection.exchange === 'kucoin'
              ? await resolver(source.observation, trx)
              : { status: 'unsupported' as const, sender: null, network: null };
          await trx
            .insertInto('crypto_sender_lookups')
            .values({
              financial_space_id: owner.financialSpaceId,
              owner_user_id: owner.actorId,
              connection_id: id,
              transaction_id: transactionId,
              revision: source.revision,
              observation: JSON.stringify(observation),
              expires_at: new Date(
                Date.now() + (observation.status === 'unavailable' ? 5 * 60000 : 86400000),
              ),
            })
            .onConflict((oc) =>
              oc
                .columns(['financial_space_id', 'connection_id', 'transaction_id', 'revision'])
                .doUpdateSet({
                  observation: JSON.stringify(observation),
                  expires_at: new Date(
                    Date.now() + (observation.status === 'unavailable' ? 5 * 60000 : 86400000),
                  ),
                }),
            )
            .execute();
          return observation;
        });
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === '55P03'
        )
          throw new CryptoConnectionFailure('idempotency_in_progress');
        throw error;
      }
    },
  };
}
export type CryptoSenderCache = ReturnType<typeof createCryptoSenderCache>;
