# Crypto connections and review

Ingestion owns actor/space-scoped encrypted connections, normalized observations,
checkpoints, mappings and review decisions. Ledger owns financial accounts and postings.
[Adapters](crypto-data-adapters.md) expose capabilities explicitly; unsupported history
or accounting evidence remains unavailable instead of being inferred from a balance.

## Identity and synchronization

Use exact decimal strings. On-chain identity includes chain/contract; exchange/source
identity is distinct from CoinGecko identity. Never identify arbitrary assets by ticker.
Creating configuration does not call providers. Explicit initial loading and subsequent
refresh preserve the same source namespace and checkpoints.

Sync holds a two-minute lease and reads at most three pages per call. Watermarks advance
only on completed coverage, with a one-day incremental overlap. Selected UTC date ranges
retain their fixed bounds and do not advance regular coverage. Manual mode suppresses
automatic first/stale refresh. Failures preserve observations/checkpoints and visible status.

CoinGecko metadata resolution is separate from price collection. Application current and
historical prices come from the [shared catalogue](../operations/system-rates.md), while
source portfolio prices retain their own provenance.

## Confirm accounting

Bind source assets/accounts and review using the shared Journal integration controls.
A command contains at most 50 groups: each supported group has one exact transfer or
swap and at most eight separate fee components. CCXT records need an explicit included
or separate fee interpretation where ambiguous; Kraken accounting uses ledger evidence.
Estimated quote fees and unsupported evidence remain visible but cannot be posted.

Import, link and exclusion are explicit, version-checked decisions. Shared promotion
commits through Ledger atomically, retains component/source identity and prevents duplicate
imports. Changed processed observations require reconciliation. Existing entries may be
linked explicitly; exclusion is durable. A sync or source balance never creates postings.

## Access and lifecycle

Connection credentials require browser authority. A confirmed OAuth write can change asset mappings and the sync interval of an existing source. OAuth MCP operations
need the current actor-private grant/scopes and explicit confirmation for mutations;
PATs acquire no new crypto permission. API and MCP use the same request-bound transaction.

Credential replacement requires affirmation that it is the same remote account and is
blocked during an active sync lease. It preserves source identity, bindings and history.
Deletion removes connection credentials/observations/mappings while preserving imported
journal entries and minimal financial provenance. Disabling preserves data and blocks
new provider work; already admitted work may finish.

## Optional sender lookup

On explicit action, a confirmed external KuCoin TRON-USDT or Solana-USDC deposit may
send its transaction ID to the corresponding fixed-mainnet provider. Lookup requires
finality and one exact transfer match; it never guesses a sender. Enrichment is separate
from source history revisions. TronGrid/Helius settings are installation-controlled;
no user-selected endpoint is accepted. Unsupported networks remain unresolved.

## Source map

`apps/server/src/ingestion/crypto/` contains `model.ts`, `connections.ts`, `sync.ts`,
`review.ts`, `review-model.ts`, `sender.ts` and the adapters. UI setup/review reuses
`apps/web/src/plugins/integrations/`; shared atomic promotion is
`apps/server/src/ingestion/review-ledger.ts`. [Market data](crypto-market-data.md)
describes operator credentials and identity resolution. Synthetic smoke is separate
from real provider, database and browser qualification.
