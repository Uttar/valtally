import { sql, type Transaction } from 'kysely';
import { ReadReplicaDeadline, type ReadConnectionProvider } from './read-connection.js';
import { sqlstateOf, type DatabaseSchema } from './database.js';
import { enterActorContext, enterSpaceContext } from './tenancy.js';
import {
  configureLedgerReadProjections,
  ledgerReadProjectionsEnabled,
} from './ledger/read-projections.js';

const snapshots = new WeakSet<object>();

/** Only the router can mark a transaction whose writes PostgreSQL forbids. */
export function isReplicaSnapshot(context: object): boolean {
  return snapshots.has(context);
}

export interface ReadReplica {
  read<T>(
    primary: Transaction<DatabaseSchema>,
    context: { actorId: string; financialSpaceId: string },
    action: (trx: Transaction<DatabaseSchema>) => Promise<T>,
  ): Promise<T>;
}

function unavailable(error: unknown): boolean {
  if (error instanceof ReadReplicaDeadline) return true;
  const state = sqlstateOf(error);
  if (
    state.startsWith('08') ||
    ['25P04', '40001', '57014', '57P01', '57P02', '57P03'].includes(state)
  )
    return true;
  if (!(error instanceof Error)) return false;
  const code = 'code' in error ? error.code : undefined;
  return (
    ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'].includes(String(code)) ||
    // pg-pool uses these fixed messages without a SQLSTATE for checkout/socket failure.
    [
      'Connection terminated unexpectedly',
      'Connection terminated due to connection timeout',
      'timeout exceeded when trying to connect',
      // Kysely rollback can replace a socket/transaction-timeout error with these.
      'Client has encountered a connection error and is not queryable',
      'Client was closed and is not queryable',
    ].includes(error.message)
  );
}

/** The primary transaction retains live authorization while only the data action moves. */
export function createReadReplica(
  db: ReadConnectionProvider,
  reportFallback: (reason: 'lag' | 'unavailable', sqlstate?: string) => void = () => {},
): ReadReplica {
  return {
    async read(primary, context, action) {
      // Capture after primary admission/preparation. insert_lsn also covers commits
      // using synchronous_commit=off; a flush location could miss those writes.
      const { rows } = await sql<{ lsn: string }>`
        select pg_current_wal_insert_lsn()::text as lsn
      `.execute(primary);
      const lsn = rows[0]?.lsn;
      if (!lsn) throw new Error('primary_wal_position_unavailable');
      // Share one budget across checkout, probe and all snapshot statements.
      // Leave ten seconds of the primary idle timeout for cleanup/fallback.
      const deadline = Date.now() + 20_000;
      const remaining = () => {
        const milliseconds = deadline - Date.now();
        if (milliseconds <= 0) throw new ReadReplicaDeadline();
        return milliseconds;
      };
      let snapshot: object | undefined;
      let callbackFailure: { error: unknown } | undefined;
      try {
        const result = await db.readConnection(deadline, async (connection) => {
          remaining();
          // Probe BEFORE beginning the snapshot, on the SAME reserved connection.
          // Probing inside REPEATABLE READ can observe replay ahead of its snapshot.
          const probe = await sql<{ ready: boolean }>`
            select pg_is_in_recovery() and
              pg_last_wal_replay_lsn() >= ${lsn}::pg_lsn as ready
          `.execute(connection);
          if (probe.rows[0]?.ready !== true) return { ready: false } as const;
          const value = await connection
            .transaction()
            .setIsolationLevel('repeatable read')
            .setAccessMode('read only')
            .execute(async (trx) => {
              try {
                configureLedgerReadProjections(trx, ledgerReadProjectionsEnabled(primary));
                const budget = remaining();
                // Server limits complement the active client deadline.
                await sql`select set_config('transaction_timeout', ${String(budget)}, true),
                  set_config('statement_timeout', ${String(Math.min(15_000, budget))}, true)`.execute(
                  trx,
                );
                await enterActorContext(trx, context.actorId);
                await enterSpaceContext(trx, context.financialSpaceId);
                snapshot = trx;
                snapshots.add(trx);
                return await action(trx);
              } catch (error) {
                // Kysely may mask this with a rollback error or our deadline.
                callbackFailure = { error };
                throw error;
              } finally {
                snapshots.delete(trx);
              }
            });
          return { ready: true, value } as const;
        });
        if (result.ready) return result.value;
        reportFallback('lag');
      } catch (error) {
        // Never hide domain, permission, schema or accidental-write failures.
        const cause = callbackFailure ? callbackFailure.error : error;
        if (!unavailable(cause)) throw cause;
        reportFallback('unavailable', sqlstateOf(cause));
      } finally {
        if (snapshot) snapshots.delete(snapshot);
      }
      return action(primary);
    },
  };
}
