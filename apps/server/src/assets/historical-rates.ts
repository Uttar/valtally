// tenancy-family: foundation
import { sql, type Selectable, type Transaction } from 'kysely';
import type { DatabaseSchema, PriceObservationsTable } from '../database.js';
import { isKnownTimeZone, type SpacesService } from '../access/spaces.js';
import { createAuditWriter, type AccountCreatedAuditReference } from '../audit/service.js';
import { createOutboxWriter } from '../events/outbox.js';
import {
  beginConfigurationCommand,
  ConfigurationFailure,
  type ConfigurationCommand,
} from '../commands/configuration.js';
import { formatAtomicQuantity, parseCanonicalQuantity } from '../ledger/opening-amount.js';
import { RATE_PATTERN } from './rates.js';
import { convertAtoms } from './valuation.js';
import { enrollMarketAssets, readMarketObservations } from './market-repository.js';
import { marketInstrument, marketQuote } from './market-model.js';

export const OBSERVATION_SOURCE_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$';
export const HISTORICAL_INSTANT_PATTERN = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$';
const invalid = () => new ConfigurationFailure('validation_failed');
export function historicalInstant(value: string): Date {
  const date = new Date(value);
  if (
    value.startsWith('0000-') ||
    !new RegExp(HISTORICAL_INSTANT_PATTERN).test(value) ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString() !== value
  )
    throw invalid();
  return date;
}
/** Shared readers see a single rate version. Future combined snapshots lock Ledger first. */
async function rateLock(trx: Transaction<DatabaseSchema>, spaceId: string, shared: boolean) {
  if (shared)
    await sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${spaceId},hashtextextended('valtally/historical-rates/v1',0)))`.execute(
      trx,
    );
  else
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${spaceId},hashtextextended('valtally/historical-rates/v1',0)))`.execute(
      trx,
    );
}
async function rateVersion(trx: Transaction<DatabaseSchema>, spaceId: string) {
  return (
    (
      await trx
        .selectFrom('rate_versions')
        .select('version')
        .where('financial_space_id', '=', spaceId)
        .executeTakeFirst()
    )?.version ?? '0'
  );
}
async function advanceRateVersion(trx: Transaction<DatabaseSchema>, spaceId: string) {
  return (
    await trx
      .insertInto('rate_versions')
      .values({ financial_space_id: spaceId, version: '1' })
      .onConflict((c) =>
        c
          .column('financial_space_id')
          .doUpdateSet({ version: sql<string>`rate_versions.version + 1`, updated_at: new Date() }),
      )
      .returning('version')
      .executeTakeFirstOrThrow()
  ).version;
}
async function historicalAsset(trx: Transaction<DatabaseSchema>, spaceId: string, id: string) {
  const row = await trx
    .selectFrom('assets')
    .select([
      'id',
      'code',
      'kind',
      'network',
      'contract_address',
      'rate_source',
      'decimal_places',
      'historical_max_age_seconds',
      'historical_policy_version',
    ])
    .where('financial_space_id', '=', spaceId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw new ConfigurationFailure('not_found');
  return row;
}
function maximumAge(asset: Awaited<ReturnType<typeof historicalAsset>>) {
  return asset.historical_max_age_seconds ?? (asset.kind === 'fiat' ? 604800 : 86400);
}
function observation(row: Selectable<PriceObservationsTable>) {
  return {
    id: row.id,
    base_asset_id: row.base_asset_id,
    quote_asset_id: row.quote_asset_id,
    rate: formatAtomicQuantity(BigInt(row.rate_atoms), row.rate_scale),
    observed_at: row.observed_at.toISOString(),
    source: row.source,
    priority: row.priority,
    rate_version: row.rate_version,
  };
}
export async function createPriceObservation(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember'>,
  command: Omit<ConfigurationCommand, 'expectedVersion'> & {
    readonly baseAssetId: string;
    readonly quoteAssetId: string;
    readonly rate: string;
    readonly observedAt: string;
    readonly source: string;
    readonly priority: number;
  },
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const work = await beginConfigurationCommand(
    trx,
    spaces,
    { ...command, expectedVersion: 0 },
    'createPriceObservation',
    [
      command.baseAssetId,
      command.quoteAssetId,
      command.rate,
      command.observedAt,
      command.source,
      command.priority,
    ],
  );
  if (work.replayed) {
    const row = await trx
      .selectFrom('price_observations')
      .selectAll()
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('id', '=', command.id)
      .executeTakeFirstOrThrow();
    return observation(row);
  }
  if (
    command.baseAssetId === command.quoteAssetId ||
    !new RegExp(RATE_PATTERN).test(command.rate) ||
    !/[1-9]/.test(command.rate) ||
    !new RegExp(OBSERVATION_SOURCE_PATTERN).test(command.source) ||
    !Number.isInteger(command.priority) ||
    command.priority < 0 ||
    command.priority > 1000
  )
    throw invalid();
  const at = historicalInstant(command.observedAt);
  await historicalAsset(trx, command.financialSpaceId, command.baseAssetId);
  await historicalAsset(trx, command.financialSpaceId, command.quoteAssetId);
  await rateLock(trx, command.financialSpaceId, false);
  if (
    await trx
      .selectFrom('price_observations')
      .select('id')
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('id', '=', command.id)
      .executeTakeFirst()
  )
    throw new ConfigurationFailure('precondition_failed');
  const version = await advanceRateVersion(trx, command.financialSpaceId);
  const [integer, fraction = ''] = command.rate.split('.');
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  const row = await trx
    .insertInto('price_observations')
    .values({
      id: command.id,
      financial_space_id: command.financialSpaceId,
      base_asset_id: command.baseAssetId,
      quote_asset_id: command.quoteAssetId,
      rate_atoms: BigInt(integer! + fraction).toString(),
      rate_scale: fraction.length,
      observed_at: at,
      source: command.source,
      priority: command.priority,
      rate_version: version,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  const reference = {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    correlationId: reservation.correlationId,
    occurredAt: new Date(),
  };
  await createAuditWriter().append(trx, {
    ...reference,
    targetId: command.id,
    authentication,
    kind: 'price_observation.created',
  });
  await createOutboxWriter().append(trx, {
    ...reference,
    resourceId: command.financialSpaceId,
    kind: 'rate.updated',
    rateVersion: version,
  });
  return observation(row);
}
export async function readHistoricalRatePolicy(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  assetId: string,
) {
  const asset = await historicalAsset(trx, spaceId, assetId);
  return {
    asset_id: asset.id,
    version: asset.historical_policy_version,
    max_age_seconds: asset.historical_max_age_seconds,
    default_max_age_seconds: asset.kind === 'fiat' ? 604800 : 86400,
  };
}
export async function setHistoricalRatePolicy(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember'>,
  command: ConfigurationCommand & { readonly maxAgeSeconds: number | null },
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const work = await beginConfigurationCommand(trx, spaces, command, 'setHistoricalRatePolicy', [
    command.maxAgeSeconds,
  ]);
  if (work.replayed) return { resource_id: command.id };
  await rateLock(trx, command.financialSpaceId, false);
  const asset = await historicalAsset(trx, command.financialSpaceId, command.id);
  if (asset.historical_policy_version !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  if (
    command.maxAgeSeconds !== null &&
    (!Number.isInteger(command.maxAgeSeconds) ||
      command.maxAgeSeconds < 1 ||
      command.maxAgeSeconds > (asset.kind === 'fiat' ? 604800 : 86400))
  )
    throw invalid();
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  await trx
    .updateTable('assets')
    .set({
      historical_max_age_seconds: command.maxAgeSeconds,
      historical_policy_version: asset.historical_policy_version + 1,
    })
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .execute();
  const version = await advanceRateVersion(trx, command.financialSpaceId);
  const reference = {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    correlationId: reservation.correlationId,
    occurredAt: new Date(),
  };
  await createAuditWriter().append(trx, {
    ...reference,
    targetId: command.id,
    authentication,
    kind: 'asset.historical_policy_updated',
  });
  await createOutboxWriter().append(trx, {
    ...reference,
    resourceId: command.financialSpaceId,
    kind: 'rate.updated',
    rateVersion: version,
  });
  return { resource_id: command.id };
}
export interface HistoricalValuationRequest {
  readonly target_asset_id: string;
  readonly at: string | null;
  readonly effective_date: string | null;
  readonly timezone: string | null;
  readonly positions: readonly { readonly asset_id: string; readonly quantity: string }[];
}
export async function historicalCutoff(
  trx: Transaction<DatabaseSchema>,
  query: Pick<HistoricalValuationRequest, 'at' | 'effective_date' | 'timezone'>,
) {
  if (query.at !== null) {
    if (query.effective_date !== null || query.timezone !== null) throw invalid();
    return { date: historicalInstant(query.at), exclusive: false };
  }
  if (
    !query.effective_date ||
    !/^\d{4}-\d{2}-\d{2}$/.test(query.effective_date) ||
    !query.timezone ||
    query.timezone.length > 100
  )
    throw invalid();
  if (query.effective_date < '0001-01-01' || query.effective_date > '9999-12-30') throw invalid();
  const date = new Date(`${query.effective_date}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== query.effective_date)
    throw invalid();
  if (!isKnownTimeZone(query.timezone)) throw invalid();
  const row = await sql<{
    cutoff: Date;
  }>`SELECT ((${query.effective_date}::date + 1)::timestamp AT TIME ZONE ${query.timezone}) AS cutoff`.execute(
    trx,
  );
  return { date: row.rows[0]!.cutoff, exclusive: true };
}
/** Independent bounded calculator; neither reads journal amounts nor changes current-rate displays. */
export async function historicalValuation(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  query: HistoricalValuationRequest,
) {
  if (query.positions.length < 1 || query.positions.length > 100) throw invalid();
  const cutoff = await historicalCutoff(trx, query);
  await rateLock(trx, spaceId, true);
  const version = await rateVersion(trx, spaceId);
  const target = await historicalAsset(trx, spaceId, query.target_asset_id);
  let subtotal = 0n;
  const positions = [];
  for (const position of query.positions) {
    const asset = await historicalAsset(trx, spaceId, position.asset_id);
    const quantity = parseCanonicalQuantity(position.quantity, asset.decimal_places);
    if (!quantity.ok) throw invalid();
    const maxAge = Math.min(maximumAge(asset), maximumAge(target));
    const candidates = trx
      .selectFrom('price_observations')
      .selectAll()
      .where('financial_space_id', '=', spaceId)
      .where((eb) =>
        eb.or([
          eb.and([eb('base_asset_id', '=', asset.id), eb('quote_asset_id', '=', target.id)]),
          eb.and([eb('base_asset_id', '=', target.id), eb('quote_asset_id', '=', asset.id)]),
        ]),
      )
      .where('observed_at', cutoff.exclusive ? '<' : '<=', cutoff.date);
    const chosen =
      asset.id === target.id
        ? undefined
        : await candidates
            .where(
              'observed_at',
              '>=',
              new Date(
                Math.max(
                  cutoff.date.getTime() - maxAge * 1000,
                  Date.parse('0001-01-01T00:00:00.000Z'),
                ),
              ),
            )
            .orderBy('priority')
            .orderBy('observed_at', 'desc')
            .orderBy('id')
            .limit(1)
            .executeTakeFirst();
    const inverse = chosen?.base_asset_id === target.id;
    const rate = chosen ? observation(chosen) : null;
    const identities = [asset, target].map((a) => ({ ...a, contractAddress: a.contract_address }));
    let systemQuote = null;
    if (!chosen && asset.id !== target.id && asset.rate_source !== 'manual') {
      await enrollMarketAssets(trx, identities);
      const records = await readMarketObservations(
        trx,
        identities.flatMap((a) => {
          const instrument = marketInstrument(a);
          return instrument ? [instrument.id] : [];
        }),
        'historical',
        new Date(
          Math.max(cutoff.date.getTime() - maxAge * 1000, Date.parse('0001-01-01T00:00:00.000Z')),
        ),
        cutoff.date,
      );
      systemQuote = marketQuote(
        identities[0]!,
        identities[1]!,
        records,
        cutoff.date,
        'historical',
        maxAge,
        cutoff.exclusive,
      );
    }
    const atoms =
      asset.id === target.id
        ? quantity.atoms
        : chosen
          ? convertAtoms(
              quantity.atoms,
              asset.decimal_places,
              target.decimal_places,
              rate!.rate,
              inverse,
            )
          : systemQuote
            ? convertAtoms(
                quantity.atoms,
                asset.decimal_places,
                target.decimal_places,
                systemQuote.rate,
                systemQuote.inverse,
                systemQuote.basis,
              )
            : null;
    const reason: 'missing' | 'stale' | null =
      atoms !== null
        ? null
        : (await candidates.select('id').limit(1).executeTakeFirst())
          ? 'stale'
          : 'missing';
    if (atoms !== null) subtotal += atoms;
    positions.push({
      ...position,
      value: atoms === null ? null : formatAtomicQuantity(atoms, target.decimal_places),
      reason,
      max_age_seconds: maxAge,
      observation: rate,
      market_quote: systemQuote,
      orientation:
        asset.id === target.id
          ? ('identity' as const)
          : chosen
            ? inverse
              ? ('inverse' as const)
              : ('direct' as const)
            : systemQuote
              ? ('direct' as const)
              : null,
    });
  }
  return {
    target_asset_id: target.id,
    rate_version: version,
    cutoff: cutoff.date.toISOString(),
    cutoff_exclusive: cutoff.exclusive,
    effective_date: query.effective_date,
    timezone: query.timezone,
    rounding: 'half_even' as const,
    aggregation: 'convert_each_position_then_sum' as const,
    known_subtotal: formatAtomicQuantity(subtotal, target.decimal_places),
    incomplete: positions.some((p) => p.value === null),
    positions,
    unvalued_positions: positions.filter((p) => p.value === null),
  };
}
export async function listPriceObservations(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  baseAssetId: string,
  quoteAssetId: string,
  cursor?: string,
  limit = 50,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || baseAssetId === quoteAssetId)
    throw invalid();
  await historicalAsset(trx, spaceId, baseAssetId);
  await historicalAsset(trx, spaceId, quoteAssetId);
  const rows = await trx
    .selectFrom('price_observations')
    .selectAll()
    .where('financial_space_id', '=', spaceId)
    .where('base_asset_id', '=', baseAssetId)
    .where('quote_asset_id', '=', quoteAssetId)
    .$if(cursor !== undefined, (q) => q.where('id', '>', cursor!))
    .orderBy('id')
    .limit(limit + 1)
    .execute();
  return {
    observations: rows.slice(0, limit).map(observation),
    next_cursor: rows.length > limit ? rows[limit - 1]!.id : null,
  };
}
