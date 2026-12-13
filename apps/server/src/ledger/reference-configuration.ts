// tenancy-family: ledger
import {
  categoryAppearanceFields,
  categoryAppearanceDigest,
  categoryAppearanceChanges,
  type CategoryAppearance,
} from './category-appearance.js';
import { categoryPath, validateCategoryParent } from './category-tree.js';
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
import { acquireLedgerWriteLock, allocateConfigurationVersion } from './journal.js';

export async function readReferenceConfiguration(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  kind: 'category' | 'tag',
  id: string,
) {
  const row =
    kind === 'category'
      ? await trx
          .selectFrom('categories')
          .select([
            'id',
            'name',
            'version',
            'archived_at',
            'direction',
            'parent_id',
            'icon',
            'color',
            'sort_order',
          ])
          .select(categoryPath(spaceId, 'categories.id').as('path'))
          .where('financial_space_id', '=', spaceId)
          .where('id', '=', id)
          .executeTakeFirst()
      : await trx
          .selectFrom('tags')
          .select(['id', 'name', 'version', 'archived_at'])
          .where('financial_space_id', '=', spaceId)
          .where('id', '=', id)
          .executeTakeFirst();
  if (!row) throw new ConfigurationFailure('not_found');
  const { archived_at, ...value } = row;
  return { ...value, archived: archived_at !== null };
}

export async function setReferenceConfiguration(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember'>,
  command: ConfigurationCommand &
    CategoryAppearance & {
      readonly kind: 'category' | 'tag';
      readonly name?: string;
      readonly archived: boolean;
      readonly parentId?: string | null;
    },
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const work = await beginConfigurationCommand(
    trx,
    spaces,
    command,
    command.kind === 'category' ? 'setCategory' : 'setTag',
    [
      command.name ?? null,
      command.archived,
      ...(command.parentId === undefined ? [] : [command.parentId]),
      ...categoryAppearanceDigest(command),
    ],
  );
  if (work.replayed) return { resource_id: command.id };
  if (
    command.name !== undefined &&
    (!command.name.trim() ||
      command.name.length > 80 ||
      command.name.includes('\u0000') ||
      /[\p{Cs}]/u.test(command.name))
  )
    throw new ConfigurationFailure('validation_failed');
  if (
    categoryAppearanceFields(command).length ||
    (command.kind === 'tag' && categoryAppearanceDigest(command).length)
  )
    throw new ConfigurationFailure('validation_failed');
  await acquireLedgerWriteLock(trx, command.financialSpaceId);
  const prior =
    command.kind === 'category'
      ? await trx
          .selectFrom('categories')
          .select(['id', 'version', 'archived_at', 'parent_id'])
          .where('financial_space_id', '=', command.financialSpaceId)
          .where('id', '=', command.id)
          .forUpdate()
          .executeTakeFirst()
      : await trx
          .selectFrom('tags')
          .select(['id', 'version', 'archived_at'])
          .where('financial_space_id', '=', command.financialSpaceId)
          .where('id', '=', command.id)
          .forUpdate()
          .executeTakeFirst();
  if (!prior) throw new ConfigurationFailure('not_found');
  if (prior.version !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  if (
    command.kind === 'category' &&
    (command.parentId !== undefined || (!command.archived && prior.archived_at !== null))
  ) {
    const category = await trx
      .selectFrom('categories')
      .select(['direction', 'parent_id'])
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('id', '=', command.id)
      .executeTakeFirstOrThrow();
    await validateCategoryParent(
      trx,
      command.financialSpaceId,
      command.id,
      category.direction,
      command.parentId === undefined ? category.parent_id : command.parentId,
    );
  }
  // Require explicit child organization before hiding a parent.
  if (
    command.kind === 'category' &&
    command.archived &&
    (await trx
      .selectFrom('categories')
      .select('id')
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('parent_id', '=', command.id)
      .where('archived_at', 'is', null)
      .executeTakeFirst())
  )
    throw new ConfigurationFailure('validation_failed');
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  const occurredAt = new Date();
  const changes = {
    ...(command.name === undefined ? {} : { name: command.name }),
    archived_at: command.archived ? (prior.archived_at ?? occurredAt) : null,
    version: prior.version + 1,
  };
  if (command.kind === 'category')
    await trx
      .updateTable('categories')
      .set({
        ...changes,
        ...(command.name === undefined ? {} : { template_code: null }),
        ...categoryAppearanceChanges(command),
        ...(command.parentId === undefined ? {} : { parent_id: command.parentId }),
      })
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('id', '=', command.id)
      .execute();
  else
    await trx
      .updateTable('tags')
      .set(changes)
      .where('financial_space_id', '=', command.financialSpaceId)
      .where('id', '=', command.id)
      .execute();
  // Category moves change descendant report selections even without new postings.
  // Advance the shared generation so existing report continuations cannot mix trees.
  if (
    command.kind === 'category' &&
    command.parentId !== undefined &&
    'parent_id' in prior &&
    command.parentId !== prior.parent_id
  )
    await allocateConfigurationVersion(trx, command.financialSpaceId, occurredAt);
  const reference = {
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: command.id,
    resourceId: command.id,
    occurredAt,
    correlationId: reservation.correlationId,
    authentication,
  };
  await createAuditWriter().append(trx, {
    ...reference,
    kind: command.kind === 'category' ? 'category.updated' : 'tag.updated',
  });
  await createOutboxWriter().append(trx, {
    ...reference,
    kind: command.kind === 'category' ? 'category.updated' : 'tag.updated',
    archived: command.archived,
  });
  return { resource_id: command.id };
}
