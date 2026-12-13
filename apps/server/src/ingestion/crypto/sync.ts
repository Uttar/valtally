// tenancy-family: imports
import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { CryptoProviderFailure } from './provider.js';
import { withTenantContext } from '../../tenancy.js';
import type { createBankSecretVault } from '../banking/secrets.js';
import {
  CryptoConnectionFailure,
  type CryptoCredentials,
  type CryptoProviderFactory,
  type CryptoMarketSource,
} from './connections.js';
import type { CryptoSnapshot, CryptoWallet } from './model.js';

interface Owner {
  readonly actorId: string;
  readonly financialSpaceId: string;
}
export interface CryptoCheckpoint {
  readonly cursor?: string | null;
  readonly since?: string | null;
  readonly until?: string;
  readonly watermark?: string | null;
  readonly initial_full_complete?: boolean;
  readonly mode?: 'initial' | 'incremental' | 'rescan';
  readonly pending?: boolean;
  readonly coverage_limited?: boolean;
  readonly retry_after?: string;
  readonly snapshot_ready?: boolean;
  readonly range?: boolean;
  readonly range_coverage_limited?: boolean;
}
export interface CryptoSyncOptions {
  readonly mode: 'initial' | 'incremental' | 'rescan';
  readonly refresh_if_stale?: boolean;
  readonly history_from?: string;
  readonly history_to?: string;
}
const STALE_MS = 24 * 60 * 60 * 1000;
export function createCryptoSync(
  db: Kysely<DatabaseSchema>,
  vault: ReturnType<typeof createBankSecretVault>,
  factory: CryptoProviderFactory,
  market?: CryptoMarketSource,
) {
  const run = async (owner: Owner, id: string, options: CryptoSyncOptions) => {
    const explicitRange = options.history_from !== undefined || options.history_to !== undefined;
    const start = Date.parse(options.history_from ?? ''),
      end = Date.parse(options.history_to ?? '');
    if (
      explicitRange &&
      (!Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        end <= start ||
        end > Date.now() ||
        options.mode === 'incremental')
    )
      throw new CryptoConnectionFailure('validation_failed');
    const rangeFrom = explicitRange ? new Date(start).toISOString() : undefined;
    const rangeTo = explicitRange ? new Date(end).toISOString() : undefined;
    const lease = randomUUID();
    const claim = await withTenantContext(db, owner, async (trx) => {
      let row = await trx
        .selectFrom('crypto_connections')
        .selectAll()
        .where('financial_space_id', '=', owner.financialSpaceId)
        .where('owner_user_id', '=', owner.actorId)
        .where('id', '=', id)
        .executeTakeFirst();
      if (!row || row.revoked_at || !row.secret_envelope)
        throw new CryptoConnectionFailure('not_found');
      if (!explicitRange && options.refresh_if_stale && row.sync_interval_hours === null)
        return { status: 'fresh' as const, row };
      if (row.lease_until && row.lease_until.getTime() > Date.now())
        return { status: 'busy' as const, row };
      if (row.sync_state.retry_after && Date.parse(row.sync_state.retry_after) > Date.now())
        return { status: 'backoff' as const, row };
      if (
        !explicitRange &&
        options.refresh_if_stale &&
        !row.sync_state.pending &&
        row.synced_at &&
        Date.now() - row.synced_at.getTime() < row.sync_interval_hours! * 3600000
      )
        return { status: 'fresh' as const, row };
      const locked = await trx
        .selectFrom('crypto_connections')
        .selectAll()
        .where('financial_space_id', '=', owner.financialSpaceId)
        .where('owner_user_id', '=', owner.actorId)
        .where('id', '=', id)
        .forUpdate()
        .skipLocked()
        .executeTakeFirst();
      if (!locked) return { status: 'busy' as const, row };
      if (locked.revoked_at || !locked.secret_envelope)
        throw new CryptoConnectionFailure('not_found');
      row = locked;
      if (!explicitRange && options.refresh_if_stale && row.sync_interval_hours === null)
        return { status: 'fresh' as const, row };
      if (row.lease_until && row.lease_until.getTime() > Date.now())
        return { status: 'busy' as const, row };
      const prior = row.sync_state;
      if (explicitRange && prior.pending && !prior.range)
        throw new CryptoConnectionFailure('crypto_history_pending');
      const state: CryptoCheckpoint =
        prior.pending &&
        !(
          options.mode === 'rescan' &&
          (prior.mode !== 'rescan' || (prior.range && !explicitRange))
        ) &&
        (!explicitRange ||
          (prior.range === true && prior.since === rangeFrom && prior.until === rangeTo))
          ? Object.fromEntries(Object.entries(prior).filter(([key]) => key !== 'retry_after'))
          : {
              mode: options.mode,
              cursor: null,
              ...(explicitRange
                ? {
                    range: true,
                    coverage_limited: prior.coverage_limited ?? false,
                    range_coverage_limited: false,
                  }
                : {}),
              since: explicitRange
                ? rangeFrom!
                : options.mode === 'incremental' && prior.watermark
                  ? new Date(
                      new Date(prior.watermark).getTime() - 24 * 60 * 60 * 1000,
                    ).toISOString()
                  : null,
              until: rangeTo ?? new Date().toISOString(),
              watermark: prior.watermark ?? null,
              initial_full_complete: prior.initial_full_complete ?? false,
              pending: true,
              snapshot_ready: false,
            };
      await trx
        .updateTable('crypto_connections')
        .set({
          next_sync_at: new Date(),
          lease_id: lease,
          lease_until: sql<Date>`statement_timestamp() + interval '2 minutes'`,
          sync_state: JSON.stringify(state),
        })
        .where('financial_space_id', '=', owner.financialSpaceId)
        .where('id', '=', id)
        .execute();
      return { status: 'claimed' as const, row: { ...row, sync_state: state } };
    });
    if (claim.status !== 'claimed')
      return {
        status: claim.status,
        needs_continue: claim.row.sync_state.pending ?? false,
        pages: 0,
        inserted: 0,
        revised: 0,
        checkpoint: claim.row.sync_state,
        warnings: [] as string[],
      };
    let checkpoint = claim.row.sync_state;
    let inserted = 0,
      revised = 0,
      pages = 0;
    const warnings: string[] = [
      'unseen_history_is_not_deleted',
      'history_coverage_depends_on_provider',
    ];
    const wallet: CryptoWallet = {
      id,
      provider: claim.row.provider,
      kind: claim.row.kind,
      chain: claim.row.chain,
      address: claim.row.address,
      exchange: claim.row.exchange,
    };
    const authorized = <T>(call: (trx: Transaction<DatabaseSchema>) => Promise<T>) =>
      withTenantContext(db, owner, async (trx) => {
        const active = await trx
          .selectFrom('crypto_connections')
          .select('id')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', id)
          .where('lease_id', '=', lease)
          .where('revoked_at', 'is', null)
          .forShare()
          .executeTakeFirst();
        if (!active) throw new CryptoConnectionFailure('not_found');
        return call(trx);
      });
    const persist = async (
      snapshot: CryptoSnapshot | null,
      page: Awaited<ReturnType<ReturnType<CryptoProviderFactory>['history']>> | null,
      next: CryptoCheckpoint,
    ) =>
      withTenantContext(db, owner, async (trx) => {
        const current = await trx
          .selectFrom('crypto_connections')
          .select(['lease_id', 'revoked_at', 'sync_interval_hours'])
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst();
        if (!current || current.revoked_at || current.lease_id !== lease)
          throw new CryptoConnectionFailure('not_found');
        for (const asset of [...(snapshot?.assets ?? []), ...(page?.assets ?? [])])
          await trx
            .insertInto('crypto_assets')
            .values({
              financial_space_id: owner.financialSpaceId,
              owner_user_id: owner.actorId,
              connection_id: id,
              asset_id: asset.id,
              observation: JSON.stringify(asset),
            })
            .onConflict((oc) =>
              oc.columns(['financial_space_id', 'connection_id', 'asset_id']).doUpdateSet({
                observation: sql<string>`crypto_assets.observation || jsonb_strip_nulls(${JSON.stringify(asset)}::jsonb)`,
              }),
            )
            .execute();
        for (const point of snapshot?.prices ?? []) {
          // Shared CoinGecko history lives in Assets; the snapshot preserves its provenance.
          if (
            point.provider === 'coingecko' &&
            (typeof market === 'function' ? market(trx) : market)?.id === 'system-market'
          )
            continue;
          if (!snapshot!.assets.some((asset) => asset.id === point.asset_id)) continue;
          await trx
            .insertInto('crypto_prices')
            .values({
              financial_space_id: owner.financialSpaceId,
              owner_user_id: owner.actorId,
              connection_id: id,
              asset_id: point.asset_id,
              observed_at: new Date(point.observed_at),
              provider: point.provider,
              observation: JSON.stringify(point),
            })
            .onConflict((oc) =>
              oc
                .columns([
                  'financial_space_id',
                  'connection_id',
                  'asset_id',
                  'observed_at',
                  'provider',
                ])
                .doUpdateSet({ observation: JSON.stringify(point) }),
            )
            .execute();
        }
        let added = 0,
          changed = 0;
        for (const transaction of page?.transactions ?? []) {
          const prior = await trx
            .selectFrom('crypto_history')
            .select(['revision', 'observation'])
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('connection_id', '=', id)
            .where('transaction_id', '=', transaction.id)
            .orderBy('revision', 'desc')
            .limit(1)
            .executeTakeFirst();
          if (prior && canonical(prior.observation) === canonical(transaction)) continue;
          await trx
            .insertInto('crypto_history')
            .values({
              financial_space_id: owner.financialSpaceId,
              owner_user_id: owner.actorId,
              connection_id: id,
              transaction_id: transaction.id,
              revision: (prior?.revision ?? 0) + 1,
              observation: JSON.stringify(transaction),
              changed: Boolean(prior),
            })
            .execute();
          if (prior) changed++;
          else added++;
        }
        await trx
          .updateTable('crypto_connections')
          .set({
            ...(snapshot ? { snapshot: JSON.stringify(snapshot), synced_at: new Date() } : {}),
            sync_state: JSON.stringify(next),
            last_error: null,
            next_sync_at:
              current.sync_interval_hours === null
                ? null
                : new Date(
                    Date.now() + (next.pending ? 0 : current.sync_interval_hours * 3600_000),
                  ),
            lease_until: sql<Date>`statement_timestamp() + interval '2 minutes'`,
          })
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('id', '=', id)
          .execute();
        return { added, changed };
      });
    try {
      const provider = factory(
        wallet,
        JSON.parse(
          vault.open({ ...owner, id, provider: wallet.provider }, claim.row.secret_envelope!),
        ) as CryptoCredentials,
      );
      if (
        !claim.row.snapshot ||
        !claim.row.synced_at ||
        Date.now() - claim.row.synced_at.getTime() >= STALE_MS ||
        !checkpoint.snapshot_ready
      ) {
        let snapshot = await authorized(() =>
          provider.snapshot(wallet, AbortSignal.timeout(30000)),
        );
        if (market) {
          try {
            const assets = await authorized((trx) =>
              (typeof market === 'function' ? market(trx) : market).resolveAssets(
                snapshot.assets,
                AbortSignal.timeout(15000),
              ),
            );
            const prices = await authorized((trx) =>
              (typeof market === 'function' ? market(trx) : market).currentPrices(
                assets,
                AbortSignal.timeout(15000),
              ),
            );
            const byAsset = new Map(snapshot.prices.map((point) => [point.asset_id, point]));
            for (const point of prices) byAsset.set(point.asset_id, point);
            snapshot = { ...snapshot, assets, prices: [...byAsset.values()] };
          } catch (error) {
            if (error instanceof CryptoConnectionFailure) throw error;
            snapshot = { ...snapshot, warnings: [...snapshot.warnings, 'market_data_unavailable'] };
          }
        } else
          snapshot = { ...snapshot, warnings: [...snapshot.warnings, 'market_data_unavailable'] };
        warnings.push(...snapshot.warnings);
        const ready = { ...checkpoint, snapshot_ready: true };
        await persist(snapshot, null, ready);
        checkpoint = ready;
      } else warnings.push(...claim.row.snapshot.warnings);
      if (!provider.capabilities.history) {
        warnings.push('history_unsupported');
        checkpoint = {
          ...checkpoint,
          pending: false,
          ...(checkpoint.range ? { range_coverage_limited: true } : { coverage_limited: true }),
        };
        await persist(null, null, checkpoint);
      } else
        for (let step = 0; step < 3; step++) {
          const page = await authorized(() =>
            provider.history(
              wallet,
              {
                cursor: checkpoint.cursor ?? null,
                since: checkpoint.since ?? null,
                until: checkpoint.until!,
                limit: 100,
              },
              AbortSignal.timeout(30000),
            ),
          );
          if (!page.complete && (!page.next_cursor || page.next_cursor === checkpoint.cursor))
            throw new Error('invalid_history_cursor');
          const limited =
            (checkpoint.range
              ? (checkpoint.range_coverage_limited ?? false)
              : (checkpoint.coverage_limited ?? false)) ||
            page.warnings.some((warning) =>
              /retention|limited|recent|coverage|unsupported|no_block/.test(warning),
            );
          const next: CryptoCheckpoint = {
            ...checkpoint,
            ...(checkpoint.range
              ? { range_coverage_limited: limited }
              : { coverage_limited: limited }),
            cursor: page.complete ? null : page.next_cursor,
            pending: !page.complete,
            ...(page.complete && !checkpoint.range
              ? { watermark: checkpoint.until!, initial_full_complete: !limited }
              : {}),
          };
          const counts = await persist(null, page, next);
          inserted += counts.added;
          revised += counts.changed;
          pages++;
          checkpoint = next;
          warnings.push(...page.warnings);
          if (page.complete) break;
        }
      return {
        status: checkpoint.pending ? 'partial' : 'complete',
        needs_continue: checkpoint.pending ?? false,
        pages,
        inserted,
        revised,
        checkpoint,
        warnings,
      };
    } catch (error) {
      if (error instanceof CryptoConnectionFailure) throw error;
      const code =
        error instanceof CryptoProviderFailure ? error.code : 'crypto_provider_unavailable';
      checkpoint = {
        ...checkpoint,
        retry_after: new Date(
          Date.now() + (code === 'crypto_provider_rate_limited' ? 300000 : 60000),
        ).toISOString(),
      };
      await withTenantContext(db, owner, (trx) =>
        trx
          .updateTable('crypto_connections')
          .set({
            last_error: code,
            sync_state: JSON.stringify(checkpoint),
            next_sync_at: sql<Date | null>`case when sync_interval_hours is null then null else ${new Date(checkpoint.retry_after!)}::timestamptz end`,
          })
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('id', '=', id)
          .where('lease_id', '=', lease)
          .execute(),
      );
      return {
        status: 'failed',
        needs_continue: checkpoint.pending ?? false,
        pages,
        inserted,
        revised,
        checkpoint,
        warnings: [...warnings, code],
      };
    } finally {
      await withTenantContext(db, owner, (trx) =>
        trx
          .updateTable('crypto_connections')
          .set({ lease_id: null, lease_until: null })
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('id', '=', id)
          .where('lease_id', '=', lease)
          .execute(),
      );
    }
  };
  return {
    run,
    async due(owner: Owner, admit: () => Promise<boolean>) {
      const rows = await withTenantContext(db, owner, async (trx) => {
        const member = await trx
          .selectFrom('financial_space_members')
          .select('id')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('user_id', '=', owner.actorId)
          .executeTakeFirst();
        if (!member) throw new CryptoConnectionFailure('not_found');
        return trx
          .selectFrom('crypto_connections')
          .select('id')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('revoked_at', 'is', null)
          .where('sync_interval_hours', 'is not', null)
          .where('next_sync_at', '<=', new Date())
          .orderBy('next_sync_at')
          .orderBy('id')
          .limit(10)
          .execute();
      });
      const results = [];
      for (const row of rows) {
        if (!(await admit())) break;
        try {
          results.push({
            id: row.id,
            ...(await run(owner, row.id, { mode: 'incremental', refresh_if_stale: true })),
          });
        } catch {
          results.push({
            id: row.id,
            status: 'failed',
            needs_continue: false,
            pages: 0,
            inserted: 0,
            revised: 0,
            checkpoint: {} as CryptoCheckpoint,
            warnings: ['crypto_provider_unavailable'],
          });
        }
      }
      return results;
    },
  };
}
/** Compare normalized values regardless of JSONB object key ordering. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
