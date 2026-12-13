# Bank connections

Enable Banking is the working direct self-hosted adapter. SimpleFIN credential
storage does not claim its token or provide a working synchronization adapter.
Ingestion owns encrypted credentials, connections, source observations and review;
Ledger owns accounts, openings and posted financial history.

## Connect and load

Use the browser's bank integration screen, supply your provider credentials and
register the exact callback URL shown for this instance. Credentials belong to the
actor/space and require session, CSRF, recent authentication and idempotency controls.
There is no secret readback. Retain the application master key with the database.
Bank authorization requires a browser and consent; the provider's live institution
list determines availability, independently of the manual service catalog.

Bind each bank account to a same-currency Ledger account. Loading stores observations
only: it neither creates openings nor changes balances. Configure opening balances
separately and explicitly. Date bounds report observed coverage, not proof that the
bank returned all historical records. Only completed loads can be imported.

History persists atomically per page and resumes using provider state. Limits are
1,000 records/page, 500 pages or 50,000 records/run. Stable source identity avoids
reimport; records lacking stable provider references have weaker deduplication.
Changes to already processed records require reconciliation, not silent replacement.

## Review

Journal → Awaiting confirmation uses the shared integration review controls. Review
batches contain at most 50 rows; match suggestions return at most ten candidates with
continuation. Import selected observations, explicitly link existing entries or exclude
source records. Exclusions are durable. Linking retains the selected historical journal
revision; current version, ownership and state checks protect application.

Every confirmation checks versions and commits through Ledger atomically. For an
uncertain response, retry the identical request/idempotency key rather than create a
new command. Source text, provider status or a loaded balance never authorizes posting.

## Scheduling and balances

Connections support manual, six-hour, twelve-hour, daily and weekly staging. The worker
ticks each minute, uses a persisted ten-minute lease, processes a bounded page and
reloads with a seven-day overlap. It resumes interrupted work and delays failed retries.
Disabling the plugin prevents new work and preserves data; manual mode suppresses
automatic refresh. Scheduling stages source records and does not auto-confirm finances.

The comparison uses a provider's booked balance and corresponding Ledger snapshot.
Available or held amounts have different meanings and are not booked-balance discrepancies.
Unknown/incomplete coverage remains visible rather than manufacturing an exact match.

## Implementation and diagnostics

Start in `apps/server/src/ingestion/banking/`: `connections.ts`, `history.ts`,
`workflow.ts`, `worker.ts`, `enable-banking.ts` and credential/secret owners. Shared
review promotion lives in `ingestion/review-ledger.ts`; the UI is under
`apps/web/src/plugins/enable-banking/` and `plugins/integrations/`.

Provider transport bounds pages/bytes/timeouts and logs only closed failure fields
and correlation IDs; never paste credentials, callback URLs or bank payloads into
engineering evidence. `pnpm dev:bank-mock` provides the synthetic local bank service.
Real provider/browser acceptance is separate from [task smoke](delivery-quality.md).
