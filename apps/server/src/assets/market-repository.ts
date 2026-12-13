// tenancy-family: foundation
import { randomUUID } from 'node:crypto';
import { isReplicaSnapshot } from '../read-replica.js';
import { isReadOnlyTenantContext } from '../tenancy.js';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';
import type { AssetIdentity } from './service.js';
import {
  DAY,
  exactRateParts,
  historyStart,
  marketInstrument,
  utcDay,
  type MarketInstrument,
  type MarketObservation,
  type MarketSeries,
} from './market-model.js';

export type MarketContext = Kysely<DatabaseSchema> | Transaction<DatabaseSchema>;
export interface MarketJob {
  instrument: MarketInstrument;
  series: MarketSeries;
  cursor: string;
  token: string;
}
export interface MarketStore {
  claim(now: Date, limit: number): Promise<MarketJob[]>;
  finish(
    job: MarketJob,
    observations: readonly MarketObservation[],
    cursor: string,
    next: Date,
    failed: boolean,
    now: Date,
    coinId?: string | null,
  ): Promise<boolean>;
}

/** Public identities only; enrollment is idempotent and never accesses a provider. */
export async function enrollMarketAssets(
  trx: MarketContext,
  assets: readonly Pick<AssetIdentity, 'code' | 'kind' | 'network' | 'contractAddress'>[],
  now = new Date(),
) {
  // Public demo snapshots cannot enqueue market work. Ordinary replica reads
  // have already enrolled identities on primary.
  if (isReplicaSnapshot(trx) || isReadOnlyTenantContext(trx)) return;
  const instruments = [
    ...new Map(
      assets.flatMap((asset) => {
        const instrument = marketInstrument(asset);
        return instrument && instrument.id !== 'fiat:USD'
          ? [[instrument.id, instrument] as const]
          : [];
      }),
    ).values(),
  ];
  await enrollMarketInstruments(trx, instruments, now);
}

/** Primary-side preparation for valued replica reads; Assets retains write ownership. */
export async function enrollSpaceMarketAssets(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
): Promise<void> {
  let cursor: string | undefined;
  do {
    const assets = await trx
      .selectFrom('assets')
      .select(['id', 'code', 'kind', 'network', 'contract_address as contractAddress'])
      .where('financial_space_id', '=', financialSpaceId)
      .$if(cursor !== undefined, (query) => query.where('id', '>', cursor!))
      .orderBy('id')
      .limit(50)
      .execute();
    await enrollMarketAssets(trx, assets);
    cursor = assets.length === 50 ? assets.at(-1)?.id : undefined;
  } while (cursor !== undefined);
}

export async function enrollMarketInstruments(
  trx: MarketContext,
  instruments: readonly MarketInstrument[],
  now = new Date(),
) {
  if (!instruments.length) return;
  await trx
    .insertInto('market_instruments')
    .values(
      instruments.map((row) => ({
        id: row.id,
        kind: row.kind,
        code: row.code,
        chain: row.chain,
        contract: row.contract,
        coin_id: row.coinId,
      })),
    )
    .onConflict((c) => c.column('id').doNothing())
    .execute();
  await trx
    .insertInto('market_refresh_jobs')
    .values(
      instruments.flatMap((row) =>
        (['current', 'historical'] as const).map((series) => ({
          instrument_id: row.id,
          series,
          cursor_day: series === 'current' ? utcDay(now) : historyStart(row.kind, now),
          next_attempt_at: now,
          lease_token: null,
          lease_until: null,
          failed: false,
        })),
      ),
    )
    .onConflict((c) => c.columns(['instrument_id', 'series']).doNothing())
    .execute();
}

export async function readMarketObservations(
  trx: MarketContext,
  ids: readonly string[],
  series: MarketSeries,
  from: Date,
  cutoff: Date,
): Promise<MarketObservation[]> {
  const keys = [...new Set(ids)].filter((id) => id !== 'fiat:USD');
  if (!keys.length) return [];
  const rows = await trx
    .selectFrom('market_observations')
    .selectAll()
    .select(sql<string>`day::text`.as('day'))
    .where('instrument_id', 'in', keys)
    .where('series', '=', series)
    .where('observed_at', '>=', from)
    .where('observed_at', '<=', cutoff)
    .orderBy('observed_at', 'desc')
    .execute();
  return rows.map((row) => ({
    instrumentId: row.instrument_id,
    series: row.series,
    day: row.day,
    rate: formatAtomicQuantity(BigInt(row.rate_atoms), row.rate_scale),
    inverse: row.inverse,
    observedAt: row.observed_at,
    fetchedAt: row.fetched_at,
    source: row.source,
    marketCap: row.market_cap,
    volume24h: row.volume_24h,
  }));
}

export function createMarketStore(db: Kysely<DatabaseSchema>): MarketStore {
  return {
    async claim(now, limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 32)
        throw new Error('invalid_market_batch');
      return db.transaction().execute(async (trx) => {
        const rows = await trx
          .selectFrom('market_refresh_jobs')
          .selectAll()
          .select(sql<string>`cursor_day::text`.as('cursor_day'))
          .where('next_attempt_at', '<=', now)
          .where((eb) =>
            eb.or([
              eb('lease_until', 'is', null),
              eb('lease_until', '<=', sql<Date>`statement_timestamp()`),
            ]),
          )
          .orderBy('series')
          .orderBy('next_attempt_at')
          .orderBy('instrument_id')
          .forUpdate()
          .skipLocked()
          .limit(limit)
          .execute();
        const jobs: MarketJob[] = [];
        for (const row of rows) {
          const instrument = await trx
            .selectFrom('market_instruments')
            .selectAll()
            .where('id', '=', row.instrument_id)
            .executeTakeFirstOrThrow();
          const token = randomUUID();
          await trx
            .updateTable('market_refresh_jobs')
            .set({
              lease_token: token,
              lease_until: sql<Date>`statement_timestamp() + interval '10 minutes'`,
            })
            .where('instrument_id', '=', row.instrument_id)
            .where('series', '=', row.series)
            .execute();
          jobs.push({
            instrument: {
              id: instrument.id,
              kind: instrument.kind,
              code: instrument.code,
              chain: instrument.chain,
              contract: instrument.contract,
              coinId: instrument.coin_id,
            },
            series: row.series,
            cursor: row.cursor_day,
            token,
          });
        }
        return jobs;
      });
    },
    async finish(job, observations, cursor, next, failed, now, coinId) {
      return db.transaction().execute(async (trx) => {
        const active = await trx
          .selectFrom('market_refresh_jobs')
          .select('lease_token')
          .where('instrument_id', '=', job.instrument.id)
          .where('series', '=', job.series)
          .where('lease_token', '=', job.token)
          .where('lease_until', '>', now)
          .where('lease_until', '>', sql<Date>`statement_timestamp()`)
          .forUpdate()
          .executeTakeFirst();
        if (!active) return false;
        if (observations.length > 100) throw new Error('invalid_market_batch');
        const rows = observations.map((row) => {
          if (
            row.instrumentId !== job.instrument.id ||
            row.series !== job.series ||
            !/^\d{4}-\d{2}-\d{2}$/.test(row.day) ||
            !Number.isFinite(row.observedAt.getTime()) ||
            row.observedAt > row.fetchedAt ||
            row.fetchedAt > now ||
            !['Google Finance', 'Frankfurter', 'CoinGecko'].includes(row.source)
          )
            throw new Error('invalid_market_observation');
          const parts = exactRateParts(row.rate);
          return {
            instrument_id: row.instrumentId,
            series: row.series,
            day: row.day,
            rate_atoms: parts.atoms,
            rate_scale: parts.scale,
            inverse: row.inverse,
            observed_at: row.observedAt,
            fetched_at: row.fetchedAt,
            source: row.source,
            market_cap: row.marketCap ?? null,
            volume_24h: row.volume24h ?? null,
          };
        });
        if (rows.length) {
          await trx
            .insertInto('market_observations')
            .values(rows)
            .onConflict((c) => c.columns(['instrument_id', 'series', 'day']).doNothing())
            .execute();
        }
        if (coinId)
          await trx
            .updateTable('market_instruments')
            .set({ coin_id: coinId })
            .where('id', '=', job.instrument.id)
            .execute();
        await trx
          .updateTable('market_refresh_jobs')
          .set({
            cursor_day: cursor,
            next_attempt_at: next,
            failed,
            lease_token: null,
            lease_until: null,
          })
          .where('instrument_id', '=', job.instrument.id)
          .where('series', '=', job.series)
          .where('lease_token', '=', job.token)
          .execute();
        return true;
      });
    },
  };
}

export async function currentMarketSnapshot(
  trx: MarketContext,
  assets: readonly AssetIdentity[],
  now: Date,
) {
  await enrollMarketAssets(trx, assets, now);
  return readMarketObservations(
    trx,
    assets.flatMap((a) => {
      const instrument = marketInstrument(a);
      return instrument ? [instrument.id] : [];
    }),
    'current',
    new Date(now.getTime() - 7 * DAY),
    now,
  );
}
