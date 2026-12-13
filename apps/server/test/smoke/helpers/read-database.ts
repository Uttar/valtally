import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type Driver,
} from 'kysely';
import type { DatabaseSchema } from '../../../src/database.js';
import type { ReadConnectionProvider } from '../../../src/read-connection.js';

/** Real Kysely compilation/connection lifecycle, with only the PostgreSQL wire replaced. */
export async function readDatabaseFixture(
  label: string,
  events: string[],
  respond: (query: CompiledQuery) => readonly unknown[],
  rollbackError?: Error,
) {
  const dummy = new DummyDriver();
  const connection = await dummy.acquireConnection();
  connection.executeQuery = <R>(query: CompiledQuery) => {
    events.push(`${label}:query:${query.sql.trim()}`);
    return Promise.resolve({ rows: respond(query) as R[] });
  };
  const driver: Driver = {
    init: async () => {},
    acquireConnection: () => {
      events.push(`${label}:acquire`);
      return Promise.resolve(connection);
    },
    beginTransaction: (_connection, settings) => {
      events.push(`${label}:begin:${settings.isolationLevel}:${settings.accessMode}`);
      return Promise.resolve();
    },
    commitTransaction: () => {
      events.push(`${label}:commit`);
      return Promise.resolve();
    },
    rollbackTransaction: () => {
      events.push(`${label}:rollback`);
      return rollbackError ? Promise.reject(rollbackError) : Promise.resolve();
    },
    releaseConnection: () => {
      events.push(`${label}:release`);
      return Promise.resolve();
    },
    destroy: async () => {},
  };
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const readConnection: ReadConnectionProvider['readConnection'] = (_deadline, action) =>
    db.connection().execute(action);
  return Object.assign(db, { readConnection });
}
