// tenancy-family: foundation
import { sql, type Kysely } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { withTenantContext } from '../tenancy.js';

export interface PluginPreference {
  readonly enabled: boolean;
  readonly version: number;
}
export interface PluginPreferencesService {
  /** Database-backed preferences can participate in an existing authorization transaction. */
  enabledInContext?: typeof readPluginEnabled;
  read(actorId: string): Promise<ReadonlyMap<string, PluginPreference>>;
  write(
    actorId: string,
    pluginId: string,
    enabled: boolean,
    expectedVersion: number,
  ): Promise<PluginPreference | undefined>;
}
/** Account-owned, independent of financial-space membership. Never caches across actors. */
export function createPluginPreferencesService(
  db: Kysely<DatabaseSchema>,
): PluginPreferencesService {
  return {
    enabledInContext: readPluginEnabled,
    read(actorId) {
      return withTenantContext(db, { actorId }, async (trx) => {
        const rows = await trx
          .selectFrom('user_plugins')
          .select(['plugin_id', 'enabled', 'version'])
          .where('user_id', '=', actorId)
          .execute();
        return new Map(
          rows.map((row) => [row.plugin_id, { enabled: row.enabled, version: row.version }]),
        );
      });
    },
    write(actorId, pluginId, enabled, expectedVersion) {
      return withTenantContext(db, { actorId }, async (trx) => {
        const row =
          expectedVersion === 0
            ? await trx
                .insertInto('user_plugins')
                .values({ user_id: actorId, plugin_id: pluginId, enabled })
                .onConflict((conflict) => conflict.columns(['user_id', 'plugin_id']).doNothing())
                .returning(['enabled', 'version'])
                .executeTakeFirst()
            : await trx
                .updateTable('user_plugins')
                .set({ enabled, version: sql<number>`version + 1` })
                .where('user_id', '=', actorId)
                .where('plugin_id', '=', pluginId)
                .where('version', '=', expectedVersion)
                .returning(['enabled', 'version'])
                .executeTakeFirst();
        if (row)
          await trx
            .insertInto('user_plugin_events')
            .values({ user_id: actorId, plugin_id: pluginId, enabled, version: row.version })
            .execute();
        return row;
      });
    },
  };
}

/** Domain compositions retain the same actor preference as the plugin HTTP host. */
export async function readPluginEnabled(
  trx: import('kysely').Transaction<DatabaseSchema>,
  actorId: string,
  pluginId: string,
  defaultEnabled: boolean,
) {
  const row = await trx
    .selectFrom('user_plugins')
    .select('enabled')
    .where('user_id', '=', actorId)
    .where('plugin_id', '=', pluginId)
    .executeTakeFirst();
  return row?.enabled ?? defaultEnabled;
}
