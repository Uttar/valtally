import { appendJournalChange } from './events.js';
import { isEffectiveDate } from './effective-date.js';
import { writeJournalDrafts, type JournalDraft } from './writer.js';
// tenancy-family: ledger
import { randomUUID } from 'node:crypto';

import { sql, type Kysely, type Transaction } from 'kysely';

import type { SpacesService } from '../access/spaces.js';
import type { AssetIdentity, AssetsService } from '../assets/service.js';
import type { AuditWriter } from '../audit/service.js';
import {
  createOpeningCommandDigest,
  createOpeningPreviewReceipt,
  createOpeningResourceDigest,
  verifyOpeningPreviewReceipt,
} from '../commands/opening-receipt.js';
import {
  IdempotencyLockTimeout,
  sha256,
  type MutationIdentity,
  type MutationResults,
} from '../commands/results.js';
import type { DatabaseSchema } from '../database.js';
import type { OutboxWriter } from '../events/outbox.js';
import { withTenantContext } from '../tenancy.js';
import type { AccountAuthentication, AccountingRole } from './accounts.js';
import {
  formatAtomicQuantity,
  openingPostingQuantities,
  parseCanonicalQuantity,
} from './opening-amount.js';
import {
  acquireLedgerReadLock,
  acquireLedgerWriteLock,
  allocateLedgerVersion,
  readAccountBalanceSnapshot,
  readLedgerVersions,
  readLedgerClock,
} from './journal.js';

export interface OpeningAmount {
  readonly assetId: string;
  readonly quantity: string;
}

export interface AccountOpeningCommand {
  readonly expectedRevisionId?: string;
  readonly amount: OpeningAmount;
  readonly effectiveDate: string;
}

export interface OpeningRequest {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly accountId: string;
  readonly command: AccountOpeningCommand;
}

export interface CommitOpeningRequest extends OpeningRequest {
  readonly idempotencyKey: string;
  readonly receipt: string;
}

export interface AccountBalance {
  readonly opening?: {
    readonly revisionId: string;
    readonly quantity: string;
    readonly effectiveDate: string;
  } | null;
  readonly accountId: string;
  readonly asset: AssetIdentity;
  readonly accountingRole: AccountingRole;
  readonly quantity: string;
  readonly naturalQuantity: string;
  readonly presentation: 'ledger' | 'amount_owed';
  readonly postingSignConvention: 'debit_positive';
  readonly ledgerVersion: string;
}

export interface OpeningPreview {
  readonly command: AccountOpeningCommand;
  readonly account: { readonly id: string; readonly accountingRole: AccountingRole };
  readonly ledgerQuantity: string;
  readonly consequences: readonly (
    | { readonly leg: 'account'; readonly accountId: string; readonly quantity: string }
    | { readonly leg: 'opening_equity'; readonly quantity: string }
  )[];
  readonly projectedBalance: {
    readonly quantity: string;
    readonly naturalQuantity: string;
  };
  readonly commitRequired: boolean;
  readonly receipt: string | null;
  readonly receiptExpiresAt: Date | null;
}

export type OpeningField = 'amount.asset_id' | 'amount.quantity' | 'effective_date';

export type OpeningFailure =
  | { readonly kind: 'not_found' }
  | { readonly kind: 'validation_failed'; readonly fields: readonly OpeningField[] }
  | { readonly kind: 'opening_exists' }
  | { readonly kind: 'preview_receipt_invalid' }
  | { readonly kind: 'preview_receipt_expired' }
  | { readonly kind: 'preview_receipt_stale' }
  | { readonly kind: 'idempotency_conflict' }
  | { readonly kind: 'idempotency_in_progress' };

export type OpeningPreviewOutcome =
  | { readonly ok: true; readonly result: OpeningPreview }
  | { readonly ok: false; readonly failure: OpeningFailure };

export interface CommitOpeningResult {
  readonly journalEntryId: string;
  readonly journalEntryRevisionId: string;
  readonly ledgerVersion: string;
}

export type CommitOpeningOutcome =
  | { readonly ok: true; readonly result: CommitOpeningResult }
  | { readonly ok: false; readonly failure: OpeningFailure };

export interface AccountOpeningsService {
  getBalance(
    actorId: string,
    financialSpaceId: string,
    accountId: string,
  ): Promise<AccountBalance | undefined>;
  getBalanceInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    accountId: string,
  ): Promise<AccountBalance | undefined>;
  preview(request: OpeningRequest): Promise<OpeningPreviewOutcome>;
  previewInContext(
    trx: Transaction<DatabaseSchema>,
    request: OpeningRequest,
  ): Promise<OpeningPreviewOutcome>;
  commit(request: CommitOpeningRequest): Promise<CommitOpeningOutcome>;
  commitInContext(
    trx: Transaction<DatabaseSchema>,
    request: CommitOpeningRequest,
    authentication: AccountAuthentication,
  ): Promise<CommitOpeningOutcome>;
}

interface UserAccountState {
  readonly id: string;
  readonly accountingRole: AccountingRole;
  readonly assetPolicy: 'single_asset';
  readonly assetId: string;
  readonly version: number;
}

interface LedgerSnapshot {
  readonly atoms: bigint;
  readonly ledgerVersion: string;
}

interface ValidatedOpening {
  readonly atoms: bigint;
  readonly command: AccountOpeningCommand;
  readonly digest: string;
}

interface PreparedOpening {
  readonly account: UserAccountState;
  readonly asset: AssetIdentity;
  readonly resourceDigest: string;
  readonly timezone: string;
  readonly validated: ValidatedOpening;
}

type PreparedOpeningOutcome =
  | { readonly ok: true; readonly value: PreparedOpening }
  | { readonly ok: false; readonly failure: OpeningFailure };

export interface AccountOpeningsServiceOptions {
  readonly db: Kysely<DatabaseSchema>;
  readonly spaces: Pick<SpacesService, 'isMember' | 'readInContext'>;
  readonly assets: Pick<AssetsService, 'readAsset'>;
  readonly mutations: MutationResults;
  readonly audit: AuditWriter;
  readonly outbox: OutboxWriter;
  readonly masterKey: Buffer;
}

function openingIdentity(request: CommitOpeningRequest, digest: string): MutationIdentity {
  return {
    financialSpaceId: request.financialSpaceId,
    actorId: request.actorId,
    operationId: 'createOpening',
    idempotencyKeyHash: sha256(request.idempotencyKey),
    requestDigest: digest,
  };
}

function structuralValidation(
  request: OpeningRequest,
  account: UserAccountState,
  asset: AssetIdentity,
):
  | { readonly ok: true; readonly value: ValidatedOpening }
  | { readonly ok: false; readonly fields: readonly OpeningField[] } {
  const fields: OpeningField[] = [];
  if (request.command.amount.assetId !== account.assetId) {
    fields.push('amount.asset_id');
  }
  const parsed = parseCanonicalQuantity(request.command.amount.quantity, asset.decimalPlaces);
  if (!parsed.ok) {
    fields.push('amount.quantity');
  }
  if (!isEffectiveDate(request.command.effectiveDate)) {
    fields.push('effective_date');
  }
  if (fields.length > 0 || !parsed.ok) {
    return { ok: false, fields };
  }
  const command = {
    ...(request.command.expectedRevisionId
      ? { expectedRevisionId: request.command.expectedRevisionId }
      : {}),
    amount: {
      assetId: asset.id,
      quantity: formatAtomicQuantity(parsed.atoms, asset.decimalPlaces),
    },
    effectiveDate: request.command.effectiveDate,
  };
  return {
    ok: true,
    value: {
      atoms: parsed.atoms,
      command,
      digest: createOpeningCommandDigest({
        ...(command.expectedRevisionId ? { expectedRevisionId: command.expectedRevisionId } : {}),
        accountId: account.id,
        assetId: command.amount.assetId,
        quantity: command.amount.quantity,
        effectiveDate: command.effectiveDate,
      }),
    },
  };
}

function receiptFailure(kind: 'invalid' | 'expired' | 'stale'): OpeningFailure {
  if (kind === 'expired') return { kind: 'preview_receipt_expired' };
  if (kind === 'stale') return { kind: 'preview_receipt_stale' };
  return { kind: 'preview_receipt_invalid' };
}

export function createAccountOpeningsService({
  db,
  spaces,
  assets,
  mutations,
  audit,
  outbox,
  masterKey,
}: AccountOpeningsServiceOptions): AccountOpeningsService {
  async function readUserAccount(
    trx: Transaction<DatabaseSchema>,
    financialSpaceId: string,
    accountId: string,
  ): Promise<UserAccountState | undefined> {
    const row = await trx
      .selectFrom('accounts')
      .where('deleted_at', 'is', null)
      .select(['id', 'accounting_role', 'asset_policy', 'asset_id', 'version'])
      .where('financial_space_id', '=', financialSpaceId)
      .where('id', '=', accountId)
      .where('visibility', '=', 'user')
      .executeTakeFirst();
    if (
      row === undefined ||
      (row.accounting_role !== 'asset' && row.accounting_role !== 'liability')
    ) {
      return undefined;
    }
    return {
      id: row.id,
      accountingRole: row.accounting_role,
      assetPolicy: row.asset_policy,
      assetId: row.asset_id,
      version: row.version,
    };
  }

  async function authorizeAccount(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    accountId: string,
  ): Promise<
    | {
        readonly account: UserAccountState;
        readonly asset: AssetIdentity;
        readonly timezone: string;
      }
    | undefined
  > {
    if (!(await spaces.isMember(trx, actorId, financialSpaceId))) {
      return undefined;
    }
    const [space, account] = await Promise.all([
      spaces.readInContext(trx, financialSpaceId),
      readUserAccount(trx, financialSpaceId, accountId),
    ]);
    if (space === undefined || account === undefined) {
      return undefined;
    }
    const asset = await assets.readAsset(trx, {
      financialSpaceId,
      id: account.assetId,
    });
    return asset === undefined ? undefined : { account, asset, timezone: space.timezone };
  }

  async function prepareOpening(
    trx: Transaction<DatabaseSchema>,
    request: OpeningRequest,
    allowArchived = false,
  ): Promise<PreparedOpeningOutcome> {
    const authorized = await authorizeAccount(
      trx,
      request.actorId,
      request.financialSpaceId,
      request.accountId,
    );
    if (
      authorized === undefined ||
      (!allowArchived &&
        (await trx
          .selectFrom('accounts')
          .where('deleted_at', 'is', null)
          .select('id')
          .where('financial_space_id', '=', request.financialSpaceId)
          .where('id', '=', request.accountId)
          .where('archived_at', 'is not', null)
          .executeTakeFirst()))
    ) {
      return { ok: false, failure: { kind: 'not_found' } };
    }
    const validated = structuralValidation(request, authorized.account, authorized.asset);
    if (!validated.ok) {
      return {
        ok: false,
        failure: { kind: 'validation_failed', fields: validated.fields },
      };
    }
    return {
      ok: true,
      value: {
        ...authorized,
        resourceDigest: createOpeningResourceDigest({
          accountAccountingRole: authorized.account.accountingRole,
          accountAssetPolicy: authorized.account.assetPolicy,
          accountAssetId: authorized.account.assetId,
          assetId: authorized.asset.id,
          assetCode: authorized.asset.code,
          assetKind: authorized.asset.kind,
          assetDecimalPlaces: authorized.asset.decimalPlaces,
          assetNetwork: authorized.asset.network,
          assetContractAddress: authorized.asset.contractAddress,
        }),
        validated: validated.value,
      },
    };
  }

  function balanceView(
    account: UserAccountState,
    asset: AssetIdentity,
    snapshot: LedgerSnapshot,
  ): AccountBalance {
    const naturalAtoms = account.accountingRole === 'asset' ? snapshot.atoms : -snapshot.atoms;
    return {
      accountId: account.id,
      asset,
      accountingRole: account.accountingRole,
      quantity: formatAtomicQuantity(snapshot.atoms, asset.decimalPlaces),
      naturalQuantity: formatAtomicQuantity(naturalAtoms, asset.decimalPlaces),
      presentation: account.accountingRole === 'asset' ? 'ledger' : 'amount_owed',
      postingSignConvention: 'debit_positive',
      ledgerVersion: snapshot.ledgerVersion,
    };
  }

  async function getBalanceInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    accountId: string,
  ): Promise<AccountBalance | undefined> {
    const authorized = await authorizeAccount(trx, actorId, financialSpaceId, accountId);
    if (authorized === undefined) {
      return undefined;
    }
    await acquireLedgerReadLock(trx, financialSpaceId);
    const snapshot = await readAccountBalanceSnapshot(trx, financialSpaceId, accountId);
    const opening = await readOpening(trx, financialSpaceId, accountId);
    const naturalAtoms =
      authorized.account.accountingRole === 'asset'
        ? opening?.atoms
        : opening
          ? -opening.atoms
          : undefined;
    return {
      ...balanceView(authorized.account, authorized.asset, snapshot),
      opening: opening
        ? {
            revisionId: opening.revisionId,
            quantity: formatAtomicQuantity(naturalAtoms!, authorized.asset.decimalPlaces),
            effectiveDate: opening.effectiveDate,
          }
        : null,
    };
  }

  async function readOpening(
    trx: Transaction<DatabaseSchema>,
    financialSpaceId: string,
    accountId: string,
  ) {
    const found = await trx
      .selectFrom('journal_entries as entry')
      .innerJoin('journal_entry_revisions as revision', (join) =>
        join
          .onRef('revision.financial_space_id', '=', 'entry.financial_space_id')
          .onRef('revision.journal_entry_id', '=', 'entry.id')
          .onRef('revision.id', '=', 'entry.current_revision_id'),
      )
      .select([
        'entry.id as entryId',
        'revision.id as revisionId',
        'revision.revision_number as revisionNumber',
        'revision.state',
        sql<string>`revision.effective_date::text`.as('effectiveDate'),
      ])
      .where('entry.financial_space_id', '=', financialSpaceId)
      .where('entry.opening_account_id', '=', accountId)
      .executeTakeFirst();
    if (!found) return undefined;
    const posting = await trx
      .selectFrom('postings')
      .select('quantity')
      .where('financial_space_id', '=', financialSpaceId)
      .where('revision_id', '=', found.revisionId)
      .where('account_id', '=', accountId)
      .executeTakeFirst();
    return { ...found, atoms: posting ? BigInt(posting.quantity) : 0n };
  }

  async function previewInContext(
    trx: Transaction<DatabaseSchema>,
    request: OpeningRequest,
  ): Promise<OpeningPreviewOutcome> {
    await acquireLedgerReadLock(trx, request.financialSpaceId);
    const prepared = await prepareOpening(trx, request);
    if (!prepared.ok) return prepared;
    const { account, asset, resourceDigest, timezone, validated } = prepared.value;
    const current = await readOpening(trx, request.financialSpaceId, request.accountId);
    if (
      validated.command.expectedRevisionId &&
      current?.revisionId !== validated.command.expectedRevisionId
    ) {
      return { ok: false, failure: { kind: 'preview_receipt_stale' } };
    }
    if (current && !validated.command.expectedRevisionId) {
      return { ok: false, failure: { kind: 'opening_exists' } };
    }

    const [snapshot, clock] = await Promise.all([
      readAccountBalanceSnapshot(trx, request.financialSpaceId, request.accountId),
      readLedgerClock(trx, timezone),
    ]);
    if (validated.command.effectiveDate > clock.localDate) {
      return {
        ok: false,
        failure: { kind: 'validation_failed', fields: ['effective_date'] },
      };
    }

    const postings = openingPostingQuantities(account.accountingRole, validated.atoms);
    const projectedAtoms = snapshot.atoms - (current?.atoms ?? 0n) + postings.user;
    const projectedNaturalAtoms =
      account.accountingRole === 'asset' ? projectedAtoms : -projectedAtoms;
    const commitRequired = current !== undefined || validated.atoms !== 0n;
    const receipt = commitRequired
      ? createOpeningPreviewReceipt(masterKey, {
          actorId: request.actorId,
          financialSpaceId: request.financialSpaceId,
          accountId: request.accountId,
          commandDigest: validated.digest,
          resourceDigest,
          accountVersion: account.version,
          ledgerVersion: snapshot.financialVersion,
          expiresAt: clock.expiresAt,
        })
      : null;
    const consequences = commitRequired
      ? [
          {
            leg: 'account' as const,
            accountId: request.accountId,
            quantity: formatAtomicQuantity(postings.user, asset.decimalPlaces),
          },
          {
            leg: 'opening_equity' as const,
            quantity: formatAtomicQuantity(postings.equity, asset.decimalPlaces),
          },
        ]
      : [];
    return {
      ok: true,
      result: {
        command: validated.command,
        account: {
          id: account.id,
          accountingRole: account.accountingRole,
        },
        ledgerQuantity: formatAtomicQuantity(postings.user, asset.decimalPlaces),
        consequences,
        projectedBalance: {
          quantity: formatAtomicQuantity(projectedAtoms, asset.decimalPlaces),
          naturalQuantity: formatAtomicQuantity(projectedNaturalAtoms, asset.decimalPlaces),
        },
        commitRequired,
        receipt,
        receiptExpiresAt: commitRequired ? clock.expiresAt : null,
      },
    };
  }

  async function readCommittedResult(
    trx: Transaction<DatabaseSchema>,
    financialSpaceId: string,
    journalEntryId: string,
    correlationId: string,
  ): Promise<CommitOpeningResult> {
    const revision = await trx
      .selectFrom('journal_entry_revisions')
      .select(['id', 'ledger_version'])
      .where('financial_space_id', '=', financialSpaceId)
      .where('journal_entry_id', '=', journalEntryId)
      .where('correlation_id', '=', correlationId)
      .executeTakeFirst();
    if (revision === undefined) {
      throw new Error('committed opening result is incomplete');
    }
    return {
      journalEntryId,
      journalEntryRevisionId: revision.id,
      ledgerVersion: revision.ledger_version,
    };
  }

  async function findCommittedOutcome(
    trx: Transaction<DatabaseSchema>,
    identity: MutationIdentity,
  ): Promise<CommitOpeningOutcome | undefined> {
    const existing = await mutations.find(trx, identity);
    if (existing.kind === 'conflict') {
      return { ok: false, failure: { kind: 'idempotency_conflict' } };
    }
    if (existing.kind === 'replay') {
      return {
        ok: true,
        result: await readCommittedResult(
          trx,
          identity.financialSpaceId,
          existing.resourceId,
          existing.correlationId,
        ),
      };
    }
    return undefined;
  }

  async function resolveOpeningEquityAccount(
    trx: Transaction<DatabaseSchema>,
    financialSpaceId: string,
    assetId: string,
  ): Promise<string> {
    const created = await trx
      .insertInto('accounts')
      .values({
        financial_space_id: financialSpaceId,
        name: 'Opening equity',
        account_type: 'system',
        accounting_role: 'equity',
        asset_policy: 'single_asset',
        asset_id: assetId,
        visibility: 'system',
        system_purpose: 'opening_equity',
      })
      .onConflict((conflict) =>
        conflict.constraint('accounts_one_opening_equity_per_asset_key').doNothing(),
      )
      .returning('id')
      .executeTakeFirst();
    if (created !== undefined) {
      return created.id;
    }
    const existing = await trx
      .selectFrom('accounts')
      .where('deleted_at', 'is', null)
      .select('id')
      .where('financial_space_id', '=', financialSpaceId)
      .where('opening_equity_asset_id', '=', assetId)
      .executeTakeFirstOrThrow();
    return existing.id;
  }

  async function commitInContext(
    trx: Transaction<DatabaseSchema>,
    request: CommitOpeningRequest,
    authentication: AccountAuthentication,
  ): Promise<CommitOpeningOutcome> {
    try {
      const firstPreparation = await prepareOpening(trx, request, true);
      if (!firstPreparation.ok) return firstPreparation;
      const identity = openingIdentity(request, firstPreparation.value.validated.digest);
      const existingOutcome = await findCommittedOutcome(trx, identity);
      if (existingOutcome !== undefined) return existingOutcome;

      await mutations.acquireLock(trx, identity);
      const lockedOutcome = await findCommittedOutcome(trx, identity);
      if (lockedOutcome !== undefined) return lockedOutcome;

      await acquireLedgerWriteLock(trx, request.financialSpaceId);
      const prepared = await prepareOpening(trx, request);
      if (!prepared.ok) return prepared;
      const { account, asset, resourceDigest, timezone, validated } = prepared.value;
      const current = await readOpening(trx, request.financialSpaceId, request.accountId);
      if (
        validated.command.expectedRevisionId &&
        current?.revisionId !== validated.command.expectedRevisionId
      ) {
        return { ok: false, failure: { kind: 'preview_receipt_stale' } };
      }
      if (validated.atoms === 0n && !current) {
        return {
          ok: false,
          failure: { kind: 'validation_failed', fields: ['amount.quantity'] },
        };
      }
      if (current && !validated.command.expectedRevisionId) {
        return { ok: false, failure: { kind: 'opening_exists' } };
      }

      const [snapshot, clock] = await Promise.all([
        readLedgerVersions(trx, request.financialSpaceId),
        readLedgerClock(trx, timezone),
      ]);
      if (validated.command.effectiveDate > clock.localDate) {
        return {
          ok: false,
          failure: { kind: 'validation_failed', fields: ['effective_date'] },
        };
      }
      const verified = verifyOpeningPreviewReceipt(
        masterKey,
        request.receipt,
        {
          actorId: request.actorId,
          financialSpaceId: request.financialSpaceId,
          accountId: request.accountId,
          commandDigest: validated.digest,
          resourceDigest,
          accountVersion: account.version,
          ledgerVersion: snapshot.financialVersion,
        },
        clock.now,
      );
      if (verified.kind !== 'valid') {
        return { ok: false, failure: receiptFailure(verified.kind) };
      }

      const journalEntryId = current?.entryId ?? randomUUID();
      const revisionId = randomUUID();
      const reservation = await mutations.reserve(trx, identity, journalEntryId);
      const equityAccountId = await resolveOpeningEquityAccount(
        trx,
        request.financialSpaceId,
        asset.id,
      );
      const ledgerVersion = await allocateLedgerVersion(trx, request.financialSpaceId, clock.now);
      const entry: NonNullable<JournalDraft['entry']> = {
        id: journalEntryId,
        financial_space_id: request.financialSpaceId,
        origin: authentication.mechanism === 'owner_session' ? 'manual' : 'api',
        entry_kind: 'opening',
        opening_account_id: request.accountId,
        current_revision_id: revisionId,
        created_at: clock.now,
      };
      const revision: JournalDraft['revision'] = {
        entry_kind: 'opening',
        opening_account_id: request.accountId,
        transaction_category_id: null,
        transfer_source_account_id: null,
        transfer_destination_account_id: null,
        id: revisionId,
        financial_space_id: request.financialSpaceId,
        journal_entry_id: journalEntryId,
        revision_number: (current?.revisionNumber ?? 0) + 1,
        ...(current ? { previous_revision_id: current.revisionId } : {}),
        operation: !current
          ? 'create'
          : validated.atoms === 0n
            ? 'delete'
            : current.state === 'deleted'
              ? 'restore'
              : 'edit',
        state: validated.atoms === 0n ? 'deleted' : 'posted',
        effective_date: validated.command.effectiveDate,
        timezone,
        actor_id: request.actorId,
        correlation_id: reservation.correlationId,
        committed_at: clock.now,
        ledger_version: ledgerVersion,
      };

      const postingQuantities = openingPostingQuantities(account.accountingRole, validated.atoms);
      await writeJournalDrafts(trx, request.financialSpaceId, [
        {
          ...(current ? {} : { entry }),
          revision,
          postings:
            validated.atoms === 0n
              ? []
              : [
                  {
                    financial_space_id: request.financialSpaceId,
                    journal_entry_id: journalEntryId,
                    revision_id: revisionId,
                    posting_index: 0,
                    account_id: request.accountId,
                    asset_id: asset.id,
                    quantity: postingQuantities.user.toString(),
                    reconciliation_line_id: randomUUID(),
                  },
                  {
                    financial_space_id: request.financialSpaceId,
                    journal_entry_id: journalEntryId,
                    revision_id: revisionId,
                    posting_index: 1,
                    account_id: equityAccountId,
                    asset_id: asset.id,
                    quantity: postingQuantities.equity.toString(),
                    reconciliation_line_id: null,
                  },
                ],
        },
      ]);

      await appendJournalChange(trx, { audit, outbox }, revision, authentication);
      return {
        ok: true,
        result: {
          journalEntryId,
          journalEntryRevisionId: revisionId,
          ledgerVersion,
        },
      };
    } catch (error) {
      if (error instanceof IdempotencyLockTimeout) {
        return { ok: false, failure: { kind: 'idempotency_in_progress' } };
      }
      throw error;
    }
  }

  return {
    async getBalance(actorId, financialSpaceId, accountId) {
      return withTenantContext(db, { actorId, financialSpaceId }, (trx) =>
        getBalanceInContext(trx, actorId, financialSpaceId, accountId),
      );
    },
    getBalanceInContext,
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
  };
}
