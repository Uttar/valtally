# Exact Ledger Read Projections Implementation Plan

> Historical plan for PR #24. Its task-specific approvals applied to that run only.
> Use the [projection contract](../../engineering/ledger-read-projections.md) for current behavior.

> **For agentic workers:** Use superpowers:executing-plans. One writer; the repository's one independent financial reviewer checks the frozen final candidate and corrections.

**Goal:** Remove repeated historical aggregation from ready balances, simple journal summaries and supported reports, while preserving exact finances and canonical fallback.
**Architecture:** Three tenant-owned PostgreSQL projection tables. Ledger maintains old/new contribution deltas atomically under its existing exclusive lock and publishes readiness at outer transaction finalization. Reads validate the financial version in the statement that reads totals; unsupported selectors retain canonical queries.
**Tech Stack:** Existing TypeScript/Kysely/PostgreSQL17; no dependencies.
**Spec:** docs/engineering/ledger-read-projections.md (owner approved in this chat).

## Global Constraints

- Integer atoms; immutable current posted revisions remain authoritative. Preserve receipt, membership, audit/outbox, quota, replay and whole-command rollback semantics.
- FORCE RLS, composite tenant FKs, runtime privileges and complete tenancy registry from introduction. No BYPASSRLS or new role.
- `VALTALLY_LEDGER_READ_PROJECTIONS=enabled|disabled`, default enabled. Unknown value refuses startup/configuration; disabled uses canonical reads and skips maintenance.
- Empty additive migration; existing unprepared spaces use fallback. Preparation lock wait <=1 second, whole rebuild/equivalence work budget5seconds with cancellation/rollback/release acknowledgment. Never automatic budget expansion.
- Component capacity gate:100actors,211263monthly-entry clones, actual workflows/personas,333ms pause, PG1CPU/2GiB/app separateCPU; <=30sread-onlywarmup+5minmeasurement, >=300HTTPRPS,p95<=500ms,p99<=2s,actionp95<=5s/p99<=10s,zeroerrors/exact100reconciliation. Separate offered100/200/300/400RPS5min each; track unmet sends. Production realistic100users is separate and requires full30minhold and10minrecovery with existing guards.
- Existing task branch/PR24; ordinary publication only, no merge. Production update/load already authorized. Pinned SaaS/infra artifacts, backup/migration/readiness/rollback compatibility required before deployment.
- Task qualification only smoke<=120s; explicitly requested financial/tenant/query-cost/local-load tests supplement it. No unrelated suite expansion.

## Review Focus

1. Version reservation precedes writer chunks: capture original financial version at first exclusive lock; never initialize over historical state.
2. Same entry corrected twice in one outer command: subtract immediate predecessors and telescope deltas; no replay double application.
3. Metadata changes without financialVersion change: eligibility, names, category paths, archived accounts and ownership must resolve current metadata.
4. Nullable categories, split allocations, FX principal and transfer fees: reuse canonical contribution calculation and retain exact row-presence semantics for zero totals.
5. Preparation timeout/cancellation or disabled period: never publish partial/stale state; await rollback/lock release, resume safely and preserve canonical fallback.

---

### Task 1: Projection schema, canonical contributions and preparation
**Files:** Create migrations/0047_ledger_read_projections.sql under apps/server; ledger/read-projections.ts and ledger/projection-contributions.ts; extend database.ts, tenancy registry and integration/ledger-read-projections.test.ts.
**Interfaces:** `projectionReady(trx,spaceId)` returns a SQL boolean correlated with ledger_versions; `prepareLedgerReadProjection(db,{actorId,financialSpaceId})` returns prepared/deferred, never amounts. Canonical contribution queries accept bounded revision IDs or explicit full-space preparation; aggregate account/day and account/asset/day/category/flow-kind with exact quantities and row counts.
- [ ] Write real-PG tests: migration/RLS runtime and dispatcher denial; exact small hand-derived opening/income/expense/transfer-fee totals; old history stays fallback; preparation succeeds and is resumable; failed/cancelled preparation publishes nothing. Run RED (missing projection behavior).
- [ ] Add three additive tables, composite FKs/FORCE RLS/grants, typed schema; factor canonical allocation/fee query owner reused by report source and reconstruction (no duplicated money math).
- [ ] Implement bounded-scope preparation under tenant owner context/exclusive Ledger lock with <=1s lock wait and5s whole work deadline, rollback/release before deferred result; compare exact independently aggregated canonical totals before ready publication.
- [ ] Run target real-PG tests GREEN; record output and commit.

### Task 2: Atomic writer maintenance and finalization
**Files:** ledger/read-projections.ts, journal.ts, writer.ts, operation-quota.ts, tenancy.ts; integration/ledger-read-projections.test.ts and financial regressions.
**Interfaces:** `beginProjectionWrite(trx,spaceId)` captures baseline before any version allocation; `captureProjectionPredecessors(trx,spaceId,drafts)` / `applyProjectionDrafts` maintain exact contribution changes; `finalizeLedgerReadProjections(trx)` publishes once before final quota check. Projection operation count remains exact current posted non-opening usage.
- [ ] Write failing tests for new empty space, preexisting unready space, reserved multi-chunk versions, create/edit/delete/restore/repeated correction, import replay, quota expiry/last-slot, rollback after maintenance and disabled->enabled invalidation. Literal financial results plus canonical equivalence.
- [ ] Capture baseline at first exclusive lock, initialize only genuinely empty history, subtract predecessor contributions before canonical write/add current after, bounded deterministic upserts, finalize once at outer tenant transaction. Same transaction includes all audit/outbox/idempotency work; read before finalize falls back. Reuse ready operation count for quota only when version exact.
- [ ] Run target regression group GREEN; record and commit.

### Task 3: Version-guarded fast balances, summaries and reports
**Files:** ledger/account-balances.ts, journal.ts, workspace.ts, reports.ts, read-projections.ts; integration/read-cost.test.ts and projection tests.
**Interfaces:** Projection relation builders expose the canonical aliases/columns consumed by aggregation; every SQL fast read guards exact format/financialVersion; canonical path remains available for unsupported predicates and missing/stale state.
- [ ] Add failing 1k/10k/100k regressions proving ready reads avoid canonical historical work. Cover same-statement version, empty/archived/liability accounts, owner/account/date/asset selections, split/uncategorized/category-path flows, zero-sum row presence, FX/fees and complex-selector fallback in both modes.
- [ ] Use account/day totals for balances/simple summaries and flow/day totals for supported reports/analysis; explicitly allowlist selectors, resolve metadata fresh, preserve pagination/continuation and response versions. Keep all unproved selectors canonical.
- [ ] Run cost+financial+tenant tests GREEN, exact conformance, final smoke<=120s; document removal/default/rollback. Freeze/commit; same independent reviewer then corrections/red-green as needed.

### Task 4: Operator workflow, controlled performance and delivery
**Files:** existing operator CLI owner (or bounded standalone server CLI using existing database/bootstrap owners), docs/engineering performance and migration runbooks; ignored experiment helpers/public aggregate reports.
- [ ] Add command tests for owner scoping/bounded actor enumeration/resume/defer/privacy and disabled mode, then implement selected-space preparation without service/startup-wide backfill. Produce a verified schema-compatible disabled fallback artifact before production.
- [ ] Recreate owned local PG; use identical disposable clones for5minmixed gate and offered-rate sweep. Record actual delivery, latencies, CPU, writes/history growth and exact reconciliation. Fix measured regressions with tests; never lower gates to pass.
- [ ] Commit final candidate, smoke, independent financial/migration review, push/update existing PR24. Assemble pinned SaaS and matching infra selections with their smoke/release review; no merge.
- [ ] Authorized production lifecycle: fresh backup, migration, runtime/provenance/probes/restored controls, synthetic-cohort-only preparation/equivalence, native100user/fullhold profile with original guards/bounds and temporary statement stats; finally drain, restore diagnostics and observe>=10min recovery.
- [ ] Publish aggregate-only report and exact head/checks/results; explicitly record failed/unproven capacity. Clean up only owned idle disposable resources.
