// tenancy-family: ledger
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
import { acquireLedgerWriteLock } from './journal.js';

export async function setAccountArchived(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember'>,
  command: ConfigurationCommand & { readonly archived: boolean },
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const work = await beginConfigurationCommand(trx, spaces, command, 'setAccountArchived', [
    command.archived,
  ]);
  if (work.replayed) return { resource_id: command.id };
  await acquireLedgerWriteLock(trx, command.financialSpaceId);
  const prior = await trx
    .selectFrom('accounts')
    .where('deleted_at', 'is', null)
    .select(['version', 'archived_at'])
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .where('visibility', '=', 'user')
    .forUpdate()
    .executeTakeFirst();
  if (!prior) throw new ConfigurationFailure('not_found');
  if (prior.version !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  const occurredAt = new Date();
  await trx
    .updateTable('accounts')
    .set({
      archived_at: command.archived ? (prior.archived_at ?? occurredAt) : null,
      version: prior.version + 1,
      updated_at: occurredAt,
    })
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .execute();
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
    kind: command.archived ? 'account.archived' : 'account.unarchived',
  });
  await createOutboxWriter().append(trx, { ...reference, archived: command.archived });
  return { resource_id: command.id };
}
