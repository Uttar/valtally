// tenancy-family: imports
import { createPrivateKey, randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { withTenantContext } from '../../tenancy.js';
import { sessionAuthenticated } from '../../access/personal-access-tokens.js';
import { createAuditWriter } from '../../audit/service.js';
import { createOutboxWriter } from '../../events/outbox.js';
import { createMutationResults, sha256, IdempotencyLockTimeout } from '../../commands/results.js';
import { createBankSecretVault } from './secrets.js';

export type BankCredentialInput = {
  readonly name: string;
} & (
  | {
      readonly provider: 'enable_banking';
      readonly application_id: string;
      readonly private_key: string;
    }
  | { readonly provider: 'simplefin'; readonly setup_token: string }
);
export interface BankOwner {
  readonly actorId: string;
  readonly financialSpaceId: string;
}
export class BankConfigurationFailure extends Error {
  constructor(
    readonly code:
      | 'not_found'
      | 'validation_failed'
      | 'authentication_required'
      | 'idempotency_conflict'
      | 'idempotency_in_progress',
  ) {
    super(code);
  }
}
const metadataColumns = [
  'id',
  'provider',
  'ownership',
  'name',
  'application_id',
  'created_at',
  'revoked_at',
] as const;
export function normalizeBankCredential(input: BankCredentialInput): string {
  if (
    !input.name.trim() ||
    input.name.length > 80 ||
    input.name.includes('\u0000') ||
    /[\p{Cs}]/u.test(input.name)
  )
    throw new BankConfigurationFailure('validation_failed');
  if (input.provider === 'simplefin') {
    if (!/^[A-Za-z0-9+/=_-]{1,8192}$/.test(input.setup_token))
      throw new BankConfigurationFailure('validation_failed');
    return input.setup_token;
  }
  if (
    input.provider !== 'enable_banking' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.application_id) ||
    input.private_key.length > 16000
  )
    throw new BankConfigurationFailure('validation_failed');
  try {
    const key = createPrivateKey(input.private_key);
    const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
    if (key.asymmetricKeyType !== 'rsa' || bits < 2048 || bits > 8192) throw new Error();
    return key.export({ type: 'pkcs8', format: 'pem' }).toString();
  } catch {
    throw new BankConfigurationFailure('validation_failed');
  }
}
export async function requireBankOwner(trx: Transaction<DatabaseSchema>, owner: BankOwner) {
  const row = await trx
    .selectFrom('financial_space_members')
    .select('id')
    .where('financial_space_id', '=', owner.financialSpaceId)
    .where('user_id', '=', owner.actorId)
    .executeTakeFirst();
  if (!row) throw new BankConfigurationFailure('not_found');
}
export function createBankCredentialsService(db: Kysely<DatabaseSchema>, masterKey: Buffer) {
  const vault = createBankSecretVault(masterKey);
  const mutations = createMutationResults();
  const audit = createAuditWriter();
  const outbox = createOutboxWriter();
  return {
    async list(owner: BankOwner, cursor?: string) {
      return withTenantContext(db, owner, async (trx) => {
        await requireBankOwner(trx, owner);
        const rows = await trx
          .selectFrom('bank_provider_credentials')
          .select(metadataColumns)
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '>', cursor ?? '00000000-0000-0000-0000-000000000000')
          .orderBy('id')
          .limit(51)
          .execute();
        return { items: rows.slice(0, 50), next_cursor: rows.length > 50 ? rows[49]!.id : null };
      });
    },
    async revoke(
      owner: BankOwner & { readonly sessionId: string },
      credentialId: string,
    ): Promise<void> {
      return withTenantContext(db, owner, async (trx) => {
        await requireBankOwner(trx, owner);
        if (!(await sessionAuthenticated(trx, owner.sessionId, owner.actorId)))
          throw new BankConfigurationFailure('authentication_required');
        // Remote operations hold a shared row lock while using a credential. A
        // completed revocation therefore fences subsequent provider requests.
        const current = await trx
          .selectFrom('bank_provider_credentials')
          .select(['id', 'revoked_at'])
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', credentialId)
          .forUpdate()
          .executeTakeFirst();
        if (!current) throw new BankConfigurationFailure('not_found');
        if (current.revoked_at !== null) return;
        const revoked = await trx
          .updateTable('bank_provider_credentials')
          .set({ secret_envelope: null, revoked_at: sql<Date>`statement_timestamp()` })
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', current.id)
          .returning('revoked_at')
          .executeTakeFirstOrThrow();
        const reservation = await mutations.reserve(
          trx,
          {
            financialSpaceId: owner.financialSpaceId,
            actorId: owner.actorId,
            operationId: 'revokeBankProviderCredential',
            idempotencyKeyHash: sha256(randomUUID()),
            requestDigest: sha256(
              JSON.stringify([owner.financialSpaceId, owner.actorId, current.id, 'revoke']),
            ),
          },
          current.id,
        );
        const reference = {
          ...owner,
          correlationId: reservation.correlationId,
          occurredAt: revoked.revoked_at!,
        };
        await audit.append(trx, {
          ...reference,
          kind: 'bank_provider_credential.revoked',
          targetId: current.id,
          authentication: { mechanism: 'owner_session' },
        });
        await outbox.append(trx, {
          ...reference,
          kind: 'bank_provider_credential.revoked',
          resourceId: current.id,
        });
      });
    },
    async create(
      owner: BankOwner & { readonly sessionId: string; readonly idempotencyKey: string },
      input: BankCredentialInput,
    ) {
      return withTenantContext(db, owner, async (trx) => {
        await requireBankOwner(trx, owner);
        if (!(await sessionAuthenticated(trx, owner.sessionId, owner.actorId)))
          throw new BankConfigurationFailure('authentication_required');
        const secret = normalizeBankCredential(input);
        const applicationId =
          input.provider === 'enable_banking' ? input.application_id.toLowerCase() : null;
        const identity = {
          ...owner,
          financialSpaceId: owner.financialSpaceId.toLowerCase(),
          actorId: owner.actorId.toLowerCase(),
          operationId: 'createBankProviderCredential' as const,
          idempotencyKeyHash: sha256(owner.idempotencyKey),
          requestDigest: vault.digest(
            JSON.stringify([
              1,
              owner.financialSpaceId.toLowerCase(),
              owner.actorId.toLowerCase(),
              input.provider,
              input.name,
              applicationId,
              secret,
            ]),
          ),
        };
        try {
          await mutations.acquireLock(trx, identity);
        } catch (error) {
          if (error instanceof IdempotencyLockTimeout)
            throw new BankConfigurationFailure('idempotency_in_progress');
          throw error;
        }
        const existing = await mutations.find(trx, identity);
        if (existing.kind === 'conflict')
          throw new BankConfigurationFailure('idempotency_conflict');
        if (existing.kind === 'replay') {
          const replay = await trx
            .selectFrom('bank_provider_credentials')
            .select(metadataColumns)
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('id', '=', existing.resourceId)
            .executeTakeFirst();
          if (!replay) throw new BankConfigurationFailure('not_found');
          return replay;
        }
        const id = randomUUID();
        const result = await trx
          .insertInto('bank_provider_credentials')
          .values({
            id,
            financial_space_id: owner.financialSpaceId,
            owner_user_id: owner.actorId,
            provider: input.provider,
            ownership: 'byo',
            name: input.name,
            application_id: applicationId,
            secret_envelope: vault.seal({ ...owner, id, provider: input.provider }, secret),
          })
          .returning(metadataColumns)
          .executeTakeFirstOrThrow();
        const { correlationId } = await mutations.reserve(trx, identity, id);
        const reference = { ...owner, correlationId, occurredAt: result.created_at };
        await audit.append(trx, {
          ...reference,
          kind: 'bank_provider_credential.created',
          targetId: id,
          authentication: { mechanism: 'owner_session' },
        });
        await outbox.append(trx, {
          ...reference,
          kind: 'bank_provider_credential.created',
          resourceId: id,
        });
        return result;
      });
    },
  };
}
export type BankCredentialsService = ReturnType<typeof createBankCredentialsService>;
