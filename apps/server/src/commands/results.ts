// tenancy-family: command idempotency and replay
import { createHash, randomUUID } from 'node:crypto';

import { sql, type Selectable, type Transaction } from 'kysely';

import { sqlstateOf, type DatabaseSchema } from '../database.js';
import { LIMITS } from '../limits.js';

type MutationRow = Selectable<DatabaseSchema['mutation_results']>;
const resourceTypes = {
  createBankHistory: 'bank_history',
  fetchBankHistoryPage: 'bank_history',
  applyBankHistory: 'bank_history',
  startBankAuthorization: 'bank_authorization',
  completeBankAuthorization: 'bank_connection',
  refreshBankBalances: 'bank_connection',
  setBankAccountSettings: 'bank_connection',
  setCryptoReviewSettings: 'crypto_connection',
  applyCryptoReview: 'crypto_connection',
  createCryptoConnection: 'crypto_connection',
  revokeCryptoConnection: 'crypto_connection',
  createBankProviderCredential: 'bank_provider_credential',
  revokeBankProviderCredential: 'bank_provider_credential',
  updateSpaceSettings: 'financial_space',
  setAccountArchived: 'account',
  setAccountOrganization: 'account',
  deleteUnusedAccount: 'account',
  setAccountWallet: 'account',
  setService: 'service',
  setCustomServiceProvider: 'service_provider',
  setWallet: 'wallet',
  setWalletReference: 'wallet_reference',
  setDebt: 'debt',
  deleteDebt: 'debt',
  setSchedule: 'schedule',
  resolveSchedule: 'schedule',
  setBudget: 'budget',
  setCategory: 'category',
  createPropertyObject: 'property_object',
  setPropertyValuation: 'property_object',
  setPropertyOwners: 'property_object',
  setPerson: 'person',
  setTransactionField: 'transaction_field',
  setAccountOwners: 'account',
  setWalletOwners: 'wallet',
  setTag: 'tag',
  setAssetRate: 'asset',
  createPriceObservation: 'price_observation',
  setHistoricalRatePolicy: 'asset',
  setAssetPresentation: 'asset',
  createAccount: 'account',
  createWalletAccount: 'account',
  createOpening: 'journal_entry',
  createCategory: 'category',
  createTransaction: 'journal_entry',
  createTransfer: 'journal_entry',
  correctJournalEntry: 'journal_entry',
  applyImport: 'import_result',
} as const satisfies Record<MutationRow['operation_id'], MutationRow['result_resource_type']>;

export interface MutationLockIdentity {
  readonly financialSpaceId: string;
  readonly actorId: string;
  readonly operationId: MutationRow['operation_id'];
  readonly idempotencyKeyHash: string;
}

export interface MutationIdentity extends MutationLockIdentity {
  readonly requestDigest: string;
}

export type MutationLookup =
  | { readonly kind: 'absent' }
  | { readonly kind: 'conflict' }
  | {
      readonly kind: 'replay';
      readonly correlationId: string;
      readonly resourceId: string;
    };

export interface MutationResults {
  find(trx: Transaction<DatabaseSchema>, identity: MutationIdentity): Promise<MutationLookup>;
  /** Serializes one idempotency tuple, but never beyond the versioned wait bound. */
  acquireLock(trx: Transaction<DatabaseSchema>, identity: MutationLockIdentity): Promise<void>;
  reserve(
    trx: Transaction<DatabaseSchema>,
    identity: MutationIdentity,
    resourceId: string,
  ): Promise<{ readonly correlationId: string }>;
}

/** Hashes an opaque boundary value so neither command keys nor canonical inputs are stored. */
export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export class IdempotencyLockTimeout extends Error {
  constructor() {
    super('the idempotency tuple remained locked past its bounded deadline');
    this.name = 'IdempotencyLockTimeout';
  }
}

/**
 * Maps the complete idempotency scope to PostgreSQL's signed 64-bit advisory-lock key.
 * A hash collision can only serialize unrelated commands temporarily; the full unique
 * database tuple remains the durable duplicate-prevention guarantee.
 */
export function idempotencyLockKey(identity: MutationLockIdentity): string {
  const material = [
    identity.financialSpaceId,
    identity.operationId === 'applyImport' ? 'source-set' : identity.actorId,
    identity.operationId,
    identity.idempotencyKeyHash,
  ]
    .map((part) => `${String(Buffer.byteLength(part, 'utf8'))}:${part}`)
    .join('');
  const digest = createHash('sha256').update(material, 'utf8').digest();
  return BigInt.asIntN(64, digest.readBigUInt64BE(0)).toString();
}

export function createMutationResults(): MutationResults {
  async function find(
    trx: Transaction<DatabaseSchema>,
    identity: MutationIdentity,
  ): Promise<MutationLookup> {
    const existing = await trx
      .selectFrom('mutation_results')
      .select(['id', 'request_digest', 'result_resource_id'])
      .where('financial_space_id', '=', identity.financialSpaceId)
      .where('actor_id', '=', identity.actorId)
      .where('operation_id', '=', identity.operationId)
      .where('idempotency_key_hash', '=', identity.idempotencyKeyHash)
      .executeTakeFirst();
    if (existing === undefined) {
      return { kind: 'absent' };
    }
    if (existing.request_digest !== identity.requestDigest) {
      return { kind: 'conflict' };
    }
    return {
      kind: 'replay',
      correlationId: existing.id,
      resourceId: existing.result_resource_id,
    };
  }

  return {
    find,

    async acquireLock(trx, identity) {
      const lockKey = idempotencyLockKey(identity);
      const lockTimeout = `${String(LIMITS.idempotencyWaitMilliseconds)}ms`;
      const previous = await sql<{
        value: string;
      }>`select current_setting('lock_timeout') as value`.execute(trx);
      const previousLockTimeout = previous.rows[0]?.value;
      if (previousLockTimeout === undefined) {
        throw new Error('database did not return its lock timeout');
      }

      await sql`select set_config('lock_timeout', ${lockTimeout}, true)`.execute(trx);
      try {
        await sql`select pg_advisory_xact_lock(${lockKey}::bigint)`.execute(trx);
      } catch (error) {
        if (sqlstateOf(error) === '55P03') {
          throw new IdempotencyLockTimeout();
        }
        throw error;
      }
      await sql`select set_config('lock_timeout', ${previousLockTimeout}, true)`.execute(trx);
    },

    async reserve(trx, identity, resourceId) {
      const correlationId = randomUUID();
      await trx
        .insertInto('mutation_results')
        .values({
          id: correlationId,
          financial_space_id: identity.financialSpaceId,
          actor_id: identity.actorId,
          operation_id: identity.operationId,
          idempotency_key_hash: identity.idempotencyKeyHash,
          request_digest: identity.requestDigest,
          result_resource_type: resourceTypes[identity.operationId],
          result_resource_id: resourceId,
        })
        .execute();

      return { correlationId };
    },
  };
}

/** Internal import application authority: ordinary command reservations cannot authorize a batch. */
export async function requireImportReservation(
  trx: Transaction<DatabaseSchema>,
  reference: {
    readonly financialSpaceId: string;
    readonly actorId: string;
    readonly correlationId: string;
    readonly planDigest: string;
  },
): Promise<void> {
  const row = await trx
    .selectFrom('mutation_results')
    .select('id')
    .where('financial_space_id', '=', reference.financialSpaceId)
    .where('actor_id', '=', reference.actorId)
    .where('id', '=', reference.correlationId)
    .where('operation_id', '=', 'applyImport')
    .where('request_digest', '=', reference.planDigest)
    .where('result_resource_type', '=', 'import_result')
    .executeTakeFirst();
  if (row === undefined) throw new Error('import_reservation_required');
}

/** Stable evidence for reporting valuation dates; only Commands reads replay metadata. */
export async function readResourceCreationTimes(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  operation: 'setBudget' | 'setSchedule',
  ids: readonly string[],
) {
  if (!ids.length) return new Map<string, Date>();
  const rows = await trx
    .selectFrom('mutation_results')
    .select('result_resource_id')
    .select(sql<Date>`min(created_at)`.as('created_at'))
    .where('financial_space_id', '=', spaceId)
    .where('operation_id', '=', operation)
    .where('result_resource_id', 'in', ids)
    .groupBy('result_resource_id')
    .execute();
  return new Map(rows.map((row) => [row.result_resource_id, row.created_at]));
}
