import { OperationLimitReached } from '../../ledger/operation-quota.js';
import { backgroundActors } from '../../access/background-actors.js';
// tenancy-family: background jobs
import { sql, type Kysely } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { withTenantContext } from '../../tenancy.js';
import { readLedgerClock } from '../../ledger/journal.js';
import { readActivation } from '../../plugins/activation.js';
import { bundledCatalog } from '../../plugins/catalog.js';
import { createPluginPreferencesService } from '../../access/plugin-preferences.js';
import { createPluginAccessService } from '../../access/plugin-access.js';
import {
  automaticCandidates,
  resolveSchedule,
  markScheduleBlocked,
  type Owners,
} from './service.js';
/** Local and federated actors use the same current membership and plugin checks. */
export function startScheduleWorker(
  db: Kysely<DatabaseSchema>,
  owners: Owners,
  isCurrent: () => Promise<boolean>,
) {
  const access = owners.pluginAccess ?? createPluginAccessService(db);
  const preferences = createPluginPreferencesService(db);
  const active = async (actorId: string) =>
    (await readActivation(bundledCatalog['calendar'], actorId, access, preferences)).enabled;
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
          const spaces = await owners.spaces.listForActor(actorId, {
            limit: 50,
            ...(cursor ? { cursor } : {}),
          });
          cursor = spaces.nextCursor ?? undefined;
          for (const space of spaces.spaces) {
            if (stopped) return;
            const context = { actorId: actorId, financialSpaceId: space.id };
            const candidates = await withTenantContext(db, context, async (trx) => {
              if (!(await owners.spaces.isMember(trx, actorId, space.id))) return [];
              return automaticCandidates(
                trx,
                space.id,
                (await readLedgerClock(trx, space.timezone)).localDate,
                actorId,
              );
            });
            for (const row of candidates) {
              if (stopped) return;
              // A failed schedule does not starve the other due payments. Retry next minute;
              // the unresolved date remains visible and can be confirmed/skipped manually.
              try {
                await withTenantContext(db, context, async (trx) => {
                  await sql`select set_config('statement_timeout', '5000', true), set_config('lock_timeout', '2000', true)`.execute(
                    trx,
                  );
                  return resolveSchedule(
                    trx,
                    owners,
                    {
                      ...context,
                      id: row.id,
                      expectedVersion: row.version,
                      date: row.next_date!,
                      action: 'post',
                      idempotencyKey: `automatic:${row.id}:${row.next_date!}`,
                    },
                    { mechanism: 'scheduled' },
                  );
                });
              } catch (error) {
                if (error instanceof OperationLimitReached)
                  await withTenantContext(db, context, (trx) =>
                    markScheduleBlocked(trx, owners, actorId, space.id, row.id, row.next_date!),
                  );
                /* No financial bodies, SQL or credentials enter logs. */
              }
            }
          }
        } while (cursor && !stopped);
      } catch {
        /* Isolate failures between actors; never log financial bodies or credentials. */
      }
    }
  }
  const run = () => {
    if (!running && !stopped)
      running = tick()
        .catch(() => undefined)
        .finally(() => {
          running = undefined;
        });
  };
  const timer = setInterval(run, 60_000);
  timer.unref();
  run();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await running;
  };
}
