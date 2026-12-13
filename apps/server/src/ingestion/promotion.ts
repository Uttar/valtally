import { boundedJsonPage } from '../pagination.js';
import { lockSpaceMetadata } from '../access/spaces.js';
// tenancy-family: imports
import { type Kysely, type Transaction } from 'kysely';
import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import type { AssetsService } from '../assets/service.js';
import type { AccountsService, AccountAuthentication } from '../ledger/accounts.js';
import type { CategoriesService } from '../ledger/categories.js';
import { acquireLedgerWriteLock, readLedgerClock } from '../ledger/journal.js';
import { ImportLedgerError } from '../ledger/import-batch.js';
import { createMutationResults } from '../commands/results.js';
import {
  signPreviewReceipt,
  readPreviewReceipt,
  receiptExpiryFailure,
  type PreviewReceiptCodec,
} from '../commands/preview-receipt.js';
import { createImportApplicationService, ImportApplicationError } from './application.js';
import { resolveCsvImportIdentity } from './legacy-identity.js';
import { readDraft } from './repository.js';
import { draftTag } from './staging.js';
import { resolveImportPlan } from './resolution.js';
import { ImportId } from './contracts.js';
import type { ProblemCode } from '../http/problem.js';

const hash = Type.String({ pattern: '^[0-9a-f]{64}$' });
const payloadSchema = Type.Tuple([
  Type.Literal(1),
  Type.Literal('promoteImport'),
  ImportId,
  ImportId,
  hash,
  hash,
  hash,
  Type.String(),
]);
type Payload = Static<typeof payloadSchema>;
export const IMPORT_RECEIPT_PATTERN =
  '^vlt_import_preview_1\\.([A-Za-z0-9_-]{1,1024})\\.([A-Za-z0-9_-]{43})$';
const codec: PreviewReceiptCodec<Payload> = {
  prefix: 'vlt_import_preview_1',
  pattern: new RegExp(IMPORT_RECEIPT_PATTERN),
  maximumLength: 1100,
  keyInfo: Buffer.from('valtally/import-preview-receipt/v1'),
  isPayload: (value): value is Payload => Value.Check(payloadSchema, value),
};
export interface PromotionCommand {
  readonly draftId: string;
  readonly planVersion: string;
  readonly key: string;
}
export type PromotionOperation = PromotionCommand &
  (
    | { readonly kind: 'preview'; readonly offset: number }
    | { readonly kind: 'commit'; readonly receipt: string }
  );
export class PromotionFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: ProblemCode,
  ) {
    super(code);
  }
}
function fail(status: number, code: ProblemCode): never {
  throw new PromotionFailure(status, code);
}

export function createImportPromotionService(options: {
  readonly db: Kysely<DatabaseSchema>;
  readonly masterKey: Buffer;
  readonly spaces: SpacesService;
  readonly assets: AssetsService;
  readonly accounts: AccountsService;
  readonly categories: CategoriesService;
}) {
  const application = createImportApplicationService(options);
  const mutations = createMutationResults();
  return {
    async runInContext(
      this: void,
      trx: Transaction<DatabaseSchema>,
      actorId: string,
      spaceId: string,
      operation: PromotionOperation,
      authentication: AccountAuthentication,
    ) {
      let applying = false;
      try {
        if (!(await options.spaces.isMember(trx, actorId, spaceId))) fail(404, 'not_found');
        const identity = await resolveCsvImportIdentity(trx, options.masterKey, spaceId);
        const commandDigest = identity('command', [
          actorId,
          operation.draftId,
          operation.planVersion,
          operation.key,
        ]);
        const mutation = {
          financialSpaceId: spaceId,
          actorId,
          operationId: 'applyImport' as const,
          idempotencyKeyHash: identity('command-key', [actorId, operation.key]),
          requestDigest: commandDigest,
        };
        const replay = async () => {
          const existing = await mutations.find(trx, mutation);
          if (existing.kind === 'conflict') fail(409, 'idempotency_conflict');
          if (existing.kind !== 'replay') return undefined;
          const result = await trx
            .selectFrom('import_results')
            .select(['id', 'entry_count'])
            .where('financial_space_id', '=', spaceId)
            .where('id', '=', existing.resourceId)
            .executeTakeFirstOrThrow();
          return { result_id: result.id, entry_count: result.entry_count, replayed: true };
        };
        // Current authority is checked by the caller before lookup. Receipt expiry and
        // staging retention cannot erase the durable outcome of an unchanged command.
        if (operation.kind === 'commit') {
          const old = await replay();
          if (old !== undefined) return old;
          await mutations.acquireLock(trx, mutation);
          const locked = await replay();
          if (locked !== undefined) return locked;
        }
        const draft = await readDraft(trx, spaceId, operation.draftId);
        if (draft === undefined) fail(404, 'not_found');
        if (draftTag(draft) !== operation.planVersion) fail(412, 'precondition_failed');
        if (draft.status !== 'ready') fail(422, 'validation_failed');
        // Staging's space lock is already held. All production metadata writers either
        // share this Ledger lock or fail their nonblocking metadata guard.
        await lockSpaceMetadata(trx, spaceId);
        await acquireLedgerWriteLock(trx, spaceId);
        const space = await options.spaces.readInContext(trx, spaceId);
        if (space === undefined) fail(404, 'not_found');
        const clock = await readLedgerClock(trx, space.timezone);
        const resolved = await resolveImportPlan(
          trx,
          { actorId, spaceId, draftId: draft.id, files: draft.files, localDate: clock.localDate },
          options,
          options.masterKey,
        );
        const resourceDigest = identity('space-resources', [
          resolved.resourceDigest,
          space.version,
          space.timezone,
          space.baseAsset,
        ]);
        if (operation.kind === 'preview') {
          const page = boundedJsonPage(
            resolved.consequences.slice(operation.offset, operation.offset + 100),
            900000,
          );
          return {
            plan_version: draftTag(draft),
            plan_digest: resolved.planDigest,
            resource_digest: resourceDigest,
            candidate_count: draft.candidate_count,
            entry_count: resolved.consequences.length,
            warning_count: resolved.warningCount,
            replay: resolved.replay !== undefined,
            offset: operation.offset,
            next_offset:
              operation.offset + page.length < resolved.consequences.length
                ? operation.offset + page.length
                : null,
            consequences: page,
            receipt_expires_at: clock.expiresAt.toISOString(),
            receipt: signPreviewReceipt(options.masterKey, spaceId, codec, [
              1,
              'promoteImport',
              actorId,
              spaceId,
              commandDigest,
              resolved.planDigest,
              resourceDigest,
              clock.expiresAt.toISOString(),
            ]),
          };
        }
        const receipt = readPreviewReceipt(options.masterKey, operation.receipt, spaceId, codec);
        if (
          receipt === undefined ||
          receipt[2] !== actorId ||
          receipt[3] !== spaceId ||
          receipt[4] !== commandDigest
        )
          fail(422, 'preview_receipt_invalid');
        const expiry = receiptExpiryFailure(
          receipt[7],
          (await readLedgerClock(trx, space.timezone)).now,
        );
        if (expiry !== undefined)
          fail(
            422,
            expiry.kind === 'expired' ? 'preview_receipt_expired' : 'preview_receipt_invalid',
          );
        if (receipt[5] !== resolved.planDigest || receipt[6] !== resourceDigest)
          fail(409, 'preview_receipt_stale');
        applying = true;
        const result = await application.applyInContext(
          trx,
          {
            actorId,
            financialSpaceId: spaceId,
            expectedLedgerVersion: resolved.ledgerVersion,
            plan: resolved.plan,
            approvedDigest: resolved.planDigest,
          },
          authentication,
        );
        if (!result.replayed) {
          const resources = {
            asset: result.assetIds!,
            account: result.accountIds!,
            category: result.categoryIds!,
            tag: result.tagIds!,
          };
          const existingMappings = new Set(
            (
              await trx
                .selectFrom('import_resource_mappings')
                .select('source_identity')
                .where('financial_space_id', '=', spaceId)
                .execute()
            ).map((row) => row.source_identity),
          );
          const mappings = resolved.proposals.flatMap((proposal) => {
            if (proposal.id !== undefined && existingMappings.has(proposal.sourceIdentity))
              return [];
            const id = resources[proposal.source.kind][proposal.index];
            if (id === undefined) fail(422, 'validation_failed');
            return [
              {
                financial_space_id: spaceId,
                source_identity: proposal.sourceIdentity,
                assumption_digest: proposal.assumption,
                resource_kind: proposal.source.kind,
                resource_id: id,
              },
            ];
          });
          for (let offset = 0; offset < mappings.length; offset += 1000) {
            await trx
              .insertInto('import_resource_mappings')
              .values(mappings.slice(offset, offset + 1000))
              .execute();
          }
        }
        await mutations.reserve(trx, mutation, result.resultId);
        // SUCCESS-specific physical purge: the draft and all cascading source text,
        // unkeyed manifests and draft-local commands disappear in this same transaction.
        await trx
          .deleteFrom('import_drafts')
          .where('financial_space_id', '=', spaceId)
          .where('id', '=', draft.id)
          .execute();
        return {
          result_id: result.resultId,
          entry_count: result.entryCount,
          replayed: result.replayed,
        };
      } catch (error) {
        if (!applying && error instanceof PromotionFailure)
          return { failure: { status: error.status, code: error.code } };
        if (
          !applying &&
          (error instanceof ImportApplicationError || error instanceof ImportLedgerError)
        )
          return {
            failure: {
              status:
                error.code === 'not_found'
                  ? 404
                  : error.code === 'precondition_failed'
                    ? 412
                    : error.code === 'validation_failed'
                      ? 422
                      : 409,
              code: error.code,
            },
          };
        if (error instanceof ImportApplicationError || error instanceof ImportLedgerError) {
          fail(
            error.code === 'not_found'
              ? 404
              : error.code === 'precondition_failed'
                ? 412
                : error.code === 'validation_failed'
                  ? 422
                  : 409,
            error.code,
          );
        }
        throw error;
      }
    },
  };
}
