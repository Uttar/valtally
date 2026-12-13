# Journal and report read-cost regressions

The local PostgreSQL diagnostic exercises the real Ledger read functions with the
shipped migrations, runtime role and tenant context. It is an explicitly selected
performance diagnostic, not a replacement for `scripts/verify.sh smoke` or an extra
automatic push/PR gate.

Prepare Node 24, pnpm 11.28.13, the checkout's independent frozen dependencies and
Docker, then run:

```sh
pnpm install --frozen-lockfile
pnpm diagnose:read-cost
```

The command uses the PostgreSQL 17 image digest from `compose.yaml`, creates its own
container/database with generated disposable credentials and an assigned loopback
port, and removes only its owned container and volumes. It never connects to a
configured application database, reads production secrets, resets production
statistics or changes a production planner flag. The diagnostic has a 120-second
deadline. No full suite, browser run, cloud access or deployment is included.

`apps/server/test/integration/read-cost.test.ts` is also part of the existing
integration test discovery. The diagnostic selects it and a bounded set of existing
financial regressions for current revisions, edits/deletion, exact large amounts,
category splits, fees, transfers, paging, per-account valued summaries and
tenant/filter isolation. The ordinary
smoke and 30-second GitHub CI profiles do not start PostgreSQL or run these plan
checks. Invoke this diagnostic explicitly for Ledger read-query changes; the manual
full integration profile discovers it as well.

## What fails on a regression

The fixture contains 100 independent actors and spaces with the load cohort's
70/25/5 distribution of 100/1,000/10,000 entries as its base (82,000 entries).
One 10,000-entry space is expanded to 16,000 for the materialization case below
and another to 100,000 for ready-read and writer-delta bounds (178,000 entries overall). Histories alternate
income/expense operations, balanced postings, category metadata and a selected space
with both a populated and an empty account. The 1,000- and 10,000-entry histories
exercise scoped and unscoped reads. Fixture creation keeps the shipped financial
constraints enabled and refreshes disposable statistics. Queries execute as
`valtally_runtime`, with ordinary tenant context and forced RLS.

After validating literal financial results, the tests replay the emitted read SQL
through `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON)` in the same transaction,
using both default planning and a prepared statement with transaction-local
`plan_cache_mode=force_generic_plan`. The diagnostic restores the planner setting
after each generic replay; production settings are unchanged. Tests bound the sum
of root shared hit/read blocks, repeated index scans and visited
rows across scan nodes and join filters. This detects both thousands of individually
indexed lookups and repeatedly scanning a materialized relation. It does not depend
on a particular join name or an absolute millisecond threshold. The selective empty
account case prevents fixing broad reads by scanning every unrelated account's
history even when the selected account has none.

Default-plan cases retain the limits of 20,000 block accesses, 2,000 index lookups
and 500,000 visited rows for each measured read. Generic plans share the row/index
limits, with a separate block ceiling of `5_000 + 3 * historySize`: a fresh index-only
scan may fetch heap tuples before vacuum marks pages all-visible, but its work must
remain linear. Journal pages additionally require fewer than 140 indexed loops and
`13 * historySize + 1_000` visited rows. A selective empty-account read allows fewer
than 500 block accesses. These are work budgets for this fixed fixture, not general
capacity or timing promises. Investigate a failure; do not raise the limits just to
make a changed query pass.

Coverage also includes account/preview balances, overview/debt positions, one-query
category totals/pages, and batched bank-history matching with exact signed amounts,
independent source-row offsets, explicit targets and tenant denial. The runtime-pool
case holds concurrent queries behind a database barrier and verifies the configured
connection ceiling. It does not infer pool behavior from elapsed time alone.

The hosted operation-quota count is measured explicitly as well. Its
1,000/10,000-entry checks retain exact counts and bounded linear scan work.
High-level hosted imports also assert zero history counts for trial admission and
one final count for a positive free-plan delta, instead of full before/after scans.
Ledger tracks exact posted operation deltas across internal chunks under its
exclusive lock; corrections read only immutable predecessor identities in batches
of at most 1,000. Entitlement is evaluated after writes, including trial expiry,
and free-plan admission derives original usage from the final count minus the
transaction delta. No persistent or cross-transaction cache is involved.
Report analysis separately checks all 730 income/expense daily cells, names and
exact signed totals, with scoped/unscoped histories and default/generic plans.
Fewer than 160 indexed loops prevents recursively resolving the same category path
for every day; the query resolves distinct category names once after aggregation.
Its default block budget is 10,000, its generic budget is `5_000 + 3 * historySize`,
and visited rows are bounded by `18 * historySize + 5_000`. The former implementation
used 1,461/1,463 indexed loops for just two categories and 365 dates. These cases
supplement the period-report checks; those alone do not exercise report analysis.

Import promotion also exercises 10,000 existing source links. A file-only import
must issue no source-history read; opening deduplication reads only the candidate
identities, in batches of at most 1,000. Repeated openings across new files retain
one posting and whole-set replay retains the same result. File membership remains
governed by the existing manifests, including overlap checks. This bounds returned
history as well as SQL work; deserializing all previous identities is unnecessary.

The fixture also includes one 16,000-entry space alongside the 100,000-entry space (178,000 entries overall) to
exercise the materialization threshold crossed by retained import cohorts. Scoped
category reports and analysis must preserve exact totals while writing zero
temporary blocks with `work_mem=4MB` in both custom and generic plans. Reports materialize
eligible user postings separately from category allocations, retaining only the
fields consumed downstream. Neither scope nor memory limits are broadened.

Set `VALTALLY_READ_COST_PLAN_DIRECTORY=.agent-work/read-cost/plans` to retain emitted
synthetic SQL and JSON plans in owner-only files. HTTP capacity measurements are
separate: record CPU allocation/affinity, dataset, mix, errors, generator drops,
drain time and latency, rather than treating these logical-work budgets as RPS.

## What the fixture must catch

Correct totals and SQL-shape assertions can miss costly plans. Exercise mixed
income/expense histories across independent actors with custom and generic plans.
Measure the summary/report query itself. Date-filtered summaries and row-correlated
allocation or metadata probes can do excessive work despite correct results.

Bound current revisions and tenant postings before combining them. Aggregate
balance and matching flows together, join report allocations as a set and resolve
category paths after grouping. Preserve ownership, RLS, exact values, filters and
response shapes. The canonical query changes need no projection migration.

For transaction, transfer, opening and correction workflows, assert exact preview
balances. Commit reads the financial version under the exclusive Ledger lock
without aggregating history. Check the resulting balance and version increment.
Financial integration tests cover validation, receipt expiry, staleness,
configuration versions and replay. The commit-only version read adds no derived storage.

## Ready Ledger projections

See [the projection contract](ledger-read-projections.md) for installation, exact
financial-version guards, explicit owner-scoped preparation and disabled-mode
rollback. The real-PG read-cost fixture includes a separate 100,000-entry space
while retaining the existing 1k/10k/16k budgets. Ready balances, quota, period
reports and analysis must perform zero historical posting/entry scans in both
custom and generic plans. Normal journal pages stay below 2,000 historical row
visits, independent of history size. All results are compared with canonical
responses before preparation. Query capture includes physical projection tables,
so removal of a canonical relation does not silently skip EXPLAIN coverage.

Dense obsolete revisions and complex selectors retain exact canonical fallback.
Empty-account reads keep their existing selective budget; category allocation
postings are tenant/revision/category bounded before materialization, preserving
the original work and spill budgets on unprepared spaces.

Ready write-admission regressions forbid history reads and repeated state-column scans.
Unprepared admission must probe only its tenant key even when other spaces have
large histories. Category journal-page regressions bound current revision keys before
category predicates and metadata, retain dense-obsolete fallback and compare exact
filtered summary amounts/cursors. Ready account-group positions and earliest
history dates must match canonical reads with zero historical rows. An empty
unassigned page must avoid historical work. A two-week account/category filter
compares both native and account-level summaries and continuation to canonical
results, with no custom or generic plan spills at 4 MiB. The 1k/10k/100k cases follow
the shipped diagnostic's `read-work budget` selection convention.
