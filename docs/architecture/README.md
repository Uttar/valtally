# Architecture

Valtally is a modular TypeScript application: React PWA, Fastify server, PostgreSQL
and an optional installed financial helper. The browser/helper use public HTTP
contracts; modules share one server process and call each other's owned services.

## Owners

Paths below are relative to `apps/server/src/`.

| Owner | Responsibility |
| --- | --- |
| `access/` | Accounts, sessions/PATs/OAuth grants, membership, preferences, installation settings, optional entitlements and account lifecycle |
| `assets/` | Asset identity/precision, exact valuation, space quotes and shared public market observations |
| `ledger/` | Financial accounts, categories/tags, services/wallets, immutable transaction revisions, postings and current balances |
| `ingestion/` | Source parsing/staging, encrypted bank/crypto connections, observations, mappings and review; promotes through Ledger |
| `property/` | Individually tracked possessions, their accounting currency and dated manual estimates. Reporting combines these with ledger positions for net worth. |
| `reporting/` | Read-only reports and valuation over current financial state |
| `plugins/` | Bundled capabilities and trusted local package lifecycle; domain tables remain with their owners |
| `http/`, `mcp/` | Authenticated transport, schemas, bounded projections and safe delegation to existing services |
| `migration/` | Forward schema changes, ownership/grants and migration readiness |

Only Ledger writes postings. An import observation, preview, bank balance or market
price has no financial effect by itself. Domain changes and their applicable
idempotency/result/audit/outbox records share a transaction. An outbox row does not
imply an external delivery worker. See [invariants](invariants.md).

## User interfaces and agents

`apps/web/src/routes/` owns the application shell and shared forms/pickers;
`apps/web/src/plugins/` adds account-controlled workspaces and loads trusted
[SDK 1 contributions](../engineering/plugins.md) from declared surfaces. The host
owns routing, filters and draft acceptance. File import and property routes use
plugin admission while Ingestion and Property keep their data. Reuse owners from
[UI patterns](../engineering/ui-patterns.md). Server schemas generate
[OpenAPI](../../openapi/valtally-v1.json) and client/validator artifacts.

MCP reuses authenticated application operations under the credential's space,
permissions and transaction. Sensitive browser operations return explicit handoffs;
no browser session is fabricated. Local OAuth is enabled with a configured public
origin, separately from optional hosted identity. PATs retain their granular scopes.
See [self-hosted MCP](../operations/self-hosted-mcp.md).

The installed helper uses only the public API and selected read-only source files.
`apps/agent/.agent/valtally/` is its canonical instruction/package source;
`apps/agent/src/valtally/` includes executable code and deliberate Markdown symlinks.
`apps/server/src/mcp/skill.ts` supplies the served MCP workflow.

## Data and operations

- [Tenancy registry](../engineering/tenancy-conformance.md) records exact tables,
  consumers and workers. Extend it when introducing or changing a boundary.
- [System rates](../operations/system-rates.md) are public market data shared per
  database. Bounded leased collectors fetch them; serving reads use saved observations.
- [Read replicas](../operations/read-replicas.md) are optional. Admission/writes stay
  primary; eligible browser data reads require replay past the primary watermark.
- [Configuration](../operations/configuration.md) separates migration and runtime
  roles, encrypted settings and first-owner bootstrap.
- [Logging](../operations/logging.md) projects fixed fields and omits private payloads.

## Repository boundary

The self-hosted product builds independently. Hosted deployments supply their own
identity and payment adapters, website, access configuration and runbooks.
Optional adapter declarations,
loaders, authorization, core-owned persistence/migrations and generic Docker/Compose
inputs remain here. In-process adapters/plugins are trusted code, not a sandbox.

Access retains optional billing/entitlement records, membership, operator audit and
projections, erasure and integration-settings persistence. An adapter receives its
specified capability; it does not gain ownership of domain tables. The current PWA
also contains gated hosted identity/billing/operator facades; local installation does
not require those providers. Further extraction must preserve these contracts.

`node scripts/package-product-artifacts.js` packages an explicit allowlist from a
committed candidate. Private consumers pin that immutable tarball and matching
product image commit; migration and serving use the same final image digest.
Packaging neither builds an image nor publishes/deploys it. No sibling-source imports
or source submodules are used. Generic synthetic fixtures stay in `tools/demo/`.

## Architecture viewer

`model.c4` and `views.c4` describe product context, containers, module ownership,
Ledger and the expense preview/commit sequence. [Developer tools](../engineering/developer-tools.md)
explain static local rendering. Generated source evidence is allowlisted, escaped,
commit-bound and ignored by Git; the viewer never reads a financial database.
Keep the model and source links current when boundaries change.

## Frontend distribution boundary

`apps/web/src/edition/contract.ts` defines build-time composition API 1. The standalone
entry provides no hosted controls or legal destinations; generic plugin entitlement
settings remain available. A distribution can supply billing/operator components,
legal links and plugin presentation. Authorization always remains server-side.

`package-product-artifacts.js` exports an immutable `web/` source distribution with
its exact lockfile, production web sources/assets and required parser/locales. Hosted
compositions replace only `apps/web/src/edition/index.ts`, add their own sources, and
reuse the artifact's shared form/session/i18n owners. They use their own frozen install
and matching product image. The product build requires only this source tree.
