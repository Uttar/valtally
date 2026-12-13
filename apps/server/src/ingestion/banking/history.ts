import { applyReviewedEntries } from '../review-ledger.js';
import { readCategoryExamples } from '../../ledger/category-suggestions.js';
import { bankCategoryLookup } from './category-suggestions.js';
// tenancy-family: imports
import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { withTenantContext } from '../../tenancy.js';
import type { SpacesService } from '../../access/spaces.js';
import type { AssetIdentity, AssetsService } from '../../assets/service.js';
import type { AccountsService } from '../../ledger/accounts.js';
import type { CategoriesService } from '../../ledger/categories.js';
import {
  readImportLedgerState,
  bankHistoryMatches,
  type ImportLedgerEntry,
} from '../../ledger/import-batch.js';
import { acquireLedgerWriteLock } from '../../ledger/journal.js';
import {
  createMutationResults,
  sha256,
  type MutationLockIdentity,
} from '../../commands/results.js';
import { createAuditWriter } from '../../audit/service.js';
import { createOutboxWriter } from '../../events/outbox.js';
import { requireBankOwner, BankConfigurationFailure, type BankOwner } from './credentials.js';
import { createBankSecretVault } from './secrets.js';
import { resolveBankHistoryIdentity } from '../legacy-identity.js';
import {
  createEnableBankingProvider,
  bankHistoryDate,
  BankProviderFailure,
  type EnableBankingProvider,
  type NormalizedBankTransaction,
} from './enable-banking.js';

export type BankHistoryPayload = Omit<NormalizedBankTransaction, 'reference'>;
export type BankHistoryDecision = { readonly row_id: string } & (
  | { readonly kind: 'skip' }
  | { readonly kind: 'link'; readonly journal_entry_id: string; readonly revision_id: string }
  | {
      readonly kind: 'expense' | 'income';
      readonly category_id: string;
      readonly tag_ids?: readonly string[];
      readonly tags?: readonly string[];
      readonly comment?: string;
    }
  | {
      readonly kind: 'transfer';
      readonly destination_id: string;
      readonly destination_quantity: string;
      readonly tag_ids?: readonly string[];
      readonly tags?: readonly string[];
      readonly comment?: string;
    }
);
export interface BankHistoryApproval {
  readonly account_id: string;
  readonly ledger_version: string;
  readonly reviewed: true;
  readonly opening: 'unchanged';
  readonly decisions: readonly BankHistoryDecision[];
}
export function bankTargetMatches(asset: AssetIdentity, currency: string): boolean {
  return asset.kind === 'fiat' && asset.code === currency;
}
function invalid(): never {
  throw new BankConfigurationFailure('validation_failed');
}
function conflict(): never {
  throw new BankConfigurationFailure('idempotency_conflict');
}
const canonical = (owner: BankOwner): BankOwner => ({
  actorId: owner.actorId.toLowerCase(),
  financialSpaceId: owner.financialSpaceId.toLowerCase(),
});
export function createBankHistoryService(
  db: Kysely<DatabaseSchema>,
  masterKey: Buffer,
  owners: {
    accounts: AccountsService;
    categories: CategoriesService;
    spaces: SpacesService;
    assets: AssetsService;
  },
  provider: EnableBankingProvider = createEnableBankingProvider(),
) {
  const vault = createBankSecretVault(masterKey);
  const mutations = createMutationResults();
  const audit = createAuditWriter();
  const outbox = createOutboxWriter();
  const digest = (owner: BankOwner, value: unknown) =>
    vault.digest(JSON.stringify(['bank-history/v1', owner.financialSpaceId, owner.actorId, value]));
  async function account(trx: Transaction<DatabaseSchema>, owner: BankOwner, id: string) {
    await requireBankOwner(trx, owner);
    const row = await trx
      .selectFrom('bank_account_links')
      .selectAll()
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('owner_user_id', '=', owner.actorId)
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new BankConfigurationFailure('not_found');
    return row;
  }
  async function run(trx: Transaction<DatabaseSchema>, owner: BankOwner, id: string) {
    await requireBankOwner(trx, owner);
    const row = await trx
      .selectFrom('bank_history_runs')
      .selectAll()
      .select([
        sql<string | null>`date_from::text`.as('date_from'),
        sql<string | null>`earliest_date::text`.as('earliest_date'),
        sql<string | null>`latest_date::text`.as('latest_date'),
      ])
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('owner_user_id', '=', owner.actorId)
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new BankConfigurationFailure('not_found');
    return row;
  }
  async function begin(
    trx: Transaction<DatabaseSchema>,
    owner: BankOwner,
    operationId: MutationLockIdentity['operationId'],
    key: string,
    value: unknown,
  ) {
    if (!/^[\x21-\x7e]{1,128}$/.test(key)) invalid();
    const identity = {
      ...owner,
      operationId,
      idempotencyKeyHash: sha256(key),
      requestDigest: digest(owner, value),
    };
    await mutations.acquireLock(trx, identity);
    const result = await mutations.find(trx, identity);
    if (result.kind === 'conflict') conflict();
    return { identity, result };
  }
  async function effects(
    trx: Transaction<DatabaseSchema>,
    owner: BankOwner,
    correlationId: string,
    connectionId: string,
    mechanism: 'owner_session' | 'scheduled' = 'owner_session',
  ) {
    const common = { ...owner, correlationId, occurredAt: new Date() };
    await audit.append(trx, {
      ...common,
      kind: 'bank_connection.history_updated',
      targetId: connectionId,
      authentication: { mechanism },
    });
    await outbox.append(trx, {
      ...common,
      kind: 'bank_connection.updated',
      resourceId: connectionId,
    });
  }
  return {
    async list(ownerInput: BankOwner, accountId: string, offset = 0) {
      const owner = canonical(ownerInput);
      return withTenantContext(db, owner, async (trx) => {
        await account(trx, owner, accountId);
        return trx
          .selectFrom('bank_history_runs')
          .select((eb) => [
            'id',
            'state',
            'page',
            'row_count',
            eb
              .selectFrom('bank_history_rows as r')
              .leftJoin('bank_history_links as l', (join) =>
                join
                  .onRef('l.financial_space_id', '=', 'r.financial_space_id')
                  .onRef('l.owner_user_id', '=', 'r.owner_user_id')
                  .onRef('l.source_identity', '=', 'r.source_identity'),
              )
              .select(sql<string>`count(*)::text`.as('total'))
              .whereRef('r.financial_space_id', '=', 'bank_history_runs.financial_space_id')
              .whereRef('r.owner_user_id', '=', 'bank_history_runs.owner_user_id')
              .whereRef('r.run_id', '=', 'bank_history_runs.id')
              .where(sql<boolean>`r.payload->>'status'='BOOK'`)
              .where((pending) =>
                pending.or([
                  pending('l.source_identity', 'is', null),
                  pending('l.payload_digest', '<>', pending.ref('r.payload_digest')),
                ]),
              )
              .as('pending_count'),
            sql<string | null>`date_from::text`.as('date_from'),
            sql<string | null>`earliest_date::text`.as('earliest_date'),
            sql<string | null>`latest_date::text`.as('latest_date'),
          ])
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('account_link_id', '=', accountId)
          .orderBy('created_at', 'desc')
          .orderBy('id')
          .offset(offset)
          .limit(20)
          .execute();
      });
    },
    async create(
      ownerInput: BankOwner,
      key: string,
      accountId: string,
      from: string | null,
      mechanism: 'owner_session' | 'scheduled' = 'owner_session',
    ) {
      const owner = canonical(ownerInput);
      if (from !== null) bankHistoryDate(from);
      return withTenantContext(db, owner, async (trx) => {
        const source = await account(trx, owner, accountId);
        const { identity, result } = await begin(trx, owner, 'createBankHistory', key, [
          accountId,
          from,
        ]);
        if (result.kind === 'replay') return { id: result.resourceId };
        if (!source.available) invalid();
        if (mechanism === 'scheduled' && source.sync_run_id) return { id: source.sync_run_id };
        const id = randomUUID();
        await trx
          .insertInto('bank_history_runs')
          .values({
            id,
            financial_space_id: owner.financialSpaceId,
            owner_user_id: owner.actorId,
            account_link_id: source.id,
            date_from: from,
            page: 0,
            row_count: 0,
            state: 'loading',
            cursor_envelope: null,
            cursor_hashes: '[]',
            earliest_date: null,
            latest_date: null,
          })
          .execute();
        if (mechanism === 'scheduled')
          await trx
            .updateTable('bank_account_links')
            .set({ sync_run_id: id })
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('id', '=', source.id)
            .execute();
        const { correlationId } = await mutations.reserve(trx, identity, id);
        await effects(trx, owner, correlationId, source.connection_id, mechanism);
        return { id };
      });
    },
    async fetchPage(
      ownerInput: BankOwner,
      key: string,
      id: string,
      page: number,
      mechanism: 'owner_session' | 'scheduled' = 'owner_session',
    ) {
      const owner = canonical(ownerInput);
      const result = await withTenantContext(db, owner, async (trx) => {
        const current = await run(trx, owner, id);
        const source = await account(trx, owner, current.account_link_id);
        const command = await begin(trx, owner, 'fetchBankHistoryPage', key, [id, page]);
        if (command.result.kind === 'replay' || page < current.page) return { id };
        if (page !== current.page || current.state === 'ready' || current.state === 'limited')
          conflict();
        const connection = await trx
          .selectFrom('bank_connections')
          .selectAll()
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', source.connection_id)
          .executeTakeFirstOrThrow();
        if (connection.status !== 'connected' || connection.valid_until.getTime() <= Date.now())
          throw new BankProviderFailure('bank_authorization_invalid');
        const credential = await trx
          .selectFrom('bank_provider_credentials')
          .selectAll()
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', connection.credential_id)
          .forShare()
          .executeTakeFirstOrThrow();
        if (
          credential.revoked_at !== null ||
          credential.secret_envelope === null ||
          credential.provider !== 'enable_banking' ||
          !credential.application_id ||
          !source.available
        )
          invalid();
        const sourceIdentityDigest = await resolveBankHistoryIdentity(trx, masterKey, owner, {
          provider: credential.provider,
          applicationId: credential.application_id,
          identificationHash: source.identification_hash,
        });
        const cursorIdentity = { ...owner, id, provider: 'enable_banking.history_cursor' };
        let fetched;
        try {
          fetched = await provider.transactions(
            {
              applicationId: credential.application_id,
              privateKey: vault.open(
                { ...owner, id: credential.id, provider: 'enable_banking' },
                credential.secret_envelope,
              ),
            },
            source.source_id,
            current.date_from,
            current.cursor_envelope ? vault.open(cursorIdentity, current.cursor_envelope) : null,
          );
        } catch (error) {
          if (!(error instanceof BankProviderFailure)) throw error;
          await trx
            .updateTable('bank_history_runs')
            .set({ state: 'error' })
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('id', '=', id)
            .execute();
          const { correlationId } = await mutations.reserve(trx, command.identity, id);
          await effects(trx, owner, correlationId, source.connection_id, mechanism);
          return { id, error };
        }
        const cursorHash =
          fetched.continuation === null ? null : sourceIdentityDigest(fetched.continuation);
        const limit =
          current.page >= 499 ||
          current.row_count + fetched.items.length > 50000 ||
          (cursorHash !== null && current.cursor_hashes.includes(cursorHash));
        if (
          current.row_count + fetched.items.length > 50000 ||
          (cursorHash !== null && current.cursor_hashes.includes(cursorHash))
        ) {
          await trx
            .updateTable('bank_history_runs')
            .set({ state: 'limited' })
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('id', '=', id)
            .execute();
        } else {
          let count = current.row_count;
          let earliest = current.earliest_date,
            latest = current.latest_date;
          for (const item of fetched.items) {
            const { reference, ...payload } = item;
            // Optional seller enrichment does not change a previously handled source row.
            // Keep the pre-merchant fingerprint for identities, links and replay;
            // the full payload (including merchant) remains the immutable stored snapshot.
            const legacyPayload = { ...payload };
            delete legacyPayload.merchant;
            const base = sourceIdentityDigest([
              ['enable_banking', credential.application_id],
              source.identification_hash,
              reference === null ? legacyPayload : ['reference', reference],
            ]);
            const occurrences =
              reference === null
                ? await trx
                    .selectFrom('bank_history_rows')
                    .select(trx.fn.countAll<string>().as('n'))
                    .where('financial_space_id', '=', owner.financialSpaceId)
                    .where('run_id', '=', id)
                    .where('identity_base', '=', base)
                    .executeTakeFirstOrThrow()
                : null;
            const sourceIdentity =
              reference === null ? sourceIdentityDigest([base, occurrences?.n ?? '0']) : base;
            const payloadDigest = sourceIdentityDigest(legacyPayload);
            const existing = await trx
              .selectFrom('bank_history_rows')
              .select(['payload_digest'])
              .where('financial_space_id', '=', owner.financialSpaceId)
              .where('run_id', '=', id)
              .where('source_identity', '=', sourceIdentity)
              .executeTakeFirst();
            if (existing) {
              if (existing.payload_digest !== payloadDigest) conflict();
              continue;
            }
            count++;
            await trx
              .insertInto('bank_history_rows')
              .values({
                id: randomUUID(),
                financial_space_id: owner.financialSpaceId,
                owner_user_id: owner.actorId,
                run_id: id,
                ordinal: count,
                source_identity: sourceIdentity,
                identity_base: base,
                payload_digest: payloadDigest,
                fallback_identity: reference === null,
                payload: JSON.stringify(payload),
              })
              .execute();
            if (payload.date !== null) {
              earliest = earliest === null || payload.date < earliest ? payload.date : earliest;
              latest = latest === null || payload.date > latest ? payload.date : latest;
            }
          }
          await trx
            .updateTable('bank_history_runs')
            .set({
              page: current.page + 1,
              row_count: count,
              state: fetched.continuation === null ? 'ready' : limit ? 'limited' : 'loading',
              cursor_envelope:
                fetched.continuation === null
                  ? null
                  : vault.seal(cursorIdentity, fetched.continuation),
              cursor_hashes: JSON.stringify(
                cursorHash === null
                  ? current.cursor_hashes
                  : [...current.cursor_hashes, cursorHash],
              ),
              earliest_date: earliest,
              latest_date: latest,
            })
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('id', '=', id)
            .execute();
        }
        const { correlationId } = await mutations.reserve(trx, command.identity, id);
        await effects(trx, owner, correlationId, source.connection_id, mechanism);
        return { id };
      });
      if ('error' in result) throw result.error;
      return result;
    },
    async read(
      ownerInput: BankOwner,
      id: string,
      offset: number,
      targetId?: string,
      pendingOnly = false,
      matchesQuery: { rowId?: string; offset?: number } = {},
    ) {
      const owner = canonical(ownerInput);
      if (
        matchesQuery.offset !== undefined &&
        (!matchesQuery.rowId ||
          !Number.isSafeInteger(matchesQuery.offset) ||
          matchesQuery.offset < 0 ||
          matchesQuery.offset > 1_000_000)
      )
        invalid();
      return withTenantContext(db, owner, async (trx) => {
        const current = await run(trx, owner, id);
        const source = await account(trx, owner, current.account_link_id);
        if (source.account_id && targetId && source.account_id !== targetId) conflict();
        targetId ??= source.account_id ?? undefined;
        const target = targetId
          ? await owners.accounts.readInContext(
              trx,
              owner.actorId,
              owner.financialSpaceId,
              targetId,
            )
          : undefined;
        if (
          targetId &&
          (!target ||
            target.archived ||
            !bankTargetMatches(target.assetPolicy.asset, source.currency))
        )
          invalid();
        await acquireLedgerWriteLock(trx, owner.financialSpaceId);
        const state = await readImportLedgerState(trx, owner.financialSpaceId);
        const selection = trx
          .selectFrom('bank_history_rows')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('run_id', '=', id)
          .$if(pendingOnly, (q) =>
            q
              .where(sql<boolean>`bank_history_rows.payload->>'status' = 'BOOK'`)
              .where((eb) =>
                eb.not(
                  eb.exists(
                    eb
                      .selectFrom('bank_history_links as l')
                      .select('l.source_identity')
                      .whereRef('l.financial_space_id', '=', 'bank_history_rows.financial_space_id')
                      .whereRef('l.owner_user_id', '=', 'bank_history_rows.owner_user_id')
                      .whereRef('l.source_identity', '=', 'bank_history_rows.source_identity')
                      .whereRef('l.payload_digest', '=', 'bank_history_rows.payload_digest'),
                  ),
                ),
              ),
          );
        const rows = await selection
          .selectAll()
          .orderBy('ordinal')
          .offset(offset)
          .limit(50)
          .execute();
        if (matchesQuery.rowId && !rows.some((row) => row.id === matchesQuery.rowId)) invalid();
        const filteredCount = pendingOnly
          ? await selection.select(trx.fn.countAll<string>().as('n')).executeTakeFirstOrThrow()
          : undefined;
        const links =
          rows.length === 0
            ? []
            : await trx
                .selectFrom('bank_history_links')
                .selectAll()
                .where('financial_space_id', '=', owner.financialSpaceId)
                .where('owner_user_id', '=', owner.actorId)
                .where(
                  'source_identity',
                  'in',
                  rows.map((r) => r.source_identity),
                )
                .execute();
        const matches = target
          ? await bankHistoryMatches(
              trx,
              owner.financialSpaceId,
              {
                id: target.id,
                assetId: target.assetPolicy.asset.id,
                decimalPlaces: target.assetPolicy.asset.decimalPlaces,
              },
              rows
                .filter(
                  (r) => r.payload.status === 'BOOK' && r.payload.currency === source.currency,
                )
                .map((r) => ({ id: r.id, ...r.payload })),
              matchesQuery,
            )
          : undefined;
        let suggest: ReturnType<typeof bankCategoryLookup> | undefined;
        if (rows.some((row) => row.payload.status === 'BOOK')) {
          const examples = await readCategoryExamples(trx, owner.financialSpaceId, owner.actorId);
          const categories: import('../../ledger/categories.js').CategoryView[] = [];
          let categoryCursor: string | undefined;
          do {
            const page = await owners.categories.listInContext(
              trx,
              owner.actorId,
              owner.financialSpaceId,
              {
                limit: 200,
                state: 'active',
                ...(categoryCursor ? { cursor: categoryCursor } : {}),
              },
            );
            if (!page) break;
            categories.push(...page.categories);
            categoryCursor = page.nextCursor ?? undefined;
          } while (categoryCursor);
          suggest = bankCategoryLookup(categories, examples);
        }
        return {
          id,
          state: current.state,
          page: current.page,
          row_count: filteredCount ? Number(filteredCount.n) : current.row_count,
          date_from: current.date_from,
          earliest_date: current.earliest_date,
          latest_date: current.latest_date,
          account_id: source.account_id,
          ledger_version: state.ledgerVersion,
          has_opening: target ? state.openings.includes(target.id) : false,
          rows: rows.map((row) => {
            const link = links.find((l) => l.source_identity === row.source_identity);
            return {
              id: row.id,
              ...row.payload,
              suggestion:
                row.payload.status === 'BOOK' && suggest
                  ? suggest(row.payload.description, row.payload.direction)
                  : null,
              fallback_identity: row.fallback_identity,
              overlap: (matches?.get(row.id)?.matches.length ?? 0) > 0,
              matches: matches?.get(row.id)?.matches ?? [],
              next_matches_offset: matches?.get(row.id)?.next_matches_offset ?? null,
              journal_entry_id: link?.journal_entry_id ?? null,
              revision_id: link?.revision_id ?? null,
              linked: link?.disposition === 'linked',
              decision: link
                ? link.payload_digest !== row.payload_digest
                  ? 'changed'
                  : link.disposition === 'linked'
                    ? 'imported'
                    : link.disposition
                : 'unreviewed',
            };
          }),
        };
      });
    },
    async apply(ownerInput: BankOwner, key: string, id: string, approval: BankHistoryApproval) {
      const owner = canonical(ownerInput);
      if (
        approval.reviewed !== true ||
        approval.opening !== 'unchanged' ||
        approval.decisions.length < 1 ||
        approval.decisions.length > 50 ||
        new Set(approval.decisions.map((d) => d.row_id)).size !== approval.decisions.length
      )
        invalid();
      return withTenantContext(db, owner, async (trx) => {
        const current = await run(trx, owner, id);
        if (current.state !== 'ready') invalid();
        const source = await account(trx, owner, current.account_link_id);
        const command = await begin(trx, owner, 'applyBankHistory', key, [id, approval]);
        if (command.result.kind === 'replay') return { id };
        await acquireLedgerWriteLock(trx, owner.financialSpaceId);
        const target = await owners.accounts.readInContext(
          trx,
          owner.actorId,
          owner.financialSpaceId,
          approval.account_id,
        );
        if (
          !target ||
          target.archived ||
          !bankTargetMatches(target.assetPolicy.asset, source.currency)
        )
          invalid();
        if (source.account_id !== null && source.account_id !== target.id) conflict();
        const state = await readImportLedgerState(trx, owner.financialSpaceId);
        if (state.ledgerVersion !== approval.ledger_version) conflict();
        const rows = await trx
          .selectFrom('bank_history_rows')
          .selectAll()
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('run_id', '=', id)
          .where(
            'id',
            'in',
            approval.decisions.map((d) => d.row_id),
          )
          .execute();
        if (rows.length !== approval.decisions.length) invalid();
        const entries: ImportLedgerEntry[] = [];
        const selected: typeof rows = [];
        const skipped: typeof rows = [];
        const linked: { row: (typeof rows)[number]; journalEntryId: string; revisionId: string }[] =
          [];
        for (const decision of approval.decisions) {
          const row = rows.find((r) => r.id === decision.row_id)!;
          const old = await trx
            .selectFrom('bank_history_links')
            .selectAll()
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('source_identity', '=', row.source_identity)
            .executeTakeFirst();
          // Only the unchanged idempotency key above replays a committed decision.
          // A new command cannot silently reinterpret an already handled source row.
          if (old) conflict();
          const item = row.payload;
          if (item.status !== 'BOOK' || item.date === null || item.currency !== source.currency)
            invalid();
          if (decision.kind === 'skip') {
            skipped.push(row);
            continue;
          }
          if (decision.kind === 'link') {
            const matches = await bankHistoryMatches(
              trx,
              owner.financialSpaceId,
              {
                id: target.id,
                assetId: target.assetPolicy.asset.id,
                decimalPlaces: target.assetPolicy.asset.decimalPlaces,
              },
              [{ id: row.id, ...item }],
              {
                target: {
                  journalEntryId: decision.journal_entry_id,
                  revisionId: decision.revision_id,
                },
              },
            );
            if (!matches.get(row.id)?.matches.length) invalid();
            linked.push({
              row,
              journalEntryId: decision.journal_entry_id,
              revisionId: decision.revision_id,
            });
            continue;
          }
          const common = {
            accountId: target.id,
            accountVersion: target.version,
            assetId: target.assetPolicy.asset.id,
            quantity: item.amount,
            effectiveDate: item.date,
            ...(item.merchant === undefined ? {} : { merchant: item.merchant }),
            comment: decision.comment ?? item.description,
            ...(decision.tag_ids === undefined ? {} : { tagIds: decision.tag_ids }),
            ...(decision.tags === undefined ? {} : { tagNames: decision.tags }),
          };
          if (decision.kind === 'transfer') {
            if (!decision.destination_id || !decision.destination_quantity) invalid();
            const other = await owners.accounts.readInContext(
              trx,
              owner.actorId,
              owner.financialSpaceId,
              decision.destination_id,
            );
            if (
              !other ||
              other.archived ||
              other.id === target.id ||
              other.assetPolicy.asset.kind !== 'fiat'
            )
              invalid();
            entries.push(
              item.direction === 'expense'
                ? {
                    ...common,
                    kind: 'transfer',
                    destinationAccountId: other.id,
                    destinationAccountVersion: other.version,
                    destinationAssetId: other.assetPolicy.asset.id,
                    destinationQuantity: decision.destination_quantity,
                  }
                : {
                    ...common,
                    kind: 'transfer',
                    accountId: other.id,
                    accountVersion: other.version,
                    assetId: other.assetPolicy.asset.id,
                    quantity: decision.destination_quantity,
                    destinationAccountId: target.id,
                    destinationAccountVersion: target.version,
                    destinationAssetId: target.assetPolicy.asset.id,
                    destinationQuantity: item.amount,
                  },
            );
          } else {
            if (decision.kind !== item.direction || !decision.category_id) invalid();
            const category = await owners.categories.readInContext(
              trx,
              owner.financialSpaceId,
              decision.category_id,
            );
            if (!category || category.direction !== item.direction || category.archived) invalid();
            entries.push({
              ...common,
              kind: item.direction,
              categoryId: category.id,
              categoryVersion: category.version,
            });
          }
          selected.push(row);
        }
        let applied: readonly { journalEntryId: string; revisionId: string }[] = [];
        if (entries.length > 0) {
          const planDigest = digest(owner, [id, approval, entries]);
          applied = await applyReviewedEntries(
            trx,
            {
              ...owner,
              adapter: 'enable-banking.v1',
              sourceIdentity: digest(owner, ['batch', id, key]),
              keyHash: digest(owner, ['batch', id, key]),
              planDigest,
              expectedLedgerVersion: approval.ledger_version,
              authentication: { mechanism: 'owner_session' },
            },
            entries,
            owners,
          );
        }
        const dispositions = [
          ...selected.map((row, index) => ({
            row,
            entry: applied[index]!,
            disposition: 'imported' as const,
          })),
          ...linked.map(({ row, journalEntryId, revisionId }) => ({
            row,
            entry: { journalEntryId, revisionId },
            disposition: 'linked' as const,
          })),
          ...skipped.map((row) => ({ row, entry: undefined, disposition: 'skipped' as const })),
        ];
        for (const { row, entry, disposition } of dispositions) {
          await trx
            .insertInto('bank_history_links')
            .values({
              financial_space_id: owner.financialSpaceId,
              owner_user_id: owner.actorId,
              source_identity: row.source_identity,
              payload_digest: row.payload_digest,
              row_id: row.id,
              account_id: target.id,
              disposition,
              journal_entry_id: entry?.journalEntryId ?? null,
              revision_id: entry?.revisionId ?? null,
            })
            .execute();
        }
        await trx
          .updateTable('bank_account_links')
          .set({ account_id: target.id })
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', source.id)
          .execute();
        const { correlationId } = await mutations.reserve(trx, command.identity, id);
        await effects(trx, owner, correlationId, source.connection_id);
        return { id };
      });
    },
  };
}
export type BankHistoryService = ReturnType<typeof createBankHistoryService>;
