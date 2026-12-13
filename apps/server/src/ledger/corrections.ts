import { bindPreviewMetadata } from './preview-resources.js';
import { appendJournalChange } from './events.js';
import { writeJournalDrafts, type JournalDraft } from './writer.js';
import { revisionFee } from './transfer-fee.js';
import { readRevisionItems, writeRevisionItems } from './transaction-items.js';
import {
  readRevisionFields,
  readRevisionParticipant,
  validateParticipant,
  validateFieldSelections,
  writeRevisionFields,
} from './transaction-fields.js';
// tenancy-family: ledger
import { randomUUID } from 'node:crypto';
import { type Insertable, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { AssetsService } from '../assets/service.js';
import type { SpacesService } from '../access/spaces.js';
import type { AuditWriter } from '../audit/service.js';
import type { OutboxWriter } from '../events/outbox.js';
import {
  IdempotencyLockTimeout,
  sha256,
  type MutationIdentity,
  type MutationResults,
} from '../commands/results.js';
import {
  correctionDigest,
  signCorrectionReceipt,
  verifyCorrectionReceipt,
} from '../commands/correction-receipt.js';
import { withTenantContext } from '../tenancy.js';
import { boundedJsonPage } from '../pagination.js';
import type { AccountAuthentication } from './accounts.js';
import type { CategoryView } from './categories.js';
import type {
  PreparedTransactionOutcome,
  TransactionCommand,
  TransactionRequest,
} from './transactions.js';
import {
  exactExecutionRatio,
  transferPostingQuantities,
  type TransferCommand,
  type TransfersService,
} from './transfers.js';
import {
  acquireLedgerReadLock,
  acquireLedgerWriteLock,
  allocateLedgerVersion,
  readAccountBalanceSnapshot,
  readLedgerVersions,
  readLedgerClock,
} from './journal.js';
import { formatAtomicQuantity, transactionPostingQuantities } from './opening-amount.js';
import { metadataFields, validateTagSelectionInContext, writeRevisionTags } from './tags.js';

export interface JournalCorrectionCommand {
  readonly entryId: string;
  readonly expectedRevisionId: string;
  readonly action: 'edit' | 'delete' | 'restore';
  readonly transaction?: TransactionCommand;
  readonly transfer?: TransferCommand;
  readonly restoreRevisionId?: string;
}
export interface CorrectionRequest {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly command: JournalCorrectionCommand;
}
export interface CorrectionCommitRequest extends CorrectionRequest {
  readonly receipt: string;
  readonly idempotencyKey: string;
}
export type CorrectionFailure =
  | {
      readonly kind:
        | 'not_found'
        | 'journal_revision_conflict'
        | 'journal_entry_deleted'
        | 'preview_receipt_invalid'
        | 'preview_receipt_expired'
        | 'preview_receipt_stale'
        | 'idempotency_conflict'
        | 'idempotency_in_progress';
    }
  | { readonly kind: 'validation_failed'; readonly fields: readonly string[] };
const fail = (
  kind: CorrectionFailure['kind'],
  fields: readonly string[] = [],
): { readonly ok: false; readonly failure: CorrectionFailure } => ({
  ok: false,
  failure: kind === 'validation_failed' ? { kind, fields } : { kind },
});
interface Options {
  readonly db: Kysely<DatabaseSchema>;
  readonly spaces: Pick<SpacesService, 'isMember' | 'readInContext'>;
  readonly assets: Pick<AssetsService, 'readAsset'>;
  readonly mutations: MutationResults;
  readonly audit: AuditWriter;
  readonly outbox: OutboxWriter;
  readonly masterKey: Buffer;
  readonly prepareTransaction: (
    trx: Transaction<DatabaseSchema>,
    request: TransactionRequest,
    allowedArchivedIds?: readonly string[],
  ) => Promise<PreparedTransactionOutcome>;
  readonly resolveCategoryBacking: (
    trx: Transaction<DatabaseSchema>,
    space: string,
    category: CategoryView,
    asset: string,
  ) => Promise<string>;
  readonly transfers: TransfersService;
}
export class CorrectionBatchFailure extends Error {
  constructor(readonly failure: CorrectionFailure) {
    super(failure.kind);
  }
}
export type JournalCorrectionsService = ReturnType<typeof createJournalCorrectionsService>;

export function createJournalCorrectionsService(options: Options) {
  const {
    db,
    spaces,
    assets,
    mutations,
    audit,
    outbox,
    masterKey,
    prepareTransaction,
    resolveCategoryBacking,
    transfers,
  } = options;
  type Trx = Transaction<DatabaseSchema>;
  async function snapshot(trx: Trx, space: string, entry: string, revision: string) {
    const row = await trx
      .selectFrom('journal_entry_revisions')
      .selectAll()
      .select((eb) => eb.cast<string>('effective_date', 'text').as('effective_date'))
      .where('financial_space_id', '=', space)
      .where('journal_entry_id', '=', entry)
      .where('id', '=', revision)
      .executeTakeFirst();
    if (!row) return undefined;
    const postings = await trx
      .selectFrom('postings as p')
      .innerJoin('accounts as a', (j) =>
        j
          .onRef('a.financial_space_id', '=', 'p.financial_space_id')
          .onRef('a.id', '=', 'p.account_id'),
      )
      .select([
        'p.account_id',
        'p.asset_id',
        'p.quantity',
        'p.reconciliation_line_id',
        'p.posting_index',
        'a.name',
        'a.visibility',
        'a.accounting_role',
      ])
      .where('p.financial_space_id', '=', space)
      .where('p.revision_id', '=', revision)
      .orderBy('p.posting_index')
      .execute();
    const tags = await trx
      .selectFrom('journal_revision_tags as rt')
      .innerJoin('tags as t', (j) =>
        j
          .onRef('t.financial_space_id', '=', 'rt.financial_space_id')
          .onRef('t.id', '=', 'rt.tag_id'),
      )
      .select(['t.id', 't.name'])
      .where('rt.financial_space_id', '=', space)
      .where('rt.revision_id', '=', revision)
      .orderBy('t.id')
      .execute();
    return {
      row,
      postings,
      tags,
      items: await readRevisionItems(
        trx,
        space,
        revision,
        postings.length ? (await asset(trx, space, postings[0]!.asset_id)).decimalPlaces : 0,
      ),
      customFields: await readRevisionFields(trx, space, revision),
    };
  }
  type Snapshot = NonNullable<Awaited<ReturnType<typeof snapshot>>>;
  async function asset(trx: Trx, space: string, id: string) {
    const value = await assets.readAsset(trx, { financialSpaceId: space, id });
    if (!value) throw new Error('revision asset unavailable');
    return value;
  }
  async function view(trx: Trx, space: string, value: Snapshot) {
    const feeAsset = value.row.fee_asset_id
      ? await asset(trx, space, value.row.fee_asset_id)
      : undefined;
    const legs = [];
    const grouped = new Map<string, Snapshot['postings'][number]>();
    for (const p of value.postings.filter((p) => p.visibility === 'user')) {
      const key = `${p.account_id}:${p.asset_id}`;
      const prior = grouped.get(key);
      grouped.set(key, {
        ...p,
        quantity: (BigInt(prior?.quantity ?? '0') + BigInt(p.quantity)).toString(),
      });
    }
    for (const p of grouped.values()) {
      const a = await asset(trx, space, p.asset_id);
      legs.push({
        account_id: p.account_id,
        account_name: p.name,
        asset: {
          id: a.id,
          display_name: a.displayName ?? null,
          short_designation: a.shortDesignation ?? null,
          presentation_version: a.presentationVersion ?? 1,
          code: a.code,
          kind: a.kind,
          decimal_places: a.decimalPlaces,
          display_precision: a.displayPrecision,
          network: a.network,
          contract_address: a.contractAddress,
        },
        quantity: formatAtomicQuantity(BigInt(p.quantity), a.decimalPlaces),
      });
    }
    const category = value.row.transaction_category_id
      ? await trx
          .selectFrom('categories')
          .select('name')
          .where('financial_space_id', '=', space)
          .where('id', '=', value.row.transaction_category_id)
          .executeTakeFirst()
      : undefined;
    const feeCategory = value.row.fee_category_id
      ? await trx
          .selectFrom('categories')
          .select('name')
          .where('financial_space_id', '=', space)
          .where('id', '=', value.row.fee_category_id)
          .executeTakeFirst()
      : undefined;
    return {
      fee_category_name: feeCategory?.name ?? null,
      fee_asset: feeAsset
        ? {
            id: feeAsset.id,
            code: feeAsset.code,
            kind: feeAsset.kind,
            decimal_places: feeAsset.decimalPlaces,
            display_precision: feeAsset.displayPrecision,
            display_name: feeAsset.displayName ?? null,
            short_designation: feeAsset.shortDesignation ?? null,
            presentation_version: feeAsset.presentationVersion ?? 1,
            network: feeAsset.network,
            contract_address: feeAsset.contractAddress,
          }
        : null,
      fee: feeAsset ? revisionFee(value.row, feeAsset.decimalPlaces) : null,
      category_name: category?.name ?? null,
      id: value.row.journal_entry_id,
      revision_id: value.row.id,
      revision_number: value.row.revision_number,
      previous_revision_id: value.row.previous_revision_id,
      action: value.row.operation,
      state: value.row.state,
      kind: value.row.entry_kind,
      effective_date: value.row.effective_date,
      committed_at: value.row.committed_at.toISOString(),
      category_id: value.row.transaction_category_id,
      merchant: value.row.merchant,
      comment: value.row.comment,
      tags: value.tags,
      custom_fields: value.customFields,
      items: value.items,
      participant:
        value.row.participant_id === null
          ? null
          : await readRevisionParticipant(trx, space, value.row.id),
      legs,
    };
  }
  async function historyInContext(
    trx: Trx,
    actor: string,
    space: string,
    entry: string,
    page: { limit: number; cursor?: number | undefined },
  ) {
    if (!(await spaces.isMember(trx, actor, space))) return undefined;
    await acquireLedgerReadLock(trx, space);
    const stable = await trx
      .selectFrom('journal_entries')
      .select(['current_revision_id', 'origin'])
      .where('financial_space_id', '=', space)
      .where('id', '=', entry)
      .executeTakeFirst();
    if (!stable) return undefined;
    const limit = Math.max(1, Math.min(page.limit, 20));
    const rows = await trx
      .selectFrom('journal_entry_revisions')
      .select(['id', 'revision_number'])
      .where('financial_space_id', '=', space)
      .where('journal_entry_id', '=', entry)
      .$if(page.cursor !== undefined, (q) => q.where('revision_number', '<', page.cursor!))
      .orderBy('revision_number', 'desc')
      .limit(limit + 1)
      .execute();
    const revisions = [];
    for (const row of rows.slice(0, limit)) {
      const value = await snapshot(trx, space, entry, row.id);
      if (!value) throw new Error('revision unavailable');
      revisions.push(await view(trx, space, value));
    }
    const bounded = boundedJsonPage(revisions, 900000);
    if (revisions.length && !bounded.length) throw new Error('revision response exceeds bound');
    return {
      current_revision_id: stable.current_revision_id,
      origin: stable.origin,
      revisions: bounded,
      next_cursor: rows.length > bounded.length ? bounded.at(-1)!.revision_number : null,
    };
  }
  async function prepare(trx: Trx, request: CorrectionRequest, lockEntry = false) {
    const { actorId, financialSpaceId: space, command: c } = request;
    if (!(await spaces.isMember(trx, actorId, space))) return fail('not_found');
    if (
      !['edit', 'delete', 'restore'].includes(c.action) ||
      (c.action === 'edit'
        ? Number(c.transaction !== undefined) + Number(c.transfer !== undefined) !== 1 ||
          c.restoreRevisionId !== undefined
        : c.transaction !== undefined ||
          c.transfer !== undefined ||
          (c.action === 'restore') !== (c.restoreRevisionId !== undefined))
    )
      return fail('validation_failed', ['action']);
    const stableQuery = trx
      .selectFrom('journal_entries')
      .select(['id', 'current_revision_id', 'entry_kind'])
      .where('financial_space_id', '=', space)
      .where('id', '=', c.entryId);
    const stable = await (lockEntry ? stableQuery.forUpdate() : stableQuery).executeTakeFirst();
    if (!stable) return fail('not_found');
    if (stable.current_revision_id !== c.expectedRevisionId)
      return fail('journal_revision_conflict');
    if (stable.entry_kind === 'opening') return fail('validation_failed', ['entry_id']);
    const current = await snapshot(trx, space, c.entryId, stable.current_revision_id);
    if (!current) return fail('not_found');
    if (current.row.state === 'deleted' && c.action !== 'restore')
      return fail('journal_entry_deleted');
    const selected =
      c.action === 'restore'
        ? await snapshot(trx, space, c.entryId, c.restoreRevisionId!)
        : current;
    if (!selected) return fail('not_found');
    if (c.action === 'restore' && selected.row.state !== 'posted')
      return fail('validation_failed', ['restore_revision_id']);
    let transaction = c.transaction;
    let transfer = c.transfer;
    if (c.action === 'restore') {
      const user = selected.postings.filter((p) => p.visibility === 'user');
      if (selected.row.entry_kind === 'expense' || selected.row.entry_kind === 'income') {
        const p = user[0];
        if (!p || !selected.row.transaction_category_id)
          throw new Error('transaction snapshot incomplete');
        const a = await asset(trx, space, p.asset_id);
        transaction = {
          direction: selected.row.entry_kind,
          accountId: p.account_id,
          categoryId: selected.row.transaction_category_id,
          amount: {
            assetId: a.id,
            quantity: formatAtomicQuantity(
              BigInt(p.quantity) < 0n ? -BigInt(p.quantity) : BigInt(p.quantity),
              a.decimalPlaces,
            ),
          },
          effectiveDate: selected.row.effective_date,
        };
      } else if (selected.row.entry_kind === 'transfer') {
        const source = user.find((p) => p.account_id === selected.row.transfer_source_account_id);
        const destination = user.find(
          (p) => p.account_id === selected.row.transfer_destination_account_id,
        );
        if (!source || !destination) throw new Error('transfer snapshot incomplete');
        const sa = await asset(trx, space, source.asset_id);
        const da = await asset(trx, space, destination.asset_id);
        transfer = {
          fee: revisionFee(selected.row, sa.decimalPlaces),
          sourceAccountId: source.account_id,
          destinationAccountId: destination.account_id,
          sourceAmount: {
            assetId: sa.id,
            quantity: formatAtomicQuantity(
              -BigInt(source.quantity) +
                (selected.row.fee_included_in_source
                  ? BigInt(selected.row.fee_quantity ?? '0')
                  : 0n),
              sa.decimalPlaces,
            ),
          },
          destinationAmount: {
            assetId: da.id,
            quantity: formatAtomicQuantity(BigInt(destination.quantity), da.decimalPlaces),
          },
          effectiveDate: selected.row.effective_date,
        };
      } else return fail('validation_failed', ['restore_revision_id']);
    }
    if (transaction && selected.row.fee_quantity !== null)
      return fail('validation_failed', ['fee']);
    if (transfer && transfer.fee === undefined && selected.row.fee_asset_id)
      transfer = {
        ...transfer,
        fee: revisionFee(
          selected.row,
          (await asset(trx, space, selected.row.fee_asset_id)).decimalPlaces,
        ),
      };
    if (transaction && transaction.items === undefined)
      transaction = { ...transaction, items: selected.items };
    if (transfer && selected.items.length) return fail('validation_failed', ['items']);
    const metadata = c.action === 'edit' ? (transaction ?? transfer) : undefined;
    const fields = metadataFields(metadata ?? {});
    if (fields.length) return fail('validation_failed', fields);
    const participantId =
      c.action === 'delete'
        ? null
        : metadata?.participantId !== undefined
          ? metadata.participantId
          : selected.row.participant_id;
    const participantFailure = await validateParticipant(trx, space, participantId, [
      current.row.participant_id,
      selected.row.participant_id,
    ]);
    if (participantFailure) return fail(participantFailure, ['participant_id']);
    const customFields =
      c.action === 'delete'
        ? []
        : (metadata?.customFields ??
          selected.customFields.map(({ field_id, option_id }) => ({ field_id, option_id })));
    const fieldFailure = await validateFieldSelections(
      trx,
      space,
      transaction?.direction ?? (transfer ? 'transfer' : selected.row.entry_kind),
      customFields,
      [...current.customFields, ...selected.customFields],
    );
    if (fieldFailure) return fail(fieldFailure, ['custom_fields']);
    const replaceTags = metadata?.tags !== undefined || metadata?.tagIds !== undefined;
    const tagIds = replaceTags ? (metadata.tagIds ?? []) : selected.tags.map((t) => t.id);
    const names = metadata?.tags ?? [];
    const tagResult = await validateTagSelectionInContext(
      trx,
      space,
      tagIds,
      names,
      [...current.tags, ...selected.tags].map((tag) => tag.id),
    );
    if (tagResult)
      return fail(tagResult === 'not_found' ? 'not_found' : 'validation_failed', ['tag_ids']);
    const merchant = metadata?.merchant === undefined ? selected.row.merchant : metadata.merchant;
    const comment = metadata?.comment ?? selected.row.comment;
    if (
      transaction?.items?.length &&
      Buffer.byteLength(
        JSON.stringify([transaction.items, selected.tags, names, merchant, comment, customFields]),
        'utf8',
      ) > 850000
    )
      return fail('validation_failed', ['items']);
    // Preserve arbitrary imported metadata when the command omits it. Financial
    // validators receive only financial fields; explicit metadata edits retain bounds.
    const clean = <T extends TransactionCommand | TransferCommand>(value: T): T => {
      return Object.fromEntries(
        Object.entries(value).filter(
          ([key]) =>
            !['merchant', 'comment', 'tags', 'tagIds', 'customFields', 'participantId'].includes(
              key,
            ),
        ),
      ) as T;
    };
    const allowedArchivedIds = [...current.postings, ...selected.postings]
      .filter((p) => p.visibility === 'user')
      .map((p) => p.account_id);
    for (const snapshot of [current, selected]) {
      allowedArchivedIds.push(
        ...snapshot.items.flatMap((i) => (i.category_id ? [i.category_id] : [])),
      );
      if (snapshot.row.fee_category_id) allowedArchivedIds.push(snapshot.row.fee_category_id);
      if (snapshot.row.transaction_category_id)
        allowedArchivedIds.push(snapshot.row.transaction_category_id);
    }
    const preparedTransaction = transaction
      ? await prepareTransaction(
          trx,
          {
            actorId,
            financialSpaceId: space,
            command: clean(transaction),
          },
          allowedArchivedIds,
        )
      : undefined;
    if (preparedTransaction && !preparedTransaction.ok) return preparedTransaction;
    const preparedTransfer = transfer
      ? await transfers.prepareInContext(
          trx,
          {
            actorId,
            financialSpaceId: space,
            command: clean(transfer),
          },
          allowedArchivedIds,
        )
      : undefined;
    if (preparedTransfer && !preparedTransfer.ok) return preparedTransfer;
    const t = preparedTransaction?.ok ? preparedTransaction.value : undefined;
    const x = preparedTransfer?.ok ? preparedTransfer.value : undefined;
    const timezone =
      t?.timezone ?? x?.timezone ?? (await spaces.readInContext(trx, space))?.timezone;
    if (!timezone) return fail('not_found');
    const clock = await readLedgerClock(trx, timezone);
    const effectiveDate =
      transaction?.effectiveDate ?? transfer?.effectiveDate ?? selected.row.effective_date;
    if (c.action !== 'delete' && effectiveDate > clock.localDate)
      return fail('validation_failed', ['effective_date']);
    const newLegs = t
      ? [
          {
            accountId: t.account.id,
            asset: t.asset,
            atoms: transactionPostingQuantities(transaction!.direction, t.atoms).user,
          },
        ]
      : x
        ? [
            { accountId: x.sourceAccount.id, asset: x.sourceAsset, atoms: -x.sourceDebitAtoms },
            {
              accountId: x.destinationAccount.id,
              asset: x.destinationAsset,
              atoms: x.destinationAtoms,
            },
          ]
        : [];
    const deltas = new Map<string, { asset: Awaited<ReturnType<typeof asset>>; atoms: bigint }>();
    for (const p of current.postings.filter((p) => p.visibility === 'user'))
      deltas.set(p.account_id, {
        asset: await asset(trx, space, p.asset_id),
        atoms: (deltas.get(p.account_id)?.atoms ?? 0n) - BigInt(p.quantity),
      });
    for (const p of newLegs)
      deltas.set(p.accountId, {
        asset: p.asset,
        atoms: (deltas.get(p.accountId)?.atoms ?? 0n) + p.atoms,
      });
    const balances = [];
    // Commit revalidates the receipt and writes canonical legs; only preview
    // consumes the historical before/after amounts assembled below.
    const versions = lockEntry ? await readLedgerVersions(trx, space) : undefined;
    let ledgerVersion = versions?.ledgerVersion ?? '0';
    let financialVersion = versions?.financialVersion ?? '0';
    for (const [accountId, change] of (lockEntry ? [] : [...deltas]).sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const value = await readAccountBalanceSnapshot(trx, space, accountId);
      ledgerVersion = value.ledgerVersion;
      financialVersion = value.financialVersion;
      balances.push({
        account_id: accountId,
        asset_id: change.asset.id,
        asset_code: change.asset.code,
        ...((change.asset.shortDesignation ?? change.asset.displayName)
          ? { asset_display_label: change.asset.shortDesignation ?? change.asset.displayName! }
          : {}),
        before: formatAtomicQuantity(value.atoms, change.asset.decimalPlaces),
        change: formatAtomicQuantity(change.atoms, change.asset.decimalPlaces),
        after: formatAtomicQuantity(value.atoms + change.atoms, change.asset.decimalPlaces),
      });
    }
    const financialResourceDigest = sha256(
      JSON.stringify([
        stable.current_revision_id,
        selected.row.id,
        t?.resourceDigest ?? null,
        t?.account.version ?? null,
        t?.category.version ?? null,
        x?.resourceDigest ?? null,
        timezone,
      ]),
    );
    const resourceDigest = await bindPreviewMetadata(trx, space, financialResourceDigest, {
      participantId,
      customFields,
    });
    return {
      ok: true as const,
      value: {
        current,
        selected,
        transaction,
        transfer,
        t,
        x,
        clock,
        timezone,
        effectiveDate,
        merchant,
        comment,
        tagIds,
        customFields,
        participantId,
        names,
        newLegs,
        balances,
        ledgerVersion,
        financialVersion,
        resourceDigest,
      },
    };
  }
  async function previewInContext(trx: Trx, request: CorrectionRequest) {
    await acquireLedgerReadLock(trx, request.financialSpaceId);
    const outcome = await prepare(trx, request);
    if (!outcome.ok) return outcome;
    const v = outcome.value;
    const binding = {
      actorId: request.actorId,
      financialSpaceId: request.financialSpaceId,
      commandDigest: correctionDigest(request.command),
      resourceDigest: v.resourceDigest,
      ledgerVersion: v.financialVersion,
    };
    return {
      ok: true as const,
      result: {
        action: request.command.action,
        entry_id: request.command.entryId,
        expected_revision_id: request.command.expectedRevisionId,
        balance_changes: v.balances,
        fee: v.x?.fee ?? null,
        fee_category_name: v.x?.feeCategory?.name ?? null,
        ...(v.x
          ? {
              source_exchange_quantity: formatAtomicQuantity(
                v.x.sourceAtoms,
                v.x.sourceAsset.decimalPlaces,
              ),
              source_debit_quantity: formatAtomicQuantity(
                v.x.sourceDebitAtoms,
                v.x.sourceAsset.decimalPlaces,
              ),
              execution_rate:
                v.x.sourceAsset.id === v.x.destinationAsset.id
                  ? null
                  : (() => {
                      const ratio = exactExecutionRatio(
                        v.x.sourceAtoms,
                        v.x.sourceAsset.decimalPlaces,
                        v.x.destinationAtoms,
                        v.x.destinationAsset.decimalPlaces,
                      );
                      return {
                        numerator: ratio.numerator.toString(),
                        denominator: ratio.denominator.toString(),
                      };
                    })(),
            }
          : {}),
        items: v.transaction?.items ?? [],
        category_allocations:
          v.t?.allocations.map((a) => ({
            category_id: a.category.id,
            category_name: a.category.name,
            amount: formatAtomicQuantity(a.atoms, v.t!.asset.decimalPlaces),
          })) ?? [],
        receipt: signCorrectionReceipt(masterKey, binding, v.clock.expiresAt),
        receipt_expires_at: v.clock.expiresAt.toISOString(),
      },
    };
  }
  async function committed(trx: Trx, identity: MutationIdentity) {
    const result = await mutations.find(trx, identity);
    if (result.kind === 'absent') return undefined;
    if (result.kind === 'conflict') return fail('idempotency_conflict');
    const revision = await trx
      .selectFrom('journal_entry_revisions')
      .select(['id', 'journal_entry_id', 'ledger_version'])
      .where('financial_space_id', '=', identity.financialSpaceId)
      .where('correlation_id', '=', result.correlationId)
      .executeTakeFirstOrThrow();
    return {
      ok: true as const,
      result: {
        journalEntryId: revision.journal_entry_id,
        journalEntryRevisionId: revision.id,
        ledgerVersion: revision.ledger_version,
      },
    };
  }
  type KeyedCorrection = CorrectionRequest & { readonly idempotencyKey: string };
  function commitInContext(
    trx: Trx,
    request: CorrectionCommitRequest,
    authentication: AccountAuthentication,
  ) {
    return applyInContext(trx, request, authentication, { receipt: request.receipt });
  }
  function editInContext(
    trx: Trx,
    request: KeyedCorrection,
    authentication: AccountAuthentication,
  ) {
    return applyInContext(trx, request, authentication, 'confirmed-edit');
  }
  async function applyInContext(
    trx: Trx,
    request: KeyedCorrection,
    authentication: AccountAuthentication,
    approval: { receipt: string } | 'confirmed-edit',
  ) {
    try {
      if (approval === 'confirmed-edit' && request.command.action !== 'edit')
        return fail('validation_failed', ['action']);
      if (!(await spaces.isMember(trx, request.actorId, request.financialSpaceId)))
        return fail('not_found');
      const identity: MutationIdentity = {
        financialSpaceId: request.financialSpaceId,
        actorId: request.actorId,
        operationId: 'correctJournalEntry',
        idempotencyKeyHash: sha256(request.idempotencyKey),
        requestDigest: correctionDigest(request.command),
      };
      const replay = await committed(trx, identity);
      if (replay) return replay;
      await mutations.acquireLock(trx, identity);
      const lockedReplay = await committed(trx, identity);
      if (lockedReplay) return lockedReplay;
      await acquireLedgerWriteLock(trx, request.financialSpaceId);
      const outcome = await prepare(trx, request, true);
      if (!outcome.ok) return outcome;
      const v = outcome.value;
      if (approval !== 'confirmed-edit') {
        const verified = verifyCorrectionReceipt(
          masterKey,
          approval.receipt,
          {
            actorId: request.actorId,
            financialSpaceId: request.financialSpaceId,
            commandDigest: identity.requestDigest,
            resourceDigest: v.resourceDigest,
            ledgerVersion: v.financialVersion,
          },
          v.clock.now,
        );
        if (verified !== 'valid')
          return fail(
            verified === 'expired'
              ? 'preview_receipt_expired'
              : verified === 'stale'
                ? 'preview_receipt_stale'
                : 'preview_receipt_invalid',
          );
      }
      const space = request.financialSpaceId;
      const c = request.command;
      const id = randomUUID();
      const reservation = await mutations.reserve(trx, identity, c.entryId);
      const version = await allocateLedgerVersion(trx, space, v.clock.now);
      const kind =
        v.transaction?.direction ?? (v.transfer ? 'transfer' : v.selected.row.entry_kind);
      const row: JournalDraft['revision'] = {
        id,
        financial_space_id: space,
        journal_entry_id: c.entryId,
        previous_revision_id: v.current.row.id,
        revision_number: v.current.row.revision_number + 1,
        operation: c.action,
        state: c.action === 'delete' ? 'deleted' : 'posted',
        entry_kind: kind,
        opening_account_id: null,
        transaction_category_id:
          v.t?.category.id ??
          (c.action === 'delete' ? v.selected.row.transaction_category_id : null),
        transfer_source_account_id:
          v.x?.sourceAccount.id ??
          (c.action === 'delete' ? v.selected.row.transfer_source_account_id : null),
        transfer_destination_account_id:
          v.x?.destinationAccount.id ??
          (c.action === 'delete' ? v.selected.row.transfer_destination_account_id : null),
        effective_date: v.effectiveDate,
        timezone: v.timezone,
        merchant: v.merchant,
        comment: v.comment,
        participant_id: v.participantId,
        actor_id: request.actorId,
        correlation_id: reservation.correlationId,
        committed_at: v.clock.now,
        ledger_version: version,
      };
      if (c.action === 'delete')
        Object.assign(row, {
          fee_quantity: v.selected.row.fee_quantity,
          fee_asset_id: v.selected.row.fee_asset_id,
          fee_category_id: v.selected.row.fee_category_id,
          fee_included_in_source: v.selected.row.fee_included_in_source,
          execution_source_asset_id: v.selected.row.execution_source_asset_id,
          execution_source_quantity: v.selected.row.execution_source_quantity,
          execution_destination_asset_id: v.selected.row.execution_destination_asset_id,
          execution_destination_quantity: v.selected.row.execution_destination_quantity,
          execution_rate_numerator: v.selected.row.execution_rate_numerator,
          execution_rate_denominator: v.selected.row.execution_rate_denominator,
        });
      const usedLines = new Set<number>();
      const reconciliationLine = (accountId: string, assetId: string, atoms: bigint) => {
        const prior = v.selected.postings.find(
          (p) =>
            !usedLines.has(p.posting_index) &&
            p.account_id === accountId &&
            p.asset_id === assetId &&
            (c.action === 'restore' ||
              (BigInt(p.quantity) === atoms && v.selected.row.effective_date === v.effectiveDate)),
        );
        if (prior) usedLines.add(prior.posting_index);
        return prior?.reconciliation_line_id ?? randomUUID();
      };
      const postings: Insertable<DatabaseSchema['postings']>[] = [];
      const add = (accountId: string, assetId: string, atoms: bigint, user: boolean) =>
        postings.push({
          financial_space_id: space,
          journal_entry_id: c.entryId,
          revision_id: id,
          posting_index: postings.length,
          account_id: accountId,
          asset_id: assetId,
          quantity: atoms.toString(),
          reconciliation_line_id: user ? reconciliationLine(accountId, assetId, atoms) : null,
        });
      if (v.t) {
        const legs = transactionPostingQuantities(v.transaction!.direction, v.t.atoms);
        add(v.t.account.id, v.t.asset.id, legs.user, true);
        for (const a of v.t.allocations) {
          const backing = await resolveCategoryBacking(trx, space, a.category, v.t.asset.id);
          add(
            backing,
            v.t.asset.id,
            transactionPostingQuantities(v.transaction!.direction, a.atoms).category,
            false,
          );
        }
      }
      if (v.x) {
        const x = v.x;
        const same = x.sourceAsset.id === x.destinationAsset.id;
        const accounts = same
          ? [x.sourceAccount.id, x.destinationAccount.id]
          : [
              x.sourceAccount.id,
              await transfers.resolveTradingAccountInContext(trx, space, x.sourceAsset.id),
              await transfers.resolveTradingAccountInContext(trx, space, x.destinationAsset.id),
              x.destinationAccount.id,
            ];
        if (x.feeCategory)
          accounts.push(
            x.sourceAccount.id,
            await resolveCategoryBacking(trx, space, x.feeCategory, x.sourceAsset.id),
          );
        Object.assign(row, {
          fee_quantity: x.fee ? x.feeAtoms.toString() : null,
          fee_asset_id: x.fee?.asset_id ?? null,
          fee_category_id: x.fee?.category_id ?? null,
          fee_included_in_source: x.fee?.included_in_source ?? null,
        });
        transferPostingQuantities(x.sourceAtoms, x.destinationAtoms, same, x.feeAtoms).forEach(
          (leg, i) =>
            add(
              accounts[i]!,
              ['source', 'source_trading', 'fee_source', 'fee_category'].includes(leg.leg)
                ? x.sourceAsset.id
                : x.destinationAsset.id,
              leg.quantity,
              ['source', 'destination', 'fee_source'].includes(leg.leg),
            ),
        );
        if (!same) {
          const ratio = exactExecutionRatio(
            x.sourceAtoms,
            x.sourceAsset.decimalPlaces,
            x.destinationAtoms,
            x.destinationAsset.decimalPlaces,
          );
          Object.assign(row, {
            execution_source_asset_id: x.sourceAsset.id,
            execution_source_quantity: x.sourceAtoms.toString(),
            execution_destination_asset_id: x.destinationAsset.id,
            execution_destination_quantity: x.destinationAtoms.toString(),
            execution_rate_numerator: ratio.numerator.toString(),
            execution_rate_denominator: ratio.denominator.toString(),
          });
        }
      }
      await writeJournalDrafts(trx, space, [{ revision: row, postings }]);
      if (v.t)
        await writeRevisionItems(
          trx,
          space,
          id,
          v.t.asset.id,
          v.t.asset.decimalPlaces,
          v.transaction?.items ?? [],
        );
      await writeRevisionTags(trx, space, id, v.names, v.tagIds);
      await writeRevisionFields(trx, space, id, v.customFields);
      await appendJournalChange(trx, { audit, outbox }, row, authentication);
      return {
        ok: true as const,
        result: { journalEntryId: c.entryId, journalEntryRevisionId: id, ledgerVersion: version },
      };
    } catch (error) {
      if (error instanceof IdempotencyLockTimeout) return fail('idempotency_in_progress');
      throw error;
    }
  }
  async function batchInContext(
    trx: Trx,
    request: {
      actorId: string;
      financialSpaceId: string;
      commands: readonly JournalCorrectionCommand[];
      receipt?: string | undefined;
      idempotencyKey?: string | undefined;
    },
    authentication: AccountAuthentication,
  ) {
    const commands = request.commands;
    const reject = (kind: CorrectionFailure['kind']): never => {
      throw new CorrectionBatchFailure({ kind } as CorrectionFailure);
    };
    if (
      commands.length < 1 ||
      commands.length > 20 ||
      new Set(commands.map((c) => c.entryId)).size !== commands.length
    )
      reject('validation_failed');
    if (!(await spaces.isMember(trx, request.actorId, request.financialSpaceId)))
      reject('not_found');
    const digest = sha256(JSON.stringify(['correction-batch-v1', commands.map(correctionDigest)]));
    const identity: MutationIdentity = {
      actorId: request.actorId,
      financialSpaceId: request.financialSpaceId,
      operationId: 'correctJournalEntry',
      idempotencyKeyHash: sha256(JSON.stringify(['batch', request.idempotencyKey])),
      requestDigest: digest,
    };
    const key = (index: number) =>
      sha256(JSON.stringify(['batch-item', request.idempotencyKey, digest, index]));
    if (request.receipt !== undefined) {
      if (!request.idempotencyKey) reject('validation_failed');
      try {
        await mutations.acquireLock(trx, identity);
      } catch (error) {
        if (error instanceof IdempotencyLockTimeout) reject('idempotency_in_progress');
        throw error;
      }
      const old = await mutations.find(trx, identity);
      if (old.kind === 'conflict') reject('idempotency_conflict');
      if (old.kind === 'replay') {
        const results = [];
        for (const [index, command] of commands.entries()) {
          const result = await committed(trx, {
            ...identity,
            idempotencyKeyHash: sha256(key(index)),
            requestDigest: correctionDigest(command),
          });
          if (!result || !result.ok) throw new Error('correction_batch_result_missing');
          results.push(result.result);
        }
        return { kind: 'committed' as const, results };
      }
    }
    await acquireLedgerWriteLock(trx, request.financialSpaceId);
    const prepared = [];
    const previews = [];
    for (const command of commands) {
      const item = await prepare(trx, { ...request, command });
      if (!item.ok) throw new CorrectionBatchFailure(item.failure);
      prepared.push(item.value);
      const preview = await previewInContext(trx, { ...request, command });
      if (!preview.ok) throw new CorrectionBatchFailure(preview.failure);
      const { receipt: _receipt, receipt_expires_at: _expires, ...safe } = preview.result;
      void _receipt;
      void _expires;
      previews.push({ ...safe, items: [...safe.items] });
    }
    const first = prepared[0]!;
    const binding = {
      actorId: request.actorId,
      financialSpaceId: request.financialSpaceId,
      commandDigest: digest,
      resourceDigest: sha256(JSON.stringify(prepared.map((item) => item.resourceDigest))),
      ledgerVersion: first.financialVersion,
    };
    if (request.receipt === undefined) {
      // Each item's before/after is relative to the shared snapshot. The combined
      // account changes below are the projected balances of the atomic batch.
      const combined = new Map<string, (typeof first.balances)[number]>();
      const atoms = (value: string) => {
        const [whole, fraction = ''] = value.split('.');
        const sign = value.startsWith('-') ? -1n : 1n;
        return sign * BigInt(whole!.replace('-', '') + fraction.padEnd(30, '0'));
      };
      for (const item of prepared)
        for (const balance of item.balances) {
          const old = combined.get(balance.account_id);
          const change = atoms(balance.change) + (old ? atoms(old.change) : 0n);
          combined.set(balance.account_id, {
            ...balance,
            change: formatAtomicQuantity(change, 30),
            after: formatAtomicQuantity(atoms(balance.before) + change, 30),
          });
        }
      return {
        kind: 'preview' as const,
        corrections: previews,
        balance_changes: [...combined.values()],
        receipt: signCorrectionReceipt(masterKey, binding, first.clock.expiresAt),
        receipt_expires_at: first.clock.expiresAt.toISOString(),
      };
    }
    const checked = verifyCorrectionReceipt(masterKey, request.receipt, binding, first.clock.now);
    if (checked !== 'valid')
      reject(
        checked === 'expired'
          ? 'preview_receipt_expired'
          : checked === 'stale'
            ? 'preview_receipt_stale'
            : 'preview_receipt_invalid',
      );
    await mutations.reserve(trx, identity, commands[0]!.entryId);
    const results = [];
    for (const [index, command] of commands.entries()) {
      // The shared write lock excludes outside changes. Renew the item receipt
      // after preceding, already approved commands changed the ledger version.
      const preview = await previewInContext(trx, { ...request, command });
      if (!preview.ok) throw new CorrectionBatchFailure(preview.failure);
      const applied = await commitInContext(
        trx,
        { ...request, command, receipt: preview.result.receipt, idempotencyKey: key(index) },
        authentication,
      );
      if (!applied.ok) throw new CorrectionBatchFailure(applied.failure);
      results.push(applied.result);
    }
    return { kind: 'committed' as const, results };
  }
  return {
    batchInContext,
    editInContext,
    previewInContext,
    commitInContext,
    historyInContext,
    preview: (request: CorrectionRequest) =>
      withTenantContext(
        db,
        { financialSpaceId: request.financialSpaceId, actorId: request.actorId },
        (trx) => previewInContext(trx, request),
      ),
    commit: (request: CorrectionCommitRequest) =>
      withTenantContext(
        db,
        { financialSpaceId: request.financialSpaceId, actorId: request.actorId },
        (trx) => commitInContext(trx, request, { mechanism: 'owner_session' }),
      ),
    history: (
      actor: string,
      space: string,
      entry: string,
      page: { limit: number; cursor?: number | undefined },
    ) =>
      withTenantContext(db, { financialSpaceId: space, actorId: actor }, (trx) =>
        historyInContext(trx, actor, space, entry, page),
      ),
  };
}
