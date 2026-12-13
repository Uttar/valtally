import { delegation } from '../access/delegation.js';
// tenancy-family: audit resources
import { randomUUID } from 'node:crypto';

import type { Insertable, Transaction } from 'kysely';

import type { DatabaseSchema } from '../database.js';

export interface AccountCreatedAuditReference {
  readonly kind?:
    | 'bank_authorization.created'
    | 'bank_connection.configured'
    | 'bank_connection.history_updated'
    | 'bank_connection.created'
    | 'bank_connection.balances_updated'
    | 'crypto_connection.configured'
    | 'crypto_connection.reviewed'
    | 'crypto_connection.created'
    | 'crypto_connection.revoked'
    | 'bank_provider_credential.created'
    | 'bank_provider_credential.revoked'
    | 'debt.updated'
    | 'debt.deleted'
    | 'schedule.updated'
    | 'budget.updated'
    | 'account.created'
    | 'account.deleted'
    | 'account.organization_updated'
    | 'account.wallet_updated'
    | 'service.updated'
    | 'service_provider.updated'
    | 'property_object.created'
    | 'property_object.valued'
    | 'property_object.owners_updated'
    | 'person.updated'
    | 'transaction_field.updated'
    | 'wallet.updated'
    | 'wallet_reference.updated'
    | 'account.archived'
    | 'account.unarchived'
    | 'asset.rate_updated'
    | 'price_observation.created'
    | 'asset.historical_policy_updated'
    | 'asset.presentation_updated'
    | 'space.reporting_currency_updated';
  readonly financialSpaceId: string;
  readonly actorId: string;
  readonly targetId: string;
  readonly correlationId: string;
  readonly occurredAt: Date;
  readonly authentication:
    | { readonly mechanism: 'oauth_connection'; readonly aiConnectionId: string }
    | { readonly mechanism: 'owner_session' }
    | { readonly mechanism: 'scheduled' }
    | {
        readonly mechanism: 'personal_access_token';
        readonly personalAccessTokenId: string;
      };
}

export interface PersonalAccessTokenAuditReference {
  readonly authentication?: { readonly mechanism: 'local_console' };
  readonly kind: 'personal_access_token.issued' | 'personal_access_token.revoked';
  readonly financialSpaceId: string;
  readonly actorId: string;
  readonly targetId: string;
  readonly correlationId: string;
  readonly occurredAt: Date;
}

export interface JournalEntryCreatedAuditReference {
  readonly kind:
    | 'journal_entry.created'
    | 'journal_entry.edited'
    | 'journal_entry.deleted'
    | 'journal_entry.restored';
  readonly financialSpaceId: string;
  readonly actorId: string;
  readonly targetId: string;
  readonly correlationId: string;
  readonly occurredAt: Date;
  readonly authentication: AccountCreatedAuditReference['authentication'];
}

export interface CategoryCreatedAuditReference {
  readonly kind: 'category.created' | 'category.updated' | 'tag.created' | 'tag.updated';
  readonly financialSpaceId: string;
  readonly actorId: string;
  readonly targetId: string;
  readonly correlationId: string;
  readonly occurredAt: Date;
  readonly authentication: AccountCreatedAuditReference['authentication'];
}

export type AuditReference =
  | AccountCreatedAuditReference
  | CategoryCreatedAuditReference
  | JournalEntryCreatedAuditReference
  | PersonalAccessTokenAuditReference;

export interface AuditWriter {
  append(trx: Transaction<DatabaseSchema>, reference: AuditReference): Promise<void>;
}

function auditRow(reference: AuditReference): Insertable<DatabaseSchema['audit_events']> {
  const delegated = delegation();
  if (
    delegated &&
    (reference.actorId !== delegated.principal.actorId ||
      reference.financialSpaceId !== delegated.principal.financialSpaceId ||
      reference.kind?.startsWith('personal_access_token.') ||
      !delegated.principal.canWrite)
  )
    throw new Error('delegation_audit_mismatch');
  const authentication = delegated
    ? { mechanism: 'oauth_connection' as const, aiConnectionId: delegated.principal.connectionId }
    : 'authentication' in reference
      ? (reference.authentication ?? { mechanism: 'owner_session' as const })
      : { mechanism: 'owner_session' as const };
  return {
    id: randomUUID(),
    financial_space_id: reference.financialSpaceId,
    actor_type: 'user',
    actor_id: reference.actorId,
    action: reference.kind ?? 'account.created',
    target_type: reference.kind?.startsWith('crypto_connection.')
      ? 'crypto_connection'
      : reference.kind === 'price_observation.created'
        ? 'price_observation'
        : reference.kind === 'schedule.updated'
          ? 'schedule'
          : reference.kind?.startsWith('debt.')
            ? 'debt'
            : reference.kind === 'budget.updated'
              ? 'budget'
              : reference.kind === 'bank_authorization.created'
                ? 'bank_authorization'
                : reference.kind?.startsWith('bank_connection.')
                  ? 'bank_connection'
                  : reference.kind?.startsWith('bank_provider_credential.')
                    ? 'bank_provider_credential'
                    : reference.kind === 'space.reporting_currency_updated'
                      ? 'financial_space'
                      : reference.kind === 'person.updated'
                        ? 'person'
                        : reference.kind === 'transaction_field.updated'
                          ? 'transaction_field'
                          : reference.kind === 'service_provider.updated'
                            ? 'service_provider'
                            : reference.kind === 'service.updated'
                              ? 'service'
                              : reference.kind === 'wallet.updated'
                                ? 'wallet'
                                : reference.kind === 'wallet_reference.updated'
                                  ? 'wallet_reference'
                                  : reference.kind === undefined ||
                                      reference.kind.startsWith('account.')
                                    ? 'account'
                                    : reference.kind.startsWith('asset.')
                                      ? 'asset'
                                      : reference.kind.startsWith('journal_entry.')
                                        ? 'journal_entry'
                                        : reference.kind.startsWith('category.')
                                          ? 'category'
                                          : reference.kind.startsWith('tag.')
                                            ? 'tag'
                                            : reference.kind.startsWith('property_object.')
                                              ? 'property_object'
                                              : 'personal_access_token',
    target_id: reference.targetId,
    source: authentication.mechanism === 'local_console' ? 'local_console' : 'api',
    correlation_id: reference.correlationId,
    safe_metadata: { version: 1 },
    occurred_at: reference.occurredAt,
    authentication_mechanism: authentication.mechanism,
    authentication_ai_connection_id:
      authentication.mechanism === 'oauth_connection' ? authentication.aiConnectionId : null,
    authentication_personal_access_token_id:
      authentication.mechanism === 'personal_access_token'
        ? authentication.personalAccessTokenId
        : null,
  };
}
export function createAuditWriter(): AuditWriter {
  return {
    async append(trx, reference) {
      await trx.insertInto('audit_events').values(auditRow(reference)).execute();
    },
  };
}

/** Append closed audit records together in the caller's transaction. */
export async function appendAuditBatch(
  trx: Transaction<DatabaseSchema>,
  references: readonly (JournalEntryCreatedAuditReference | CategoryCreatedAuditReference)[],
): Promise<void> {
  for (let offset = 0; offset < references.length; offset += 1000) {
    await trx
      .insertInto('audit_events')
      .values(references.slice(offset, offset + 1000).map(auditRow))
      .execute();
  }
}
