// tenancy-family: imports
import {
  addedImportFiles,
  canonicalImportValue,
  validImportRanges,
  type ImportRange,
} from './identity.js';
import { readLinkedImportSources } from './repository.js';
import { armImportTransactionDeadline } from './promotion-budget.js';
import { createHmac, randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import { createSpacesService } from '../access/spaces.js';
import { createAssetsService, type AssetDefinition } from '../assets/service.js';
import { createAuditWriter } from '../audit/service.js';
import { createMutationResults } from '../commands/results.js';
import type { DatabaseSchema } from '../database.js';
import { createOutboxWriter } from '../events/outbox.js';
import { createAccountsService, type AccountAuthentication } from '../ledger/accounts.js';
import { createCategoriesService } from '../ledger/categories.js';
import { acquireLedgerWriteLock } from '../ledger/journal.js';
import {
  applyImportLedger,
  createImportTags,
  type ImportLedgerEntry,
} from '../ledger/import-batch.js';

type EntryBase = {
  readonly merchant?: string | null;
  readonly comment?: string;
  readonly account: number;
  readonly quantity: string;
  readonly effectiveDate: string;
  readonly tag?: number;
  readonly source:
    { readonly file: number; readonly ordinal: number } | { readonly openingAccount: number };
};
export type ResolvedImportEntry = EntryBase &
  (
    | { readonly kind: 'opening' }
    | { readonly kind: 'expense' | 'income'; readonly category: number }
    | {
        readonly kind: 'transfer';
        readonly destinationAccount: number;
        readonly destinationQuantity: string;
      }
  );
export interface ResolvedImportPlan {
  readonly adapterVersion?: string;
  readonly assets: readonly AssetDefinition[];
  readonly accounts: readonly {
    readonly id?: string;
    readonly version?: number;
    readonly sourceIdentity?: string;
    readonly name: string;
    readonly asset: number;
    readonly role: 'asset' | 'liability';
  }[];
  readonly categories: readonly {
    readonly id?: string;
    readonly version?: number;
    readonly sourceIdentity?: string;
    readonly name: string;
    readonly direction: 'expense' | 'income';
  }[];
  readonly tags: readonly string[];
  readonly existingTagIds?: readonly (string | null)[];
  readonly files: readonly (ImportRange & { readonly digest: string })[];
  readonly entries: readonly ResolvedImportEntry[];
}
export class ImportApplicationError extends Error {
  constructor(readonly code: 'validation_failed' | 'not_found' | 'idempotency_conflict') {
    super(code);
    this.name = 'ImportApplicationError';
  }
}
function invalid(): never {
  throw new ImportApplicationError('validation_failed');
}
function indexed<T>(values: readonly T[], index: number): T {
  if (!Number.isSafeInteger(index) || index < 0) invalid();
  const value = values[index];
  if (value === undefined) invalid();
  return value;
}

export function validateImportPlanBounds(plan: ResolvedImportPlan): void {
  if (
    (plan.adapterVersion !== undefined &&
      plan.adapterVersion !== 'easyfinance-csv.v1' &&
      !/^migration\.[a-z][a-z0-9-]{0,47}\.v1$/.test(plan.adapterVersion)) ||
    plan.entries.length < 1 ||
    plan.entries.length > 100000 ||
    plan.assets.length < 1 ||
    plan.assets.length > 1000 ||
    plan.accounts.length < 1 ||
    plan.accounts.length > 10000 ||
    plan.categories.length > 10000 ||
    plan.tags.length > 10000 ||
    plan.files.length < 1 ||
    plan.files.length > 16 ||
    !validImportRanges(plan.files)
  )
    invalid();
}

/**
 * Internal application owner used by the scope-checked, whole-plan receipt boundary.
 * That boundary revalidates resources after locking before entering this owner. Ordinary receipt-based
 * command routes cannot call this method or acquire an applyImport reservation.
 */
export function createImportApplicationService({
  db,
  masterKey,
}: {
  readonly db: Kysely<DatabaseSchema>;
  readonly masterKey: Buffer;
}) {
  const assets = createAssetsService();
  const spaces = createSpacesService({ db, assets });
  const mutations = createMutationResults();
  const audit = createAuditWriter();
  const accounts = createAccountsService({
    db,
    spaces,
    assets,
    mutations,
    audit,
    outbox: createOutboxWriter(),
  });
  const categories = createCategoriesService({ db, spaces, mutations, audit });
  return {
    async applyInContext(
      trx: Transaction<DatabaseSchema>,
      request: {
        readonly actorId: string;
        readonly financialSpaceId: string;
        readonly expectedLedgerVersion: string;
        readonly plan: ResolvedImportPlan;
        readonly approvedDigest?: string;
      },
      authentication: AccountAuthentication,
    ) {
      await armImportTransactionDeadline(trx);
      const { plan, actorId, financialSpaceId } = request;
      if (!(await spaces.isMember(trx, actorId, financialSpaceId)))
        throw new ImportApplicationError('not_found');
      if (!/^(0|[1-9][0-9]{0,18})$/.test(request.expectedLedgerVersion)) invalid();
      validateImportPlanBounds(plan);
      const adapterVersion = plan.adapterVersion ?? 'easyfinance-csv.v1';
      const key = createHmac('sha256', masterKey)
        .update(`valtally/${adapterVersion}/${financialSpaceId}`)
        .digest();
      const identity = (purpose: string, value: unknown) =>
        createHmac('sha256', key)
          .update(JSON.stringify([purpose, canonicalImportValue(value)]))
          .digest('hex');
      try {
        const manifest = plan.files.map((file) => {
          if (
            !/^[0-9a-f]{64}$/.test(file.digest) ||
            !Number.isSafeInteger(file.rows) ||
            file.rows < 1 ||
            file.rows > 100000
          )
            invalid();
          return {
            identity: identity('file', file.digest),
            rows: file.rows,
            ...(file.recordStart === undefined ? {} : { recordStart: file.recordStart }),
            ...(file.sourceRows === undefined ? {} : { sourceRows: file.sourceRows }),
          };
        });
        const seen = new Set<string>();
        const ordinals = plan.files.map(() => new Set<number>());
        const links = plan.entries.map((entry) => {
          if (entry.kind === 'opening') {
            if (
              !('openingAccount' in entry.source) ||
              entry.source.openingAccount !== entry.account
            )
              invalid();
            const account = indexed(plan.accounts, entry.account);
            const sourceIdentity = identity('opening', [
              account.sourceIdentity ?? account,
              indexed(plan.assets, account.asset),
              entry.quantity,
              entry.effectiveDate,
            ]);
            if (seen.has(sourceIdentity)) invalid();
            seen.add(sourceIdentity);
            return { sourceIdentity, fileIdentity: null, ordinal: null };
          }
          if (!('file' in entry.source)) invalid();
          const file = indexed(manifest, entry.source.file);
          if (
            !Number.isSafeInteger(entry.source.ordinal) ||
            entry.source.ordinal < (file.recordStart ?? 1) ||
            entry.source.ordinal >= (file.recordStart ?? 1) + file.rows
          )
            invalid();
          const set = indexed(ordinals, entry.source.file);
          if (set.has(entry.source.ordinal)) invalid();
          set.add(entry.source.ordinal);
          const sourceIdentity = identity('occurrence', [file.identity, entry.source.ordinal]);
          if (seen.has(sourceIdentity)) invalid();
          seen.add(sourceIdentity);
          return { sourceIdentity, fileIdentity: file.identity, ordinal: entry.source.ordinal };
        });
        if (ordinals.some((set, index) => set.size !== indexed(manifest, index).rows)) invalid();
        const sourceSetIdentity = identity(
          'set',
          [...manifest].sort((a, b) => a.identity.localeCompare(b.identity) || a.rows - b.rows),
        );
        const planDigest = request.approvedDigest ?? identity('plan', plan);
        const mutation = {
          financialSpaceId,
          actorId,
          operationId: 'applyImport' as const,
          idempotencyKeyHash: sourceSetIdentity,
          requestDigest: planDigest,
        };
        await mutations.acquireLock(trx, mutation);
        const previous = await trx
          .selectFrom('import_results')
          .select(['id', 'plan_digest', 'entry_count', 'source_set_identity', 'file_manifest'])
          .where('financial_space_id', '=', financialSpaceId)
          .where('adapter_version', '=', adapterVersion)
          .execute();
        const existing = previous.find((row) => row.source_set_identity === sourceSetIdentity);
        if (existing !== undefined) {
          if (existing.plan_digest !== planDigest)
            throw new ImportApplicationError('idempotency_conflict');
          return { resultId: existing.id, entryCount: existing.entry_count, replayed: true };
        }
        let added: Set<string>;
        try {
          added = addedImportFiles(
            manifest,
            previous.map((row) => row.file_manifest),
          );
        } catch {
          throw new ImportApplicationError('idempotency_conflict');
        }
        const linked = await readLinkedImportSources(
          trx,
          financialSpaceId,
          links.filter((link) => link.fileIdentity === null).map((link) => link.sourceIdentity),
        );
        const selected = links
          .map((link, index) => ({ link, index }))
          .filter(({ link }) =>
            link.fileIdentity === null
              ? !linked.has(link.sourceIdentity)
              : added.has(link.fileIdentity),
          );
        if (selected.length === 0) invalid();
        const resultId = randomUUID();
        await trx
          .insertInto('import_results')
          .values({
            id: resultId,
            financial_space_id: financialSpaceId,
            adapter_version: adapterVersion,
            source_set_identity: sourceSetIdentity,
            plan_digest: planDigest,
            file_manifest: sql`${JSON.stringify(manifest)}::jsonb`,
            entry_count: selected.length,
          })
          .execute();
        const reservation = await mutations.reserve(trx, mutation, resultId);
        const context = {
          financialSpaceId,
          actorId,
          correlationId: reservation.correlationId,
          planDigest,
          expectedLedgerVersion: request.expectedLedgerVersion,
          authentication,
        };
        // Metadata resolution and batch application share the existing Ledger lock.
        await acquireLedgerWriteLock(trx, financialSpaceId);
        const assetIds: string[] = [];
        for (const definition of plan.assets) {
          const outcome = await assets.resolveAssetDefinition(trx, {
            financialSpaceId,
            definition,
          });
          if (!outcome.ok) invalid();
          assetIds.push(outcome.asset.id);
        }
        const accountIds: string[] = [];
        for (const [index, account] of plan.accounts.entries()) {
          if (account.id !== undefined) {
            accountIds.push(account.id);
            continue;
          }
          const outcome = await accounts.createInContext(
            trx,
            {
              financialSpaceId,
              actorId,
              idempotencyKey: `import/${resultId}/account/${String(index)}`,
              name: account.name,
              accountType: 'generic',
              accountingRole: account.role,
              assetPolicy: {
                kind: 'single_asset',
                asset: { id: indexed(assetIds, account.asset) },
              },
            },
            authentication,
          );
          if (!outcome.ok) invalid();
          accountIds.push(outcome.result.accountId);
        }
        const categoryIds: string[] = [];
        for (const [index, category] of plan.categories.entries()) {
          if (category.id !== undefined) {
            categoryIds.push(category.id);
            continue;
          }
          const outcome = await categories.createInContext(
            trx,
            {
              financialSpaceId,
              actorId,
              idempotencyKey: `import/${resultId}/category/${String(index)}`,
              ...category,
            },
            authentication,
          );
          if (!outcome.ok) invalid();
          categoryIds.push(outcome.result.id);
        }
        const newTags = plan.tags.filter((_, index) => !plan.existingTagIds?.[index]);
        const createdTags = [...(await createImportTags(trx, context, newTags))];
        const tagIds = plan.tags.map(
          (_, index) => plan.existingTagIds?.[index] ?? createdTags.shift()!,
        );
        const entries = selected.map(({ index }): ImportLedgerEntry => {
          const entry = indexed(plan.entries, index);
          const account = indexed(plan.accounts, entry.account);
          const common = {
            accountId: indexed(accountIds, entry.account),
            accountVersion: account.version ?? 1,
            assetId: indexed(assetIds, account.asset),
            quantity: entry.quantity,
            effectiveDate: entry.effectiveDate,
            ...(entry.tag === undefined ? {} : { tagId: indexed(tagIds, entry.tag) }),
            ...(entry.merchant === undefined ? {} : { merchant: entry.merchant }),
            ...(entry.comment === undefined ? {} : { comment: entry.comment }),
          };
          if (entry.kind === 'opening') return { ...common, kind: 'opening' };
          if (entry.kind === 'expense' || entry.kind === 'income')
            return {
              ...common,
              kind: entry.kind,
              categoryId: indexed(categoryIds, entry.category),
              categoryVersion: indexed(plan.categories, entry.category).version ?? 1,
            };
          if (entry.kind !== 'transfer') invalid();
          const destination = indexed(plan.accounts, entry.destinationAccount);
          return {
            ...common,
            kind: 'transfer',
            destinationAccountId: indexed(accountIds, entry.destinationAccount),
            destinationAccountVersion: destination.version ?? 1,
            destinationAssetId: indexed(assetIds, destination.asset),
            destinationQuantity: entry.destinationQuantity,
          };
        });
        const applied = await applyImportLedger(trx, context, entries, { spaces, assets });
        for (let offset = 0; offset < applied.length; offset += 1000) {
          await trx
            .insertInto('import_source_links')
            .values(
              applied.slice(offset, offset + 1000).map((entry, index) => {
                const link = indexed(selected, offset + index).link;
                return {
                  financial_space_id: financialSpaceId,
                  import_result_id: resultId,
                  source_identity: link.sourceIdentity,
                  file_identity: link.fileIdentity,
                  source_ordinal: link.ordinal,
                  journal_entry_id: entry.journalEntryId,
                  revision_id: entry.revisionId,
                };
              }),
            )
            .execute();
        }
        return {
          resultId,
          entryCount: applied.length,
          replayed: false,
          assetIds,
          accountIds,
          categoryIds,
          tagIds,
        };
      } finally {
        key.fill(0);
      }
    },
  };
}
