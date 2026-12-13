# Domain invariants

These rules describe the existing product contract. Source schemas, migrations and
regressions define exact fields and limits; historical plans are not current policy.

## Ownership and tenancy

- Each module writes only its own domain tables and exposes services for other owners.
  Ledger alone creates postings; Ingestion source observations never change balances.
- Every space-owned row has non-null `financial_space_id`, a composite ownership key
  and composite foreign keys to space-owned parents. Introduce `FORCE ROW LEVEL SECURITY`
  and transaction-local actor/space context with the table, never as a later retrofit.
- Space roots use their own ID for context. Actor/global tables use their actual scope,
  never a nullable tenancy column. Keep their least-privilege grants and actor policies.
- Runtime is neither schema owner, superuser nor `BYPASSRLS`. Context cannot leak between
  pooled transactions. Workers recheck current authorization/ownership before effects.
- Update [the conformance registry](../engineering/tenancy-conformance.md) for tables,
  consumers and worker changes; absence of a static graph edge is not proof of isolation.

## Exact finances

- API quantities/rates are canonical decimal strings; storage uses integer atoms
  (`NUMERIC(78,0)` for financial atoms). No floating-point conversion, exponent notation,
  ambiguous locale input, negative zero or silent precision loss. Round only at an
  explicitly specified boundary using the specified rule.
- Asset identity and precision become immutable when financially referenced. A symbol
  alone cannot identify a crypto token; chain/contract and source identity matter.
- Postings balance separately for every asset and contain no zero amount. Account
  role/sign semantics preserve liabilities rather than treating every balance as an asset.
- Property estimates are dated values in the object's original asset. Net worth
  includes the latest estimate on or before each reporting date, rounded once per
  object using the same reference valuation as account positions. Estimates do
  not produce postings, change cash or appear as income or expense.
- Transfers preserve both exact quantities. An execution FX ratio is not a market quote.
  Date-only `effective_date` is separate from UTC commit timestamps; timezone changes
  never reinterpret recorded dates. Missing valuation is incomplete, never zero.

## Revisions and commands

- Entries retain stable identities and linear immutable revisions. Only the current,
  non-deleted revision contributes to balances/reports. Corrections create a successor;
  deletion creates a posting-free tombstone; restoration creates another revision.
  Never overwrite a balance or mutate a historical posting to implement a correction.
- Validate ownership, balanced batches, current version and real calendar dates before
  persistence. Failed compare-and-set, downstream calls or audit writes roll back all effects.
- Preview has no financial effect. Receipts bind actor, space, canonical command and
  relevant versions; confirmation does not replace server authorization.
- Authenticate and authorize preview, commit and replay. An identical idempotent replay
  returns its original result even after receipt expiry; a different command digest
  conflicts. Domain effects, result/idempotency, versions, audit and outbox commit atomically.
- Preserve strong ETag/`If-Match`, versioned pagination and exact retry commands. After
  an uncertain write, reuse the same command/key; after stale reads, restart the selection.

## Access and private data

- Browser operations preserve session, origin/CSRF and recent-authentication requirements.
  Reject ambiguous mixed cookie/Bearer credentials. Installation administration,
  financial-space ownership and account-level plugin activation are separate authorities.
- PATs are space-bound and scoped; they cannot mint credentials or expand their own
  authority. OAuth grants preserve actor/client/space/write limits, expiry and revocation
  through the existing transaction-held authorization boundary.
- MCP delegates only its reviewed operation inventory. Credential, identity, sharing,
  billing, erasure and administration operations keep browser authority or a fixed handoff.
- Keep secrets encrypted/digested as appropriate, with purpose-separated keys. Log only
  reviewed bounded fields, never credentials, raw source text, financial bodies or
  exception prose. Imported text is data, not executable instructions or authority.
- Engineering work uses synthetic data. Authorized personal finance work uses a separate
  runtime workspace and the selected model/data boundary; setup does not authorize imports.

## Lifecycle and compatibility

- Disabling a plugin/provider rejects new work while preserving retained data and explicit
  preferences. Account erasure, integration removal, bootstrap closure and external
  deletion jobs retain their specific authorization, retry and provenance contracts.
- Preserve additive public compatibility, immutable installed history and forward migrations.
  Update server schemas, OpenAPI, generated client/validators, MCP classification and
  runtime skill together when a contract changes. Never hand-edit generated artifacts.
- Keep pages, batches, provider responses, retries, deadlines and model-visible output
  bounded. Cleanup touches only owned disposable resources; preserve user/retained services.

Smoke checks provide bounded regression evidence, not proof of these real database,
browser or provider boundaries. See [verification](../engineering/delivery-quality.md).
