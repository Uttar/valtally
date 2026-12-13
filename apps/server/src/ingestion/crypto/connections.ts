// tenancy-family: imports
import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { withTenantContext } from '../../tenancy.js';
import { sessionAuthenticated } from '../../access/personal-access-tokens.js';
import { createMutationResults, sha256, IdempotencyLockTimeout } from '../../commands/results.js';
import { createAuditWriter } from '../../audit/service.js';
import { createOutboxWriter } from '../../events/outbox.js';
import { createBankSecretVault } from '../banking/secrets.js';
import type {
  CryptoMarketDataProvider,
  CryptoSyncProvider,
  CryptoWallet,
  CryptoPricePoint,
} from './model.js';
import { canonical, createCryptoSync } from './sync.js';
import {
  CryptoPageFailure,
  cryptoDataPage,
  cryptoSnapshotPage,
  type CryptoPageQuery,
  type CryptoPortfolioQuery,
} from './pages.js';

interface Owner {
  readonly actorId: string;
  readonly financialSpaceId: string;
}
interface SessionOwner extends Owner {
  readonly sessionId: string;
}
export interface CryptoCredentials {
  readonly access_key?: string;
  readonly api_key?: string;
  readonly secret?: string;
  readonly password?: string;
}
export interface CryptoConnectionInput {
  readonly name: string;
  readonly provider: 'debank' | 'ccxt';
  readonly kind: 'blockchain' | 'exchange';
  readonly chain: string;
  readonly address: string | null;
  readonly exchange: string | null;
  readonly credentials: CryptoCredentials;
  readonly replace_connection_id?: string;
  readonly same_account_confirmed?: boolean;
}
export type CryptoMarketSource =
  CryptoMarketDataProvider | ((trx: Transaction<DatabaseSchema>) => CryptoMarketDataProvider);
export type CryptoProviderFactory = (
  wallet: CryptoWallet,
  credentials: CryptoCredentials,
) => CryptoSyncProvider;
export class CryptoConnectionFailure extends Error {
  constructor(
    readonly code:
      | 'not_found'
      | 'validation_failed'
      | 'crypto_connection_exists'
      | 'crypto_history_pending'
      | 'authentication_required'
      | 'idempotency_conflict'
      | 'idempotency_in_progress',
  ) {
    super(code);
  }
}
const metadata = [
  'id',
  'provider',
  'kind',
  'chain',
  'exchange',
  'name',
  'address',
  'created_at',
  'revoked_at',
] as const;
async function requireMember(trx: Transaction<DatabaseSchema>, owner: Owner) {
  const member = await trx
    .selectFrom('financial_space_members')
    .select('id')
    .where('financial_space_id', '=', owner.financialSpaceId)
    .where('user_id', '=', owner.actorId)
    .executeTakeFirst();
  if (!member) throw new CryptoConnectionFailure('not_found');
}
export function createCryptoConnectionsService(
  db: Kysely<DatabaseSchema>,
  masterKey: Buffer,
  provider: CryptoProviderFactory,
  market?: CryptoMarketSource,
) {
  const vault = createBankSecretVault(masterKey, 'crypto');
  const mutations = createMutationResults(),
    audit = createAuditWriter(),
    outbox = createOutboxWriter();
  const sync = createCryptoSync(db, vault, provider, market);
  return {
    sync: sync.run,
    syncDue: sync.due.bind(sync),
    async list(owner: Owner, cursor?: string) {
      return withTenantContext(db, owner, async (trx) => {
        await requireMember(trx, owner);
        const rows = await trx
          .selectFrom('crypto_connections')
          .select(metadata)
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('revoked_at', 'is', null)
          .where('id', '>', cursor ?? '00000000-0000-0000-0000-000000000000')
          .orderBy('id')
          .limit(51)
          .execute();
        return { items: rows.slice(0, 50), next_cursor: rows.length > 50 ? rows[49]!.id : null };
      });
    },
    async create(
      owner: SessionOwner & { readonly idempotencyKey: string },
      input: CryptoConnectionInput,
    ) {
      const credentials = input.credentials;
      const secretValues: unknown[] = Object.values(credentials);
      if (
        !input.name.trim() ||
        input.name.length > 80 ||
        input.name.includes('\0') ||
        /\p{Cs}/u.test(input.name) ||
        !/^[a-zA-Z0-9:_-]{1,80}$/.test(input.chain) ||
        secretValues.some((value) => !/^[\x21-\x7e]{1,512}$/.test(String(value))) ||
        (input.provider === 'debank'
          ? input.kind !== 'blockchain' ||
            !/^0x[0-9a-f]{40}$/i.test(input.address ?? '') ||
            input.exchange !== null ||
            !credentials.access_key ||
            !input.chain.startsWith('eip155:')
          : input.provider !== 'ccxt' ||
            input.kind !== 'exchange' ||
            input.address !== null ||
            !/^[a-z0-9]{1,40}$/.test(input.exchange ?? '') ||
            input.chain !== `exchange:${input.exchange}` ||
            !credentials.api_key ||
            !credentials.secret)
      )
        throw new CryptoConnectionFailure('validation_failed');
      return withTenantContext(db, owner, async (trx) => {
        await requireMember(trx, owner);
        if (!(await sessionAuthenticated(trx, owner.sessionId, owner.actorId)))
          throw new CryptoConnectionFailure('authentication_required');
        const address = input.address?.toLowerCase() ?? null;
        const identity = {
          ...owner,
          operationId: 'createCryptoConnection' as const,
          idempotencyKeyHash: sha256(owner.idempotencyKey),
          requestDigest: vault.digest(
            canonical([
              input.provider,
              input.kind,
              input.chain,
              input.exchange,
              input.name,
              address,
              credentials,
              ...(input.replace_connection_id
                ? [input.replace_connection_id, input.same_account_confirmed]
                : []),
            ]),
          ),
        };
        try {
          await mutations.acquireLock(trx, identity);
        } catch (error) {
          if (error instanceof IdempotencyLockTimeout)
            throw new CryptoConnectionFailure('idempotency_in_progress');
          throw error;
        }
        const existing = await mutations.find(trx, identity);
        if (existing.kind === 'conflict') throw new CryptoConnectionFailure('idempotency_conflict');
        if (existing.kind === 'replay') {
          const row = await trx
            .selectFrom('crypto_connections')
            .select(metadata)
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('id', '=', existing.resourceId)
            .where('revoked_at', 'is', null)
            .executeTakeFirst();
          if (!row) throw new CryptoConnectionFailure('not_found');
          return row;
        }
        const keyIdentity =
          input.kind === 'blockchain'
            ? address!
            : vault.digest(JSON.stringify([input.exchange, credentials.api_key]));
        await sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['crypto-credentials', owner.financialSpaceId, owner.actorId])},0))`.execute(
          trx,
        );
        let accountIdentity = keyIdentity;
        const alias =
          input.provider === 'ccxt'
            ? await trx
                .selectFrom('crypto_source_aliases')
                .select('account_identity')
                .where('financial_space_id', '=', owner.financialSpaceId)
                .where('owner_user_id', '=', owner.actorId)
                .where('key_identity', '=', keyIdentity)
                .executeTakeFirst()
            : undefined;
        if (alias) accountIdentity = alias.account_identity;
        if (input.replace_connection_id) {
          if (!input.same_account_confirmed) throw new CryptoConnectionFailure('validation_failed');
          const previous = await trx
            .selectFrom('crypto_connections')
            .selectAll()
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('id', '=', input.replace_connection_id)
            .where('revoked_at', 'is', null)
            .forUpdate()
            .executeTakeFirst();
          if (!previous) throw new CryptoConnectionFailure('not_found');
          if (
            previous.provider !== input.provider ||
            previous.chain !== input.chain ||
            previous.exchange !== input.exchange ||
            previous.address !== address ||
            (alias && alias.account_identity !== previous.account_identity)
          )
            throw new CryptoConnectionFailure('validation_failed');
          if (previous.lease_until && previous.lease_until.getTime() > Date.now())
            throw new CryptoConnectionFailure('crypto_history_pending');
          accountIdentity = previous.account_identity;
          if (input.provider === 'ccxt') {
            const duplicate = await trx
              .selectFrom('crypto_connections')
              .select('id')
              .where('financial_space_id', '=', owner.financialSpaceId)
              .where('owner_user_id', '=', owner.actorId)
              .where('chain', '=', input.chain)
              .where('account_identity', '=', keyIdentity)
              .where('revoked_at', 'is', null)
              .where('id', '!=', previous.id)
              .executeTakeFirst();
            if (duplicate) throw new CryptoConnectionFailure('crypto_connection_exists');
            for (const key of new Set([keyIdentity, previous.account_identity]))
              await trx
                .insertInto('crypto_source_aliases')
                .values({
                  financial_space_id: owner.financialSpaceId,
                  owner_user_id: owner.actorId,
                  key_identity: key,
                  account_identity: accountIdentity,
                })
                .onConflict((o) =>
                  o.columns(['financial_space_id', 'owner_user_id', 'key_identity']).doNothing(),
                )
                .execute();
          }
          const updated = await trx
            .updateTable('crypto_connections')
            .set({
              name: input.name,
              secret_envelope: vault.seal(
                { ...owner, id: previous.id, provider: input.provider },
                JSON.stringify(credentials),
              ),
              review_version: previous.review_version + 1,
              last_error: null,
              next_sync_at: previous.sync_interval_hours === null ? null : new Date(),
            })
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('id', '=', previous.id)
            .returning(metadata)
            .executeTakeFirstOrThrow();
          const { correlationId } = await mutations.reserve(trx, identity, previous.id);
          const common = { ...owner, correlationId, occurredAt: new Date() };
          await audit.append(trx, {
            ...common,
            kind: 'crypto_connection.configured',
            targetId: previous.id,
            authentication: { mechanism: 'owner_session' },
          });
          await outbox.append(trx, {
            ...common,
            kind: 'crypto_connection.updated',
            resourceId: previous.id,
          });
          return updated;
        }
        await sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([owner.financialSpaceId, owner.actorId, input.chain, accountIdentity])}, 0))`.execute(
          trx,
        );
        const duplicate = await trx
          .selectFrom('crypto_connections')
          .select('id')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('chain', '=', input.chain)
          .where('account_identity', '=', accountIdentity)
          .where('revoked_at', 'is', null)
          .executeTakeFirst();
        if (duplicate) throw new CryptoConnectionFailure('crypto_connection_exists');
        if (input.provider === 'ccxt')
          await trx
            .insertInto('crypto_source_aliases')
            .values({
              financial_space_id: owner.financialSpaceId,
              owner_user_id: owner.actorId,
              key_identity: keyIdentity,
              account_identity: accountIdentity,
            })
            .onConflict((o) =>
              o.columns(['financial_space_id', 'owner_user_id', 'key_identity']).doNothing(),
            )
            .execute();
        const id = randomUUID();
        const row = await trx
          .insertInto('crypto_connections')
          .values({
            id,
            financial_space_id: owner.financialSpaceId,
            owner_user_id: owner.actorId,
            provider: input.provider,
            name: input.name,
            kind: input.kind,
            chain: input.chain,
            exchange: input.exchange,
            account_identity: accountIdentity,
            lease_id: null,
            last_error: null,
            address,
            secret_envelope: vault.seal(
              { ...owner, id, provider: input.provider },
              JSON.stringify(credentials),
            ),
          })
          .returning(metadata)
          .executeTakeFirstOrThrow();
        const { correlationId } = await mutations.reserve(trx, identity, id);
        const reference = {
          ...owner,
          correlationId,
          occurredAt: row.created_at,
          kind: 'crypto_connection.created' as const,
        };
        await audit.append(trx, {
          ...reference,
          targetId: id,
          authentication: { mechanism: 'owner_session' },
        });
        await outbox.append(trx, { ...reference, resourceId: id });
        return row;
      });
    },
    async revoke(owner: SessionOwner, id: string) {
      return withTenantContext(db, owner, async (trx) => {
        await requireMember(trx, owner);
        if (!(await sessionAuthenticated(trx, owner.sessionId, owner.actorId)))
          throw new CryptoConnectionFailure('authentication_required');
        const row = await trx
          .selectFrom('crypto_connections')
          .select(['id', 'revoked_at'])
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst();
        if (!row) throw new CryptoConnectionFailure('not_found');
        if (row.revoked_at !== null) return;
        await trx
          .deleteFrom('crypto_prices')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('connection_id', '=', id)
          .execute();
        await trx
          .deleteFrom('crypto_history')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('connection_id', '=', id)
          .execute();
        await trx
          .deleteFrom('crypto_assets')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('connection_id', '=', id)
          .execute();
        const revoked = await trx
          .updateTable('crypto_connections')
          .set({
            secret_envelope: null,
            name: 'Deleted connection',
            chain: '',
            address: null,
            exchange: null,
            account_identity: '',
            snapshot: null,
            synced_at: null,
            next_sync_at: null,
            sync_state: JSON.stringify({}),
            last_error: null,
            lease_id: null,
            lease_until: null,
            revoked_at: sql<Date>`statement_timestamp()`,
          })
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', id)
          .returning('revoked_at')
          .executeTakeFirstOrThrow();
        const { correlationId } = await mutations.reserve(
          trx,
          {
            ...owner,
            operationId: 'revokeCryptoConnection',
            idempotencyKeyHash: sha256(randomUUID()),
            requestDigest: sha256(id),
          },
          id,
        );
        const reference = {
          ...owner,
          correlationId,
          occurredAt: revoked.revoked_at!,
          kind: 'crypto_connection.revoked' as const,
        };
        await audit.append(trx, {
          ...reference,
          targetId: id,
          authentication: { mechanism: 'owner_session' },
        });
        await outbox.append(trx, { ...reference, resourceId: id });
      });
    },
    async priceHistory(
      owner: Owner,
      id: string,
      assetId: string,
      from: string,
      to: string,
      page?: CryptoPageQuery,
    ) {
      const start = Date.parse(from),
        end = Date.parse(to);
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        end <= start ||
        end - start > 90 * 86400000
      )
        throw new CryptoConnectionFailure('validation_failed');
      const asset = await withTenantContext(db, owner, async (trx) => {
        await requireMember(trx, owner);
        const connection = await trx
          .selectFrom('crypto_connections')
          .select('id')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', id)
          .where('revoked_at', 'is', null)
          .executeTakeFirst();
        if (!connection) throw new CryptoConnectionFailure('not_found');
        const row = await trx
          .selectFrom('crypto_assets')
          .select('observation')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('connection_id', '=', id)
          .where('asset_id', '=', assetId)
          .executeTakeFirst();
        if (!row) throw new CryptoConnectionFailure('not_found');
        return row.observation;
      });
      const warnings: string[] = [];
      let shared = false;
      let sharedPoints: readonly CryptoPricePoint[] = [];
      if (market) {
        try {
          const points = await withTenantContext(db, owner, async (trx) => {
            const active = await trx
              .selectFrom('crypto_connections')
              .select('id')
              .where('financial_space_id', '=', owner.financialSpaceId)
              .where('owner_user_id', '=', owner.actorId)
              .where('id', '=', id)
              .where('revoked_at', 'is', null)
              .forShare()
              .executeTakeFirst();
            if (!active) throw new CryptoConnectionFailure('not_found');
            const source = typeof market === 'function' ? market(trx) : market;
            shared = source.id === 'system-market';
            return source.historicalPrices(asset, from, to, AbortSignal.timeout(30000));
          });
          if (shared) {
            sharedPoints = points;
            if (!points.length) warnings.push('market_data_unavailable');
          } else
            await withTenantContext(db, owner, async (trx) => {
              const connection = await trx
                .selectFrom('crypto_connections')
                .select('id')
                .where('financial_space_id', '=', owner.financialSpaceId)
                .where('id', '=', id)
                .where('revoked_at', 'is', null)
                .forShare()
                .executeTakeFirst();
              if (!connection) throw new CryptoConnectionFailure('not_found');
              for (const point of points) {
                if (
                  point.asset_id !== assetId ||
                  Date.parse(point.observed_at) < start ||
                  Date.parse(point.observed_at) > end
                )
                  continue;
                await trx
                  .insertInto('crypto_prices')
                  .values({
                    financial_space_id: owner.financialSpaceId,
                    owner_user_id: owner.actorId,
                    connection_id: id,
                    asset_id: assetId,
                    observed_at: new Date(point.observed_at),
                    provider: point.provider,
                    observation: JSON.stringify(point),
                  })
                  .onConflict((oc) =>
                    oc
                      .columns([
                        'financial_space_id',
                        'connection_id',
                        'asset_id',
                        'observed_at',
                        'provider',
                      ])
                      .doUpdateSet({ observation: JSON.stringify(point) }),
                  )
                  .execute();
              }
            });
        } catch (error) {
          if (error instanceof CryptoConnectionFailure) throw error;
          warnings.push('market_data_unavailable');
        }
      } else warnings.push('market_data_unavailable');
      return withTenantContext(db, owner, async (trx) => {
        await requireMember(trx, owner);
        const active = await trx
          .selectFrom('crypto_connections')
          .select('id')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', id)
          .where('revoked_at', 'is', null)
          .forShare()
          .executeTakeFirst();
        if (!active) throw new CryptoConnectionFailure('not_found');
        const items = [
          ...new Map(
            [
              ...(
                await trx
                  .selectFrom('crypto_prices')
                  .select('observation')
                  .where('financial_space_id', '=', owner.financialSpaceId)
                  .where('connection_id', '=', id)
                  .where('asset_id', '=', assetId)
                  .where('observed_at', '>=', new Date(start))
                  .where('observed_at', '<=', new Date(end))
                  .orderBy('observed_at')
                  .limit(10000)
                  .execute()
              ).map((row) => row.observation),
              ...sharedPoints,
            ].map((point) => [`${point.observed_at}:${point.provider}`, point]),
          ).values(),
        ].sort(
          (a, b) =>
            a.observed_at.localeCompare(b.observed_at) || a.provider.localeCompare(b.provider),
        );
        return { ...(page ? cryptoDataPage(items, page) : { items }), warnings };
      });
    },
    async transactions(owner: Owner, id: string, cursor?: string) {
      return withTenantContext(db, owner, async (trx) => {
        await requireMember(trx, owner);
        const connection = await trx
          .selectFrom('crypto_connections')
          .select('id')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', id)
          .where('revoked_at', 'is', null)
          .executeTakeFirst();
        if (!connection) throw new CryptoConnectionFailure('not_found');
        const rows = await trx
          .selectFrom('crypto_history')
          .select(['transaction_id', 'observation', 'revision', 'changed'])
          .distinctOn('transaction_id')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('connection_id', '=', id)
          .where('transaction_id', '>', cursor ?? '')
          .orderBy('transaction_id')
          .orderBy('revision', 'desc')
          .limit(51)
          .execute();
        const lookups = rows.length
          ? await trx
              .selectFrom('crypto_sender_lookups')
              .select(['transaction_id', 'revision', 'observation'])
              .where('financial_space_id', '=', owner.financialSpaceId)
              .where('owner_user_id', '=', owner.actorId)
              .where('connection_id', '=', id)
              .where((eb) =>
                eb.or(
                  rows
                    .slice(0, 50)
                    .map((row) =>
                      eb.and([
                        eb('transaction_id', '=', row.transaction_id),
                        eb('revision', '=', row.revision),
                      ]),
                    ),
                ),
              )
              .execute()
          : [];
        return {
          items: rows.slice(0, 50).map((row) => ({
            transaction: row.observation,
            revision: row.revision,
            changed: row.changed,
            sender_lookup:
              lookups.find(
                (lookup) =>
                  lookup.transaction_id === row.transaction_id && lookup.revision === row.revision,
              )?.observation ?? null,
          })),
          next_cursor: rows.length > 50 ? rows[49]!.transaction_id : null,
        };
      });
    },
    async portfolio(owner: Owner, query: CryptoPortfolioQuery = {}) {
      if (
        (!query.view && Object.keys(query).length) ||
        (query.view && query.view !== 'summary' && (!query.connection_id || query.cursor)) ||
        (query.view === 'summary' &&
          (query.connection_id ||
            query.offset !== undefined ||
            query.version ||
            (query.limit ?? 20) > 50))
      )
        throw new CryptoPageFailure('validation_failed');
      return withTenantContext(db, owner, async (trx) => {
        await requireMember(trx, owner);
        const rows = await trx
          .selectFrom('crypto_connections')
          .select([
            ...metadata,
            'snapshot',
            'synced_at',
            'next_sync_at',
            'sync_state',
            'last_error',
          ])
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('revoked_at', 'is', null)
          .orderBy('id')
          .$if(query.view !== undefined, (qb) =>
            qb.limit(query.view === 'summary' ? (query.limit ?? 20) + 1 : 1),
          )
          .$if(query.connection_id !== undefined, (qb) => qb.where('id', '=', query.connection_id!))
          .$if(query.cursor !== undefined, (qb) => qb.where('id', '>', query.cursor!))
          .execute();
        if (query.connection_id && !rows.length) throw new CryptoConnectionFailure('not_found');
        const connections = (
          query.view === 'summary' ? rows.slice(0, query.limit ?? 20) : rows
        ).map(({ snapshot, synced_at, next_sync_at, sync_state, last_error, ...connection }) => ({
          connection,
          snapshot,
          synced_at,
          checkpoint: sync_state,
          next_due: next_sync_at,
          stale: !synced_at || Date.now() - synced_at.getTime() >= 86400000,
          status: last_error ? 'failed' : snapshot ? 'cached' : 'new',
          error: last_error,
        }));
        const detail =
          query.view && query.view !== 'summary'
            ? cryptoSnapshotPage(connections[0]!.snapshot, query.view, query)
            : undefined;
        return {
          connections: connections.map((row) => ({
            ...row,
            snapshot:
              query.view === 'summary' && row.snapshot
                ? { ...row.snapshot, assets: [], balances: [], positions: [], prices: [] }
                : detail
                  ? detail.snapshot
                  : row.snapshot,
          })),
          ...(query.view
            ? {
                view: query.view,
                next_cursor:
                  query.view === 'summary' && rows.length > (query.limit ?? 20)
                    ? rows[(query.limit ?? 20) - 1]!.id
                    : null,
              }
            : {}),
          ...(detail ? { page: detail.page } : {}),
          warnings: ['inclusive_totals_must_not_be_added_to_balances_or_positions'],
        };
      });
    },
  };
}
export type CryptoConnectionsService = ReturnType<typeof createCryptoConnectionsService>;
