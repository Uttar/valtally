// tenancy-family: command idempotency and replay
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import {
  createMutationResults,
  IdempotencyLockTimeout,
  sha256,
  type MutationIdentity,
} from './results.js';

export class ConfigurationFailure extends Error {
  constructor(
    readonly code:
      | 'not_found'
      | 'precondition_failed'
      | 'validation_failed'
      | 'idempotency_conflict'
      | 'idempotency_in_progress',
  ) {
    super(code);
  }
}
export interface ConfigurationCommand {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly id: string;
  readonly expectedVersion: number;
  readonly idempotencyKey: string;
}
/** Personal-setup producers share the existing command reservation protocol. */
export async function beginConfigurationCommand(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember'>,
  command: ConfigurationCommand,
  operationId:
    | 'setAccountArchived'
    | 'setAssetRate'
    | 'createPriceObservation'
    | 'setHistoricalRatePolicy'
    | 'setAssetPresentation'
    | 'setAccountOrganization'
    | 'deleteUnusedAccount'
    | 'setAccountWallet'
    | 'setService'
    | 'setCustomServiceProvider'
    | 'setWallet'
    | 'setWalletReference'
    | 'setDebt'
    | 'deleteDebt'
    | 'setSchedule'
    | 'resolveSchedule'
    | 'setBudget'
    | 'setCategory'
    | 'createPropertyObject'
    | 'setPropertyValuation'
    | 'setPropertyOwners'
    | 'setPerson'
    | 'setTransactionField'
    | 'setAccountOwners'
    | 'setWalletOwners'
    | 'setTag',
  values: readonly unknown[],
) {
  if (!(await spaces.isMember(trx, command.actorId, command.financialSpaceId)))
    throw new ConfigurationFailure('not_found');
  const mutations = createMutationResults();
  const identity: MutationIdentity = {
    actorId: command.actorId,
    financialSpaceId: command.financialSpaceId,
    operationId,
    idempotencyKeyHash: sha256(command.idempotencyKey),
    requestDigest: sha256(
      JSON.stringify([1, command.financialSpaceId, command.id, command.expectedVersion, ...values]),
    ),
  };
  try {
    await mutations.acquireLock(trx, identity);
  } catch (error) {
    if (error instanceof IdempotencyLockTimeout)
      throw new ConfigurationFailure('idempotency_in_progress');
    throw error;
  }
  const result = await mutations.find(trx, identity);
  if (result.kind === 'conflict') throw new ConfigurationFailure('idempotency_conflict');
  return { mutations, identity, replayed: result.kind === 'replay' };
}
