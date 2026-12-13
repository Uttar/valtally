// tenancy-family: imports
import { Value } from '@sinclair/typebox/value';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { AssetsService, AssetIdentity, AssetDefinition } from '../assets/service.js';
import type { AccountsService } from '../ledger/accounts.js';
import type { CategoriesService } from '../ledger/categories.js';
import { readTagInContext } from '../ledger/tags.js';
import {
  prepareImportLedger,
  readImportLedgerState,
  type ImportLedgerEntry,
} from '../ledger/import-batch.js';
import { parseCanonicalQuantity, formatAtomicQuantity } from '../ledger/opening-amount.js';
import { ImportDecisionSchema, type ImportDecision, type ImportFile } from './contracts.js';
import { validateCandidate, type ImportProposal } from './candidate.js';
import {
  type ResolvedImportPlan,
  type ResolvedImportEntry,
  ImportApplicationError,
  validateImportPlanBounds,
} from './application.js';
import {
  addedImportFiles,
  importFileDigest,
  importFileRange,
  importAdapterVersion,
} from './identity.js';
import { resolveCsvImportIdentity } from './legacy-identity.js';
import { readProposals, readCandidates, readLinkedImportSources } from './repository.js';

function invalid(): never {
  throw new ImportApplicationError('validation_failed');
}
function absent(): never {
  throw new ImportApplicationError('not_found');
}
function conflict(): never {
  throw new ImportApplicationError('idempotency_conflict');
}
function get<T>(array: readonly T[], index: number): T {
  const item = array[index];
  if (item === undefined) invalid();
  return item;
}
function definition(asset: AssetIdentity): AssetDefinition {
  return {
    code: asset.code,
    kind: asset.kind,
    decimalPlaces: asset.decimalPlaces,
    displayPrecision: asset.displayPrecision,
    network: asset.network,
    contractAddress: asset.contractAddress,
  };
}

export async function resolveImportPlan(
  trx: Transaction<DatabaseSchema>,
  request: {
    readonly actorId: string;
    readonly spaceId: string;
    readonly draftId: string;
    readonly files: readonly ImportFile[];
    readonly localDate: string;
  },
  owners: {
    readonly assets: AssetsService;
    readonly accounts: AccountsService;
    readonly categories: CategoriesService;
  },
  masterKey: Buffer,
) {
  const { actorId, spaceId, draftId } = request;
  const adapterVersion = importAdapterVersion(request.files);
  const identity = await resolveCsvImportIdentity(trx, masterKey, spaceId, adapterVersion);
  const rows = await readProposals(trx, spaceId, draftId);
  const stored = await trx
    .selectFrom('import_resource_mappings')
    .selectAll()
    .where('financial_space_id', '=', spaceId)
    .execute();
  const mappings = new Map(stored.map((row) => [row.source_identity, row]));
  // Repeated rows share source labels. Cache only their existing keyed identities
  // within this resolution; derived keys are still erased by createImportIdentity.
  const labels = new Map<string, string>();
  const label = (
    source: Pick<ImportProposal, 'kind' | 'direction' | 'source_name' | 'source_currency'>,
  ) => {
    const parts = [source.kind, source.direction, source.source_name, source.source_currency];
    const key = JSON.stringify(parts);
    let value = labels.get(key);
    if (value === undefined) {
      value = identity('label', parts);
      labels.set(key, value);
    }
    return value;
  };
  const proposals = rows
    .map((row) => {
      const source = row.source;
      const decision = row.decision;
      if (
        decision === null ||
        !Value.Check(ImportDecisionSchema, decision) ||
        !decision.kind.endsWith(`_${source.kind}`) ||
        (source.warnings.length > 0 && !decision.confirm_warnings)
      )
        invalid();
      if (
        'name' in decision &&
        (decision.name.trim() === '' ||
          decision.name.includes('\u0000') ||
          /[\p{Cs}]/u.test(decision.name))
      )
        invalid();
      const sourceIdentity = label(source);
      const assumption = identity('assumption', decision);
      const previous = mappings.get(sourceIdentity);
      const reuse =
        previous !== undefined && 'id' in decision && decision.id === previous.resource_id;
      if (
        previous !== undefined &&
        (previous.resource_kind !== source.kind ||
          (previous.assumption_digest !== assumption && !reuse))
      )
        conflict();
      return {
        source,
        decision,
        sourceIdentity,
        assumption: reuse ? previous.assumption_digest : assumption,
        id: previous?.resource_id ?? ('id' in decision ? decision.id : undefined),
        index: -1,
      };
    })
    .sort((a, b) => a.sourceIdentity.localeCompare(b.sourceIdentity));
  const verifyAssumption = (item: (typeof proposals)[number], created: ImportDecision) => {
    // A created resource can later be selected by ID, but its original parameters
    // must still match. Keep the saved digest so historical plans retain their replay.
    if (
      identity('assumption', item.decision) !== item.assumption &&
      identity('assumption', created) !== item.assumption
    )
      conflict();
  };
  const files = [...request.files].sort((a, b) => a.file_sha256.localeCompare(b.file_sha256));
  if (new Set(files.map((file) => file.file_sha256)).size !== files.length) invalid();
  const manifest = files.map((file) => ({
    identity: identity('file', importFileDigest(file)),
    ...importFileRange(file),
  }));
  const sourceSet = identity(
    'set',
    [...manifest].sort((a, b) => a.identity.localeCompare(b.identity) || a.rows - b.rows),
  );
  const planDigest = identity('approved-plan', [
    sourceSet,
    proposals.map((item) => [item.sourceIdentity, item.assumption]),
  ]);
  const results = await trx
    .selectFrom('import_results')
    .select(['id', 'plan_digest', 'source_set_identity', 'file_manifest', 'entry_count'])
    .where('adapter_version', '=', adapterVersion)
    .where('financial_space_id', '=', spaceId)
    .execute();
  const replay = results.find((row) => row.source_set_identity === sourceSet);
  if (replay !== undefined && replay.plan_digest !== planDigest) conflict();
  let added: Set<string>;
  try {
    // Exact historical sets retain their original result even after later additions.
    // Continuity constrains a new set, never an already committed unchanged plan.
    added =
      replay === undefined
        ? addedImportFiles(
            manifest,
            results.map((row) => row.file_manifest),
          )
        : new Set<string>();
  } catch {
    conflict();
  }
  const assetDefinitions: AssetDefinition[] = [];
  const assetViews: AssetIdentity[] = [];
  const assetProposalIndex = new Map<string, number>();
  for (const item of proposals.filter((item) => item.source.kind === 'asset')) {
    const { decision } = item;
    const existing =
      item.id === undefined
        ? undefined
        : await owners.assets.readAsset(trx, { financialSpaceId: spaceId, id: item.id });
    if (item.id !== undefined && existing === undefined) absent();
    const selected =
      decision.kind === 'new_asset'
        ? decision.definition
        : existing === undefined
          ? invalid()
          : definition(existing);
    if (
      existing !== undefined &&
      identity('asset', definition(existing)) !== identity('asset', selected)
    )
      invalid();
    verifyAssumption(item, {
      kind: 'new_asset',
      definition: selected,
      confirm_warnings: decision.confirm_warnings,
    });
    const inspection = await owners.assets.inspectAssetDefinitions(trx, {
      financialSpaceId: spaceId,
      definitions: [...assetDefinitions, selected],
    });
    if (!inspection.ok) invalid();
    const actual = existing ?? inspection.existing.find((asset) => asset.code === selected.code);
    item.index = assetDefinitions.length;
    assetProposalIndex.set(item.source.id, item.index);
    assetDefinitions.push(selected);
    // Proposed references are stable within this plan and never treated as persisted IDs.
    assetViews.push(actual ?? { id: `proposed-asset-${selected.code}`, ...selected });
  }
  const accounts: ResolvedImportPlan['accounts'][number][] = [];
  const categories: ResolvedImportPlan['categories'][number][] = [];
  const tags: string[] = [];
  const tagIds: (string | null)[] = [];
  const openings: ResolvedImportEntry[] = [];
  const versions: unknown[] = [];
  const userViews = new Map<
    string,
    { id: string; version: number; asset_id: string; accounting_role: 'asset' | 'liability' }
  >();
  const categoryViews = new Map<
    string,
    { id: string; version: number; direction: 'expense' | 'income' }
  >();
  for (const item of proposals) {
    const { source, decision } = item;
    if (source.kind === 'account') {
      const asset = assetProposalIndex.get(source.currency_proposal_id ?? '');
      if (
        asset === undefined ||
        (decision.kind !== 'new_account' && decision.kind !== 'existing_account')
      )
        invalid();
      const existing =
        item.id === undefined
          ? undefined
          : await owners.accounts.readInContext(trx, actorId, spaceId, item.id);
      if (item.id !== undefined && existing === undefined) absent();
      const view = get(assetViews, asset);
      if (
        existing !== undefined &&
        (existing.assetPolicy.asset.id !== view.id ||
          (decision.kind === 'new_account' && existing.accountingRole !== decision.role))
      )
        invalid();
      const role = decision.kind === 'new_account' ? decision.role : existing?.accountingRole;
      if (role !== 'asset' && role !== 'liability') invalid();
      verifyAssumption(item, {
        kind: 'new_account',
        name: decision.kind === 'new_account' ? decision.name : existing!.name,
        role,
        opening: decision.opening,
        confirm_warnings: decision.confirm_warnings,
      });
      item.index = accounts.length;
      const account = {
        name: decision.kind === 'new_account' ? decision.name : existing!.name,
        role,
        asset,
        sourceIdentity: item.sourceIdentity,
        ...(existing === undefined ? {} : { id: existing.id, version: existing.version }),
      };
      accounts.push(account);
      const id = existing?.id ?? `proposed-account-${String(item.index)}`;
      userViews.set(id, {
        id,
        version: existing?.version ?? 1,
        asset_id: view.id,
        accounting_role: role,
      });
      versions.push(existing ?? account);
      if (decision.opening.mode === 'amount') {
        const parsed = parseCanonicalQuantity(decision.opening.quantity, view.decimalPlaces);
        if (
          !parsed.ok ||
          decision.opening.effective_date > request.localDate ||
          !/^\d{4}-\d{2}-\d{2}$/.test(decision.opening.effective_date) ||
          !Number.isFinite(Date.parse(decision.opening.effective_date)) ||
          new Date(decision.opening.effective_date).toISOString().slice(0, 10) !==
            decision.opening.effective_date ||
          decision.opening.effective_date.startsWith('0000')
        )
          invalid();
        if (parsed.atoms !== 0n)
          openings.push({
            kind: 'opening',
            account: item.index,
            quantity: decision.opening.quantity,
            effectiveDate: decision.opening.effective_date,
            source: { openingAccount: item.index },
          });
      }
    } else if (source.kind === 'category') {
      if (decision.kind !== 'new_category' && decision.kind !== 'existing_category') invalid();
      const existing =
        item.id === undefined
          ? undefined
          : await owners.categories.readInContext(trx, spaceId, item.id);
      if (item.id !== undefined && existing === undefined) absent();
      if (
        source.direction === null ||
        (existing !== undefined && existing.direction !== source.direction)
      )
        invalid();
      verifyAssumption(item, {
        kind: 'new_category',
        name: decision.kind === 'new_category' ? decision.name : existing!.name,
        confirm_warnings: decision.confirm_warnings,
      });
      item.index = categories.length;
      categories.push({
        name: decision.kind === 'new_category' ? decision.name : existing!.name,
        direction: source.direction,
        ...(existing === undefined ? {} : { id: existing.id, version: existing.version }),
      });
      const id = existing?.id ?? `proposed-category-${String(item.index)}`;
      categoryViews.set(id, { id, version: existing?.version ?? 1, direction: source.direction });
      versions.push(existing ?? categories[item.index]);
    } else if (source.kind === 'tag') {
      if (decision.kind !== 'new_tag' && decision.kind !== 'existing_tag') invalid();
      const existing =
        item.id === undefined ? undefined : await readTagInContext(trx, spaceId, item.id);
      if (item.id !== undefined && existing === undefined) absent();
      verifyAssumption(item, {
        kind: 'new_tag',
        name: decision.kind === 'new_tag' ? decision.name : existing!.name,
        confirm_warnings: decision.confirm_warnings,
      });
      item.index = tags.length;
      tags.push(decision.kind === 'new_tag' ? decision.name : existing!.name);
      tagIds.push(existing?.id ?? null);
      versions.push(existing ?? tags[item.index]);
    }
  }
  const newNames = tags.filter((_, index) => tagIds[index] === null);
  if (new Set(newNames).size !== newNames.length) invalid();
  const byLabel = new Map(proposals.map((item) => [item.sourceIdentity, item]));
  const find = (
    kind: ImportProposal['kind'],
    name: string,
    currency: string | null = null,
    direction: 'expense' | 'income' | null = null,
  ) => {
    const item = byLabel.get(
      label({ kind, source_name: name, source_currency: currency, direction }),
    );
    if (item === undefined || item.index < 0) invalid();
    return item.index;
  };
  const candidates = (await readCandidates(trx, spaceId, draftId))
    .map((row) => {
      const checked = validateCandidate(row.candidate);
      if (!checked.ok) invalid();
      return checked.candidate;
    })
    .sort((a, b) => a.file_sha256.localeCompare(b.file_sha256) || a.record - b.record);
  const entries: ResolvedImportEntry[] = [...openings];
  const seen = new Set<string>();
  let warningCount = 0;
  for (const candidate of candidates) {
    const file = files.findIndex(
      (file) =>
        file.file_sha256 === candidate.file_sha256 && file.file_handle === candidate.file_handle,
    );
    if (file < 0) invalid();
    const sourceFile = get(files, file);
    const start = sourceFile.record_start ?? 1;
    if (candidate.record < start || candidate.record >= start + sourceFile.row_count) invalid();
    const key = `${String(file)}/${String(candidate.record)}`;
    if (seen.has(key)) invalid();
    seen.add(key);
    warningCount += candidate.warnings.length;
    const base = {
      account: find('account', candidate.source_account, candidate.source_currency),
      quantity: candidate.source_quantity,
      ...(candidate.merchant === undefined ? {} : { merchant: candidate.merchant }),
      comment: candidate.comment,
      effectiveDate: candidate.effective_date,
      source: { file, ordinal: candidate.record },
      ...(candidate.tag === null ? {} : { tag: find('tag', candidate.tag) }),
    };
    entries.push(
      candidate.category === null
        ? {
            ...base,
            kind: 'transfer',
            destinationAccount: find(
              'account',
              candidate.destination!.account,
              candidate.destination!.currency,
            ),
            destinationQuantity: candidate.destination!.quantity,
          }
        : {
            ...base,
            kind: candidate.category.direction,
            category: find('category', candidate.category.name, null, candidate.category.direction),
          },
    );
  }
  if (candidates.length !== files.reduce((sum, file) => sum + file.row_count, 0)) invalid();
  const plan: ResolvedImportPlan = {
    ...(adapterVersion === 'easyfinance-csv.v1' ? {} : { adapterVersion }),
    assets: assetDefinitions,
    accounts,
    categories,
    tags,
    existingTagIds: tagIds,
    files: files.map((file) => ({ digest: importFileDigest(file), ...importFileRange(file) })),
    entries,
  };
  validateImportPlanBounds(plan);
  const openingIdentities = entries.map((entry) => {
    if ('file' in entry.source) return null;
    const account = get(accounts, entry.account);
    return identity('opening', [
      account.sourceIdentity,
      get(assetDefinitions, account.asset),
      entry.quantity,
      entry.effectiveDate,
    ]);
  });
  const linked = await readLinkedImportSources(
    trx,
    spaceId,
    openingIdentities.filter((id): id is string => id !== null),
  );
  const selected = entries.filter((entry, index) => {
    if ('file' in entry.source) return added.has(get(manifest, entry.source.file).identity);
    return !linked.has(openingIdentities[index]!);
  });
  const state = await readImportLedgerState(trx, spaceId);
  const ledgerEntries = (items: readonly ResolvedImportEntry[]): ImportLedgerEntry[] =>
    items.map((entry) => {
      const account = get(accounts, entry.account);
      const common = {
        accountId: account.id ?? `proposed-account-${String(entry.account)}`,
        accountVersion: account.version ?? 1,
        assetId: get(assetViews, account.asset).id,
        quantity: entry.quantity,
        effectiveDate: entry.effectiveDate,
        ...(entry.merchant === undefined ? {} : { merchant: entry.merchant }),
        ...(entry.comment === undefined ? {} : { comment: entry.comment }),
      };
      if (entry.kind === 'opening') return { ...common, kind: 'opening' };
      if (entry.kind !== 'transfer') {
        const category = get(categories, entry.category);
        return {
          ...common,
          kind: entry.kind,
          categoryId: category.id ?? `proposed-category-${String(entry.category)}`,
          categoryVersion: category.version ?? 1,
        };
      }
      const destination = get(accounts, entry.destinationAccount);
      return {
        ...common,
        kind: 'transfer',
        destinationAccountId:
          destination.id ?? `proposed-account-${String(entry.destinationAccount)}`,
        destinationAccountVersion: destination.version ?? 1,
        destinationAssetId: get(assetViews, destination.asset).id,
        destinationQuantity: entry.destinationQuantity,
      };
    });
  const assetsMap = new Map(assetViews.map((asset) => [asset.id, asset]));
  // Validate the entire approved history, including already imported occurrences.
  prepareImportLedger(
    ledgerEntries(entries),
    userViews,
    assetsMap,
    categoryViews,
    [],
    request.localDate,
  );
  const prepared = prepareImportLedger(
    ledgerEntries(selected),
    userViews,
    assetsMap,
    categoryViews,
    state.openings,
    request.localDate,
  );
  return {
    plan,
    planDigest,
    sourceSet,
    proposals,
    replay,
    ledgerVersion: state.ledgerVersion,
    resourceDigest: identity('resources', [assetViews, versions, state.ledgerVersion]),
    warningCount,
    consequences: prepared.prepared.map((item, index) => ({
      index,
      kind: item.entry.kind,
      merchant: item.entry.merchant ?? null,
      comment: item.entry.comment ?? null,
      effective_date: item.entry.effectiveDate,
      postings: item.legs.map((leg) => ({
        account: leg.account,
        system: leg.system,
        asset_id: leg.assetId,
        quantity_atoms: String(leg.quantity),
        quantity: formatAtomicQuantity(leg.quantity, assetsMap.get(leg.assetId)!.decimalPlaces),
        asset_code: assetsMap.get(leg.assetId)!.code,
        account_name: leg.system
          ? null
          : accounts.find(
              (account, index) =>
                (account.id ?? `proposed-account-${String(index)}`) === leg.account,
            )!.name,
      })),
      execution:
        item.execution.execution_source_asset_id == null
          ? {}
          : {
              execution_source_asset_id: item.execution.execution_source_asset_id,
              execution_source_quantity: item.execution.execution_source_quantity!,
              execution_destination_asset_id: item.execution.execution_destination_asset_id!,
              execution_destination_quantity: item.execution.execution_destination_quantity!,
              execution_rate_numerator: item.execution.execution_rate_numerator!,
              execution_rate_denominator: item.execution.execution_rate_denominator!,
            },
    })),
  };
}
