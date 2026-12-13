import { sessionContainsFiles, sessionDecision } from './session.js';
import { verifyImportResults } from './verification.js';
import { importFileRange, validImportRanges } from './identity.js';
import { boundedJsonPage as boundedPage } from '../pagination.js';
import {
  createImportPromotionService,
  PromotionFailure,
  type PromotionOperation,
} from './promotion.js';
import {
  readDraftRows,
  readDraft,
  readCandidates,
  readProposals,
  updateDraft,
} from './repository.js';
// tenancy-family: imports
import { createHmac, randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import { Value } from '@sinclair/typebox/value';
import type { SpacesService } from '../access/spaces.js';
import { type AssetDefinition, type AssetsService } from '../assets/service.js';
import type { AccountsService } from '../ledger/accounts.js';
import { readTagInContext } from '../ledger/tags.js';
import { readCategoryDirectionsInContext, type CategoriesService } from '../ledger/categories.js';
import { parseCanonicalQuantity } from '../ledger/opening-amount.js';
import type { DatabaseSchema } from '../database.js';
import { withTenantContext } from '../tenancy.js';
import type { ProblemCode } from '../http/problem.js';
import {
  precisionExcess,
  type ImportPrecision,
  type ImportCategoryIssue,
  proposalsFor,
  validateCandidate,
  type StagedCandidate,
  type ImportProposal,
} from './candidate.js';
import {
  ImportCreateSchema,
  ImportSessionSchema,
  type ImportSessionPlan,
  ImportDecisionSchema,
  type ImportFile,
  type ImportDecision,
  type ImportMetadata,
} from './contracts.js';

type Draft = Selectable<DatabaseSchema['import_drafts']>;
export type StageOperation =
  | {
      readonly kind: 'session_create';
      readonly checkCategoryTargets?: boolean;
      readonly plan: ImportSessionPlan;
      readonly key: string;
    }
  | { readonly kind: 'session_read'; readonly id: string }
  | {
      readonly kind: 'bulk_revise';
      readonly id: string;
      readonly decisions: readonly { proposal_id: string; decision: ImportDecision | null }[];
      readonly key: string;
      readonly etag: string | undefined;
    }
  | { readonly kind: 'list' }
  | { readonly kind: 'purge' }
  | {
      readonly kind: 'create';
      readonly files: readonly ImportFile[];
      readonly key: string;
      readonly sessionId?: string | undefined;
      readonly createdVia?: 'web' | 'mcp' | 'api' | 'unknown';
    }
  | { readonly kind: 'read'; readonly id: string }
  | { readonly kind: 'candidates' | 'proposals'; readonly id: string; readonly offset: number }
  | {
      readonly kind: 'append';
      readonly id: string;
      readonly offset: number;
      readonly candidates: readonly unknown[];
      readonly key: string;
      readonly etag: string | undefined;
    }
  | {
      readonly kind: 'revise';
      readonly id: string;
      readonly proposalId: string;
      readonly decision: ImportDecision | null;
      readonly key: string;
      readonly etag: string | undefined;
    }
  | {
      readonly kind: 'finalize' | 'cancel' | 'fail';
      readonly id: string;
      readonly key: string;
      readonly etag: string | undefined;
    };
export type StageData =
  | ImportMetadata
  | { readonly session_id: string; readonly expires_at: string }
  | (ImportMetadata & { readonly files: readonly ImportFile[] })
  | { readonly drafts: readonly ImportMetadata[] }
  | {
      readonly etag: string;
      readonly offset: number;
      readonly next_offset: number | null;
      readonly candidates: readonly StagedCandidate[];
    }
  | {
      readonly etag: string;
      readonly offset: number;
      readonly next_offset: number | null;
      readonly proposals: readonly (Omit<ImportProposal, 'decision'> & {
        readonly decision: ImportDecision | null;
      })[];
    };
export type StageOutcome =
  | { readonly ok: true; readonly data: StageData; readonly etag?: string }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: ProblemCode;
      readonly pointer?: string;
      readonly precision?: ImportPrecision;
      readonly categoryIssue?: ImportCategoryIssue;
    };
function failure(
  status: number,
  code: ProblemCode,
  pointer?: string,
  precision?: ImportPrecision,
): Extract<StageOutcome, { ok: false }> {
  return {
    ok: false,
    status,
    code,
    ...(pointer === undefined ? {} : { pointer }),
    ...(precision ? { precision } : {}),
  };
}
function categoryFailure(pointer: string, found: boolean): Extract<StageOutcome, { ok: false }> {
  return {
    ...failure(422, 'validation_failed', pointer),
    categoryIssue: found ? 'category_direction_mismatch' : 'category_not_found',
  };
}
// Only account legs become ledger atoms. Reporting quantities retain their
// original scale and are validated against the source at append time.
export function postingQuantityFailure(
  candidate: StagedCandidate,
  precisions: ReadonlyMap<string, number>,
): { precision?: ImportPrecision } | undefined {
  function check(
    field: 'source_quantity' | 'destination.quantity',
    currency: string,
    quantity: string,
  ) {
    const places = precisions.get(currency);
    if (places === undefined || parseCanonicalQuantity(quantity, places).ok) return undefined;
    const precision = precisionExcess(candidate, field, quantity, places);
    // An amount may exceed the atom storage bound even at a valid scale.
    return precision ? { precision } : {};
  }
  return (
    check('source_quantity', candidate.source_currency, candidate.source_quantity) ??
    (candidate.destination
      ? check(
          'destination.quantity',
          candidate.destination.currency,
          candidate.destination.quantity,
        )
      : undefined)
  );
}

export function draftTag(draft: Pick<Draft, 'id' | 'version'>): string {
  return `"import-${draft.id}-${String(draft.version)}"`;
}
function metadata(draft: Draft): ImportMetadata {
  return {
    id: draft.id,
    version: draft.version,
    etag: draftTag(draft),
    status: draft.status,
    candidate_count: draft.candidate_count,
    received_count: draft.received_count,
    proposal_count: draft.proposal_count,
    resolved_count: draft.resolved_count,
    expires_at: draft.expires_at.toISOString(),
    created_at: draft.created_at.toISOString(),
    created_via: draft.created_via,
    file_count: draft.files.length,
  };
}
type PromotionService = ReturnType<typeof createImportPromotionService>;
export interface ImportStagingService {
  readonly verifyInContext: (
    trx: Transaction<DatabaseSchema>,
    spaceId: string,
    results: readonly { result_id: string; operations_digest: string }[],
    version: string,
  ) => ReturnType<typeof verifyImportResults>;
  readonly promoteInContext: PromotionService['runInContext'];
  promote(
    actorId: string,
    spaceId: string,
    operation: PromotionOperation,
    deadline: number,
  ): ReturnType<PromotionService['runInContext']>;
  run(actorId: string, spaceId: string, operation: StageOperation): Promise<StageOutcome>;
  runInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    spaceId: string,
    operation: StageOperation,
  ): Promise<StageOutcome>;
}
export function createImportStagingService({
  db,
  masterKey,
  spaces,
  assets,
  accounts,
  categories,
}: {
  readonly db: Kysely<DatabaseSchema>;
  readonly masterKey: Buffer;
  readonly spaces: SpacesService;
  readonly assets: AssetsService;
  readonly accounts: AccountsService;
  readonly categories: CategoriesService;
}): ImportStagingService {
  function digest(purpose: string, value: unknown): string {
    return createHmac('sha256', masterKey)
      .update(JSON.stringify(['valtally/import-staging/v1', purpose, value]))
      .digest('hex');
  }
  async function decisionFailure(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    spaceId: string,
    proposals: readonly {
      readonly source: ImportProposal;
      readonly decision: ImportDecision | null;
    }[],
    candidates: readonly StagedCandidate[],
    context:
      | { kind: 'finalize'; unresolvedCategories: Set<string> }
      | { kind: 'revise'; pointerForCategory: (proposalId: string) => string },
  ): Promise<ReturnType<typeof failure> | undefined> {
    const pointer = context.kind === 'revise' ? '/decision' : undefined;
    const invalid = (precision?: ImportPrecision) =>
      failure(422, 'validation_failed', pointer, precision);
    const selectedAssets = new Map<string, AssetDefinition>();
    for (const item of proposals) {
      const decision = item.decision;
      if (decision === null) continue;
      if (
        !Value.Check(ImportDecisionSchema, decision) ||
        !decision.kind.endsWith(`_${item.source.kind}`) ||
        (item.source.warnings.length > 0 && !decision.confirm_warnings)
      )
        return invalid();
      if (decision.kind === 'new_asset') {
        selectedAssets.set(item.source.id, decision.definition);
      } else if (decision.kind === 'existing_asset') {
        const asset = await assets.readAsset(trx, { financialSpaceId: spaceId, id: decision.id });
        if (asset === undefined) return invalid();
        selectedAssets.set(item.source.id, asset);
      }
    }
    // These owner reads run after the staging lock/strong-version check in the
    // same tenant transaction. Existing Assets identity fields cannot be updated by the runtime;
    // later preview must recheck codes created after this draft revision.
    const inspected = await assets.inspectAssetDefinitions(trx, {
      financialSpaceId: spaceId,
      definitions: [...selectedAssets.values()],
    });
    if (!inspected.ok) return invalid();
    const existing = new Map(inspected.existing.map((asset) => [asset.code, asset]));
    const precisions = new Map(
      [...selectedAssets].map(([id, definition]) => [
        id,
        {
          places: definition.decimalPlaces,
          id: existing.get(definition.code)?.id ?? null,
          identity: definition.code,
        },
      ]),
    );
    for (const item of proposals) {
      const decision = item.decision;
      if (decision === null) continue;
      if (
        'name' in decision &&
        (decision.name.trim().length === 0 ||
          decision.name.includes('\u0000') ||
          /[\p{Cs}]/u.test(decision.name))
      )
        return invalid();
      if (decision.kind === 'existing_category') {
        const category = await categories.readInContext(trx, spaceId, decision.id);
        if (category?.direction !== item.source.direction) {
          if (context.kind === 'revise')
            return categoryFailure(context.pointerForCategory(item.source.id), !!category);
          // A pinned ID is only a proposed decision. Keep this draft editable and
          // never infer another category from a source label or a similar UUID.
          context.unresolvedCategories.add(item.source.id);
        }
      }
      if (decision.kind === 'existing_tag') {
        // Tag ownership is checked through Ledger's read interface below.
        if ((await readTagInContext(trx, spaceId, decision.id)) === undefined) return invalid();
      }
      if (item.source.kind !== 'account') continue;
      const precision = precisions.get(item.source.currency_proposal_id ?? '');
      if (precision === undefined) continue; // An unchosen currency keeps the whole plan unresolved.
      if (decision.kind === 'existing_account') {
        const account = await accounts.readInContext(trx, actorId, spaceId, decision.id);
        if (
          account === undefined ||
          precision.id === null ||
          account.assetPolicy.asset.id !== precision.id
        )
          return invalid();
      }
      if (decision.kind === 'existing_account' || decision.kind === 'new_account') {
        if (decision.opening.mode === 'amount') {
          const amount = parseCanonicalQuantity(decision.opening.quantity, precision.places);
          const date = new Date(`${decision.opening.effective_date}T00:00:00Z`);
          if (
            !amount.ok ||
            decision.opening.effective_date.startsWith('0000') ||
            !Number.isFinite(date.getTime()) ||
            date.toISOString().slice(0, 10) !== decision.opening.effective_date
          )
            return invalid();
        }
      }
    }
    const currencyPrecisions = new Map(
      proposals.flatMap((item) => {
        const precision = precisions.get(item.source.id);
        return item.source.kind === 'asset' && precision !== undefined
          ? [[item.source.source_name, precision.places] as const]
          : [];
      }),
    );
    const assetIdentities = new Map(
      proposals
        .filter((item) => item.source.kind === 'asset')
        .flatMap((item) => {
          const precision = precisions.get(item.source.id);
          return precision === undefined
            ? []
            : [[item.source.source_name, precision.identity] as const];
        }),
    );
    const accountDecisions = new Map(
      proposals
        .filter((item) => item.source.kind === 'account')
        .map((item) => [
          JSON.stringify([item.source.source_name, item.source.source_currency]),
          item.decision,
        ]),
    );
    for (const candidate of candidates) {
      if (candidate.destination !== null) {
        const sourceAsset = assetIdentities.get(candidate.source_currency),
          targetAsset = assetIdentities.get(candidate.destination.currency);
        if (
          sourceAsset !== undefined &&
          targetAsset !== undefined &&
          candidate.operation === 'fx_transfer' &&
          sourceAsset === targetAsset
        )
          return invalid();
        const source = accountDecisions.get(
          JSON.stringify([candidate.source_account, candidate.source_currency]),
        );
        const target = accountDecisions.get(
          JSON.stringify([candidate.destination.account, candidate.destination.currency]),
        );
        if (
          source?.kind === 'existing_account' &&
          target?.kind === 'existing_account' &&
          source.id === target.id
        )
          return invalid();
      }
      const problem = postingQuantityFailure(candidate, currencyPrecisions);
      if (problem) return invalid(problem.precision);
    }
    return undefined;
  }
  async function runInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    spaceId: string,
    operation: StageOperation,
  ): Promise<StageOutcome> {
    if (!(await spaces.isMember(trx, actorId, spaceId))) return failure(404, 'not_found');
    // Serialize the per-space draft cap and retention with all same-space staging work.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${spaceId}, hashtextextended('valtally/import-staging/v1',0)))`.execute(
      trx,
    );
    // Reads hide expired records without retained-data mutations. Cleanup remains
    // fail-closed before mutations and explicit purge, in the authenticated space.
    if (!['list', 'read', 'candidates', 'proposals', 'session_read'].includes(operation.kind)) {
      await trx
        .deleteFrom('import_drafts')
        .where('financial_space_id', '=', spaceId)
        .where('expires_at', '<=', sql<Date>`clock_timestamp()`)
        .execute();
      await trx
        .deleteFrom('import_sessions')
        .where('financial_space_id', '=', spaceId)
        .where('expires_at', '<=', sql<Date>`clock_timestamp()`)
        .execute();
    }
    if (operation.kind === 'session_create' || operation.kind === 'session_read') {
      if (operation.kind === 'session_read') {
        const session = await trx
          .selectFrom('import_sessions')
          .select(['id', 'expires_at'])
          .where('financial_space_id', '=', spaceId)
          .where('id', '=', operation.id)
          .where('expires_at', '>', sql<Date>`clock_timestamp()`)
          .executeTakeFirst();
        return session
          ? {
              ok: true,
              data: { session_id: session.id, expires_at: session.expires_at.toISOString() },
            }
          : failure(404, 'not_found');
      }
      if (
        !Value.Check(ImportSessionSchema, operation.plan) ||
        operation.plan.files.some(
          (file) => file.record_start !== undefined || file.source_row_count !== undefined,
        ) ||
        new Set(operation.plan.files.map((file) => file.file_sha256)).size !==
          operation.plan.files.length ||
        new Set(
          operation.plan.bindings.map((item) =>
            JSON.stringify([
              item.kind,
              item.source_name,
              item.source_currency ?? null,
              item.direction ?? null,
            ]),
          ),
        ).size !== operation.plan.bindings.length
      )
        return failure(422, 'validation_failed');
      const keyHash = digest('session-key', [spaceId, actorId, operation.key]);
      const requestDigest = digest('session-plan', operation.plan);
      const old = await trx
        .selectFrom('import_sessions')
        .selectAll()
        .where('financial_space_id', '=', spaceId)
        .where('actor_id', '=', actorId)
        .where('key_hash', '=', keyHash)
        .executeTakeFirst();
      if (old)
        return old.request_digest === requestDigest
          ? { ok: true, data: { session_id: old.id, expires_at: old.expires_at.toISOString() } }
          : failure(409, 'idempotency_conflict');
      // Replaying the same immutable plan must not depend on today's catalog.
      if (operation.checkCategoryTargets) {
        const directions = await readCategoryDirectionsInContext(
          trx,
          spaceId,
          operation.plan.bindings.filter((item) => item.kind === 'category').map((item) => item.id),
        );
        for (const [index, item] of operation.plan.bindings.entries()) {
          if (item.kind !== 'category') continue;
          const direction = directions.get(item.id);
          if (!direction || (item.direction != null && item.direction !== direction))
            return categoryFailure('/bindings/' + String(index) + '/id', !!direction);
        }
      }
      const count = await trx
        .selectFrom('import_sessions')
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .where('financial_space_id', '=', spaceId)
        .executeTakeFirstOrThrow();
      if (Number(count.count) >= 20) return failure(422, 'validation_failed');
      const session = await trx
        .insertInto('import_sessions')
        .values({
          id: randomUUID(),
          financial_space_id: spaceId,
          actor_id: actorId,
          key_hash: keyHash,
          request_digest: requestDigest,
          plan: JSON.stringify(operation.plan),
        })
        .returning(['id', 'expires_at'])
        .executeTakeFirstOrThrow();
      return {
        ok: true,
        data: { session_id: session.id, expires_at: session.expires_at.toISOString() },
      };
    }
    if (operation.kind === 'purge') return { ok: true, data: { drafts: [] } };
    if (operation.kind === 'list') {
      const rows = await readDraftRows(trx, spaceId);
      return { ok: true, data: { drafts: rows.map(metadata) } };
    }
    let keyHash = '';
    let requestDigest = '';
    if ('key' in operation) {
      if (!/^[\x21-\x7e]{1,128}$/.test(operation.key)) return failure(400, 'malformed_request');
      if (operation.kind !== 'create' && operation.etag === undefined)
        return failure(428, 'precondition_required');
      keyHash = digest('command-key', [spaceId, actorId, operation.key]);
      // Creation provenance is server metadata, not part of the caller's command.
      // Preserve replay identities for drafts created before provenance was recorded.
      const command =
        operation.kind === 'create'
          ? {
              kind: operation.kind,
              files: operation.files,
              key: operation.key,
              ...(operation.sessionId ? { sessionId: operation.sessionId } : {}),
            }
          : operation;
      requestDigest = digest('command', [spaceId, actorId, command]);
      const lock = await sql<{
        acquired: boolean;
      }>`SELECT pg_try_advisory_xact_lock(hashtextextended(${keyHash},0)) AS acquired`.execute(trx);
      if (lock.rows[0]?.acquired !== true) return failure(409, 'idempotency_in_progress');
      const old = await trx
        .selectFrom('import_draft_commands')
        .select(['request_digest', 'result'])
        .where('financial_space_id', '=', spaceId)
        .where('actor_id', '=', actorId)
        .where('key_hash', '=', keyHash)
        .executeTakeFirst();
      if (old !== undefined)
        return old.request_digest === requestDigest
          ? { ok: true, data: old.result, etag: old.result.etag }
          : failure(409, 'idempotency_conflict');
    }
    let draft: Draft;
    if (operation.kind === 'create') {
      if (
        !Value.Check(ImportCreateSchema, { files: operation.files }) ||
        operation.files.some(
          (file) => (file.adapter_version === undefined) !== (file.profile_sha256 === undefined),
        ) ||
        !validImportRanges(operation.files.map(importFileRange)) ||
        new Set(operation.files.map((file) => file.adapter_version)).size !== 1 ||
        operation.files.some((file, index) => file.file_handle !== `f${String(index + 1)}`) ||
        new Set(operation.files.map((file) => file.file_sha256)).size !== operation.files.length ||
        operation.files.reduce((sum, file) => sum + file.bytes, 0) > 16777216
      )
        return failure(422, 'validation_failed', '/files');
      const count = operation.files.reduce((sum, file) => sum + file.row_count, 0);
      if (count < 1 || count > 100000) return failure(422, 'validation_failed', '/files');
      if (operation.sessionId) {
        const session = await trx
          .selectFrom('import_sessions')
          .select('plan')
          .where('financial_space_id', '=', spaceId)
          .where('id', '=', operation.sessionId)
          .executeTakeFirst();
        if (!session) return failure(404, 'not_found');
        if (!sessionContainsFiles(session.plan, operation.files))
          return failure(422, 'validation_failed');
      }
      const active = await readDraftRows(trx, spaceId);
      if (active.length >= 20) return failure(422, 'validation_failed');
      draft = await trx
        .insertInto('import_drafts')
        .values({
          id: randomUUID(),
          financial_space_id: spaceId,
          created_via: operation.createdVia ?? 'unknown',
          session_id: operation.sessionId ?? null,
          files: JSON.stringify(operation.files),
          candidate_count: count,
          retained_bytes: Buffer.byteLength(JSON.stringify(operation.files)),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    } else {
      const found = await readDraft(trx, spaceId, operation.id);
      if (found === undefined) return failure(404, 'not_found');
      draft = found;
      if ('etag' in operation && operation.etag !== draftTag(draft))
        return failure(412, 'precondition_failed');
      if (operation.kind === 'read')
        return {
          ok: true,
          data: { ...metadata(draft), files: draft.files },
          etag: draftTag(draft),
        };
      if (operation.kind === 'candidates' || operation.kind === 'proposals') {
        if (
          !Number.isSafeInteger(operation.offset) ||
          operation.offset < 0 ||
          operation.offset >
            (operation.kind === 'candidates' ? draft.received_count : draft.proposal_count)
        )
          return failure(422, 'validation_failed', '/offset');
        if (operation.kind === 'candidates') {
          const rows = await readCandidates(trx, spaceId, draft.id, operation.offset, 200);
          const page = boundedPage(rows.map((row) => row.candidate));
          return {
            ok: true,
            etag: draftTag(draft),
            data: {
              etag: draftTag(draft),
              offset: operation.offset,
              next_offset:
                operation.offset + page.length < draft.received_count
                  ? operation.offset + page.length
                  : null,
              candidates: page,
            },
          };
        }
        const rows = await readProposals(trx, spaceId, draft.id, operation.offset, 200);
        const page = boundedPage(rows.map((row) => ({ ...row.source, decision: row.decision })));
        return {
          ok: true,
          etag: draftTag(draft),
          data: {
            etag: draftTag(draft),
            offset: operation.offset,
            next_offset:
              operation.offset + page.length < draft.proposal_count
                ? operation.offset + page.length
                : null,
            proposals: page,
          },
        };
      }
      if ('etag' in operation && draft.version >= 50000 && operation.kind !== 'cancel')
        return failure(422, 'validation_failed');
      if (operation.kind === 'append') {
        if (
          draft.status !== 'uploading' ||
          operation.offset !== draft.received_count ||
          operation.candidates.length < 1 ||
          operation.candidates.length > 200 ||
          draft.received_count + operation.candidates.length > draft.candidate_count
        )
          return failure(422, 'validation_failed', '/offset');
        const checked: StagedCandidate[] = [];
        for (const [index, input] of operation.candidates.entries()) {
          const outcome = validateCandidate(input);
          if (!outcome.ok)
            return failure(
              422,
              'validation_failed',
              `/candidates/${String(index)}`,
              outcome.precision,
            );
          let ordinal = operation.offset + index;
          let file: ImportFile | undefined;
          for (const candidateFile of draft.files) {
            if (ordinal < candidateFile.row_count) {
              file = candidateFile;
              break;
            }
            ordinal -= candidateFile.row_count;
          }
          if (
            file === undefined ||
            file.file_sha256 !== outcome.candidate.file_sha256 ||
            file.file_handle !== outcome.candidate.file_handle ||
            outcome.candidate.record !== ordinal + (file.record_start ?? 1)
          )
            return failure(422, 'validation_failed', `/candidates/${String(index)}`);
          checked.push(outcome.candidate);
        }
        const retained =
          draft.retained_bytes +
          checked.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row)), 0);
        if (retained > 67108864) return failure(422, 'validation_failed', '/candidates');
        await trx
          .insertInto('import_candidates')
          .values(
            checked.map((candidate, index) => ({
              financial_space_id: spaceId,
              draft_id: draft.id,
              ordinal: operation.offset + index,
              candidate: JSON.stringify(candidate),
            })),
          )
          .execute();
        draft = await updateDraft(trx, spaceId, draft.id, {
          received_count: draft.received_count + checked.length,
          retained_bytes: retained,
          version: draft.version + 1,
        });
      } else if (operation.kind === 'finalize') {
        if (draft.status !== 'uploading' || draft.received_count !== draft.candidate_count)
          return failure(422, 'validation_failed');
        const rows = await readCandidates(trx, spaceId, draft.id);
        const candidates = rows.map((row) => row.candidate);
        const proposals = proposalsFor(candidates);
        const session = draft.session_id
          ? await trx
              .selectFrom('import_sessions')
              .select('plan')
              .where('financial_space_id', '=', spaceId)
              .where('id', '=', draft.session_id)
              .executeTakeFirstOrThrow()
          : undefined;
        const unresolvedCategories = new Set<string>();
        const decisions = proposals.map((source) => ({
          source,
          decision: session ? sessionDecision(session.plan, source) : null,
        }));
        const problem = await decisionFailure(trx, actorId, spaceId, decisions, candidates, {
          kind: 'finalize',
          unresolvedCategories,
        });
        if (problem) return problem;
        for (const item of decisions) {
          if (!unresolvedCategories.has(item.source.id)) continue;
          // Session drafts contain at most 500 records. One shared proposal
          // resolves every occurrence with the same label and direction.
          const first = candidates.find(
            (row) =>
              row.category?.name === item.source.source_name &&
              row.category.direction === item.source.direction,
          );
          if (!first) return failure(422, 'validation_failed');
          item.source = {
            ...item.source,
            session_binding_issue: {
              code: 'invalid_category_id',
              file_handle: first.file_handle,
              record: first.record,
            },
          };
          item.decision = null;
        }
        const retained =
          draft.retained_bytes +
          decisions.reduce(
            (sum, item) =>
              sum + (item.decision ? Buffer.byteLength(JSON.stringify(item.decision)) : 0),
            0,
          ) +
          decisions.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item.source)), 0);
        if (
          proposals.length > 20000 ||
          retained > 67108864 ||
          decisions.some((item) => Buffer.byteLength(JSON.stringify(item.source)) > 49152)
        )
          return failure(422, 'validation_failed');
        for (let offset = 0; offset < proposals.length; offset += 200)
          await trx
            .insertInto('import_proposals')
            .values(
              decisions.slice(offset, offset + 200).map(({ source, decision }, index) => ({
                id: source.id,
                financial_space_id: spaceId,
                draft_id: draft.id,
                ordinal: offset + index,
                source: JSON.stringify(source),
                decision: decision === null ? null : JSON.stringify(decision),
              })),
            )
            .execute();
        draft = await updateDraft(trx, spaceId, draft.id, {
          status: decisions.every((item) => item.decision !== null) ? 'ready' : 'resolving',
          resolved_count: decisions.filter((item) => item.decision !== null).length,
          proposal_count: proposals.length,
          retained_bytes: retained,
          version: draft.version + 1,
        });
      } else if (operation.kind === 'revise' || operation.kind === 'bulk_revise') {
        if (!['resolving', 'ready'].includes(draft.status))
          return failure(422, 'validation_failed');
        const rows = await readProposals(trx, spaceId, draft.id);
        const changes =
          operation.kind === 'revise'
            ? [{ proposal_id: operation.proposalId, decision: operation.decision }]
            : operation.decisions;
        if (
          changes.length < 1 ||
          changes.length > 200 ||
          new Set(changes.map((item) => item.proposal_id)).size !== changes.length
        )
          return failure(422, 'validation_failed');
        if (changes.some((item) => !rows.some((row) => row.id === item.proposal_id)))
          return failure(404, 'not_found');
        const byId = new Map(changes.map((item) => [item.proposal_id, item.decision]));
        const next = rows.map((row) =>
          byId.has(row.id) ? { ...row, decision: byId.get(row.id)! } : row,
        );
        const candidates = await readCandidates(trx, spaceId, draft.id);
        const problem = await decisionFailure(
          trx,
          actorId,
          spaceId,
          next,
          candidates.map((row) => row.candidate),
          {
            kind: 'revise',
            pointerForCategory: (id) => {
              const index = changes.findIndex((change) => change.proposal_id === id);
              if (index < 0) return '/decision';
              return operation.kind === 'revise'
                ? '/decision/id'
                : `/decisions/${String(index)}/decision/id`;
            },
          },
        );
        if (problem) return problem;
        const bytes = (decision: ImportDecision | null) =>
          decision === null ? 0 : Buffer.byteLength(JSON.stringify(decision));
        const retained =
          draft.retained_bytes +
          next.reduce(
            (sum, row, index) => sum + bytes(row.decision) - bytes(rows[index]!.decision),
            0,
          );
        if (retained > 67108864) return failure(422, 'validation_failed', '/decisions');
        for (const change of changes)
          await trx
            .updateTable('import_proposals')
            .set({ decision: change.decision === null ? null : JSON.stringify(change.decision) })
            .where('financial_space_id', '=', spaceId)
            .where('draft_id', '=', draft.id)
            .where('id', '=', change.proposal_id)
            .execute();
        const resolved = next.filter((row) => row.decision !== null).length;
        draft = await updateDraft(trx, spaceId, draft.id, {
          status: resolved === next.length ? 'ready' : 'resolving',
          retained_bytes: retained,
          resolved_count: resolved,
          version: draft.version + 1,
        });
      } else {
        if (draft.status === 'cancelled') return failure(422, 'validation_failed');
        if (operation.kind === 'cancel') {
          await trx
            .deleteFrom('import_candidates')
            .where('financial_space_id', '=', spaceId)
            .where('draft_id', '=', draft.id)
            .execute();
          await trx
            .deleteFrom('import_proposals')
            .where('financial_space_id', '=', spaceId)
            .where('draft_id', '=', draft.id)
            .execute();
        }
        draft = await updateDraft(trx, spaceId, draft.id, {
          status: operation.kind === 'cancel' ? 'cancelled' : 'failed',
          version: draft.version + 1,
          ...(operation.kind === 'cancel'
            ? {
                files: '[]',
                received_count: 0,
                proposal_count: 0,
                resolved_count: 0,
                retained_bytes: 0,
              }
            : {}),
        });
      }
    }
    const result = metadata(draft);
    await trx
      .insertInto('import_draft_commands')
      .values({
        financial_space_id: spaceId,
        draft_id: draft.id,
        actor_id: actorId,
        key_hash: keyHash,
        request_digest: requestDigest,
        result: JSON.stringify(result),
      })
      .execute();
    return { ok: true, data: result, etag: result.etag };
  }
  const promotion = createImportPromotionService({
    db,
    masterKey,
    spaces,
    assets,
    accounts,
    categories,
  });
  return {
    promoteInContext: promotion.runInContext,
    verifyInContext: (trx, spaceId, results, version) =>
      verifyImportResults(trx, spaceId, assets, results, version),
    promote(actorId, spaceId, operation, deadline) {
      return withTenantContext(
        db,
        { actorId, financialSpaceId: spaceId, promotionDeadline: deadline },
        async (trx) => {
          const cleanup = await runInContext(trx, actorId, spaceId, { kind: 'purge' });
          if (!cleanup.ok) throw new PromotionFailure(cleanup.status, cleanup.code);
          return promotion.runInContext(trx, actorId, spaceId, operation, {
            mechanism: 'owner_session',
          });
        },
      );
    },
    runInContext,
    run(actorId, spaceId, operation) {
      return withTenantContext(db, { actorId, financialSpaceId: spaceId }, (trx) =>
        runInContext(trx, actorId, spaceId, operation),
      );
    },
  };
}
