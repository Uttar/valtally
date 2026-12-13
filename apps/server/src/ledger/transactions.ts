import { readUserAccountState, type UserAccountState } from './accounts.js';
import { bindPreviewMetadata } from './preview-resources.js';
import { appendJournalChange } from './events.js';
import { isEffectiveDate } from './effective-date.js';
import { writeJournalDrafts, type JournalDraft } from './writer.js';
import { readReportVersion, readExportSelectionVersion } from './reports.js';
import { ledgerPageCursor } from '../pagination.js';
import { resolveCategoryBacking } from './category-backing.js';
import {
  allocateItems,
  readRevisionItemsBatch,
  writeRevisionItems,
  type TransactionItem,
} from './transaction-items.js';
import {
  validateFieldSelections,
  writeRevisionFields,
  validateParticipant,
  type FieldSelection,
} from './transaction-fields.js';
import { createJournalCorrectionsService, type JournalCorrectionsService } from './corrections.js';
import { createTransfersService } from './transfers.js';
import { readJournal, type JournalQuery } from './workspace.js';
import {
  metadataFields,
  validateTagSelectionInContext,
  writeRevisionTags,
  listTagsInContext,
} from './tags.js';
import { boundedJsonPage } from '../pagination.js';
// tenancy-family: ledger
import { randomUUID } from 'node:crypto';

import type { Kysely, Transaction } from 'kysely';

import type { SpacesService } from '../access/spaces.js';
import type { AssetIdentity, AssetsService } from '../assets/service.js';
import type { AuditWriter } from '../audit/service.js';
import {
  IdempotencyLockTimeout,
  sha256,
  type MutationIdentity,
  type MutationResults,
} from '../commands/results.js';
import {
  createTransactionCommandDigest,
  createTransactionPreviewReceipt,
  createTransactionResourceDigest,
  verifyTransactionPreviewReceipt,
} from '../commands/transaction-receipt.js';
import type { DatabaseSchema } from '../database.js';
import type { OutboxWriter } from '../events/outbox.js';
import { withTenantContext } from '../tenancy.js';
import type { AccountAuthentication, AccountingRole } from './accounts.js';
import type { CategoriesService, CategoryDirection, CategoryView } from './categories.js';
import {
  acquireLedgerReadLock,
  acquireLedgerWriteLock,
  allocateLedgerVersion,
  readAccountBalanceSnapshot,
  readLedgerVersions,
  readLedgerClock,
} from './journal.js';
import {
  formatAtomicQuantity,
  parseCanonicalQuantity,
  transactionPostingQuantities,
} from './opening-amount.js';

export interface TransactionAmount {
  readonly assetId: string;
  readonly quantity: string;
}

export interface TransactionCommand {
  readonly items?: readonly TransactionItem[];
  readonly direction: CategoryDirection;
  readonly accountId: string;
  readonly categoryId: string;
  readonly amount: TransactionAmount;
  readonly effectiveDate: string;
  readonly merchant?: string | null;
  readonly comment?: string;
  readonly tags?: readonly string[];
  readonly participantId?: string | null;
  readonly customFields?: readonly FieldSelection[];
  readonly tagIds?: readonly string[];
}

export interface TransactionRequest {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly command: TransactionCommand;
}

export interface CommitTransactionRequest extends TransactionRequest {
  readonly idempotencyKey: string;
  readonly receipt: string;
}

export type TransactionField =
  | 'items'
  | 'direction'
  | 'account_id'
  | 'category_id'
  | 'amount.asset_id'
  | 'amount.quantity'
  | 'effective_date'
  | 'merchant'
  | 'comment'
  | 'tags'
  | 'tag_ids'
  | 'custom_fields'
  | 'participant_id';

export type TransactionFailure =
  | { readonly kind: 'not_found' }
  | { readonly kind: 'validation_failed'; readonly fields: readonly TransactionField[] }
  | { readonly kind: 'preview_receipt_invalid' }
  | { readonly kind: 'preview_receipt_expired' }
  | { readonly kind: 'preview_receipt_stale' }
  | { readonly kind: 'idempotency_conflict' }
  | { readonly kind: 'idempotency_in_progress' };

export interface TransactionPreview {
  readonly command: TransactionCommand;
  readonly account: { readonly id: string; readonly accountingRole: AccountingRole };
  readonly category: CategoryView;
  readonly consequences: readonly (
    | { readonly leg: 'account'; readonly accountId: string; readonly quantity: string }
    | { readonly leg: 'category'; readonly categoryId: string; readonly quantity: string }
  )[];
  readonly projectedBalance: { readonly quantity: string; readonly naturalQuantity: string };
  readonly receipt: string;
  readonly receiptExpiresAt: Date;
}

export type TransactionPreviewOutcome =
  | { readonly ok: true; readonly result: TransactionPreview }
  | { readonly ok: false; readonly failure: TransactionFailure };

export interface CommitTransactionResult {
  readonly journalEntryId: string;
  readonly journalEntryRevisionId: string;
  readonly ledgerVersion: string;
}

export type CommitTransactionOutcome =
  | { readonly ok: true; readonly result: CommitTransactionResult }
  | { readonly ok: false; readonly failure: TransactionFailure };

export interface CurrentTransaction {
  readonly items?: readonly TransactionItem[];
  readonly merchant?: string | null;
  readonly comment: string | null;
  readonly id: string;
  readonly revisionId: string;
  readonly kind: CategoryDirection;
  readonly effectiveDate: string;
  readonly accountId: string;
  readonly category: CategoryView;
  readonly asset: AssetIdentity;
  readonly quantity: string;
  readonly ledgerVersion: string;
}

export interface TransactionPage {
  readonly transactions: readonly CurrentTransaction[];
  readonly nextCursor: string | null;
}

export interface TransactionPageRequest {
  readonly cursor?: string | undefined;
  readonly limit: number;
  readonly accountId?: string | undefined;
}

export interface TransactionsService {
  readonly corrections: JournalCorrectionsService;
  tags(
    actorId: string,
    financialSpaceId: string,
    page: {
      readonly limit: number;
      readonly cursor?: string | undefined;
      readonly state?: 'active' | 'archived' | undefined;
      readonly search?: string | undefined;
    },
  ): Promise<Awaited<ReturnType<typeof listTagsInContext>> | undefined>;
  tagsInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    page: {
      readonly limit: number;
      readonly cursor?: string | undefined;
      readonly state?: 'active' | 'archived' | undefined;
      readonly search?: string | undefined;
    },
  ): Promise<Awaited<ReturnType<typeof listTagsInContext>> | undefined>;
  journal(
    actorId: string,
    financialSpaceId: string,
    query: JournalQuery,
  ): Promise<
    | (Awaited<ReturnType<typeof readJournal>> & {
        ledger_version: string;
        selection_version: string;
      })
    | undefined
  >;
  journalInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    query: JournalQuery,
  ): Promise<
    | (Awaited<ReturnType<typeof readJournal>> & {
        ledger_version: string;
        selection_version: string;
      })
    | undefined
  >;
  validateScheduledInContext(
    trx: Transaction<DatabaseSchema>,
    request: TransactionRequest,
  ): Promise<PreparedTransactionOutcome>;
  preview(request: TransactionRequest): Promise<TransactionPreviewOutcome>;
  previewInContext(
    trx: Transaction<DatabaseSchema>,
    request: TransactionRequest,
  ): Promise<TransactionPreviewOutcome>;
  commit(request: CommitTransactionRequest): Promise<CommitTransactionOutcome>;
  commitInContext(
    trx: Transaction<DatabaseSchema>,
    request: CommitTransactionRequest,
    authentication: AccountAuthentication,
  ): Promise<CommitTransactionOutcome>;
  list(
    actorId: string,
    financialSpaceId: string,
    page: TransactionPageRequest,
  ): Promise<TransactionPage | undefined>;
  listInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    page: TransactionPageRequest,
  ): Promise<TransactionPage | undefined>;
}

export interface PreparedTransaction {
  readonly allocations: readonly { category: CategoryView; atoms: bigint }[];
  readonly account: UserAccountState;
  readonly asset: AssetIdentity;
  readonly category: CategoryView;
  readonly timezone: string;
  readonly atoms: bigint;
  readonly digest: string;
  readonly resourceDigest: string;
}

export type PreparedTransactionOutcome =
  | { readonly ok: true; readonly value: PreparedTransaction }
  | { readonly ok: false; readonly failure: TransactionFailure };

export interface TransactionsServiceOptions {
  readonly db: Kysely<DatabaseSchema>;
  readonly spaces: Pick<SpacesService, 'isMember' | 'readInContext'>;
  readonly assets: Pick<AssetsService, 'readAsset' | 'readAssets'>;
  readonly categories: Pick<CategoriesService, 'readInContext'>;
  readonly mutations: MutationResults;
  readonly audit: AuditWriter;
  readonly outbox: OutboxWriter;
  readonly masterKey: Buffer;
}

function transactionIdentity(
  request: CommitTransactionRequest,
  requestDigest: string,
): MutationIdentity {
  return {
    financialSpaceId: request.financialSpaceId,
    actorId: request.actorId,
    operationId: 'createTransaction',
    idempotencyKeyHash: sha256(request.idempotencyKey),
    requestDigest,
  };
}

function receiptFailure(kind: 'invalid' | 'expired' | 'stale'): TransactionFailure {
  if (kind === 'expired') return { kind: 'preview_receipt_expired' };
  if (kind === 'stale') return { kind: 'preview_receipt_stale' };
  return { kind: 'preview_receipt_invalid' };
}

export function createTransactionsService({
  db,
  spaces,
  assets,
  categories,
  mutations,
  audit,
  outbox,
  masterKey,
}: TransactionsServiceOptions): TransactionsService {
  async function prepare(
    trx: Transaction<DatabaseSchema>,
    request: TransactionRequest,
    allowedArchivedIds: readonly string[] = [],
    replayValidation = false,
  ): Promise<PreparedTransactionOutcome> {
    if (!(await spaces.isMember(trx, request.actorId, request.financialSpaceId))) {
      return { ok: false, failure: { kind: 'not_found' } };
    }
    const [space, account, category] = await Promise.all([
      spaces.readInContext(trx, request.financialSpaceId),
      readUserAccountState(
        trx,
        request.financialSpaceId,
        request.command.accountId,
        allowedArchivedIds.includes(request.command.accountId),
      ),
      categories.readInContext(trx, request.financialSpaceId, request.command.categoryId),
    ]);
    if (
      space === undefined ||
      account === undefined ||
      category === undefined ||
      (category.archived && !replayValidation && !allowedArchivedIds.includes(category.id))
    ) {
      return { ok: false, failure: { kind: 'not_found' } };
    }
    const asset = await assets.readAsset(trx, {
      financialSpaceId: request.financialSpaceId,
      id: account.assetId,
    });
    if (asset === undefined) return { ok: false, failure: { kind: 'not_found' } };

    const fields: TransactionField[] = metadataFields(request.command);
    if (request.command.direction !== category.direction) fields.push('direction');
    if (request.command.amount.assetId !== account.assetId) fields.push('amount.asset_id');
    if (!isEffectiveDate(request.command.effectiveDate)) fields.push('effective_date');
    const parsed = parseCanonicalQuantity(request.command.amount.quantity, asset.decimalPlaces);
    if (!parsed.ok || parsed.atoms <= 0n) fields.push('amount.quantity');
    if (fields.length > 0 || !parsed.ok) {
      return { ok: false, failure: { kind: 'validation_failed', fields } };
    }

    const allocation = allocateItems(
      request.command.items ?? [],
      parsed.atoms,
      asset.decimalPlaces,
      category.id,
    );
    if (!allocation)
      return { ok: false, failure: { kind: 'validation_failed', fields: ['items'] } };
    const itemCategories = new Map<string, CategoryView>([[category.id, category]]);
    for (const id of new Set(
      (request.command.items ?? []).flatMap((i) => (i.category_id ? [i.category_id] : [])),
    )) {
      const value = await categories.readInContext(trx, request.financialSpaceId, id);
      if (!value || (value.archived && !replayValidation && !allowedArchivedIds.includes(id)))
        return { ok: false, failure: { kind: 'not_found' } };
      if (value.direction !== request.command.direction)
        return { ok: false, failure: { kind: 'validation_failed', fields: ['items'] } };
      itemCategories.set(id, value);
    }
    const allocations = allocation.allocations.map(([id, atoms]) => ({
      category: itemCategories.get(id)!,
      atoms,
    }));

    const participantFailure = await validateParticipant(
      trx,
      request.financialSpaceId,
      request.command.participantId,
      replayValidation ? [request.command.participantId ?? null] : [],
    );
    if (participantFailure)
      return {
        ok: false,
        failure:
          participantFailure === 'not_found'
            ? { kind: 'not_found' }
            : { kind: 'validation_failed', fields: ['participant_id'] },
      };
    const fieldFailure = await validateFieldSelections(
      trx,
      request.financialSpaceId,
      request.command.direction,
      request.command.customFields ?? [],
      replayValidation ? (request.command.customFields ?? []) : [],
    );
    if (fieldFailure)
      return {
        ok: false,
        failure:
          fieldFailure === 'not_found'
            ? { kind: 'not_found' }
            : { kind: 'validation_failed', fields: ['custom_fields'] },
      };
    const tagSelection = await validateTagSelectionInContext(
      trx,
      request.financialSpaceId,
      request.command.tagIds ?? [],
      request.command.tags ?? [],
      replayValidation ? (request.command.tagIds ?? []) : [],
      replayValidation,
    );
    if (tagSelection === 'not_found') return { ok: false, failure: { kind: 'not_found' } };
    if (tagSelection === 'too_large')
      return { ok: false, failure: { kind: 'validation_failed', fields: ['tag_ids'] } };

    const command: TransactionCommand = {
      ...(request.command.items === undefined ? {} : { items: request.command.items }),
      direction: request.command.direction,
      accountId: account.id,
      categoryId: category.id,
      amount: { assetId: asset.id, quantity: request.command.amount.quantity },
      effectiveDate: request.command.effectiveDate,
      ...(request.command.merchant === undefined ? {} : { merchant: request.command.merchant }),
      ...(request.command.comment === undefined ? {} : { comment: request.command.comment }),
      ...(request.command.tags === undefined ? {} : { tags: request.command.tags }),
      ...(request.command.tagIds === undefined ? {} : { tagIds: request.command.tagIds }),
      ...(request.command.participantId === undefined
        ? {}
        : { participantId: request.command.participantId }),
      ...(request.command.customFields === undefined
        ? {}
        : { customFields: request.command.customFields }),
    };
    return {
      ok: true,
      value: {
        account,
        asset,
        category,
        allocations,
        timezone: space.timezone,
        atoms: parsed.atoms,
        digest: createTransactionCommandDigest({
          ...(command.items === undefined ? {} : { items: command.items }),
          direction: command.direction,
          accountId: command.accountId,
          categoryId: command.categoryId,
          assetId: command.amount.assetId,
          quantity: command.amount.quantity,
          effectiveDate: command.effectiveDate,
          ...(command.merchant === undefined ? {} : { merchant: command.merchant }),
          ...(command.comment === undefined ? {} : { comment: command.comment }),
          ...(command.tags === undefined ? {} : { tags: command.tags }),
          ...(command.tagIds === undefined ? {} : { tagIds: command.tagIds }),
          ...(command.participantId === undefined ? {} : { participantId: command.participantId }),
          ...(command.customFields === undefined ? {} : { customFields: command.customFields }),
        }),
        resourceDigest: await bindPreviewMetadata(
          trx,
          request.financialSpaceId,
          createTransactionResourceDigest({
            accountAccountingRole: account.accountingRole,
            accountAssetPolicy: 'single_asset',
            accountAssetId: account.assetId,
            categoryDirection: category.direction,
            ...(request.command.items?.length
              ? {
                  itemCategories: [...itemCategories.values()].map((c) => [
                    c.id,
                    c.version,
                    c.direction,
                    c.archived ?? false,
                  ]),
                }
              : {}),
            assetId: asset.id,
            assetCode: asset.code,
            assetKind: asset.kind,
            assetDecimalPlaces: asset.decimalPlaces,
            assetNetwork: asset.network,
            assetContractAddress: asset.contractAddress,
          }),
          command,
        ),
      },
    };
  }

  async function previewInContext(
    trx: Transaction<DatabaseSchema>,
    request: TransactionRequest,
  ): Promise<TransactionPreviewOutcome> {
    await acquireLedgerReadLock(trx, request.financialSpaceId);
    const prepared = await prepare(trx, request);
    if (!prepared.ok) return prepared;
    const { account, asset, category, timezone, atoms, digest, resourceDigest } = prepared.value;
    const [snapshot, clock] = await Promise.all([
      readAccountBalanceSnapshot(trx, request.financialSpaceId, account.id),
      readLedgerClock(trx, timezone),
    ]);
    if (request.command.effectiveDate > clock.localDate) {
      return { ok: false, failure: { kind: 'validation_failed', fields: ['effective_date'] } };
    }
    const postings = transactionPostingQuantities(request.command.direction, atoms);
    const projectedAtoms = snapshot.atoms + postings.user;
    const projectedNatural = account.accountingRole === 'asset' ? projectedAtoms : -projectedAtoms;
    return {
      ok: true,
      result: {
        command: request.command,
        account: { id: account.id, accountingRole: account.accountingRole },
        category,
        consequences: [
          {
            leg: 'account',
            accountId: account.id,
            quantity: formatAtomicQuantity(postings.user, asset.decimalPlaces),
          },
          ...prepared.value.allocations.map((a) => ({
            leg: 'category' as const,
            categoryId: a.category.id,
            quantity: formatAtomicQuantity(
              transactionPostingQuantities(request.command.direction, a.atoms).category,
              asset.decimalPlaces,
            ),
          })),
        ],
        projectedBalance: {
          quantity: formatAtomicQuantity(projectedAtoms, asset.decimalPlaces),
          naturalQuantity: formatAtomicQuantity(projectedNatural, asset.decimalPlaces),
        },
        receipt: createTransactionPreviewReceipt(masterKey, {
          actorId: request.actorId,
          financialSpaceId: request.financialSpaceId,
          commandDigest: digest,
          resourceDigest,
          accountVersion: account.version,
          categoryVersion: category.version,
          ledgerVersion: snapshot.financialVersion,
          expiresAt: clock.expiresAt,
        }),
        receiptExpiresAt: clock.expiresAt,
      },
    };
  }

  async function readCommittedResult(
    trx: Transaction<DatabaseSchema>,
    financialSpaceId: string,
    journalEntryId: string,
  ): Promise<CommitTransactionResult> {
    const revision = await trx
      .selectFrom('journal_entry_revisions')
      .select(['id', 'ledger_version'])
      .where('financial_space_id', '=', financialSpaceId)
      .where('journal_entry_id', '=', journalEntryId)
      .where('revision_number', '=', 1)
      .executeTakeFirst();
    if (revision === undefined) throw new Error('committed transaction result is incomplete');
    return {
      journalEntryId,
      journalEntryRevisionId: revision.id,
      ledgerVersion: revision.ledger_version,
    };
  }

  async function committedOutcome(
    trx: Transaction<DatabaseSchema>,
    identity: MutationIdentity,
  ): Promise<CommitTransactionOutcome | undefined> {
    const existing = await mutations.find(trx, identity);
    if (existing.kind === 'conflict') {
      return { ok: false, failure: { kind: 'idempotency_conflict' } };
    }
    if (existing.kind === 'replay') {
      return {
        ok: true,
        result: await readCommittedResult(trx, identity.financialSpaceId, existing.resourceId),
      };
    }
    return undefined;
  }

  async function commitInContext(
    trx: Transaction<DatabaseSchema>,
    request: CommitTransactionRequest,
    authentication: AccountAuthentication,
  ): Promise<CommitTransactionOutcome> {
    try {
      const first = await prepare(trx, request, [request.command.accountId], true);
      if (!first.ok) return first;
      const identity = transactionIdentity(request, first.value.digest);
      const replay = await committedOutcome(trx, identity);
      if (replay !== undefined) return replay;
      await mutations.acquireLock(trx, identity);
      const afterLock = await committedOutcome(trx, identity);
      if (afterLock !== undefined) return afterLock;

      await acquireLedgerWriteLock(trx, request.financialSpaceId);
      const prepared = await prepare(trx, request);
      if (!prepared.ok) return prepared;
      const { account, asset, category, timezone, atoms, digest, resourceDigest } = prepared.value;
      const [snapshot, clock] = await Promise.all([
        readLedgerVersions(trx, request.financialSpaceId),
        readLedgerClock(trx, timezone),
      ]);
      if (request.command.effectiveDate > clock.localDate) {
        return { ok: false, failure: { kind: 'validation_failed', fields: ['effective_date'] } };
      }
      const verified = verifyTransactionPreviewReceipt(
        masterKey,
        request.receipt,
        {
          actorId: request.actorId,
          financialSpaceId: request.financialSpaceId,
          commandDigest: digest,
          resourceDigest,
          accountVersion: account.version,
          categoryVersion: category.version,
          ledgerVersion: snapshot.financialVersion,
        },
        clock.now,
      );
      if (verified.kind !== 'valid') {
        return { ok: false, failure: receiptFailure(verified.kind) };
      }

      const journalEntryId = randomUUID();
      const revisionId = randomUUID();
      const reservation = await mutations.reserve(trx, identity, journalEntryId);
      const categoryPostings = [];
      for (const a of prepared.value.allocations)
        categoryPostings.push({
          accountId: await resolveCategoryBacking(
            trx,
            request.financialSpaceId,
            a.category,
            asset.id,
          ),
          atoms: transactionPostingQuantities(request.command.direction, a.atoms).category,
        });
      const ledgerVersion = await allocateLedgerVersion(trx, request.financialSpaceId, clock.now);
      const entry: NonNullable<JournalDraft['entry']> = {
        id: journalEntryId,
        financial_space_id: request.financialSpaceId,
        origin: authentication.mechanism === 'owner_session' ? 'manual' : 'api',
        entry_kind: request.command.direction,
        opening_account_id: null,
        current_revision_id: revisionId,
        created_at: clock.now,
      };
      const revision: JournalDraft['revision'] = {
        entry_kind: request.command.direction,
        opening_account_id: null,
        transaction_category_id: category.id,
        transfer_source_account_id: null,
        transfer_destination_account_id: null,
        id: revisionId,
        financial_space_id: request.financialSpaceId,
        journal_entry_id: journalEntryId,
        revision_number: 1,
        operation: 'create',
        merchant: request.command.merchant ?? null,
        comment: request.command.comment ?? null,
        participant_id: request.command.participantId ?? null,
        state: 'posted',
        effective_date: request.command.effectiveDate,
        timezone,
        actor_id: request.actorId,
        correlation_id: reservation.correlationId,
        committed_at: clock.now,
        ledger_version: ledgerVersion,
      };
      const postings = transactionPostingQuantities(request.command.direction, atoms);
      await writeJournalDrafts(trx, request.financialSpaceId, [
        {
          entry,
          revision,
          postings: [
            {
              financial_space_id: request.financialSpaceId,
              journal_entry_id: journalEntryId,
              revision_id: revisionId,
              posting_index: 0,
              account_id: account.id,
              asset_id: asset.id,
              quantity: postings.user.toString(),
              reconciliation_line_id: randomUUID(),
            },
            ...categoryPostings.map((p, i) => ({
              financial_space_id: request.financialSpaceId,
              journal_entry_id: journalEntryId,
              revision_id: revisionId,
              posting_index: i + 1,
              account_id: p.accountId,
              asset_id: asset.id,
              quantity: p.atoms.toString(),
              reconciliation_line_id: null,
            })),
          ],
        },
      ]);
      await writeRevisionItems(
        trx,
        request.financialSpaceId,
        revisionId,
        asset.id,
        asset.decimalPlaces,
        request.command.items ?? [],
      );
      await writeRevisionFields(
        trx,
        request.financialSpaceId,
        revisionId,
        request.command.customFields ?? [],
      );
      await writeRevisionTags(
        trx,
        request.financialSpaceId,
        revisionId,
        request.command.tags ?? [],
        request.command.tagIds ?? [],
      );

      await appendJournalChange(trx, { audit, outbox }, revision, authentication);
      return {
        ok: true,
        result: { journalEntryId, journalEntryRevisionId: revisionId, ledgerVersion },
      };
    } catch (error) {
      if (error instanceof IdempotencyLockTimeout) {
        return { ok: false, failure: { kind: 'idempotency_in_progress' } };
      }
      throw error;
    }
  }

  async function listInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    page: TransactionPageRequest,
  ): Promise<TransactionPage | undefined> {
    if (!(await spaces.isMember(trx, actorId, financialSpaceId))) return undefined;
    const cursor = ledgerPageCursor(page.cursor);
    const snapshotVersion = await readReportVersion(trx, financialSpaceId, cursor?.snapshot);
    const cursorLedgerVersion = cursor?.before;
    let query = trx
      .selectFrom('journal_entries as entry')
      .innerJoin('journal_entry_revisions as revision', (join) =>
        join
          .onRef('revision.financial_space_id', '=', 'entry.financial_space_id')
          .onRef('revision.journal_entry_id', '=', 'entry.id')
          .onRef('revision.id', '=', 'entry.current_revision_id')
          .on('revision.state', '=', 'posted'),
      )
      .innerJoin('postings as user_posting', (join) =>
        join
          .onRef('user_posting.financial_space_id', '=', 'entry.financial_space_id')
          .onRef('user_posting.journal_entry_id', '=', 'entry.id')
          .onRef('user_posting.revision_id', '=', 'entry.current_revision_id')
          .on('user_posting.posting_index', '=', 0),
      )
      .innerJoin('categories as category', (join) =>
        join
          .onRef('category.financial_space_id', '=', 'entry.financial_space_id')
          .onRef('category.id', '=', 'revision.transaction_category_id'),
      )
      .select([
        'entry.id',
        'revision.entry_kind',
        'revision.id as revision_id',
        'revision.effective_date',
        'revision.merchant',
        'revision.comment',
        'revision.ledger_version',
        'user_posting.account_id',
        'user_posting.asset_id',
        'user_posting.quantity',
        'category.id as category_id',
        'category.name as category_name',
        'category.direction as category_direction',
        'category.version as category_version',
      ])
      .where('entry.financial_space_id', '=', financialSpaceId)
      .where('revision.entry_kind', 'in', ['expense', 'income'])
      .orderBy('revision.ledger_version', 'desc')
      .limit(page.limit + 1);
    if (page.accountId !== undefined) {
      query = query.where('user_posting.account_id', '=', page.accountId);
    }
    if (cursorLedgerVersion !== undefined) {
      query = query.where('revision.ledger_version', '<', cursorLedgerVersion);
    }
    const rows = await query.execute();
    const wanted = rows.slice(0, page.limit);
    const byAsset = await assets.readAssets(
      trx,
      financialSpaceId,
      wanted.map((row) => row.asset_id),
    );
    if (wanted.some((row) => !byAsset.has(row.asset_id)))
      throw new Error('current transaction asset is incomplete');
    const items = await readRevisionItemsBatch(
      trx,
      financialSpaceId,
      new Map(wanted.map((row) => [row.revision_id, byAsset.get(row.asset_id)!.decimalPlaces])),
    );
    const transactions = wanted.map((row): CurrentTransaction => {
      const asset = byAsset.get(row.asset_id)!;
      return {
        id: row.id,
        revisionId: row.revision_id,
        items: items.get(row.revision_id) ?? [],
        kind: row.entry_kind as CategoryDirection,
        effectiveDate: row.effective_date,
        merchant: row.merchant,
        comment: row.comment,
        accountId: row.account_id,
        category: {
          id: row.category_id,
          name: row.category_name,
          direction: row.category_direction,
          version: row.category_version,
        },
        asset,
        quantity: formatAtomicQuantity(BigInt(row.quantity), asset.decimalPlaces),
        ledgerVersion: row.ledger_version,
      };
    });
    const bounded = boundedJsonPage(transactions, 900000);
    return {
      transactions: bounded,
      nextCursor:
        rows.length > bounded.length && bounded.length > 0
          ? `${snapshotVersion}:${bounded.at(-1)!.ledgerVersion}`
          : null,
    };
  }

  async function journalInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    query: JournalQuery,
  ) {
    if (!(await spaces.isMember(trx, actorId, financialSpaceId))) return undefined;
    const ledgerVersion = await readReportVersion(trx, financialSpaceId, query.ledger_version);
    const selectionVersion = await readExportSelectionVersion(
      trx,
      financialSpaceId,
      query,
      ledgerVersion,
      query.selection_version,
      true,
    );
    return {
      ...(await readJournal(trx, financialSpaceId, query, assets, {
        summary: true,
        valueSummary: query.value_summary === true,
      })),
      ledger_version: ledgerVersion,
      selection_version: selectionVersion,
    };
  }
  async function tagsInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    page: {
      readonly limit: number;
      readonly cursor?: string | undefined;
      readonly state?: 'active' | 'archived' | undefined;
      readonly search?: string | undefined;
    },
  ) {
    if (!(await spaces.isMember(trx, actorId, financialSpaceId))) return undefined;
    return listTagsInContext(trx, financialSpaceId, page);
  }
  return {
    corrections: createJournalCorrectionsService({
      db,
      spaces,
      assets,
      mutations,
      audit,
      outbox,
      masterKey,
      prepareTransaction: prepare,
      resolveCategoryBacking,
      transfers: createTransfersService({
        db,
        spaces,
        assets,
        mutations,
        audit,
        outbox,
        masterKey,
      }),
    }),
    tagsInContext,
    tags: (actorId, financialSpaceId, page) =>
      withTenantContext(db, { actorId, financialSpaceId }, (trx) =>
        tagsInContext(trx, actorId, financialSpaceId, page),
      ),
    journalInContext,
    journal: (actorId, financialSpaceId, query) =>
      withTenantContext(db, { actorId, financialSpaceId }, (trx) =>
        journalInContext(trx, actorId, financialSpaceId, query),
      ),
    async preview(request) {
      return withTenantContext(
        db,
        { actorId: request.actorId, financialSpaceId: request.financialSpaceId },
        (trx) => previewInContext(trx, request),
      );
    },
    previewInContext,
    async commit(request) {
      return withTenantContext(
        db,
        { actorId: request.actorId, financialSpaceId: request.financialSpaceId },
        (trx) => commitInContext(trx, request, { mechanism: 'owner_session' }),
      );
    },
    commitInContext,
    validateScheduledInContext: prepare,
    async list(actorId, financialSpaceId, page) {
      return withTenantContext(db, { actorId, financialSpaceId }, (trx) =>
        listInContext(trx, actorId, financialSpaceId, page),
      );
    },
    listInContext,
  };
}
