// tenancy-family: foundation
import type { Transaction, Selectable } from 'kysely';
import type { DatabaseSchema, AssetsTable } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import { createAuditWriter, type AccountCreatedAuditReference } from '../audit/service.js';
import { createOutboxWriter } from '../events/outbox.js';
import {
  beginConfigurationCommand,
  ConfigurationFailure,
  type ConfigurationCommand,
} from '../commands/configuration.js';
import type { AssetIdentity } from './service.js';
import { formatAtomicQuantity } from '../ledger/opening-amount.js';
import type { MarketRate } from './valuation.js';

export const RATE_PATTERN = '^(?:0|[1-9][0-9]{0,47})(?:\\.[0-9]{1,30})?$';
export type RateSource = 'automatic' | 'frankfurter' | 'google' | 'coinbase' | 'manual';
type RateRecord = Pick<
  Selectable<AssetsTable>,
  | 'rate_source'
  | 'rate_version'
  | 'manual_quote_asset_id'
  | 'manual_rate_atoms'
  | 'manual_rate_scale'
  | 'manual_rate_at'
>;

export function rateConfiguration(row: RateRecord) {
  return {
    source: row.rate_source === 'manual' ? ('manual' as const) : ('automatic' as const),
    version: row.rate_version,
    quote_asset_id: row.manual_quote_asset_id,
    rate:
      row.manual_rate_atoms === null
        ? null
        : formatAtomicQuantity(BigInt(row.manual_rate_atoms), row.manual_rate_scale!),
    observed_at: row.manual_rate_at?.toISOString() ?? null,
  };
}
export async function readRateConfigurations(trx: Transaction<DatabaseSchema>, spaceId: string) {
  return trx
    .selectFrom('assets')
    .select([
      'id',
      'rate_source',
      'rate_version',
      'manual_quote_asset_id',
      'manual_rate_atoms',
      'manual_rate_scale',
      'manual_rate_at',
    ])
    .where('financial_space_id', '=', spaceId)
    .execute();
}

/** A manual observation belongs to one exact pair and never falls back silently. */
export function manualQuote(
  row: RateRecord,
  asset: AssetIdentity,
  target: AssetIdentity,
  now: Date,
): MarketRate | null {
  const age = now.getTime() - (row.manual_rate_at?.getTime() ?? NaN);
  const maxAge = asset.kind === 'fiat' && target.kind === 'fiat' ? 7 * 86400000 : 86400000;
  if (
    row.manual_quote_asset_id !== target.id ||
    !Number.isFinite(age) ||
    age < 0 ||
    age > maxAge ||
    row.manual_rate_atoms === null
  )
    return null;
  return {
    code: asset.code,
    rate: rateConfiguration(row).rate!,
    date: row.manual_rate_at!.toISOString().slice(0, 10),
    source: 'Manual',
    inverse: false,
  };
}

export async function setAssetRate(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember'>,
  command: ConfigurationCommand & {
    readonly source: RateSource;
    readonly quoteAssetId: string;
    readonly rate: string | null;
  },
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const work = await beginConfigurationCommand(trx, spaces, command, 'setAssetRate', [
    command.source,
    command.quoteAssetId,
    command.rate,
  ]);
  if (work.replayed) return { resource_id: command.id };
  // Serialize with primary-currency changes before locking the asset.
  const space = await trx
    .selectFrom('financial_spaces')
    .select('base_asset_id')
    .where('id', '=', command.financialSpaceId)
    .forUpdate()
    .executeTakeFirst();
  if (!space) throw new ConfigurationFailure('not_found');
  if (space.base_asset_id !== command.quoteAssetId)
    throw new ConfigurationFailure('precondition_failed');
  const prior = await trx
    .selectFrom('assets')
    .select(['id', 'rate_version'])
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .forUpdate()
    .executeTakeFirst();
  if (!prior) throw new ConfigurationFailure('not_found');
  if (prior.rate_version !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  if (
    command.id === command.quoteAssetId ||
    !['automatic', 'frankfurter', 'google', 'coinbase', 'manual'].includes(command.source) ||
    (command.source === 'manual'
      ? typeof command.rate !== 'string' ||
        !new RegExp(RATE_PATTERN).test(command.rate) ||
        !/[1-9]/.test(command.rate)
      : command.rate !== null)
  ) {
    throw new ConfigurationFailure('validation_failed');
  }
  const [integer, fraction = ''] = (command.rate ?? '0').split('.');
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  const now = new Date();
  await trx
    .updateTable('assets')
    .set({
      rate_source: command.source === 'manual' ? 'manual' : 'automatic',
      rate_version: prior.rate_version + 1,
      manual_quote_asset_id: command.source === 'manual' ? command.quoteAssetId : null,
      manual_rate_atoms:
        command.source === 'manual' ? BigInt(integer! + fraction).toString() : null,
      manual_rate_scale: command.source === 'manual' ? fraction.length : null,
      manual_rate_at: command.source === 'manual' ? now : null,
    })
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .execute();
  const reference = {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: command.id,
    resourceId: command.id,
    occurredAt: now,
    correlationId: reservation.correlationId,
    authentication,
  };
  await createAuditWriter().append(trx, { ...reference, kind: 'asset.rate_updated' });
  await createOutboxWriter().append(trx, { ...reference, kind: 'asset.updated' });
  return { resource_id: command.id };
}
