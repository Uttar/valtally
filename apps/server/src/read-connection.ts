import { Kysely, PostgresDialect, type PostgresPoolClient } from 'kysely';
import type pg from 'pg';
import type { DatabaseSchema } from './database.js';

export class ReadReplicaDeadline extends Error {
  constructor() {
    super('read_replica_deadline');
  }
}

export interface ReadConnectionProvider {
  readConnection<T>(
    deadline: number,
    action: (connection: Kysely<DatabaseSchema>) => Promise<T>,
  ): Promise<T>;
}

/** Own the pg lease so expiry can discard a socket without a network round trip. */
export function createReadConnection(pool: pg.Pool): ReadConnectionProvider['readConnection'] {
  return async (deadline, action) => {
    const failure = new ReadReplicaDeadline();
    let expired = false;
    let released = false;
    let client: pg.PoolClient | undefined;
    let releaseClient: ((destroy?: boolean) => void) | undefined;
    const release = (destroy: boolean) => {
      if (!client || released) return;
      released = true;
      // end()/ROLLBACK can wait on the network. Destroy locally, then remove from
      // pg-pool synchronously. Capture this checkout's release, never a later one.
      if (destroy) client.connection.stream.destroy();
      releaseClient!(destroy);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => {
          expired = true;
          release(true);
          reject(failure);
        },
        Math.max(0, deadline - Date.now()),
      );
    });
    const work = async () => {
      client = await pool.connect();
      releaseClient = client.release.bind(client);
      if (expired || Date.now() >= deadline) {
        expired = true;
        release(true);
        throw failure;
      }
      const reserved = client;
      const facade: PostgresPoolClient = {
        // The router never streams. Preserve pg's overloaded signature while
        // guarding every query, including Kysely's late COMMIT/ROLLBACK cleanup.
        query: ((text: string, parameters: readonly unknown[]) => {
          if (expired || released) return Promise.reject(failure);
          return Promise.race([reserved.query(text, [...parameters]), timeout]);
        }) as PostgresPoolClient['query'],
        release() {}, // Only this lease returns/discards the actual pooled client.
      };
      const scoped = new Kysely<DatabaseSchema>({
        dialect: new PostgresDialect({
          pool: {
            options: pool.options,
            connect: () => Promise.resolve(facade),
            end: async () => {},
          },
        }),
      });
      try {
        return await scoped.connection().execute(action);
      } finally {
        await scoped.destroy();
      }
    };
    try {
      // The race includes checkout, every statement and transaction cleanup.
      // Promise.race observes late rejection; a late checkout discards itself.
      return await Promise.race([work(), timeout]);
    } catch (error) {
      release(true);
      throw expired ? failure : error;
    } finally {
      clearTimeout(timer);
      release(false);
    }
  };
}
