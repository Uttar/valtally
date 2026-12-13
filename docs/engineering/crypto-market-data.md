# Crypto market data

Assets owns application prices in the shared PostgreSQL market catalogue.
`apps/server/src/assets/market-crypto.ts` resolves metadata through the CoinGecko adapter
but reads current/historical prices from saved observations. Only the leased scheduled
collector fetches shared prices; connection sync does not duplicate that work per user.
See [system rates](../operations/system-rates.md) for cadence, retention and history.

## Configuration and identity

The installation owner configures CoinGecko in Server integrations or environment
fallback (`VALTALLY_COINGECKO_API_KEY`, `VALTALLY_COINGECKO_PLAN=demo|pro`). The
application treats an unconfigured integration as unavailable even though the standalone
adapter supports keyless Demo requests. Saved overrides and disable use the shared
[settings contract](../operations/configuration.md).

CoinGecko uses fixed official HTTPS origins and plan-specific key headers, with no
redirects or caller-selected URL. Known native assets and supported EVM platform/contract
identities may resolve to verified CoinGecko IDs. Unsupported networks and unresolved
exchange assets remain unresolved; a shared ticker is not proof of identity.

## Price contract

Amounts are exact USD decimal strings with source/time provenance. Current/historical
adapter requests are bounded to 500 assets and 90-day history ranges; the collector
uses smaller chunks. Missing/null values remain missing, never zero. Cache and request
budgets cannot override stale/incomplete status. A portfolio's own observed price is
separate evidence and never silently becomes the shared catalogue's price.

Provider keys stay server-side, out of logs and responses. Disabling stops new fetches
but preserves observations until their freshness policy makes them stale. Operators
are responsible for their chosen plan, quotas, attribution and storage/redistribution
rights; no subscription is purchased by the app. See current
[CoinGecko documentation](https://docs.coingecko.com/) and
[API terms](https://www.coingecko.com/en/api_terms).
