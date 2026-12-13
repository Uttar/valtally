# Working on Valtally

This repository owns the self-hosted product, public API/PWA, MCP/helper, migrations,
extension contracts and generic deployment/demo tools. Hosted implementations and
real environments consume pinned artifacts in their own repos. No sibling source,
submodules or shared `node_modules`.

## Start

Use one writer for the task. Start new work in an isolated task branch/worktree
from fetched `origin/main`, or resume the task's existing worktree. Preserve unpublished commits, user edits and retained
services/data. Inspect the real origin, obtain its destination if missing and
configure `push.autoSetupRemote`.
Before a nontrivial edit state a short English contract covering outcome, scope,
invariants and checks. Continue authorized work directly. Read the relevant
[nested guidance and contracts](docs/README.md). For structural questions follow
the [CodeGraph workflow](docs/engineering/developer-tools.md); use scoped `rg`
when unavailable. Write engineering sources in English. For UI changes follow
[web rules](apps/web/AGENTS.md) and [i18n](docs/engineering/internationalization.md).

## Product boundaries

- Only Ledger creates postings. Modules write their own tables. Introduce space
  rows with non-null `financial_space_id`, composite ownership/FKs, transaction
  context and forced RLS. Update the tenancy registry.
- Use exact decimal strings at boundaries and integer atoms in storage. Preserve
  balanced immutable revisions, current non-deleted financial effects, and atomic
  domain/result/idempotency/audit/outbox writes. See [domain invariants](docs/architecture/invariants.md).
- Synchronize API, OpenAPI, generated clients/validators, MCP and installed skills.
  Regenerate from owners. Preserve public compatibility and installed-data migrations.
- Use synthetic data. Keep credentials, receipts and real financial payloads out
  of engineering prompts, Git, fixtures, logs and evidence. Check ownership and
  active use before cleaning disposable task resources.

## Qualification and review

Use Node 24, pnpm 11.28.13 and an independent `pnpm install --frozen-lockfile`.
Commit, run only `scripts/verify.sh smoke` (120 seconds), then inspect status.
The 30-second GitHub CI profile is separate. Extended checks require an explicit
request. Reuse evidence only for the same commit and environment.
[Verification details](docs/engineering/delivery-quality.md).

Financial, security, migration, public-contract and verification/review-policy
changes require one independent read-only reviewer. Otherwise review your diff.
Use the [review protocol](docs/engineering/agent-review.md) for impact, handoff
and correction rules. [Host continuity](docs/engineering/agent-development.md)
covers local records and BB/Codex storage.

## Deliver through a PR

Requested development authorizes ordinary task-branch pushes and one PR to `main` on
the configured GitHub origin. Update the same PR and attach it to the chat when
supported. A draft may expose a frozen candidate for pending native review.

Follow the [PR template](.github/PULL_REQUEST_TEMPLATE.md). GitHub shows the head,
diff and CI; keep exact local evidence in the handoff. Leave the PR open. Merge
only through GitHub on explicit instruction. Auto-merge needs its own request.
Never integrate task commits into local `main` or push remote `main`. After an
authorized merge use `pull --ff-only` on clean main; preserve dirty/divergent work.

Obtain separate authority for repository/settings changes, publication/releases,
deployment, cloud/IAM, secrets, new trust boundaries, public breaks and destructive
retained-data actions. Justify new production dependencies with alternatives,
footprint, license, security, cost and removal path; stop for unapproved capabilities.
Existing-range patches need focused delta review, frozen install and smoke.
