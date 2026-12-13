import type { PostgresPool, PostgresPoolClient } from 'kysely';
import pg from 'pg';

/** Cache SQL plans, never results or parameters, on the physical runtime socket. */
export function runtimeQueryPool(pool: pg.Pool): PostgresPool {
  const statements = new WeakMap<pg.PoolClient, Map<string, string>>();
  return {
    Client: pg.Client,
    options: pool.options,
    async connect() {
      const client = await pool.connect();
      let names = statements.get(client);
      if (!names) {
        names = new Map();
        statements.set(client, names);
      }
      const cache = names;
      // pg installs a new release function for every checkout. Capture this lease.
      const release = client.release.bind(client);
      return {
        query: ((text: string, parameters?: readonly unknown[]) => {
          // Cursor objects and non-parameterized transaction/control SQL retain
          // their native protocol. Cap both shape count and retained SQL bytes.
          if (typeof text !== 'string' || !parameters?.length) return client.query(text);
          let name = cache.get(text);
          if (!name && cache.size < 128 && Buffer.byteLength(text) <= 65_536) {
            name = `valtally_runtime_${cache.size}`;
            cache.set(text, name);
          }
          return client.query({ ...(name ? { name } : {}), text, values: [...parameters] });
        }) as unknown as PostgresPoolClient['query'],
        release,
      };
    },
    end: () => pool.end(),
  };
}
