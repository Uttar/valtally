# Verification

## Task qualification

Use Node 24, pnpm 11.28.13 and `pnpm install --frozen-lockfile` once per checkout.
`scripts/verify.sh`, `scripts/verify.sh smoke` and `pnpm test:smoke` select the same
local profile. Setup is separate from its **120-second** deadline. Smoke never
installs dependencies, downloads packages or starts Docker. Missing prerequisites
fail promptly; TERM at 118 seconds and process-group KILL by 120 yield exit 124.
Never increase the deadline or weaken assertions to obtain a pass.

Smoke runs selection/inventory/failure/cleanup regressions, root/server/agent/web
TypeScript, in-process HTTP admission/schema checks and the existing bounded Vitest
allowlist for exact finance, imports, credentials and UI primitives. Do not silently
broaden it to all unit tests. It does not establish PostgreSQL/RLS, browser/a11y,
generated-artifact parity, images, provider behavior or current vulnerability status.

Commit the final candidate, run smoke, inspect Git status and record head/environment,
exit, elapsed time and deferred coverage in one handoff. Reuse identical-commit evidence
in the same environment. Material corrections need updated evidence. Follow
[review](agent-review.md) at existing risk boundaries, then open/update the task PR;
leave merging to a separate owner instruction. A draft may expose pending native review.

## Profiles

| Invocation | Purpose |
| --- | --- |
| `scripts/verify.sh smoke` | Local task qualification, 120 seconds |
| `scripts/verify.sh github-ci` | Automatic push/PR CI only, 30 seconds; never substitutes for local smoke |
| `scripts/verify.sh --since <revision>` | Always smoke, including dirty/mixed ranges or missing history |
| `scripts/verify.sh --list [selection]` | Inspect selection without setup or Docker |
| `scripts/verify.sh --full` | Explicitly requested extended checks, ending in clean-tree |
| Named gates such as `integration browser` | Only when separately requested |

[verification-gates.json](verification-gates.json) is the inventory. The remote
profile checks executable financial and interface MCP coverage, fast finance/PAT/import/precondition primitives and verifier
regressions, without TypeScript, complete HTTP/OAuth boot, subprocess relay, browser,
database, build or scans. Its existing supervisor preserves failure/deadline/cleanup
semantics. GitHub's job timeout includes setup; the test worker itself has 30 seconds.
The manual full workflow is never dispatched automatically during ordinary work.

Existing-range dependency patches need a focused delta review, frozen install and
smoke. New production dependencies need the rationale in AGENTS.md. Scans and extended
tests run separately on request; old successful scans are not current evidence.

## Extended-verifier safeguards


The smoke-only policy changes when extended gates run, not the safeguards inside
them. During an explicitly requested extended run, existing negative, mutation,
cleanup and isolation checks remain active. The following protections describe
the Docker-based extended verifier, not the local smoke worker.

- Each invocation uses an attributable `VALTALLY_VERIFY_RUN_ID` plus unpredictable
  identities. It proves absence before claiming Docker resources, tracks ownership,
  and cleans only its exact resources. An existing Compose project, port, image,
  volume or dataset is never a disposable test boundary. Publish only on an
  automatically assigned loopback port. Preserve the first failing exit status
  while attempting all owned-resource and private-path cleanup.
- Disposable credentials are generated per run, never inherited or printed. The
  canonical 32-byte app key is independent of database passwords. Git metadata is
  masked from every verifier container that mounts the repository. No container
  receives the Docker socket. Register private allocations before fallible mutation.
- The supply-chain gate captures the exact committed tree with Git replacement
  objects disabled and verifies blob contents, types and modes in a private source
  capsule. It does not scan an ambient working tree or trust archive attributes.
- Trivy and build inputs remain digest-pinned. Scanner-data prefetch has no source
  mount; source-bearing scans have no network. Empty explicit config/ignore files
  prevent ambient scanner policy. A private real-scanner canary proves secret
  detection, and strict schema/artifact/coverage validation fails closed.
- Scan the source filesystem and saved release image. The release image probe proves
  npm, npx, Corepack and inherited Yarn are absent; independent mutations prove that
  the probe rejects reintroduced shims rather than accepting a runtime error.
- **Blocking policy is unchanged:** scanner errors, fixed HIGH/CRITICAL findings and
  any secret without an exact measured exception fail. Unfixed advisories retain
  their existing nonblocking treatment; they are not silently relabeled as fixed.
- Image-only false-positive exceptions match exact detector/category/severity,
  generated path/line and matched-material fingerprint. Unmatched findings and stale
  exceptions fail. No detector or vulnerability rule is disabled. Changing scanner
  scope, severity, secret exceptions or unfixed treatment needs owner approval and
  independent security review with current evidence.
- Raw scanner output, inventories and saved images remain private, are never echoed,
  and are removed after sanitized summaries. Output contains only approved totals
  and vulnerability or secret-location metadata, never matches, credentials or
  financial bodies. Failed cleanup fails verification. Localization fixtures likewise
  preserve pre-existing/unexpected content and remove only their owned paths.


## Optional diagnostics

On explicit request, `pnpm diagnose:read-cost` runs the 120-second PostgreSQL 17
[read-cost diagnostic](read-cost-regressions.md) in its own loopback-only container.
The guide owns fixture sizes, plan budgets, evidence retention and coverage limits.

`delivery-baseline.json`, `delivery-exceptions.json`, `delivery-metric-scope.json`
and `evals/agent/*` remain inputs to optional diagnostics and their regression tests.
In a single-commit snapshot the seed retains the scenarios, outcomes and graders.
The optional `agent-eval` Git replay requires the original history and stops before
emitting a manifest when that history is absent. The archived results describe the
original evaluation. They do not certify a replay in this checkout.

Historical measurements are not mandatory growth limits or evidence of current
agent effectiveness. Do not create policy epochs or update historical chains just to
complete a product change. Source [dependency notes](dependencies.md) are retained
for the existing reproducibility gate; no verification gate is removed by doc cleanup.
