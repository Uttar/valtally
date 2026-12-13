// tenancy-family: foundation
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import { createAuditWriter, type AccountCreatedAuditReference } from '../audit/service.js';
import { createOutboxWriter } from '../events/outbox.js';
import {
  beginConfigurationCommand,
  ConfigurationFailure,
  type ConfigurationCommand,
} from '../commands/configuration.js';
import { assetIdentity, ASSET_COLUMNS } from './service.js';

/** Assets alone writes presentation; coordinates/precision never enter this command. */
export async function setAssetPresentation(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember'>,
  command: ConfigurationCommand & {
    readonly displayName: string | null;
    readonly shortDesignation: string | null;
  },
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const work = await beginConfigurationCommand(trx, spaces, command, 'setAssetPresentation', [
    command.displayName,
    command.shortDesignation,
  ]);
  if (work.replayed) return { resource_id: command.id };
  for (const [value, bound] of [
    [command.displayName, 120],
    [command.shortDesignation, 24],
  ] as const) {
    if (value !== null && (value.trim().length === 0 || [...value].length > bound))
      throw new ConfigurationFailure('validation_failed');
  }
  const prior = await trx
    .selectFrom('assets')
    .select('presentation_version')
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .forUpdate()
    .executeTakeFirst();
  if (!prior) throw new ConfigurationFailure('not_found');
  if (prior.presentation_version !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  await trx
    .updateTable('assets')
    .set({
      display_name: command.displayName,
      short_designation: command.shortDesignation,
      presentation_version: prior.presentation_version + 1,
    })
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .execute();
  const reference = {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: command.id,
    resourceId: command.id,
    occurredAt: new Date(),
    correlationId: reservation.correlationId,
    authentication,
  };
  await createAuditWriter().append(trx, { ...reference, kind: 'asset.presentation_updated' });
  await createOutboxWriter().append(trx, { ...reference, kind: 'asset.updated' });
  return { resource_id: command.id };
}

export async function listAssets(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  page: { limit: number; cursor?: string | undefined },
) {
  const rows = await trx
    .selectFrom('assets')
    .select(ASSET_COLUMNS)
    .where('financial_space_id', '=', financialSpaceId)
    .$if(page.cursor !== undefined, (q) => q.where('id', '>', page.cursor!))
    .orderBy('id')
    .limit(page.limit + 1)
    .execute();
  return {
    assets: rows.slice(0, page.limit).map(assetIdentity),
    next_cursor: rows.length > page.limit ? rows[page.limit - 1]!.id : null,
  };
}
