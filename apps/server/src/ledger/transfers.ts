import { readUserAccountState, type UserAccountState } from './accounts.js';
import { bindPreviewMetadata } from './preview-resources.js';
import { appendJournalChange } from './events.js';
import { isEffectiveDate } from './effective-date.js';
import { writeJournalDrafts, type JournalDraft } from './writer.js';
import { readReportVersion } from './reports.js';
import { ledgerPageCursor } from '../pagination.js';
import { resolveCategoryBacking } from './category-backing.js';
import { createCategoriesService, type CategoryView } from './categories.js';
import { revisionFee, type TransferFee } from './transfer-fee.js';
import {
  validateFieldSelections,
  writeRevisionFields,
  validateParticipant,
  type FieldSelection,
} from './transaction-fields.js';
import { metadataFields, validateTagSelectionInContext, writeRevisionTags } from './tags.js';
import { boundedJsonPage } from '../pagination.js';
// tenancy-family: ledger
import { randomUUID } from 'node:crypto';

import { sql, type Kysely, type Transaction } from 'kysely';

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
  createTransferCommandDigest,
  createTransferPreviewReceipt,
  createTransferResourceDigest,
  verifyTransferPreviewReceipt,
} from '../commands/transfer-receipt.js';
import type { DatabaseSchema } from '../database.js';
import type { OutboxWriter } from '../events/outbox.js';
import { withTenantContext } from '../tenancy.js';
import type { AccountAuthentication } from './accounts.js';
import {
  acquireLedgerReadLock,
  acquireLedgerWriteLock,
  allocateLedgerVersion,
  readAccountBalanceSnapshot,
  readLedgerVersions,
  readLedgerClock,
} from './journal.js';
import { formatAtomicQuantity, parseCanonicalQuantity } from './opening-amount.js';

export type TransferPostingLeg =
  | 'source'
  | 'source_trading'
  | 'destination_trading'
  | 'destination'
  | 'fee_source'
  | 'fee_category';

export interface TransferPostingQuantity {
  readonly leg: TransferPostingLeg;
  readonly quantity: bigint;
}

export function transferPostingQuantities(
  sourceAtoms: bigint,
  destinationAtoms: bigint,
  sameAsset: boolean,
  feeAtoms = 0n,
): readonly TransferPostingQuantity[] {
  return [
    ...(sameAsset
      ? [
          { leg: 'source' as const, quantity: -sourceAtoms },
          { leg: 'destination' as const, quantity: destinationAtoms },
        ]
      : [
          { leg: 'source' as const, quantity: -sourceAtoms },
          { leg: 'source_trading' as const, quantity: sourceAtoms },
          { leg: 'destination_trading' as const, quantity: -destinationAtoms },
          { leg: 'destination' as const, quantity: destinationAtoms },
        ]),
    ...(feeAtoms > 0n
      ? [
          { leg: 'fee_source' as const, quantity: -feeAtoms },
          { leg: 'fee_category' as const, quantity: feeAtoms },
        ]
      : []),
  ];
}

export function exactExecutionRatio(
  sourceAtoms: bigint,
  sourceDecimalPlaces: number,
  destinationAtoms: bigint,
  destinationDecimalPlaces: number,
): { readonly numerator: bigint; readonly denominator: bigint } {
  if (sourceAtoms <= 0n || destinationAtoms <= 0n) {
    throw new Error('execution quantities must be positive');
  }
  const numerator = destinationAtoms * 10n ** BigInt(sourceDecimalPlaces);
  const denominator = sourceAtoms * 10n ** BigInt(destinationDecimalPlaces);
  const divisor = greatestCommonDivisor(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
  while (right !== 0n) [left, right] = [right, left % right];
  return left;
}

export interface TransferAmount {
  readonly assetId: string;
  readonly quantity: string;
}

export interface TransferCommand {
  readonly fee?: TransferFee | null;
  readonly sourceAccountId: string;
  readonly destinationAccountId: string;
  readonly sourceAmount: TransferAmount;
  readonly destinationAmount: TransferAmount;
  readonly effectiveDate: string;
  readonly merchant?: string | null;
  readonly comment?: string;
  readonly tags?: readonly string[];
  readonly participantId?: string | null;
  readonly customFields?: readonly FieldSelection[];
  readonly tagIds?: readonly string[];
}

export interface TransferRequest {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly command: TransferCommand;
}

export interface CommitTransferRequest extends TransferRequest {
  readonly idempotencyKey: string;
  readonly receipt: string;
}

export type TransferField =
  | 'fee'
  | 'fee.asset_id'
  | 'fee.quantity'
  | 'fee.category_id'
  | 'source_account_id'
  | 'destination_account_id'
  | 'source_amount.asset_id'
  | 'source_amount.quantity'
  | 'destination_amount.asset_id'
  | 'destination_amount.quantity'
  | 'effective_date'
  | 'merchant'
  | 'comment'
  | 'tags'
  | 'tag_ids'
  | 'custom_fields'
  | 'participant_id';

export type TransferFailure =
  | { readonly kind: 'not_found' }
  | { readonly kind: 'validation_failed'; readonly fields: readonly TransferField[] }
  | { readonly kind: 'preview_receipt_invalid' }
  | { readonly kind: 'preview_receipt_expired' }
  | { readonly kind: 'preview_receipt_stale' }
  | { readonly kind: 'idempotency_conflict' }
  | { readonly kind: 'idempotency_in_progress' };

export interface TransferConsequence {
  readonly leg: TransferPostingLeg;
  readonly accountId?: string | undefined;
  readonly assetId: string;
  readonly quantity: string;
}

export interface TransferPreview {
  readonly feeCategoryName: string | null;
  readonly sourceExchangeQuantity: string;
  readonly sourceDebitQuantity: string;
  readonly command: TransferCommand;
  readonly kind: 'same_asset' | 'fx';
  readonly consequences: readonly TransferConsequence[];
  readonly projectedBalances: {
    readonly source: { readonly quantity: string; readonly naturalQuantity: string };
    readonly destination: { readonly quantity: string; readonly naturalQuantity: string };
  };
  readonly executionRate: { readonly numerator: string; readonly denominator: string } | null;
  readonly receipt: string;
  readonly receiptExpiresAt: Date;
}

export type TransferPreviewOutcome =
  | { readonly ok: true; readonly result: TransferPreview }
  | { readonly ok: false; readonly failure: TransferFailure };

export interface CommitTransferResult {
  readonly journalEntryId: string;
  readonly journalEntryRevisionId: string;
  readonly ledgerVersion: string;
}

export type CommitTransferOutcome =
  | { readonly ok: true; readonly result: CommitTransferResult }
  | { readonly ok: false; readonly failure: TransferFailure };

export interface CurrentTransfer {
  readonly fee: TransferFee | null;
  readonly sourceExchangeQuantity: string;
  readonly merchant?: string | null;
  readonly comment: string | null;
  readonly id: string;
  readonly revisionId: string;
  readonly kind: 'same_asset' | 'fx';
  readonly effectiveDate: string;
  readonly sourceAccountId: string;
  readonly destinationAccountId: string;
  readonly sourceAsset: AssetIdentity;
  readonly destinationAsset: AssetIdentity;
  readonly sourceQuantity: string;
  readonly destinationQuantity: string;
  readonly executionRate: { readonly numerator: string; readonly denominator: string } | null;
  readonly ledgerVersion: string;
}

export interface TransferPageRequest {
  readonly cursor?: string | undefined;
  readonly limit: number;
  readonly accountId?: string | undefined;
}

export interface TransferPage {
  readonly transfers: readonly CurrentTransfer[];
  readonly nextCursor: string | null;
}

export interface TransfersService {
  prepareInContext(
    trx: Transaction<DatabaseSchema>,
    request: TransferRequest,
    allowedArchivedIds?: readonly string[],
  ): Promise<PreparedTransferOutcome>;
  resolveTradingAccountInContext(
    trx: Transaction<DatabaseSchema>,
    financialSpaceId: string,
    assetId: string,
  ): Promise<string>;
  preview(request: TransferRequest): Promise<TransferPreviewOutcome>;
  previewInContext(
    trx: Transaction<DatabaseSchema>,
    request: TransferRequest,
  ): Promise<TransferPreviewOutcome>;
  commit(request: CommitTransferRequest): Promise<CommitTransferOutcome>;
  commitInContext(
    trx: Transaction<DatabaseSchema>,
    request: CommitTransferRequest,
    authentication: AccountAuthentication,
  ): Promise<CommitTransferOutcome>;
  list(
    actorId: string,
    financialSpaceId: string,
    page: TransferPageRequest,
  ): Promise<TransferPage | undefined>;
  listInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    page: TransferPageRequest,
  ): Promise<TransferPage | undefined>;
}

export interface PreparedTransfer {
  readonly fee: TransferFee | null;
  readonly feeAtoms: bigint;
  readonly feeCategory: CategoryView | null;
  readonly sourceDebitAtoms: bigint;
  readonly sourceAccount: UserAccountState;
  readonly destinationAccount: UserAccountState;
  readonly sourceAsset: AssetIdentity;
  readonly destinationAsset: AssetIdentity;
  readonly sourceAtoms: bigint;
  readonly destinationAtoms: bigint;
  readonly timezone: string;
  readonly digest: string;
  readonly resourceDigest: string;
}

export type PreparedTransferOutcome =
  | { readonly ok: true; readonly value: PreparedTransfer }
  | { readonly ok: false; readonly failure: TransferFailure };

export interface TransfersServiceOptions {
  readonly db: Kysely<DatabaseSchema>;
  readonly spaces: Pick<SpacesService, 'isMember' | 'readInContext'>;
  readonly assets: Pick<AssetsService, 'readAsset' | 'readAssets'>;
  readonly mutations: MutationResults;
  readonly audit: AuditWriter;
  readonly outbox: OutboxWriter;
  readonly masterKey: Buffer;
}

function receiptFailure(kind: 'invalid' | 'expired' | 'stale'): TransferFailure {
  if (kind === 'expired') return { kind: 'preview_receipt_expired' };
  if (kind === 'stale') return { kind: 'preview_receipt_stale' };
  return { kind: 'preview_receipt_invalid' };
}

export function createTransfersService({
  db,
  spaces,
  assets,
  mutations,
  audit,
  outbox,
  masterKey,
}: TransfersServiceOptions): TransfersService {
  const categories = createCategoriesService({ db, spaces, mutations, audit });

  async function prepare(
    trx: Transaction<DatabaseSchema>,
    request: TransferRequest,
    allowedArchivedIds: readonly string[] = [],
    replayValidation = false,
  ): Promise<PreparedTransferOutcome> {
    if (!(await spaces.isMember(trx, request.actorId, request.financialSpaceId))) {
      return { ok: false, failure: { kind: 'not_found' } };
    }
    const [space, sourceAccount, destinationAccount] = await Promise.all([
      spaces.readInContext(trx, request.financialSpaceId),
      readUserAccountState(
        trx,
        request.financialSpaceId,
        request.command.sourceAccountId,
        allowedArchivedIds.includes(request.command.sourceAccountId),
      ),
      readUserAccountState(
        trx,
        request.financialSpaceId,
        request.command.destinationAccountId,
        allowedArchivedIds.includes(request.command.destinationAccountId),
      ),
    ]);
    if (space === undefined || sourceAccount === undefined || destinationAccount === undefined) {
      return { ok: false, failure: { kind: 'not_found' } };
    }
    const [sourceAsset, destinationAsset] = await Promise.all([
      assets.readAsset(trx, {
        financialSpaceId: request.financialSpaceId,
        id: sourceAccount.assetId,
      }),
      assets.readAsset(trx, {
        financialSpaceId: request.financialSpaceId,
        id: destinationAccount.assetId,
      }),
    ]);
    if (sourceAsset === undefined || destinationAsset === undefined) {
      return { ok: false, failure: { kind: 'not_found' } };
    }

    const fields: TransferField[] = metadataFields(request.command);
    if (sourceAccount.id === destinationAccount.id) fields.push('destination_account_id');
    if (request.command.sourceAmount.assetId !== sourceAsset.id)
      fields.push('source_amount.asset_id');
    if (request.command.destinationAmount.assetId !== destinationAsset.id) {
      fields.push('destination_amount.asset_id');
    }
    const sourceParsed = parseCanonicalQuantity(
      request.command.sourceAmount.quantity,
      sourceAsset.decimalPlaces,
    );
    if (!sourceParsed.ok || sourceParsed.atoms <= 0n) fields.push('source_amount.quantity');
    const destinationParsed = parseCanonicalQuantity(
      request.command.destinationAmount.quantity,
      destinationAsset.decimalPlaces,
    );
    if (!destinationParsed.ok || destinationParsed.atoms <= 0n) {
      fields.push('destination_amount.quantity');
    }
    if (!isEffectiveDate(request.command.effectiveDate)) fields.push('effective_date');
    const fee = request.command.fee ?? null;
    let feeAtoms = 0n;
    let feeCategory: CategoryView | null = null;
    if (fee) {
      if (fee.asset_id !== sourceAsset.id) fields.push('fee.asset_id');
      const parsed = parseCanonicalQuantity(fee.quantity, sourceAsset.decimalPlaces);
      if (
        !parsed.ok ||
        parsed.atoms <= 0n ||
        (fee.included_in_source && sourceParsed.ok && parsed.atoms >= sourceParsed.atoms)
      )
        fields.push('fee.quantity');
      else feeAtoms = parsed.atoms;
      feeCategory =
        (await categories.readInContext(trx, request.financialSpaceId, fee.category_id)) ?? null;
      if (!feeCategory) return { ok: false, failure: { kind: 'not_found' } };
      if (
        feeCategory.direction !== 'expense' ||
        (feeCategory.archived && !replayValidation && !allowedArchivedIds.includes(feeCategory.id))
      )
        fields.push('fee.category_id');
    }
    if (
      sourceAsset.id === destinationAsset.id &&
      sourceParsed.ok &&
      destinationParsed.ok &&
      sourceParsed.atoms - (fee?.included_in_source ? feeAtoms : 0n) !== destinationParsed.atoms
    )
      fields.push('destination_amount.quantity');
    if (fields.length > 0 || !sourceParsed.ok || !destinationParsed.ok) {
      return { ok: false, failure: { kind: 'validation_failed', fields: [...new Set(fields)] } };
    }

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
      'transfer',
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

    const command: TransferCommand = {
      sourceAccountId: sourceAccount.id,
      destinationAccountId: destinationAccount.id,
      sourceAmount: { assetId: sourceAsset.id, quantity: request.command.sourceAmount.quantity },
      destinationAmount: {
        assetId: destinationAsset.id,
        quantity: request.command.destinationAmount.quantity,
      },
      effectiveDate: request.command.effectiveDate,
      ...(request.command.fee === undefined ? {} : { fee: request.command.fee }),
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
        sourceAccount,
        destinationAccount,
        sourceAsset,
        destinationAsset,
        sourceAtoms: sourceParsed.atoms - (fee?.included_in_source ? feeAtoms : 0n),
        sourceDebitAtoms: sourceParsed.atoms + (fee && !fee.included_in_source ? feeAtoms : 0n),
        fee,
        feeAtoms,
        feeCategory,
        destinationAtoms: destinationParsed.atoms,
        timezone: space.timezone,
        digest: createTransferCommandDigest({
          sourceAccountId: command.sourceAccountId,
          destinationAccountId: command.destinationAccountId,
          sourceAssetId: command.sourceAmount.assetId,
          sourceQuantity: command.sourceAmount.quantity,
          destinationAssetId: command.destinationAmount.assetId,
          destinationQuantity: command.destinationAmount.quantity,
          effectiveDate: command.effectiveDate,
          ...(command.fee === undefined ? {} : { fee: command.fee }),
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
          createTransferResourceDigest({
            ...(feeCategory ? { feeCategory } : {}),
            sourceAccountRole: sourceAccount.accountingRole,
            sourceAccountVersion: sourceAccount.version,
            sourceAssetId: sourceAsset.id,
            sourceAssetCode: sourceAsset.code,
            sourceAssetKind: sourceAsset.kind,
            sourceAssetDecimalPlaces: sourceAsset.decimalPlaces,
            sourceAssetNetwork: sourceAsset.network,
            sourceAssetContractAddress: sourceAsset.contractAddress,
            destinationAccountRole: destinationAccount.accountingRole,
            destinationAccountVersion: destinationAccount.version,
            destinationAssetId: destinationAsset.id,
            destinationAssetCode: destinationAsset.code,
            destinationAssetKind: destinationAsset.kind,
            destinationAssetDecimalPlaces: destinationAsset.decimalPlaces,
            destinationAssetNetwork: destinationAsset.network,
            destinationAssetContractAddress: destinationAsset.contractAddress,
          }),
          command,
        ),
      },
    };
  }

  function identity(request: CommitTransferRequest, requestDigest: string): MutationIdentity {
    return {
      financialSpaceId: request.financialSpaceId,
      actorId: request.actorId,
      operationId: 'createTransfer',
      idempotencyKeyHash: sha256(request.idempotencyKey),
      requestDigest,
    };
  }

  async function previewInContext(
    trx: Transaction<DatabaseSchema>,
    request: TransferRequest,
  ): Promise<TransferPreviewOutcome> {
    await acquireLedgerReadLock(trx, request.financialSpaceId);
    const prepared = await prepare(trx, request);
    if (!prepared.ok) return prepared;
    const value = prepared.value;
    const [sourceSnapshot, destinationSnapshot, clock] = await Promise.all([
      readAccountBalanceSnapshot(trx, request.financialSpaceId, value.sourceAccount.id),
      readAccountBalanceSnapshot(trx, request.financialSpaceId, value.destinationAccount.id),
      readLedgerClock(trx, value.timezone),
    ]);
    if (request.command.effectiveDate > clock.localDate) {
      return { ok: false, failure: { kind: 'validation_failed', fields: ['effective_date'] } };
    }
    if (sourceSnapshot.ledgerVersion !== destinationSnapshot.ledgerVersion) {
      throw new Error('ledger snapshot version changed while transfer preview was read');
    }
    const sameAsset = value.sourceAsset.id === value.destinationAsset.id;
    const quantities = transferPostingQuantities(
      value.sourceAtoms,
      value.destinationAtoms,
      sameAsset,
      value.feeAtoms,
    );
    const consequences = quantities.map((posting): TransferConsequence => ({
      leg: posting.leg,
      ...(posting.leg === 'source' || posting.leg === 'fee_source'
        ? { accountId: value.sourceAccount.id, assetId: value.sourceAsset.id }
        : posting.leg === 'destination'
          ? { accountId: value.destinationAccount.id, assetId: value.destinationAsset.id }
          : posting.leg === 'source_trading' || posting.leg === 'fee_category'
            ? { assetId: value.sourceAsset.id }
            : { assetId: value.destinationAsset.id }),
      quantity: formatAtomicQuantity(
        posting.quantity,
        ['source', 'source_trading', 'fee_source', 'fee_category'].includes(posting.leg)
          ? value.sourceAsset.decimalPlaces
          : value.destinationAsset.decimalPlaces,
      ),
    }));
    const sourceProjected = sourceSnapshot.atoms - value.sourceDebitAtoms;
    const destinationProjected = destinationSnapshot.atoms + value.destinationAtoms;
    const ratio = sameAsset
      ? null
      : exactExecutionRatio(
          value.sourceAtoms,
          value.sourceAsset.decimalPlaces,
          value.destinationAtoms,
          value.destinationAsset.decimalPlaces,
        );
    return {
      ok: true,
      result: {
        feeCategoryName: value.feeCategory?.name ?? null,
        command: request.command,
        sourceExchangeQuantity: formatAtomicQuantity(
          value.sourceAtoms,
          value.sourceAsset.decimalPlaces,
        ),
        sourceDebitQuantity: formatAtomicQuantity(
          value.sourceDebitAtoms,
          value.sourceAsset.decimalPlaces,
        ),
        kind: sameAsset ? 'same_asset' : 'fx',
        consequences,
        projectedBalances: {
          source: {
            quantity: formatAtomicQuantity(sourceProjected, value.sourceAsset.decimalPlaces),
            naturalQuantity: formatAtomicQuantity(
              value.sourceAccount.accountingRole === 'asset' ? sourceProjected : -sourceProjected,
              value.sourceAsset.decimalPlaces,
            ),
          },
          destination: {
            quantity: formatAtomicQuantity(
              destinationProjected,
              value.destinationAsset.decimalPlaces,
            ),
            naturalQuantity: formatAtomicQuantity(
              value.destinationAccount.accountingRole === 'asset'
                ? destinationProjected
                : -destinationProjected,
              value.destinationAsset.decimalPlaces,
            ),
          },
        },
        executionRate:
          ratio === null
            ? null
            : { numerator: ratio.numerator.toString(), denominator: ratio.denominator.toString() },
        receipt: createTransferPreviewReceipt(masterKey, {
          actorId: request.actorId,
          financialSpaceId: request.financialSpaceId,
          commandDigest: value.digest,
          resourceDigest: value.resourceDigest,
          ledgerVersion: sourceSnapshot.financialVersion,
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
  ): Promise<CommitTransferResult> {
    const row = await trx
      .selectFrom('journal_entry_revisions')
      .select(['id', 'ledger_version'])
      .where('financial_space_id', '=', financialSpaceId)
      .where('journal_entry_id', '=', journalEntryId)
      .where('revision_number', '=', 1)
      .executeTakeFirstOrThrow();
    return { journalEntryId, journalEntryRevisionId: row.id, ledgerVersion: row.ledger_version };
  }

  async function committedOutcome(
    trx: Transaction<DatabaseSchema>,
    mutationIdentity: MutationIdentity,
  ): Promise<CommitTransferOutcome | undefined> {
    const existing = await mutations.find(trx, mutationIdentity);
    if (existing.kind === 'conflict') {
      return { ok: false, failure: { kind: 'idempotency_conflict' } };
    }
    if (existing.kind === 'replay') {
      return {
        ok: true,
        result: await readCommittedResult(
          trx,
          mutationIdentity.financialSpaceId,
          existing.resourceId,
        ),
      };
    }
    return undefined;
  }

  async function resolveTradingAccount(
    trx: Transaction<DatabaseSchema>,
    financialSpaceId: string,
    assetId: string,
  ): Promise<string> {
    const existing = await trx
      .selectFrom('trading_accounts')
      .select('account_id')
      .where('financial_space_id', '=', financialSpaceId)
      .where('asset_id', '=', assetId)
      .executeTakeFirst();
    if (existing !== undefined) return existing.account_id;
    const accountId = randomUUID();
    await trx
      .insertInto('accounts')
      .values({
        id: accountId,
        financial_space_id: financialSpaceId,
        name: 'Trading',
        account_type: 'system',
        accounting_role: 'equity',
        asset_policy: 'single_asset',
        asset_id: assetId,
        visibility: 'system',
        system_purpose: 'trading',
      })
      .execute();
    await trx
      .insertInto('trading_accounts')
      .values({ financial_space_id: financialSpaceId, asset_id: assetId, account_id: accountId })
      .execute();
    return accountId;
  }

  async function commitInContext(
    trx: Transaction<DatabaseSchema>,
    request: CommitTransferRequest,
    authentication: AccountAuthentication,
  ): Promise<CommitTransferOutcome> {
    try {
      const first = await prepare(
        trx,
        request,
        [request.command.sourceAccountId, request.command.destinationAccountId],
        true,
      );
      if (!first.ok) return first;
      const mutationIdentity = identity(request, first.value.digest);
      const replay = await committedOutcome(trx, mutationIdentity);
      if (replay !== undefined) return replay;
      await mutations.acquireLock(trx, mutationIdentity);
      const afterLock = await committedOutcome(trx, mutationIdentity);
      if (afterLock !== undefined) return afterLock;

      await acquireLedgerWriteLock(trx, request.financialSpaceId);
      const prepared = await prepare(trx, request);
      if (!prepared.ok) return prepared;
      const value = prepared.value;
      const [versions, clock] = await Promise.all([
        readLedgerVersions(trx, request.financialSpaceId),
        readLedgerClock(trx, value.timezone),
      ]);
      if (request.command.effectiveDate > clock.localDate) {
        return { ok: false, failure: { kind: 'validation_failed', fields: ['effective_date'] } };
      }
      const verified = verifyTransferPreviewReceipt(
        masterKey,
        request.receipt,
        {
          actorId: request.actorId,
          financialSpaceId: request.financialSpaceId,
          commandDigest: value.digest,
          resourceDigest: value.resourceDigest,
          ledgerVersion: versions.financialVersion,
        },
        clock.now,
      );
      if (verified.kind !== 'valid') {
        return { ok: false, failure: receiptFailure(verified.kind) };
      }

      const journalEntryId = randomUUID();
      const revisionId = randomUUID();
      const reservation = await mutations.reserve(trx, mutationIdentity, journalEntryId);
      const sameAsset = value.sourceAsset.id === value.destinationAsset.id;
      const [sourceTradingAccountId, destinationTradingAccountId] = sameAsset
        ? [null, null]
        : await Promise.all([
            resolveTradingAccount(trx, request.financialSpaceId, value.sourceAsset.id),
            resolveTradingAccount(trx, request.financialSpaceId, value.destinationAsset.id),
          ]);
      const ledgerVersion = await allocateLedgerVersion(trx, request.financialSpaceId, clock.now);
      const ratio = sameAsset
        ? null
        : exactExecutionRatio(
            value.sourceAtoms,
            value.sourceAsset.decimalPlaces,
            value.destinationAtoms,
            value.destinationAsset.decimalPlaces,
          );
      const entry: NonNullable<JournalDraft['entry']> = {
        id: journalEntryId,
        financial_space_id: request.financialSpaceId,
        origin: authentication.mechanism === 'owner_session' ? 'manual' : 'api',
        entry_kind: 'transfer',
        opening_account_id: null,
        current_revision_id: revisionId,
        created_at: clock.now,
      };
      const revision: JournalDraft['revision'] = {
        entry_kind: 'transfer',
        opening_account_id: null,
        transaction_category_id: null,
        transfer_source_account_id: value.sourceAccount.id,
        transfer_destination_account_id: value.destinationAccount.id,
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
        timezone: value.timezone,
        actor_id: request.actorId,
        correlation_id: reservation.correlationId,
        committed_at: clock.now,
        ledger_version: ledgerVersion,
        fee_quantity: value.fee ? value.feeAtoms.toString() : null,
        fee_asset_id: value.fee?.asset_id ?? null,
        fee_category_id: value.fee?.category_id ?? null,
        fee_included_in_source: value.fee?.included_in_source ?? null,
        execution_source_asset_id: sameAsset ? null : value.sourceAsset.id,
        execution_source_quantity: sameAsset ? null : value.sourceAtoms.toString(),
        execution_destination_asset_id: sameAsset ? null : value.destinationAsset.id,
        execution_destination_quantity: sameAsset ? null : value.destinationAtoms.toString(),
        execution_rate_numerator: ratio?.numerator.toString() ?? null,
        execution_rate_denominator: ratio?.denominator.toString() ?? null,
      };
      const postingQuantities = transferPostingQuantities(
        value.sourceAtoms,
        value.destinationAtoms,
        sameAsset,
        value.feeAtoms,
      );
      const accountIds = sameAsset
        ? [value.sourceAccount.id, value.destinationAccount.id]
        : [
            value.sourceAccount.id,
            sourceTradingAccountId as string,
            destinationTradingAccountId as string,
            value.destinationAccount.id,
          ];
      if (value.feeCategory)
        accountIds.push(
          value.sourceAccount.id,
          await resolveCategoryBacking(
            trx,
            request.financialSpaceId,
            value.feeCategory,
            value.sourceAsset.id,
          ),
        );
      await writeJournalDrafts(trx, request.financialSpaceId, [
        {
          entry,
          revision,
          postings: postingQuantities.map((posting, postingIndex) => ({
            financial_space_id: request.financialSpaceId,
            journal_entry_id: journalEntryId,
            revision_id: revisionId,
            posting_index: postingIndex,
            account_id: accountIds[postingIndex] as string,
            asset_id: ['source', 'source_trading', 'fee_source', 'fee_category'].includes(
              posting.leg,
            )
              ? value.sourceAsset.id
              : value.destinationAsset.id,
            quantity: posting.quantity.toString(),
            reconciliation_line_id: ['source', 'destination', 'fee_source'].includes(posting.leg)
              ? randomUUID()
              : null,
          })),
        },
      ]);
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
    page: TransferPageRequest,
  ): Promise<TransferPage | undefined> {
    if (!(await spaces.isMember(trx, actorId, financialSpaceId))) return undefined;
    const cursor = ledgerPageCursor(page.cursor);
    const snapshotVersion = await readReportVersion(trx, financialSpaceId, cursor?.snapshot);
    const afterVersion = cursor?.before;
    let query = trx
      .selectFrom('journal_entries as entry')
      .innerJoin('journal_entry_revisions as revision', (join) =>
        join
          .onRef('revision.financial_space_id', '=', 'entry.financial_space_id')
          .onRef('revision.journal_entry_id', '=', 'entry.id')
          .onRef('revision.id', '=', 'entry.current_revision_id')
          .on('revision.state', '=', 'posted'),
      )
      .innerJoin('postings as posting', (join) =>
        join
          .onRef('posting.financial_space_id', '=', 'entry.financial_space_id')
          .onRef('posting.journal_entry_id', '=', 'entry.id')
          .onRef('posting.revision_id', '=', 'entry.current_revision_id'),
      )
      .select([
        'entry.id',
        'entry.current_revision_id as revision_id',
        'revision.transfer_source_account_id as source_account_id',
        'revision.transfer_destination_account_id as destination_account_id',
        'revision.effective_date',
        'revision.merchant',
        'revision.comment',
        'revision.ledger_version',
        'revision.execution_rate_numerator',
        'revision.execution_rate_denominator',
        'revision.fee_asset_id',
        'revision.fee_quantity',
        'revision.fee_category_id',
        'revision.fee_included_in_source',
        'revision.execution_source_quantity',
        sql<string>`
          min(posting.asset_id::text) FILTER (WHERE posting.posting_index = 0)
        `.as('source_asset_id'),
        sql<string>`
          (sum(posting.quantity) FILTER (WHERE posting.account_id = revision.transfer_source_account_id))::text
        `.as('source_quantity'),
        sql<string>`
          min(posting.asset_id::text)
            FILTER (WHERE posting.account_id = revision.transfer_destination_account_id)
        `.as('destination_asset_id'),
        sql<string>`
          (min(posting.quantity)
            FILTER (WHERE posting.account_id = revision.transfer_destination_account_id))::text
        `.as('destination_quantity'),
      ])
      .where('entry.financial_space_id', '=', financialSpaceId)
      .where('revision.entry_kind', '=', 'transfer')
      .groupBy([
        'entry.id',
        'entry.current_revision_id',
        'revision.transfer_source_account_id',
        'revision.transfer_destination_account_id',
        'revision.effective_date',
        'revision.merchant',
        'revision.comment',
        'revision.ledger_version',
        'revision.execution_rate_numerator',
        'revision.execution_rate_denominator',
        'revision.fee_asset_id',
        'revision.fee_quantity',
        'revision.fee_category_id',
        'revision.fee_included_in_source',
        'revision.execution_source_quantity',
      ])
      .orderBy('revision.ledger_version', 'desc')
      .limit(page.limit + 1);
    if (page.accountId !== undefined) {
      query = query.where((expression) =>
        expression.or([
          expression('revision.transfer_source_account_id', '=', page.accountId as string),
          expression('revision.transfer_destination_account_id', '=', page.accountId as string),
        ]),
      );
    }
    if (afterVersion !== undefined)
      query = query.where('revision.ledger_version', '<', afterVersion);
    const rows = await query.execute();
    const wanted = rows.slice(0, page.limit);
    const identities = await assets.readAssets(
      trx,
      financialSpaceId,
      wanted.flatMap((row) => [row.source_asset_id, row.destination_asset_id]),
    );
    const transfers = wanted.map((row): CurrentTransfer => {
      if (row.source_account_id === null || row.destination_account_id === null) {
        throw new Error('current transfer account identity is incomplete');
      }
      const sourceAsset = identities.get(row.source_asset_id);
      const destinationAsset = identities.get(row.destination_asset_id);
      if (sourceAsset === undefined || destinationAsset === undefined) {
        throw new Error('current transfer asset identity is incomplete');
      }
      return {
        fee: revisionFee(row, sourceAsset.decimalPlaces),
        sourceExchangeQuantity: formatAtomicQuantity(
          row.execution_source_quantity !== null
            ? BigInt(row.execution_source_quantity)
            : -BigInt(row.source_quantity) - BigInt(row.fee_quantity ?? '0'),
          sourceAsset.decimalPlaces,
        ),
        id: row.id,
        revisionId: row.revision_id,
        kind: sourceAsset.id === destinationAsset.id ? 'same_asset' : 'fx',
        effectiveDate: row.effective_date,
        merchant: row.merchant,
        comment: row.comment,
        sourceAccountId: row.source_account_id,
        destinationAccountId: row.destination_account_id,
        sourceAsset,
        destinationAsset,
        sourceQuantity: formatAtomicQuantity(
          -BigInt(row.source_quantity),
          sourceAsset.decimalPlaces,
        ),
        destinationQuantity: formatAtomicQuantity(
          BigInt(row.destination_quantity),
          destinationAsset.decimalPlaces,
        ),
        executionRate:
          row.execution_rate_numerator === null || row.execution_rate_denominator === null
            ? null
            : {
                numerator: row.execution_rate_numerator,
                denominator: row.execution_rate_denominator,
              },
        ledgerVersion: row.ledger_version,
      };
    });
    const bounded = boundedJsonPage(transfers, 900000);
    return {
      transfers: bounded,
      nextCursor:
        rows.length > bounded.length && bounded.length > 0
          ? `${snapshotVersion}:${bounded.at(-1)!.ledgerVersion}`
          : null,
    };
  }

  return {
    prepareInContext: prepare,
    resolveTradingAccountInContext: resolveTradingAccount,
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
    async list(actorId, financialSpaceId, page) {
      return withTenantContext(db, { actorId, financialSpaceId }, (trx) =>
        listInContext(trx, actorId, financialSpaceId, page),
      );
    },
    listInContext,
  };
}
