import type { ImportProposal } from './candidate.js';
import type { ImportDecision, ImportFile, ImportSessionPlan } from './contracts.js';

export function sessionContainsFiles(
  plan: ImportSessionPlan,
  files: readonly ImportFile[],
): boolean {
  return files.every(
    (file) =>
      file.record_start !== undefined &&
      file.source_row_count !== undefined &&
      plan.files.some(
        (source) =>
          source.file_sha256 === file.file_sha256 &&
          source.bytes === file.bytes &&
          source.row_count === file.source_row_count &&
          source.adapter_version === file.adapter_version &&
          source.profile_sha256 === file.profile_sha256,
      ),
  );
}
export function sessionDecision(
  plan: ImportSessionPlan,
  proposal: ImportProposal,
): ImportDecision | null {
  const matches = plan.bindings.filter(
    (item) =>
      item.kind === proposal.kind &&
      item.source_name === proposal.source_name &&
      (item.source_currency ?? null) === proposal.source_currency &&
      (item.direction ?? null) === proposal.direction,
  );
  const chosen = matches[0];
  if (matches.length !== 1 || !chosen) return null;
  // A known exact account/asset mapping resolves the currency inference introduced
  // by splitting a source into ranges. Conflicting currencies still need approval.
  const knownCurrency =
    proposal.kind === 'account' &&
    plan.bindings.some(
      (item) => item.kind === 'asset' && item.source_name === proposal.source_currency,
    );
  if (
    !proposal.warnings.every(
      (code) =>
        plan.accepted_warnings.includes(code) ||
        (code === 'destination_only_currency' && knownCurrency),
    )
  )
    return null;
  return {
    kind: `existing_${chosen.kind}`,
    id: chosen.id,
    confirm_warnings: true,
    ...(chosen.kind === 'account' ? { opening: { mode: 'none' } } : {}),
  } as ImportDecision;
}
