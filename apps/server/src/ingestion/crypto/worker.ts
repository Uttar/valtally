// tenancy-family: background jobs
import type { Kysely } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { backgroundActors } from '../../access/background-actors.js';
import { readActivation } from '../../plugins/activation.js';
import { bundledCatalog } from '../../plugins/catalog.js';
import { createPluginPreferencesService } from '../../access/plugin-preferences.js';
import { createPluginAccessService, type PluginAccessService } from '../../access/plugin-access.js';
import type { SpacesService } from '../../access/spaces.js';
import type { CryptoConnectionsService } from './connections.js';

/** Hourly scheduling wakeup; only persisted due connections spend provider credits. */
export function startCryptoSyncWorker(
  db: Kysely<DatabaseSchema>,
  owners: { spaces: SpacesService; cryptoConnections: CryptoConnectionsService },
  isCurrent: () => Promise<boolean>,
  access: PluginAccessService = createPluginAccessService(db),
) {
  const preferences = createPluginPreferencesService(db);
  const active = async (actorId: string) =>
    (await readActivation(bundledCatalog['crypto'], actorId, access, preferences)).enabled;
  let stopped = false;
  let running: Promise<void> | undefined;
  async function tick() {
    if (stopped || !(await isCurrent())) return;
    for await (const actorId of backgroundActors(db)) {
      if (stopped) return;
      try {
        if (!(await active(actorId))) continue;
        let cursor: string | undefined;
        do {
          const page = await owners.spaces.listForActor(actorId, {
            limit: 50,
            ...(cursor ? { cursor } : {}),
          });
          cursor = page.nextCursor ?? undefined;
          for (const space of page.spaces) {
            if (stopped) return;
            // One connection failure must not suppress another space's updates.
            try {
              await owners.cryptoConnections.syncDue(
                { actorId, financialSpaceId: space.id },
                async () => !stopped && (await active(actorId)),
              );
            } catch {
              /* Provider errors and private data never enter worker logs. */
            }
          }
        } while (cursor && !stopped);
      } catch {
        /* Actor isolation also applies when membership changes during a tick. */
      }
    }
  }
  const run = () => {
    if (!stopped && !running)
      running = tick()
        .catch(() => undefined)
        .finally(() => {
          running = undefined;
        });
  };
  const timer = setInterval(run, 3600_000);
  timer.unref();
  run();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await running;
  };
}
