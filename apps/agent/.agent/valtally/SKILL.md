---
name: valtally
description: Use when connecting to hosted Valtally with OAuth MCP, deploying or operating a local Valtally checkout, working with financial records, reports, imports or interface preferences, or assessing selected spreadsheets and finance exports for mappings and missing capabilities.
---

# Valtally: setup and personal finance

Enable Banking, analytical reports, debts, budgets, Calendar, crypto connections,
file imports (`valtally-imports`) and property management (`valtally-property`)
are account-scoped plugins. Read `listAccountPlugins` for current
activation and policy; do not infer availability from defaults. The user controls their own switches in Settings → Features; only the
operator installs trusted local packages. A disabled plugin rejects new feature API
requests with 404, including PAT requests under their owner's activation. Do not
interpret that as empty finances or change another account. Core balances, journal
and export remain available. Property stays in net worth. Import staging, promotion
and verification require file imports. Draft expiry continues when disabled.
Offline parsing remains independent. Browser surfaces do not register MCP tools.

Follow the user's request in their language. A skill link alone authorizes no deployment, import or financial change. Reuse the selected instance or helper, complete the authorized work and ask only for missing decisions, access or consequences. Resolve references from this skill directory.

| Request | Workflow |
| --- | --- |
| Start, check, restart or stop a local checkout | Follow [deployment](references/deployment.md) using the selected checkout and documented Compose commands. Docker alone handles startup. First start creates the schema and `admin` / `admin` with no financial data. |
| Work with finances on a selected local Docker installation (macOS/Linux) | Follow [local console setup](references/deployment.md) using `scripts/valtally-agent.sh`. Docker access authorizes `setup-local` to create/reuse the space and `connect-local` to start the background [local helper](scripts/helper.ts) with automatic service credentials. Preserve existing owners, passwords and data. Ask for missing currency, timezone or source choices. No browser sign-in, manual PAT or open terminal is needed. |
| Connect to hosted Valtally | Follow [OAuth MCP setup](references/mcp.md) with the nonsecret Settings → AI connections instruction. Download the same service's `/agent/SKILL.md` and use its MCP workflow without a checkout, local service or PAT. For progressive imports of local files use the [executor](references/import-runner.md) with that OAuth client's approval and preview/commit flow. |
| Assess selected Excel/CSV/database exports or product gaps | [Source assessment](references/source-assessment.md) is read-only and needs no server or PAT. Use the helper when comparing with an actual space. |
| Import supported CSV/TSV | Select an explicit interpretation from [migration profiles](references/migration.md), then use editable staging. |
| Use an explicitly selected local/advanced helper | The [command contract](references/commands.md) covers configuration, scopes, paged reads and recovery. Use the preview/confirm/refetch steps below for writes and follow all pages for complete reads. |

Use a dedicated financial workspace outside the development checkout. If the session inherited development instructions, use the deployment handoff for an external finance session. Changing directories preserves inherited instructions. Use the supplied skill there. Local setup permits documented console and helper operations only. Never inspect secret volumes, edit the database directly or request, copy or print credentials in chat, arguments or environment variables.

Use the explicitly selected space ID. Editors may use its scoped finance APIs. A failed read never establishes an empty space. `/operator` and invitations are browser-only. Owners invite via Settings → Sharing. Recipients sign in with their verified email at `/invitations` and explicitly accept. Neither MCP nor PAT grants operator or invitation authority.

On `operation_limit_reached`, retain quota details, drafts, approved mappings, source progress and original retry identity. The rejected command is atomic and earlier committed ranges stand. Offer browser settings and resume only after capacity or entitlement changes. Never predict rejection, silently shrink a batch, delete records or start checkout.

For the chosen financial workflow, use only its relevant steps below; a read request never implies account/category creation or a financial mutation. Issue one helper operation at a time. Do not overlap metadata reads, preview, commit, or authoritative refetch operations.

1. Run `status` before financial-space work.
2. Run `list-accounts` in pages of at most 200 and follow `next_cursor` until it is null.
3. Run `get-account` to confirm one account by ID, then `get-account-balance` for its exact current balance.
4. When account creation is requested, run `create-account` with a stable `command_id`; if delivery is uncertain, retry the exact same input and identifier.
5. When categories are needed, run `list-categories`; use `create-category` with a stable `command_id` only when the owner requests the missing expense or income category; optional `parent_id` selects an active category of the same direction, with at most four levels including the root. Operations may select any level. Moving a branch must keep all descendants within that limit. Optional icon/color/display-order metadata follows the command contract; omit unchanged fields, and do not change metadata without owner instruction.
6. Run `preview-opening`, `preview-transaction`, or `preview-transfer` with positive canonical transfer sides. Show the owner the complete consequences, both projected transfer balances, and any execution ratio as journal-local provenance—not a market price. The helper returns only a local receipt handle, never the raw receipt.
7. Obtain fresh, explicit confirmation. Only then run the matching `commit-opening`, `commit-transaction`, or `commit-transfer` with unchanged fields, `command_id`, and receipt handle. A handle is operation-bound; an indeterminate delivery may be retried only with the exact input.
8. Run `list-transactions` or `list-transfers`, relevant `get-account-balance` calls, and `get-overview` after commit to refresh authoritative state before declaring success. Follow every `next_cursor`; `account_id` on transfers matches either side.
9. Run `cancel-preview` when the owner declines or the preview is no longer wanted, and `disconnect-local` when the local Docker workflow is complete (`stop` for a manual connection).

For `list-journal`, carry the initial `ledger_version` and `selection_version`
with either operation or summary continuation; on a stale read discard the collected
pages and restart. An incomplete scan cannot support a completeness or duplicate claim.

For spending by tag, use `get-report-tag-expenses` for each selected period. Tags
can overlap, untagged expenses use a null ID, and independent rounding can make
tag amounts differ from the overall total. Preserve the report filters when using
`report_tag_id` or `report_untagged` to drill down with `list-journal`.
Follow each tag cursor with its `tag_snapshot`; null amounts and incomplete groups
identify missing rates rather than zero expenses.
For amount ordering, use `get-report-operations` and its versioned continuation;
amounts are selected report contributions in the reporting currency, while source
legs remain complete operations. Bind the ordering to the displayed report by passing
its `valuation_snapshot` as `report_valuation_snapshot`. Missing valuations sort last.

For a default-currency summary, set `value_summary=true`: `valued_summary` covers
all scoped accounts independently of asset pagination, using current reference
quotes and per-account half-even rounding. Closing matches the Accounts Money
subtotal, or the explicitly selected account; income and expense keep the existing
flow filters. `valuation_complete=false` marks a
partial total. Native `summary` remains in original units with its own pagination.

Read the exact [command and problem-recovery contract](references/commands.md). For a problem, preserve its correlation ID, consult the stable code and field pointers, and retry only as described there. Financial HTTP operations go through the helper; the deployment reference separately permits public health probes. Import sources go through the helper; the read-only assessment workflow below separately permits inspection of owner-designated files.

For an owner-selected EasyFinance analysis, run `source-analysis` and `source-candidates`,
following every `next_offset`. Compare suggestions with the public structure reads
above. Show all account/currency conflicts and destination-only currency warnings;
no proposed mapping is approved automatically. Read-only local analysis does not
stage or promote anything. When the owner wants staging, follow the editable-import
commands in the reference: create from the pinned snapshot, append contiguous pages,
finalize, ask about every ambiguity and save explicit decisions with strong ETags.
Staging never changes current financial state. For a ready draft, run `preview-import`
and follow every consequence `next_offset`, keeping the same command ID and strong ETag.
Explain counts, all postings, warnings, roles and opening assumptions. Obtain fresh,
explicit owner confirmation immediately before `commit-import` with the unchanged
command ID, draft ID, ETag and opaque receipt handle. Read current balances,
transactions and overview after success. On an indeterminate outcome, retry that
exact commit, including after lost local result delivery. Recovery always checks current
server authority. A failed read-only preview requires a fresh complete preview; never
infer rollback from commit transport timeout or issue a new identity.
The full eight-scope promotion matrix applies equally to preview, commit and replay. The owner authorizes source selection at helper startup in a dedicated
non-checkout workspace; selected financial data may reach the authorized model provider.

Ordinary journal corrections use `list-history`, `preview-correction`, and `commit-correction` through the existing helper. Preserve omitted imported metadata and stable source identities; show current-versus-draft differences on stale revision conflicts and obtain fresh explicit confirmation. Use deleted journal/history views for restoration. Opening corrections stay in account configuration.

For owner-requested personal setup, use the versioned label/archive and bounded usage commands in [commands.md](references/commands.md). Labels never authorize changing referenced asset identity or converting quantities; archive retains financial effects/history. Configuration-only authority cannot read transaction-derived usage. Obtain explicit confirmation before either configuration change.

For other selected finance exports, follow the [migration profile contract](references/migration.md). A researched export route is not a verified native adapter. Stop on unsupported semantics instead of dropping records or guessing transfer relationships.

For service/wallet organization, use the manual structure commands in the reference.
Search `list-service-providers` before choosing a provider code. Multiple named service
instances may share one provider. Use the instance ID as `service_id` in `create-account` or
`set-account-organization` for a direct account. A wallet is optional.
Use `set-custom-service-provider` for a reusable definition limited to the selected space.
Public addresses and masked cards are references only. Creating a currency/token
account inside a wallet uses `create-wallet-account` atomically. KuCoin is currently
manual tracking: no credentials, API synchronization, price feed or AML execution.

### Household ownership and transaction fields

`get-household` reads the bounded space-specific people and single-choice field definitions (including archives). `set-person` and `set-transaction-field` accept a client-generated `resource_id`, `command_id` and `configuration` with `expected_version` (zero for creation), `name` and `archived`. A field also supplies `applies_to` (`expense`, `income`, `transfer`) and complete `options` (`id`, `name`, `archived`). Configuration reads/writes require their respective scopes. Used labels and applicability cannot change; archive options instead of removing them. Limits are 200 people, 64 fields and 32 options per field.

`get-account-owners` / `get-wallet-owners` take `resource_id`. Their matching `set-` commands also take `command_id` and `configuration: {expected_version, person_ids}` (up to 16 people). Account reads/writes require the corresponding account scope. Only accounts placed in a wallet inherit its owners. Direct service accounts have their own owners. Clear standalone owners before attaching; detached accounts start unassigned. Empty selection clears ownership. Ownership describes current organization, never access rights, historical allocation or ownership shares. Joint balances are counted once; personal totals overlap and must not be summed into a family total. Household people can exist without logins. No command grants another person access.

Expense/income/transfer preview and commit accept optional `custom_fields: [{field_id, option_id}]`. Supply at most one option per field, within the same space and applicable operation kind. The receipt binds this exact selection. Corrections preserve omitted fields, clear them with `[]`, and restore them from the selected historical revision. Archived selections may be retained/restored, but not newly selected. Journal/history/export return field and option identities and labels. Journal, export and reports accept `person_id`, `field_id` and `option_id` filters. Owner filtering uses current account ownership; no financial amount is rewritten.

Expense/income/transfer commands also accept optional `participant_id` from `get-household` people. This is revision-specific attribution, independent of account/wallet ownership and login access. Omit it on correction to preserve the participant; send `null` to clear it. Restore takes the participant from the selected revision. Archived people can be retained/restored but cannot be newly selected. Preview receipts and exact replay bind the selection. Journal/history return `participant: {id, name} | null`; the existing `person_id` filter still means current account owner.

### Transaction itemization
Expense/income preview commands accept optional `items`: ordered objects with `name`, exact `amount`, optional existing `category_id`, positive exact `quantity` (up to six decimal places), `unit`, exact `unit_price` and `discount`. At most 200 items; amounts are nonnegative and their sum cannot exceed the operation total. The undetailed remainder uses the operation category. The server alone creates category postings; never create extra expenses for item rows. Omitted correction items preserve them, while `[]` clears them. Restore copies selected historical items. Include all items unchanged in preview/commit/replay; review all category consequences. Item amounts are authoritative and optional price/quantity must not silently override them. The default-off user interface preference only controls PWA visibility, not API authority or stored data. OCR preparation does not authorize receipt upload or external transmission.

The helper selects `/itemized-transactions/preview` and `/itemized-transactions/commit` for nonempty items. These additive endpoints expose all category legs. Existing `/transactions` endpoints retain their two-leg response contract and reject nonempty items; journal corrections accept items through their existing additive command.

### Bank history asset identity

Initial bank history uses the owner-session PWA flow. Select an existing fiat
account whose immutable currency code matches the bank source. Mutable display
labels never establish currency identity. The import preserves existing openings
and rejects amounts that cannot be represented exactly in the account's scale.
For CSV/manual overlaps, explicitly choose an existing transaction to link;
equal values alone do not prove duplication. Links change no Ledger quantities.
Leave unresolved rows unselected for later review; exclusion is permanent.
For new bank imports and transfers, choose existing `tag_ids` or type exact new
names in `tags` (1–80 characters, at most 16 combined). New names are created
atomically with the confirmed entries; links and exclusions do not create tags.

Hosted account registration, provider callbacks and recent identity confirmation
are browser-only flows. A PAT cannot create/link accounts or confirm identity.
Direct the user to the PWA for email/Google sign-in and account security; never
ask for their password, email action link, OAuth code or provider token. Existing
space-scoped PAT behavior is unchanged.

Subscriptions and operation limits depend on deployment policy. Hosted Free/Pro
plans apply to one financial space; space ownership and payment management have
separate permissions. Financial features remain available on both plans.
Self-hosted installations without a plan policy have no Free/Pro limits, trial or
billing UI. Legacy account subscriptions and grants may remain for compatibility;
follow the PWA's explicit mapping flow instead of assuming they cover every space.
Checkout and the Customer Portal handle payment details in session-only browser
flows. Never request card data or provider credentials. Neither PAT nor MCP can
purchase or manage a subscription. Billing creates no Ledger postings.

## Budget planning

Use `list-budgets` for monthly expense limits and income targets. Use `get-budget-activity` for the frozen category members. After owner confirmation, `set-budget` creates (expected version zero), edits or archives a plan. The category determines direction. Use `limit` for the nonnegative planned amount in either direction. Preserve the client-generated budget ID and command ID on retries. Budget reads require `budgets:read` plus `transactions:read`; writes require `budgets:write` plus `configuration:read`. Missing foreign-asset valuation is incomplete, never zero. Planning writes never post transactions. See [commands.md](references/commands.md) for payloads.

## Debt tracking

Use `list-debts`, `set-debt` and `create-funded-debt` for the bundled Debts plugin. One dedicated account
per debt; never attach a shared account without explicit owner allocation. Linking
an existing account includes its current history and creates no money movement.
New cards may create an empty Ledger account. Use ordinary `preview-transfer` /
`commit-transfer` after fresh owner confirmation to lend, borrow or repay; principal
is never income/expense. Preserve exact command identity after uncertain transport.
Corrections use journal revisions; disabling the plugin preserves all history.
Use `delete-debt` only after explicit owner confirmation to remove the debt and
**all** transactions on its dedicated account, including funding, repayments and
any pre-existing opening. Explain that balances/reports change and the account is
archived, while audit history remains. Read `list-debts` first and bind its debt and
Ledger versions. On a stale response, reread and obtain fresh confirmation; on an
unknown outcome, retry the identical command ID and payload.
See [commands.md](references/commands.md) for directions, scopes and payloads.

For a new loan, prefer `create-funded-debt` after fresh explicit owner confirmation
of amount, date, direction and money account. It creates the card, dedicated account
and initial transfer atomically. It needs `transactions:write` in addition to the
metadata-write scopes; retries retain the full command and stable IDs. Existing
account linking remains a non-financial `set-debt` operation.

Payment calendar commands (`list-schedules`, `set-schedule`, `resolve-schedule`) are documented in [commands](references/commands.md#payment-calendar). Confirm the first date, exact template and automatic-versus-manual authority before writing a schedule.

Use the [property inventory](references/commands.md#property-inventory) for homes, vehicles and other individually valued possessions. Read or update the saved object’s household owners independently of its estimates. Confirm the selected people before replacing ownership. Confirm the object, exact estimate, currency and date before recording it. Property estimates affect net worth from their effective dates. Cash balances, income and expenses come from the ledger.

Historical price observations are separate from current display rates. Use the bounded
observation, freshness-policy and date-calculator commands in
[commands](references/commands.md#historical-observations-and-date-valuation). Obtain
explicit owner confirmation before writing exact observations or policies, preserve
mutation identity on retries, and always disclose missing/stale unvalued positions.

Explicit transfer fees are source-currency expenses inside one same-asset or FX transfer. Use the unchanged `preview-transfer` / `commit-transfer` helper commands with optional `fee`; review principal, fee/category, total debit, destination and any FX execution rate before confirmation. Follow `references/commands.md` for included/additional and correction preservation semantics.

### Crypto connections

Create or revoke crypto wallets/exchange credentials in the owner-session PWA at
Settings → Integrations → Wallets and exchanges. Persistent asset mappings and
loading schedules can be updated with the confirmed OAuth MCP tool setCryptoReviewSettings. Journal → Awaiting confirmation reviews
principal, swaps and actual fees as one atomic source group. Original source amounts
are display facts, separate from recalculated review components; never post them directly.
Use the same connection when replacing keys for the same account; the explicit replacement form retains
source identity and previous decisions. OAuth MCP can read private cached portfolios/history,
sync observations, retrieve price history and sender information, and explicitly
import supported reviewed source transactions through Ledger. See
[the MCP workflow](references/mcp.md#user-workflows-and-authority) for tools,
authority and retry rules. Cached observations alone never change Ledger. PAT and
local helper authority do not include these crypto workflows. Do not request wallet
private keys, seed phrases or signing approval to read public addresses. DeBank and
CCXT credentials are write-only; CoinGecko market credentials are server configuration.
