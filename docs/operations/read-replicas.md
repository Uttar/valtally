# Optional read replica

Set `VALTALLY_READ_DATABASE_URL` to a physical PostgreSQL 17 hot standby of the same
cluster/database as `VALTALLY_DATABASE_URL`, then restart serving. Unset/blank keeps
all reads primary; removing it and restarting disables routing without a migration.
Configured Compose forwards it. This option does not provision or attest a replica.

Use the existing non-owner, non-superuser, non-BYPASSRLS runtime role, or an equivalent
SELECT-only role with required RLS/function access. Never use migration credentials.
The standby must replicate the complete product schema. An unrelated database,
filtered logical replica or data warehouse is not supported. Keep URLs private and
apply the same TLS/network policy as primary.

## Routing and consistency

Eligible authenticated browser data reads include Journal/history/export, overview,
balances and reports/valuation. Session/membership/plugin admission remains primary.
PAT/helper/MCP, budget-gated reads, imports/previews, bank/crypto source history,
settings and workers stay in their existing primary transactions. Assets enrolls
public market instruments on primary before eligible valuation reads; replica reads
never enroll or refresh anything.

Every eligible action captures primary `pg_current_wal_insert_lsn()` after admission.
On one reserved reader connection it checks recovery and replay past that watermark
before opening a repeatable-read, read-only transaction with tenant context. All data
queries share the snapshot. Lag/non-recovery falls back to primary; a completed write
is visible before routing its subsequent read. Versioned pagination retains 412/restart
semantics. Concurrent changes after admission may appear in a later snapshot.

This conservative watermark includes unrelated WAL and session activity. It can keep
most reads primary under lag and does not promise a performance improvement. Primary
authorization still holds a connection during the bounded reader action.

## Bounds and failure handling

The independent pool defaults to ten connections; `VALTALLY_DATABASE_POOL_SIZE`
sets its ceiling from 1 through 32, independently of the primary pool. Budget both
pools across all application replicas. The reader has a one-second connect wait. Probe/default
statements have five seconds, idle transactions fifteen. One active client deadline
bounds checkout, probe, data and COMMIT/ROLLBACK to twenty seconds; PostgreSQL statement
and transaction limits receive the remaining budget. Expiry destroys/discards the socket
before primary fallback, without waiting for server cleanup. Late queries/checkouts cannot
reuse a released lease. Shutdown drains both pools; readiness depends on primary.

Availability/recovery/cancellation failures release the reader then fall back once.
Permission/schema/domain/accidental-write errors propagate, even if cleanup also fails.
Debug `read_replica_fallback` carries only reason and SQLSTATE. No financial payload
or connection URL is logged.

## Deployment acceptance

Smoke provides synthetic routing/deadline evidence; it does not prove physical replication,
RLS, failover or capacity. Separately qualify a disposable primary/standby pair before
enabling an environment: write, pause/resume replay, revoke membership, interrupt reads
and inspect versioned exports across application replicas. Measure fallback frequency,
pool pressure and recovery conflicts. See [verification policy](../engineering/delivery-quality.md).

PostgreSQL references: [hot standby](https://www.postgresql.org/docs/17/hot-standby.html),
[WAL functions](https://www.postgresql.org/docs/17/functions-admin.html),
[transaction timeouts](https://www.postgresql.org/docs/17/runtime-config-client.html#GUC-TRANSACTION-TIMEOUT).
