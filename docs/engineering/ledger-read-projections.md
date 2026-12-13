# Exact Ledger read projections

Immutable current posted journal revisions and postings remain authoritative. The
three Ledger-owned derived tables accelerate supported balances, simple journal
summaries, period reports and analysis. Integer atoms, financial-version checks,
FORCE RLS and composite tenant keys apply to every projection.

## Installation and preparation

The database baseline creates empty projection tables and grants the existing runtime role
only the needed derived-table access. It neither reconstructs retained history nor
disables RLS. Existing unprepared spaces keep canonical reads/writes. A genuinely
empty space initializes projections with its first journal write.

The explicit operator command accepts a JSON array on stdin containing only
`actorId` and `financialSpaceId` UUID pairs. It refuses empty, duplicate, unknown-key
or invalid scopes and more than 1,000 pairs. The input is bounded to 256 KiB. Keep the
selected scope file private. The existing runtime database configuration is used;
no migration role, new role, secret-store access or global financial scan is needed.

```sh
node apps/server/dist/main.js ledger-prepare < /private/owned-projection-scopes.json
```

Live actor and space-root locks retain owner admission through preparation under the actual actor/space context. Live actor
metadata is read in batches of 50; each selected space commits independently. Wait
at most one second for its exclusive Ledger lock, then defer. The entire held rebuild,
readback equivalence check and publication share a PostgreSQL transaction budget of five seconds, with rollback/connection release before a deferred result. Cancellation
checks precede readiness publication. A signal arriving after a successful commit
cannot undo completed verified preparation.

Output contains counts and status only: processed, prepared, already_ready,
deferred, denied, disabled and mismatches. No identities, financial amounts,
credentials or payloads are printed. Exit code `2` means at least one scope was deferred or
denied; schema/validation/equivalence failures exit with code `1`. Resume by invoking the same
explicit scope again: current completed spaces skip work; deferred spaces retry.
Never enlarge lock/work budgets automatically.

For the initial production rollout, select only the retained synthetic load cohort
and run preparation before timed traffic. Additional retained spaces require the
owner's explicit scope. Preparation is never an automatic startup-wide backfill.

## Consistency and fallback

The first exclusive Ledger lock captures financialVersion before version
reservation. The single writer subtracts immediate predecessor contributions and
adds new current contributions within its transaction; repeated internal chunks
and corrections telescope. Changed-revision contributions use bounded revision IDs and current-entry pointer probes, including category legs. Financial data, projections, quota admission,
idempotency, audit and outbox commit or roll back together. Publish readiness only
at outer finalization. Internal reads after version reservation use canonical data
until readiness is finalized. Cleanup touches only changed predecessor buckets. Ready write admission reads the state/version once and skips empty-history checks. An absent state uses ordered tenant-key probes before empty initialization; unrelated history must not be scanned. Account-day totals retain every posting account; flow-day totals retain user asset/liability accounts only. Referenced accounting role and visibility are immutable under the existing SQL guard, so system-account/category cross products can never become eligible report flows.

Every projected financial statement checks format 1 and the exact current
`ledger_versions.version - configuration_version`. Reports choose their query
shape during the existing version read, while holding the Ledger shared lock;
the chosen projected statement repeats the version guard. Account groups, history coverage and posted journal summaries
make the same choice under their existing shared Ledger lock, then build only the
selected projected or canonical SQL source. Simple summaries read signed income, expense and net changes in one pass over
account days. Their projected statement still checks the financial version.
Replica report routing
already uses a repeatable-read read-only snapshot, preserving this decision across
WAL replay. Unsupported filters, missing/unknown/stale state and disabled mode
remain canonical. Account eligibility, owners, archive state, category names and
paths are resolved through current metadata; no stale financial result is served.

Journal pages inspect bounded ordered revision candidates and current pointers,
including a revision-ID tie breaker. Four candidate batches are the fast path;
dense obsolete history retains an exact canonical filtered fallback. A current single-category page bounds revision keys before category/account predicates and metadata; its correlated category probe cannot expand into all historical category postings. Filtered summary membership remains canonical and current-only. On a prepared
space the opening and closing balances come from account days. Only the matching
revisions contribute eligible account legs to the filtered totals. A category
match selects the full purchase for the journal, including split purchases.
Only fee legs count as transfer expenses. Deleted views keep the historical path.
The public
cursor order, current-only membership and metadata receipts are unchanged. Financial
snapshots use exact account-day positions and the same bounded current-pointer
owner for recent activity, with a canonical fallback for dense obsolete history.

### Overview

The client starts loading workspace code while verifying membership. Recent
activity and unassigned activity use the existing selected export page without
requesting unused summary totals. No session or financial results are persisted.
The journal warms its category pickers only outside Home.

For the first unassigned page with no other filters except dates and ordering,
positive row counts on unallocated income and expense days narrow the candidate
dates. At most the page size plus one distinct days suffice. The journal still
checks allocations, revision pointers and same-day order. Cursor pages and
other filters use the canonical query. An empty set can prove absence without
reading any revisions. Zero-net days with postings still establish coverage.

The period report reads daily cells once for both months. Each comparison
applies its own inclusive dates before valuation, including a partial previous
month. Account-group valuations still round at the individual account boundary.

## Disable, rollback and removal

`VALTALLY_LEDGER_READ_PROJECTIONS=enabled|disabled` defaults to enabled. Unknown
values fail configuration validation before connecting. Both local and configured Compose forward this flag to the app service; set it in the private deployment environment before recreating the serving container. Disabled mode uses
canonical reads and skips projection maintenance. Financial writes while disabled
advance versions and invalidate old derived state; prepare selected stale spaces
before fast reads resume.

Replica snapshots inherit the primary transaction's resolved projection mode,
including normalized configuration values and explicit server configuration.
Routing to a replica or falling back to primary does not change that mode.

An older artifact refuses a schema with an unknown migration history.
Before production activation, prepare and verify a schema-compatible fallback
artifact using disabled mode. Switch only through the normal lifecycle procedure;
never restore a database backup automatically over retained data. The fallback
retains all source records and projection tables. Removing the feature later needs
a new forward migration after all consumers are removed; do not edit applied SQL.

## Qualification

Real PostgreSQL regressions compare exact canonical/projected financial results,
mutable metadata and complex-filter fallback. Query-plan budgets at 1k/10k/100k
histories forbid historical scans on ready balances/quota/reports/analysis and keep
normal journal paging bounded. Ready unfiltered summary plans must also contain no historical
relation scans, including branches whose execution loop count would be zero.
Test both custom and generic plans at 4 MiB work_mem,
financial rollback/replay/multi-chunk reservations, tenant/dispatcher denial,
preparation timeout/cancellation and both feature modes.

Capacity figures require controlled identical synthetic clones, one PostgreSQL CPU
and 2 GiB, a separate application CPU, actual HTTP workflows, recorded demand and
integrity. HTTP component results exclude MCP/identity/WAN. Production acceptance with 100 users
is separate: preserve realistic think time, original error/latency/
integrity guards, approved mutation/import bounds and recovery observation. An
interrupted, budget-stopped or shorter profile is not full capacity qualification.

Runtime SQL planning uses named parameterized statements on each physical primary
connection. At most 128 SQL shapes of at most 64 KiB each are retained per socket;
additional shapes use the existing unnamed protocol. Parameter values and query
results are never cached. PostgreSQL retains its automatic custom/generic plan
selection and rechecks transaction-local tenant settings and financial versions on
execution. Migration and replica pools retain their existing protocols. Connection
replacement discards its plans; rollback, SQL errors and pool ceilings are unchanged.
The adapter body and wire calls are pinned by the tenancy conformance registry.
