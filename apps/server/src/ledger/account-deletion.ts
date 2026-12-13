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
import { acquireLedgerWriteLock, allocateConfigurationVersion } from './journal.js';
import { readAccountEditability } from './account-editability.js';

/** Retain immutable result/audit foreign keys; a tombstone cannot be restored or funded. */
export async function deleteUnusedAccount(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember'>,
  command: ConfigurationCommand,
  authentication: AccountCreatedAuditReference['authentication'],
) {
  const work = await beginConfigurationCommand(trx, spaces, command, 'deleteUnusedAccount', []);
  if (work.replayed) return { resource_id: command.id };
  await acquireLedgerWriteLock(trx, command.financialSpaceId);
  await trx
    .selectFrom('accounts')
    .select('id')
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .forUpdate()
    .executeTakeFirst();
  const eligibility = await readAccountEditability(trx, command.financialSpaceId, command.id);
  if (eligibility.version !== command.expectedVersion)
    throw new ConfigurationFailure('precondition_failed');
  if (!eligibility.can_delete) throw new ConfigurationFailure('validation_failed');
  const reservation = await work.mutations.reserve(trx, work.identity, command.id);
  const occurredAt = new Date();
  await trx
    .updateTable('accounts')
    .set({
      deleted_at: occurredAt,
      archived_at: occurredAt,
      wallet_id: null,
      service_id: null,
      version: command.expectedVersion + 1,
      updated_at: occurredAt,
    })
    .where('financial_space_id', '=', command.financialSpaceId)
    .where('id', '=', command.id)
    .execute();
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
  await createAuditWriter().append(trx, { ...reference, kind: 'account.deleted' });
  await createOutboxWriter().append(trx, { ...reference, kind: 'account.deleted' });
  return { resource_id: command.id };
}
