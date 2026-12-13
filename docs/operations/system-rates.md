# Shared daily system rates

Assets owns one public market catalogue per PostgreSQL database. Serving replicas
read it. Each serving replica polls for due jobs, but PostgreSQL leases grant each
job to one collector; adding replicas does not refetch completed daily prices. Users choose
System rate (default) or Custom rate. Legacy API provider selections are system
aliases. Manual quotes remain space-owned and preserve their existing expiry.

## Collection and history

- Current fiat: Google Finance public pages, with Frankfurter fallback. Google
  has no supported rates API; invalid/changed pages fail safely into the fallback.
- Current crypto: batched CoinGecko USD prices with original update timestamps.
  Metadata resolution is still part of connection sync. DeBank prices supplied
  with a portfolio remain source observations, without extra price requests.
- Fiat history: Frankfurter daily data for the preceding five calendar years,
  bounded by each currency's actual coverage. Weekends use the last admissible
  published observation; no weekend rows or unsupported currencies are invented.
- Crypto history: CoinGecko Demo, up to the available preceding 365 days. The
  lower bound starts 364 UTC days back to stay inside the rolling API limit.
  [`interval=daily`](https://docs.coingecko.com/demo/reference/coins-id-market-chart-range)
  selects midnight UTC points, including today after publication so a completed
  local day west of UTC can use its latest admissible point. New coins can have shorter history.

USD components retain exact decimal atoms and direction. Cross quotes expose a
rational `basis`; financial readers round only final quantities, not a repeating
intermediate rate. Current observations and canonical history are separate series.
Historical selection cannot look beyond the requested instant/local-day cutoff.
Missing/stale data stays explicit; it never silently substitutes today's price.

Only public currency, chain/contract and verified CoinGecko identities are enrolled
when a supported asset is read or a crypto connection requests prices. No user,
space, account, quantity, wallet address or credential is stored in these tables.
Unsupported identities remain unpriced; tickers do not identify arbitrary tokens.
Newly enrolled instruments initially have no price until the scheduler runs.

## Run the scheduler

`serve` starts collection automatically after checking the schema. It polls once
per minute, processes at most 16 due jobs per tick and never overlaps its own ticks.
Newly enrolled instruments are collected on the next tick; use Reload rates after
that first collection. Successful instruments still update only once per UTC day.
Shutdown aborts crypto requests and drains bounded active provider work. Existing
CoinGecko integration settings are reused without registering the integration twice.

Apply the release's migrations first.
For an explicit one-off collection, run the same pinned release image and runtime database credentials/master key as
`serve`, with the command `rates-refresh`. It also needs the ordinary application
configuration because it reuses the existing configuration and encrypted integration
settings. Configure CoinGecko Demo through existing owner integration settings or
the documented environment variables; no subscription is purchased automatically.

An external scheduler is optional; the built-in worker already covers ordinary
Compose and Kubernetes installations. If using one, adapt [the generic CronJob](../../docker/kubernetes/rates-refresh.yaml)
to the application's existing ConfigMap/Secret mounts and pinned image. One CronJob
per installation is sufficient. It wakes every 15 minutes for initial backfill,
retry and recovery; successfully collected instruments are due only the next UTC
day at 01:00. The extra wakeups do not refetch completed daily observations.
The external command and built-in worker share the same claims. This repository
example is not an applied deployment.

Each process claims at most 16 jobs per batch using `FOR UPDATE SKIP LOCKED`,
then releases the transaction before HTTP. The lease lasts ten minutes; completion
checks its token and expiry. An interrupted process can repeat an upstream request
after lease expiry, but the unique instrument/series/day key prevents duplicate
rows or replacement. `concurrencyPolicy: Forbid` is useful operationally; database
claims also protect accidental independent/duplicate scheduler launches.

The command processes at most 16 batches, with a four-minute collection budget
and bounded provider requests. Exit 1 reports an incomplete batch; aggregate logs
contain completed/failed counts, no provider payloads. Provider errors keep the
history cursor and back off one hour; quotas can therefore lengthen initial backfill.
History advances in 30-day chunks with seven days of overlap to fill recent gaps.
Existing history is never overwritten. No automatic pruning is performed.

Monitor `market_refresh_jobs.failed`, overdue `next_attempt_at`, expired leases and
old `market_observations.observed_at`; access through operator SQL is aggregate/read
only. Failed or stopped collectors eventually leave system quotes stale.
Default current freshness is seven days for fiat and 36 hours for crypto;
historical per-asset policies continue to apply independently.

## Retention and validation limits

Accumulated history remains subject to provider terms and deployment rights;
API access alone does not promise a perpetual redistribution/storage licence.
Review [CoinGecko terms](https://www.coingecko.com/en/api_terms) for the chosen use.
Disabling an integration stops fetching; existing observations remain readable
until stale. Deletion required by termination/retention policy is an explicit
operator migration, not an implicit user-account deletion.

Collection/replication/provider acceptance is separate from ordinary
[task smoke](../engineering/delivery-quality.md).
