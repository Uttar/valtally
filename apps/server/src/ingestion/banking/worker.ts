import { backgroundActors } from '../../access/background-actors.js';
// tenancy-family: background jobs
import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { withTenantContext } from '../../tenancy.js';
import { activation, readActivation } from '../../plugins/activation.js';
import { bundledCatalog } from '../../plugins/catalog.js';
import {
  createPluginPreferencesService,
  readPluginEnabled,
} from '../../access/plugin-preferences.js';
import { createPluginAccessService, type PluginAccessService } from '../../access/plugin-access.js';
import type { SpacesService } from '../../access/spaces.js';
import type { BankHistoryService } from './history.js';
import type { BankConnectionsService } from './connections.js';

export function bankSyncDateFrom(
  lastSynced: Date | null,
  recoveryFrom: string | null,
): string | null {
  return (
    recoveryFrom ??
    (lastSynced ? new Date(lastSynced.getTime() - 7 * 86400_000).toISOString().slice(0, 10) : null)
  );
}

/** One bounded provider page per due account and tick. Persisted leases survive restarts. */
export function startBankSyncWorker(
  db: Kysely<DatabaseSchema>,
  owners: {
    spaces: SpacesService;
    bankHistory: BankHistoryService;
    bankConnections: BankConnectionsService;
  },
  isCurrent: () => Promise<boolean>,
  access: PluginAccessService = createPluginAccessService(db),
) {
  const preferences = createPluginPreferencesService(db);
  const active = async (actorId: string) =>
    (await readActivation(bundledCatalog['enable-banking'], actorId, access, preferences)).enabled;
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
            const owner = { actorId: actorId, financialSpaceId: space.id };
            const source = await withTenantContext(db, owner, async (trx) => {
              if (!(await owners.spaces.isMember(trx, actorId, space.id))) return;
              const row = await trx
                .selectFrom('bank_account_links')
                .selectAll()
                .select(sql<string | null>`sync_history_from::text`.as('sync_history_from'))
                .where('financial_space_id', '=', space.id)
                .where('owner_user_id', '=', actorId)
                .where('account_id', 'is not', null)
                .where('available', '=', true)
                .where('sync_interval_hours', 'is not', null)
                .where('next_sync_at', '<=', new Date())
                .orderBy('next_sync_at')
                .forUpdate()
                .skipLocked()
                .limit(1)
                .executeTakeFirst();
              if (!row) return;
              // A suspended account never claims a due link or incurs a failure backoff.
              const current = await access.readInContext(trx, actorId);
              const manifest = bundledCatalog['enable-banking'];
              const saved = await readPluginEnabled(
                trx,
                actorId,
                manifest.id,
                manifest.defaultEnabled,
              );
              if (stopped || !activation(manifest, current, { enabled: saved }).enabled) return;
              const lease = new Date(Date.now() + 10 * 60_000);
              await trx
                .updateTable('bank_account_links')
                .set({ next_sync_at: lease })
                .where('financial_space_id', '=', space.id)
                .where('owner_user_id', '=', actorId)
                .where('id', '=', row.id)
                .execute();
              return { ...row, lease };
            });
            if (!source) continue;
            let done = false,
              failed = false,
              limited = false,
              suspended = false;
            try {
              const enabled = async () => {
                if (stopped || !(await active(actorId))) {
                  suspended = true;
                  throw new Error('bank_sync_stopped');
                }
              };
              await enabled();
              // Balances are independent of transaction-history completion.
              if (!source.sync_run_id || source.sync_failed)
                await owners.bankConnections.refresh(
                  owner,
                  source.connection_id,
                  source.id,
                  randomUUID(),
                  'scheduled',
                );
              let id = source.sync_run_id;
              if (!id) {
                await enabled();
                // Stable references deduplicate overlap; reference-less rows retain the explicit warning.
                const from = bankSyncDateFrom(source.last_synced_at, source.sync_history_from);
                id = (
                  await owners.bankHistory.create(owner, randomUUID(), source.id, from, 'scheduled')
                ).id;
              }
              const current = await owners.bankHistory.read(owner, id, 0);
              if (current.state === 'limited') {
                limited = true;
                throw new Error('bank_sync_limited');
              }
              if (current.state !== 'ready') {
                await enabled();
                await owners.bankHistory.fetchPage(
                  owner,
                  randomUUID(),
                  id,
                  current.page,
                  'scheduled',
                );
              }
              const after = await owners.bankHistory.read(owner, id, 0);
              if (after.state === 'limited') {
                limited = true;
                throw new Error('bank_sync_limited');
              }
              done = after.state === 'ready';
            } catch {
              failed = true; /* Never log financial bodies or credentials. */
            }
            await withTenantContext(db, owner, async (trx) => {
              await trx
                .updateTable('bank_account_links')
                .set(
                  suspended
                    ? { next_sync_at: source.next_sync_at }
                    : {
                        next_sync_at: new Date(
                          Date.now() +
                            (failed
                              ? 6 * 3600_000
                              : done
                                ? source.sync_interval_hours! * 3600_000
                                : 60_000),
                        ),
                        sync_failed: failed,
                        ...(limited
                          ? {
                              sync_run_id: null,
                              sync_history_from: new Date(Date.now() - 7 * 86400_000)
                                .toISOString()
                                .slice(0, 10),
                            }
                          : {}),
                        ...(done && !failed
                          ? {
                              last_synced_at: new Date(),
                              sync_run_id: null,
                              sync_history_from: null,
                            }
                          : {}),
                      },
                )
                .where('financial_space_id', '=', space.id)
                .where('owner_user_id', '=', actorId)
                .where('id', '=', source.id)
                .where('settings_version', '=', source.settings_version)
                .where('next_sync_at', '=', source.lease)
                .execute();
            });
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
