// tenancy-family: foundation
import { randomUUID } from 'node:crypto';

import { sql, type Transaction } from 'kysely';

import type { DatabaseSchema } from '../database.js';

export interface AccountUpdatedEvent {
  readonly kind?:
    | 'bank_authorization.created'
    | 'bank_connection.updated'
    | 'crypto_connection.updated'
    | 'crypto_connection.created'
    | 'crypto_connection.revoked'
    | 'bank_provider_credential.created'
    | 'bank_provider_credential.revoked'
    | 'account.updated'
    | 'account.deleted'
    | 'asset.updated'
    | 'debt.updated'
    | 'debt.deleted'
    | 'schedule.updated'
    | 'budget.updated'
    | 'category.updated'
    | 'tag.updated'
    | 'service.updated'
    | 'service_provider.updated'
    | 'property_object.created'
    | 'property_object.valued'
    | 'property_object.owners_updated'
    | 'person.updated'
    | 'transaction_field.updated'
    | 'wallet.updated'
    | 'wallet_reference.updated'
    | 'space.updated';
  readonly archived?: boolean;
  readonly financialSpaceId: string;
  readonly actorId: string;
  readonly correlationId: string;
  readonly resourceId: string;
  readonly occurredAt: Date;
}

export interface JournalEntryEvent {
  readonly kind: 'journal_entry.created' | 'journal_entry.updated' | 'journal_entry.deleted';
  readonly financialSpaceId: string;
  readonly actorId: string;
  readonly correlationId: string;
  readonly resourceId: string;
  readonly occurredAt: Date;
}

export interface RateUpdatedEvent {
  readonly kind: 'rate.updated';
  readonly financialSpaceId: string;
  readonly actorId: string;
  readonly correlationId: string;
  readonly resourceId: string;
  readonly occurredAt: Date;
  readonly rateVersion: string;
}
export interface OutboxWriter {
  append(
    trx: Transaction<DatabaseSchema>,
    event: AccountUpdatedEvent | JournalEntryEvent | RateUpdatedEvent,
  ): Promise<void>;
}

export function createOutboxWriter(): OutboxWriter {
  return {
    async append(trx, event) {
      let counter = await trx
        .insertInto('space_event_sequences')
        .values({
          id: randomUUID(),
          financial_space_id: event.financialSpaceId,
          last_sequence: '1',
          updated_at: event.occurredAt,
        })
        .onConflict((conflict) => conflict.column('financial_space_id').doNothing())
        .returning('last_sequence')
        .executeTakeFirst();
      if (counter === undefined) {
        counter = await trx
          .updateTable('space_event_sequences')
          .set({
            last_sequence: sql<string>`${sql.ref('last_sequence')} + 1`,
            updated_at: event.occurredAt,
          })
          .where('financial_space_id', '=', event.financialSpaceId)
          .returning('last_sequence')
          .executeTakeFirstOrThrow();
      }

      await trx
        .insertInto('outbox_events')
        .values({
          id: randomUUID(),
          financial_space_id: event.financialSpaceId,
          event_type: event.kind ?? 'account.updated',
          schema_version: 1,
          sequence: counter.last_sequence,
          actor_id: event.actorId,
          correlation_id: event.correlationId,
          resource_type: event.kind?.startsWith('crypto_connection.')
            ? 'crypto_connection'
            : event.kind === 'rate.updated'
              ? 'financial_space'
              : event.kind === 'schedule.updated'
                ? 'schedule'
                : event.kind?.startsWith('debt.')
                  ? 'debt'
                  : event.kind === 'budget.updated'
                    ? 'budget'
                    : event.kind === 'bank_authorization.created'
                      ? 'bank_authorization'
                      : event.kind === 'bank_connection.updated'
                        ? 'bank_connection'
                        : event.kind?.startsWith('bank_provider_credential.')
                          ? 'bank_provider_credential'
                          : event.kind === 'space.updated'
                            ? 'financial_space'
                            : event.kind === 'person.updated'
                              ? 'person'
                              : event.kind === 'transaction_field.updated'
                                ? 'transaction_field'
                                : event.kind === 'service_provider.updated'
                                  ? 'service_provider'
                                  : event.kind === 'service.updated'
                                    ? 'service'
                                    : event.kind === 'wallet.updated'
                                      ? 'wallet'
                                      : event.kind === 'wallet_reference.updated'
                                        ? 'wallet_reference'
                                        : event.kind === 'asset.updated'
                                          ? 'asset'
                                          : event.kind === 'category.updated'
                                            ? 'category'
                                            : event.kind === 'tag.updated'
                                              ? 'tag'
                                              : event.kind?.startsWith('journal_entry.')
                                                ? 'journal_entry'
                                                : event.kind?.startsWith('property_object.')
                                                  ? 'property_object'
                                                  : 'account',
          resource_id: event.resourceId,
          payload:
            event.kind === 'rate.updated'
              ? { version: 1, rate_version: event.rateVersion }
              : {
                  state:
                    event.kind === 'debt.deleted' || event.kind === 'account.deleted'
                      ? 'deleted'
                      : event.kind === 'bank_provider_credential.revoked' ||
                          event.kind === 'crypto_connection.revoked'
                        ? 'revoked'
                        : event.kind?.startsWith('journal_entry.')
                          ? event.kind === 'journal_entry.deleted'
                            ? 'deleted'
                            : 'posted'
                          : 'archived' in event && event.archived
                            ? 'archived'
                            : 'active',
                  version: 1,
                },
          occurred_at: event.occurredAt,
        })
        .execute();
    },
  };
}

/** Allocates every sequence and persists every journal event in the caller's transaction. */
export async function appendImportJournalEvents(
  trx: Transaction<DatabaseSchema>,
  events: readonly JournalEntryEvent[],
): Promise<void> {
  const first = events[0];
  if (first === undefined) return;
  if (events.some((event) => event.financialSpaceId !== first.financialSpaceId)) {
    throw new Error('import_event_space_mismatch');
  }
  const count = String(events.length);
  const counter = await trx
    .insertInto('space_event_sequences')
    .values({
      id: randomUUID(),
      financial_space_id: first.financialSpaceId,
      last_sequence: count,
      updated_at: first.occurredAt,
    })
    .onConflict((conflict) =>
      conflict.column('financial_space_id').doUpdateSet({
        last_sequence: sql<string>`space_event_sequences.last_sequence + ${count}::bigint`,
        updated_at: first.occurredAt,
      }),
    )
    .returning('last_sequence')
    .executeTakeFirstOrThrow();
  const start = BigInt(counter.last_sequence) - BigInt(events.length);
  for (let offset = 0; offset < events.length; offset += 1000) {
    await trx
      .insertInto('outbox_events')
      .values(
        events.slice(offset, offset + 1000).map((event, index) => ({
          id: randomUUID(),
          financial_space_id: event.financialSpaceId,
          event_type: event.kind,
          schema_version: 1,
          sequence: String(start + BigInt(offset + index + 1)),
          actor_id: event.actorId,
          correlation_id: event.correlationId,
          resource_type: 'journal_entry' as const,
          resource_id: event.resourceId,
          payload: { state: 'posted', version: 1 },
          occurred_at: event.occurredAt,
        })),
      )
      .execute();
  }
}
