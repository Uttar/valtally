import { cryptoReviewIdentityParts } from './review.js';
// tenancy-family: imports
import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { withTenantContext } from '../../tenancy.js';
import { cryptoDataAuthenticated, type CryptoDataOwner } from './authority.js';
import type { SpacesService } from '../../access/spaces.js';
import type { AssetsService } from '../../assets/service.js';
import type { AccountsService } from '../../ledger/accounts.js';
import type { CategoriesService } from '../../ledger/categories.js';
import {
  applyImportLedger,
  readImportLedgerState,
  type ImportLedgerEntry,
} from '../../ledger/import-batch.js';
import { acquireLedgerWriteLock } from '../../ledger/journal.js';
import { parseCanonicalQuantity } from '../../ledger/opening-amount.js';
import { createMutationResults, IdempotencyLockTimeout } from '../../commands/results.js';
import { createBankSecretVault } from '../banking/secrets.js';
import { canonical } from './sync.js';
import { CryptoConnectionFailure } from './connections.js';
import type { CryptoTransaction } from './model.js';
type Owner = CryptoDataOwner;
interface Approval {
  readonly transaction_id: string;
  readonly revision: number;
  readonly ledger_version: string;
  readonly kind: 'income' | 'expense' | 'transfer';
  readonly account_id: string;
  readonly asset_id: string;
  readonly category_id?: string;
  readonly other_account_id?: string;
  readonly effective_date: string;
  readonly reviewed: boolean;
  readonly mapping_confirmed: boolean;
}
export function cryptoImportTransfer(tx: CryptoTransaction) {
  const transfer = tx.transfers[0];
  return tx.status === 'confirmed' &&
    tx.kind === 'transfer' &&
    tx.transfers.length === 1 &&
    transfer &&
    ['in', 'out'].includes(transfer.direction) &&
    /^(?:[1-9]\d*(?:\.\d+)?|0\.\d*[1-9]\d*)$/.test(transfer.amount) &&
    tx.trades.length === 0 &&
    tx.rewards.length === 0 &&
    tx.fees.every((fee) => /^0(?:\.0+)?$/.test(fee.amount))
    ? transfer
    : null;
}
export function createCryptoImportService(
  db: Kysely<DatabaseSchema>,
  masterKey: Buffer,
  owners: {
    accounts: AccountsService;
    categories: CategoriesService;
    spaces: SpacesService;
    assets: AssetsService;
  },
) {
  const vault = createBankSecretVault(masterKey, 'crypto');
  const mutations = createMutationResults();
  const failure = (code: ConstructorParameters<typeof CryptoConnectionFailure>[0]): never => {
    throw new CryptoConnectionFailure(code);
  };
  async function read(
    trx: Transaction<DatabaseSchema>,
    owner: Owner,
    connectionId: string,
    transactionId: string,
    write = false,
  ) {
    if (!(await owners.spaces.isMember(trx, owner.actorId, owner.financialSpaceId)))
      failure('not_found');
    if (!(await cryptoDataAuthenticated(trx, owner, write))) failure('authentication_required');
    const connection = await trx
      .selectFrom('crypto_connections')
      .select(['provider', 'chain', 'exchange', 'account_identity'])
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('owner_user_id', '=', owner.actorId)
      .where('id', '=', connectionId)
      .where('revoked_at', 'is', null)
      .forUpdate()
      .executeTakeFirst();
    if (!connection) return failure('not_found');
    const row = await trx
      .selectFrom('crypto_history')
      .select(['observation', 'revision'])
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('owner_user_id', '=', owner.actorId)
      .where('connection_id', '=', connectionId)
      .where('transaction_id', '=', transactionId)
      .orderBy('revision', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!row) return failure('not_found');
    const sourceIdentity = vault.digest(
      canonical([
        'crypto-source/v1',
        owner.financialSpaceId.toLowerCase(),
        owner.actorId.toLowerCase(),
        connection.provider,
        connection.exchange ?? connection.chain,
        row.observation.id,
      ]),
    );
    const imported = await trx
      .selectFrom('import_source_links')
      .select(['journal_entry_id', 'revision_id'])
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('source_identity', '=', sourceIdentity)
      .executeTakeFirst();
    const reviewed = await trx
      .selectFrom('crypto_review_decisions')
      .select('source_identity')
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('owner_user_id', '=', owner.actorId)
      .where(
        'source_identity',
        '=',
        vault.digest(canonical(cryptoReviewIdentityParts(owner, connection, row.observation.id))),
      )
      .executeTakeFirst();
    const transfer = reviewed ? null : cryptoImportTransfer(row.observation);
    const asset = transfer
      ? await trx
          .selectFrom('crypto_assets')
          .select('observation')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('connection_id', '=', connectionId)
          .where('asset_id', '=', transfer.asset_id)
          .executeTakeFirst()
      : undefined;
    return {
      row,
      sourceIdentity,
      imported,
      transfer:
        connection.provider === 'ccxt' && connection.exchange === 'kucoin' ? transfer : null,
      asset,
    };
  }
  return {
    async preview(owner: Owner, connectionId: string, transactionId: string) {
      return withTenantContext(db, owner, async (trx) => {
        const source = await read(trx, owner, connectionId, transactionId);
        const state = await readImportLedgerState(trx, owner.financialSpaceId);
        const space = await owners.spaces.readInContext(trx, owner.financialSpaceId);
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: space!.timezone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).formatToParts(new Date(source.row.observation.occurred_at));
        const part = (type: string) => parts.find((value) => value.type === type)!.value;
        const effectiveDate = `${part('year')}-${part('month')}-${part('day')}`;
        return {
          effective_date: effectiveDate,
          transaction: source.row.observation,
          revision: source.row.revision,
          ledger_version: state.ledgerVersion,
          supported: source.transfer !== null && source.asset !== undefined,
          source_asset: source.asset?.observation ?? null,
          imported_journal_entry_id: source.imported?.journal_entry_id ?? null,
        };
      });
    },
    async apply(
      owner: Owner & { readonly idempotencyKey: string },
      connectionId: string,
      approval: Approval,
    ) {
      return withTenantContext(db, owner, async (trx) => {
        const source = await read(trx, owner, connectionId, approval.transaction_id, true);
        const identity = {
          ...owner,
          operationId: 'applyImport' as const,
          idempotencyKeyHash: vault.digest(
            canonical(['crypto-import/v1', owner.actorId.toLowerCase(), owner.idempotencyKey]),
          ),
          requestDigest: vault.digest(canonical([connectionId, approval])),
        };
        try {
          await mutations.acquireLock(trx, identity);
        } catch (error) {
          if (error instanceof IdempotencyLockTimeout) return failure('idempotency_in_progress');
          throw error;
        }
        const result = await mutations.find(trx, identity);
        if (result.kind === 'conflict') return failure('idempotency_conflict');
        if (result.kind === 'replay') {
          const link = await trx
            .selectFrom('import_source_links')
            .select('journal_entry_id')
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('import_result_id', '=', result.resourceId)
            .executeTakeFirstOrThrow();
          return { journal_entry_id: link.journal_entry_id };
        }
        await acquireLedgerWriteLock(trx, owner.financialSpaceId);
        // Serialize stable provenance across reconnections and different idempotency keys.
        await sql`select pg_advisory_xact_lock(hashtextextended(${source.sourceIdentity},0))`.execute(
          trx,
        );
        const prior = await trx
          .selectFrom('import_source_links')
          .select('id')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('source_identity', '=', source.sourceIdentity)
          .executeTakeFirst();
        if (prior) return failure('idempotency_conflict');
        if (
          source.row.revision !== approval.revision ||
          !source.transfer ||
          !source.asset ||
          !approval.reviewed ||
          !approval.mapping_confirmed
        )
          return failure('validation_failed');
        const account = await owners.accounts.readInContext(
          trx,
          owner.actorId,
          owner.financialSpaceId,
          approval.account_id,
        );
        if (
          !account ||
          account.archived ||
          account.assetPolicy.asset.kind !== 'crypto' ||
          account.assetPolicy.asset.id !== approval.asset_id
        )
          return failure('validation_failed');
        const quantity = source.transfer.amount.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
        const parsed = parseCanonicalQuantity(quantity, account.assetPolicy.asset.decimalPlaces);
        if (!parsed.ok || parsed.atoms <= 0n) return failure('validation_failed');
        const common = {
          accountId: account.id,
          accountVersion: account.version,
          assetId: approval.asset_id,
          quantity,
          effectiveDate: approval.effective_date,
        };
        let entry: ImportLedgerEntry;
        if (approval.kind === 'transfer') {
          if (!approval.other_account_id || approval.category_id)
            return failure('validation_failed');
          const other = await owners.accounts.readInContext(
            trx,
            owner.actorId,
            owner.financialSpaceId,
            approval.other_account_id,
          );
          if (
            !other ||
            other.archived ||
            other.id === account.id ||
            other.assetPolicy.asset.id !== approval.asset_id
          )
            return failure('validation_failed');
          const incoming = source.transfer.direction === 'in';
          entry = {
            ...common,
            kind: 'transfer',
            accountId: incoming ? other.id : account.id,
            accountVersion: incoming ? other.version : account.version,
            destinationAccountId: incoming ? account.id : other.id,
            destinationAccountVersion: incoming ? account.version : other.version,
            destinationAssetId: approval.asset_id,
            destinationQuantity: quantity,
          };
        } else {
          if (
            approval.kind !== (source.transfer.direction === 'in' ? 'income' : 'expense') ||
            !approval.category_id ||
            approval.other_account_id
          )
            return failure('validation_failed');
          const category = await owners.categories.readInContext(
            trx,
            owner.financialSpaceId,
            approval.category_id,
          );
          if (!category || category.archived || category.direction !== approval.kind)
            return failure('validation_failed');
          entry = {
            ...common,
            kind: approval.kind,
            categoryId: category.id,
            categoryVersion: category.version,
          };
        }
        const resultId = randomUUID(),
          planDigest = identity.requestDigest;
        await trx
          .insertInto('import_results')
          .values({
            id: resultId,
            financial_space_id: owner.financialSpaceId,
            adapter_version: 'crypto.v1',
            source_set_identity: source.sourceIdentity,
            plan_digest: planDigest,
            file_manifest: sql`'[]'::jsonb`,
            entry_count: 1,
          })
          .execute();
        const reservation = await mutations.reserve(trx, identity, resultId);
        const applied = await applyImportLedger(
          trx,
          {
            ...owner,
            correlationId: reservation.correlationId,
            planDigest,
            expectedLedgerVersion: approval.ledger_version,
            authentication: { mechanism: 'owner_session' },
          },
          [entry],
          owners,
        );
        const created = applied[0]!;
        await trx
          .insertInto('import_source_links')
          .values({
            financial_space_id: owner.financialSpaceId,
            import_result_id: resultId,
            source_identity: source.sourceIdentity,
            file_identity: null,
            source_ordinal: null,
            journal_entry_id: created.journalEntryId,
            revision_id: created.revisionId,
          })
          .execute();
        return { journal_entry_id: created.journalEntryId };
      });
    },
  };
}
export type CryptoImportService = ReturnType<typeof createCryptoImportService>;
