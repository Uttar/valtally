# Crypto data adapters

The normalized [provider contract](crypto-providers.md) keeps source data separate
from accounting. Adapters use fixed approved endpoints, bounded bytes/pages/timeouts,
cancellation and sanitized typed errors. Credentials need provider-side read-only
permissions: calling only read methods does not prove the key lacks withdrawal rights.

## DeBank

`apps/server/src/ingestion/crypto/debank.ts` owns supported chain mapping, portfolio
snapshots and paged history. Unsupported chains/categories remain explicitly unsupported.
The selected-chain total already includes component balances; do not sum it twice.
Protocol position IDs can be ambiguous. History uses transaction-hash identity; missing
status remains pending. Same-second pagination saturation is an incomplete result,
not permission to skip records. Unknown event types are not guessed into postings.

DeBank requires the operator/user's applicable credentials and upstream entitlement.
Provider access does not imply universal chain/history coverage. Retain returned price
provenance as a source observation rather than an application market-rate override.

## CCXT

`apps/server/src/ingestion/crypto/ccxt.ts` owns explicit exchange capabilities and
account/history policies. The packaged client is used for selected reads only.
Balances are available where an adapter declares them; history is enabled only when
there is a reviewed provider policy, not because a method happens to exist upstream.

KuCoin supports its selected account types and funding deposits/withdrawals. Kraken
history uses its reviewed spot/funding/ledger paths; Earn/credit balances remain distinct,
spot fills are not silently consolidated, cursors are opaque, and recent funding coverage
is not a complete lifetime ledger. Other exchanges may provide balances without history.

Financial values pass through lossless capture and string normalization. Reject a
JavaScript number after its original exact decimal representation has been lost; never
relabel binary-rounded quantities as exact. Preserve source IDs, original quantities,
status, page identity and asset identity.

## Accounting evidence and limits

Review can accept a confirmed principal transfer or swap plus at most eight actual fee
components. Kraken fees require the relevant ledger evidence. Included/separate fee
basis must be explicit where necessary. Quote-estimated fees, ambiguous movements and
unsupported product types are unpostable until resolved; they stay inspectable.

`transport.ts` bounds external work and rejects unsafe endpoints/redirect behavior.
Sync checkpoints, leases and per-call page limits are owned by `sync.ts`; reference
[connection semantics](crypto-providers.md) rather than introducing adapter-specific retries
that bypass those budgets. Tests use synthetic responses; they do not prove current
upstream entitlement, price, quota or account coverage.

Operators manage their own provider plans and permissions. Consult the current
[DeBank API documentation](https://docs.cloud.debank.com/) and
[CCXT manual](https://github.com/ccxt/ccxt/wiki/manual); historical pricing research is
not a product capability or purchasing recommendation.

## Journal review presentation

Journal → Awaiting confirmation starts with unreviewed records for the selected
source. Status counts, filters and reference/date/asset search cover the current
bounded page only; excluded and previously reviewed records remain available in
the status filter. Hidden selections retain their choices and remain included in
the explicit confirmation summary. Bulk selection includes only eligible rows and
never silently excludes a blocked record.

The existing integration review owner renders compact source facts and expandable
review fields. A source-specific settings link opens the existing asset mapping
and history controls; incomplete loads are continued there with their saved mode
and range. Loading or continuing source observations never posts journal entries.

The optional `readCryptoReview.items[].source_amounts` array contains at most ten
original principal/fee quantities, separate from executable `components`. It is
empty for unsupported display shapes or missing required fee evidence. Ambiguous
funding fees stay unpostable until an explicit `fee_basis` read returns recalculated
components with unchanged ledger/settings/timezone/source revision. Clients must
never treat original source amounts as an import plan. Older responses without
this optional field remain valid.
