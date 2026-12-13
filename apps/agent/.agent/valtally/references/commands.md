# Command contract

For a fresh checkout, begin with [deployment and agent setup](deployment.md).
These commands apply to the Docker helper on macOS/Linux or the native Linux/Node 24
bundle, from an unrelated financial workspace. Docker users replace
`node scripts/helper.ts COMMAND --socket <absolute-socket>` with
`"$valtally_checkout/scripts/valtally-agent.sh" COMMAND`; keep all remaining flags
and JSON stdin. Host Node is unnecessary for Docker; native Node 22 is unsupported. In the examples below, replace `scripts/helper.ts` with the absolute
installed path. The working directory needs no checkout, dependencies or database access.

Local Docker agents use `setup-local` and `connect-local` from [deployment](deployment.md).
The selected installation's console prepares the space and automatic service access;
no manual PAT issuance or browser setup is required. The helper itself remains scoped
and cannot mint credentials. Local-console setup and finance mutations are distinct:
all preview/explicit-confirmation requirements below still apply.

For remote/SaaS/manual access, the owner creates/selects a space and issues a PAT after
password verification. Choose `space:read` plus the relevant account/configuration/
transaction scopes and `imports:read`, `imports:stage`, `imports:commit` for imports.
Supply the token privately through the inherited descriptor. Never ask for it in chat.
The localhost quick start creates `admin` / `admin` only when no owner exists.

The financial space is an ownership boundary identified by UUID, with no user-facing
name. `POST /spaces` accepts timezone, default locale and base asset without a name.
The deprecated `name` field remains accepted/readable for older API clients only.

The manual/native connection starts the helper once:

```text
node scripts/helper.ts serve --base-url <base-url> --space-id <uuid> --socket <absolute-socket> --token-fd <fd>
```

Agent-side commands need only the private socket:

```text
node scripts/helper.ts status --socket <absolute-socket>
node scripts/helper.ts list-accounts --socket <absolute-socket> [--cursor <uuid>] [--limit <1..200>]
node scripts/helper.ts list-categories --socket <absolute-socket> [--cursor <uuid>] [--limit <1..200>]
node scripts/helper.ts list-transactions --socket <absolute-socket> [--account-id <uuid>] [--cursor <snapshot:before>] [--limit <1..200>]
node scripts/helper.ts list-tags --socket <absolute-socket> [--cursor <uuid>] [--limit <1..200>]
node scripts/helper.ts list-journal --socket <absolute-socket>
node scripts/helper.ts list-history --socket <absolute-socket>
node scripts/helper.ts preview-correction --socket <absolute-socket>
node scripts/helper.ts commit-correction --socket <absolute-socket>
node scripts/helper.ts list-transfers --socket <absolute-socket> [--account-id <uuid>] [--cursor <snapshot:before>] [--limit <1..200>]
node scripts/helper.ts get-overview --socket <absolute-socket> [--limit <1..200>]
node scripts/helper.ts get-account --socket <absolute-socket> --account-id <uuid>
node scripts/helper.ts get-account-balance --socket <absolute-socket> --account-id <uuid>
node scripts/helper.ts create-account --socket <absolute-socket>
node scripts/helper.ts create-category --socket <absolute-socket>
node scripts/helper.ts preview-opening --socket <absolute-socket>
node scripts/helper.ts commit-opening --socket <absolute-socket>
node scripts/helper.ts preview-transaction --socket <absolute-socket>
node scripts/helper.ts commit-transaction --socket <absolute-socket>
node scripts/helper.ts preview-transfer --socket <absolute-socket>
node scripts/helper.ts commit-transfer --socket <absolute-socket>
node scripts/helper.ts cancel-preview --socket <absolute-socket> --receipt-handle <handle>
node scripts/helper.ts stop --socket <absolute-socket>
```

`create-account` reads exactly one newline-terminated JSON object from standard input:

```json
{"command_id":"<uuid>","name":"<1..80 characters>","account_type":"generic|cash|bank","accounting_role":"asset|liability","asset_id":"<uuid>"}
```

An optional `service_id` places the account directly under an active service in the space and additionally requires `configuration:write` on creation. A service can hold multiple accounts in the same currency.

Cash and bank roles are always `asset`; generic supports `asset` or `liability`. The helper constructs the single-asset public API request and idempotency header.

`create-category` reads exactly `command_id`, `name`, and `direction` (`expense|income`). Categories are reusable across assets; the API owns any hidden per-asset backing account.

`preview-opening` reads one newline-terminated object with exactly `command_id`, `account_id`, `asset_id`, natural signed `quantity`, and `effective_date`. A nonzero result contains the complete posting consequences, projected balance, and an opaque local `receipt_handle`; it never contains the raw receipt. For creation, canonical zero has no handle and no commit action. To revise an existing opening, read its `opening.revision_id` from `get-account-balance` and pass it as optional `expected_revision_id` in both preview and commit. A zero replacement removes the effect and retains its immutable history. Stale revisions require a fresh read and confirmation.

After showing every consequence, obtain fresh explicit owner confirmation. `commit-opening` then reads the unchanged five fields plus `receipt_handle`. A changed, unknown, expired, cancelled, or already-used handle is rejected locally before HTTP. Use `cancel-preview` if confirmation is withheld.

`preview-transaction` reads exactly `command_id`, `direction`, `account_id`, `category_id`, `asset_id`, positive canonical `quantity`, and `effective_date`. `commit-transaction` reads those unchanged fields plus `receipt_handle`. A transaction handle cannot authorize an opening or another command. After commit, page `list-transactions --account-id <uuid>` newest-committed-first and read the account balance before reporting success.

`preview-transfer` reads `command_id`, `source_account_id`, `destination_account_id`, `source_asset_id`, positive `source_quantity`, `destination_asset_id`, positive `destination_quantity`, and `effective_date`, plus optional metadata and `fee`. `fee` is null or `{asset_id, quantity, category_id, included_in_source}`: positive exact source-currency quantity and an expense category. A different fee asset is rejected. Fees are supported on both same-asset and FX transfers. With source quantity 100 and fee 2, included means transfer principal 98 / debit 100; additional means transfer principal 100 / debit 102. For a same-asset transfer destination_quantity must be 98 or 100 respectively; execution_rate is null. The execution ratio uses exchanged principal. A nonnull fee uses `/fee-transfers/preview` and `/fee-transfers/commit`; the ordinary transfer routes reject it, including replay. `commit-transfer` reads unchanged fields plus `receipt_handle`. Show the entered source amount, principal, fee/category, total debit, destination amount and any FX destination-per-source execution ratio before fresh confirmation; show all four same-asset or six FX fee legs (two or four without a fee). The helper binds the complete fee and its presence to the receipt. Current transfer `source_quantity` and coalesced history source legs mean total debit; `source_exchange_quantity` means principal. On correction, omitted fee preserves, null removes, and an object replaces. Editing an additional-fee history row starts with total debit minus fee; included starts with total debit. Delete and restore operate on the complete immutable snapshot. Hidden editing controls must omit an untouched fee, never send null. After commit, page `list-transfers` for both accounts, read both balances, and run `get-overview`; its foreign `unvalued_positions` are unknown value, never zero. An FX execution ratio is revision-local provenance, never a market observation.

`get-overview --limit` bounds only recent activity. Its per-asset `positions` and `unvalued_positions` are complete aggregates at one ledger version, without pagination or truncation. If a complete response exceeds the helper's 1 MiB boundary (with 4 KiB reserved for the output envelope), it fails explicitly with `api_response_too_large`; no partial financial aggregate is returned.

Output is one bounded JSON object. A failed public call includes `status`, stable `code`, `correlation_id`, and bounded `field_pointers`. With imports:read and configuration:read, import validation can also return the [precision diagnostic](import-runner.md#precision-errors). Fix field problems before retrying. Retry an unavailable or uncertain create with the unchanged `command_id` and input. A commit may be retried only after an indeterminate or explicitly retryable response, using the unchanged command, identifier, and receipt handle. A changed command needs a fresh preview and identifier; an idempotency conflict is definitive.

## Local EasyFinance analysis v1

The owner may add `--sources '<JSON array of absolute selected paths>'` to `serve`.
Start the copied package in a dedicated workspace outside the source checkout.
Selection is owner authority supplied at startup; do not choose or expand it yourself.
Without `--source-profile`, the fixed EasyFinance v1 contract applies; other selected CSV/TSV exports use the explicit [migration profile](migration.md). Source/API financial content
may reach the authorized agent's model provider. PATs and raw receipts never do.
Source selection uses Linux and Node 24 inside Docker, or the native Linux runtime. No source paths are returned.

```text
node scripts/helper.ts source-analysis --socket <absolute-socket> [--offset <0-based-integer>] [--limit <1..200>]
node scripts/helper.ts source-candidates --socket <absolute-socket> --file-handle <f1..f16> [--offset <0-based-integer>] [--limit <1..200>]
```

Both return `data.items`, `total`, `next_offset`, profile `easyfinance-local.v1`, and
`approved_mappings: false`. Follow `next_offset` until null; pages can contain fewer
items than requested to fit 1 MiB. Do not skip a failing item or treat a partial
traversal as complete. Limits are 16 files, 16 MiB per file/complete set, 100,000 data
records across the set, 64 KiB decoded fields and 64 MiB retained serialized analysis.
Oversized individual records fail explicitly; financial text is never truncated.
Files are read once, read-only, before readiness. Later filesystem changes do not
change the analysis. New selection requires an owner-started session.

Compare proposed names and currency labels with `status`, all `list-accounts` and
`list-categories` pages, and `get-account` when needed. Space/account reads embed
canonical asset identities. Exact name equality is a suggestion, never approval;
asset labels are opaque and must be mapped explicitly. Use `list-assets` and `list-tags` when those reference mappings are needed; follow
their bounded pagination as described below.
Show conflicting account/currency observations and the explicit destination-only
currency warning to the owner. System categories, transfer categories and reporting
amounts remain readable provenance only; they do not create domain data or prices.
Income uses the source-named receiving account. Both FX amounts remain authoritative.

`source_*` errors are local typed diagnostics with handles/ordinals/columns only.
Correct the selected source or reduce the selected set with the owner, then restart;
do not silently drop rows or reinterpret the fixed format. A malformed/non-positive
advisory rate blocks; `source_rate_mismatch` warns without rewriting quantities.
`insufficient_scope` on a structure read is independent of local file authority:
ask the owner to grant the required read scope and start a new session, then retry
the read. Do not infer an empty structure from denied, failed or incomplete reads.
Analysis commands never call an API, stage a draft, or mutate financial state.

## Editable import staging

Use `create-import`, `append-import`, `get-import`, `list-imports`,
`import-candidates`, `import-proposals`, `finalize-import`, `revise-import`,
`fail-import` and `cancel-import` with `--socket <absolute-socket>` only. Except
`list-imports` (no input), each takes one newline-terminated JSON object on stdin,
within the unchanged 16 KiB protocol bound. Extra fields, paths, weak ETags and
caller-supplied source pages/manifests are rejected locally.

| Command | Exact input fields |
|---|---|
| `create-import` | `command_id` (UUID) |
| `append-import` | `command_id`, `draft_id`, `etag`, `offset` |
| `get-import` | `draft_id` |
| `import-candidates`, `import-proposals` | `draft_id`, `offset` |
| `finalize-import`, `fail-import`, `cancel-import` | `command_id`, `draft_id`, `etag` |
| `revise-import` | `command_id`, `draft_id`, `etag`, `proposal_id`, `decision` |

Creation uses the pinned startup snapshot's exact manifest. Append uses global
file-selection/data-record order, at most 200 rows and a 65,536-byte request page.
Use the returned `received_count` as the next append offset and returned strong
`etag` for the next mutation. A candidate above 49,152 serialized bytes fails with
`source_record_staging_limit`; nothing is truncated. Finalize only when received
and total counts match. It proposes every currency/account/category/single tag
with no confirmed decision. Read responses remain bounded to 65,536 bytes; follow
`next_offset` and discard old page assumptions if the ETag changes.

Writes require `imports:stage` and return only IDs, versions/status and aggregate
counts. Full drafts, file manifests, candidates and proposals require `imports:read`.
A write grant does not grant a read. Current account/configuration reads retain
their separate scopes. The PWA can create another draft from an already staged
selection; first source selection remains in the helper.

`decision` is null to clear a choice, or the exact public OpenAPI `ImportDecision`:
`new_asset` (explicit `definition`), `existing_asset` (`id`), `new_account` (`name`,
`role`, `opening`), `existing_account` (`id`, `opening`), `new_category`/`new_tag`
(`name`), or `existing_category`/`existing_tag` (`id`). Every non-null decision
includes `confirm_warnings` (boolean). An asset definition contains `code`,
`kind`, `decimalPlaces`, `displayPrecision`, `network`, `contractAddress`; fiat
coordinates are null. An opening is exactly `{ "mode": "none" }`, or `mode: "amount"`
with canonical signed `quantity` (including zero) and `effective_date`.

Ask the owner separately about asset identity, generic account asset/liability
role, optional opening amount/date, directional categories and exact single tags.
Explain every inference/conflicting source assumption before acknowledging it.
Do not treat prefills, exact-name suggestions or destination-only currency guesses
as confirmation. Source quantities and identities are immutable facts; only target
choices change. A `ready` draft is resolved for later preview, not posted history.
Every revision invalidates earlier preview/version assumptions.

On uncertain transport, retry the exact input, key and ETag. A timeout does not
establish rollback. Changed content under the same key conflicts; stale ETags
require a fresh read and deliberate correction with a new key. Never automatically
rebase a financial choice. Cancel physically erases source-derived content. Failed
unpromoted data remains until cancel or seven-day expiry; logical expiry denies
reads immediately, and the next authenticated same-space import request purges
expired staging before work. Cleanup failure blocks the request. No idle worker
or physical deletion SLA is implied.

### Confirmed atomic promotion

| Command | Exact stdin fields |
|---|---|
| `preview-import` | `command_id`, `draft_id`, `etag`, `offset` |
| `commit-import` | `command_id`, `draft_id`, `etag`, `receipt_handle` |

Both commands use `--socket <absolute-socket>`. Preview validates the entire ready
plan and all resources; each response includes at most 100 complete consequences.
The consequence array is bounded to 900,000 encoded bytes. The helper accepts the
complete server response within its 1 MiB output bound, reserving 4 KiB for its JSON
envelope. Confirmed comments become immutable Ledger revision
metadata and appear in preview and current transaction/transfer reads; source-only
diagnostics remain in staging and are purged. Follow returned cursors even when a
page is smaller than the requested count. No comment is silently truncated.
Follow every `next_offset` and preserve the command ID and ETag. Each new page
replaces the prior unused handle for that import command; use the latest handle.
Attempted handles remain available for unchanged recovery. Any changed
`plan_digest` or `resource_digest` requires discarding the earlier preview and
reviewing a fresh complete preview. The raw signed receipt stays in helper memory.
Show the owner the full counts, bounded warnings and complete financial consequences,
then obtain fresh explicit confirmation immediately before the unchanged commit.
Confirmation is a UX requirement; custom API clients still need server authority.

Preview, commit and exact replay all require `imports:read`, `imports:commit`,
`transactions:read`, `transactions:write`, `accounts:read`, `accounts:write`,
`configuration:read` and `configuration:write`. `imports:stage` does not substitute
for any of them. Public operation IDs are `previewImportPromotion` and
`commitImportPromotion`, under `/spaces/{space_id}/imports/{draft_id}/promotion/`.

Promotion alone has one 30,000 ms total envelope starting before helper command
serialization, with at most 25,000 ms in its transaction and 5,000 ms reserved for
response. The helper supplies a shrinking absolute deadline through its socket and
HTTP; the server caps it and cannot be made to enlarge its allowance. Ordinary
commands retain their existing five-second behavior. No keepalive, chunks or worker
extend a promotion attempt.

`promotion_preview_unavailable` means the read-only preview could not be delivered;
obtain a fresh complete preview. It does not imply a financial mutation.
`promotion_indeterminate` means the commit transport cannot establish the durable outcome.
Retry the unchanged commit and handle. An attempted handle remains available for
exact recovery even after receipt expiry; an unused expired, consumed or unknown
handle cannot authorize a new mutation. The CLI automatically acknowledges a received
successful local result, consuming the handle. If that local delivery is lost, only
the bound receipt remains: unchanged retry calls the public API and checks current
authority again, without caching financial results. Stop and cancellation still wipe
receipts. If an aborted attempt requires a fresh preview, keep the same
command/idempotency identity and
obtain fresh owner confirmation. Never reuse a handle for another operation or
change a command to make a retry succeed.

Success atomically commits owner state, minimized keyed source links, durable result,
audit and outbox, then physically purges staging in that transaction. Exact authorized
replay works after purge and receipt expiry without new financial effects. The same
source set with changed assumptions conflicts and requires disposable rebuild. An
unchanged historical set and plan returns its original result even after later imports.
A new incremental set may only add files while every previously imported file remains
byte-identical with the same row count; changed or missing prior files fail safely.
After success, read current transactions, relevant exact balances and overview before
claiming completion. Synthetic measurements are not real-source acceptance; accessing
actual owner-selected sources and Step 9 qualification require their own authority.

## Session loss and journal delivery recovery

Opening, expense/income and transfer commits use the same acknowledged-delivery
rule as import commits: a successful local CLI response consumes the handle. Lost
local delivery or an indeterminate HTTP result retains only the bound receipt for
an exact retry through the public API under current authorization. No financial
result is cached. Handles contain 256 random bits and belong to one fixed PAT,
space and helper process. They cannot be moved to a new helper session.

An attempted receipt may outlive its preview expiry only for recovery. If the
server reports `preview_receipt_expired` before first execution, read current state,
repeat the complete preview with the same command identity and unchanged input,
and obtain fresh explicit confirmation before committing the new handle. Use the
stable public error code actually returned; never infer success or rollback from
transport failure. Changed input needs a new identity and full confirmation.

Cancellation, idle stop and normal termination wipe memory. A killed process has
no persistent receipt store; a stale socket is not a recoverable session. Ask the
owner to start a new helper with the same authorized PAT/space, read authoritative
state, and retain the original command identity. With no retained handle, obtain a
fresh complete preview and confirmation before retrying; if preview is now denied
or state cannot establish the outcome, report it as unresolved instead of inventing
a replacement mutation. Process isolation protects secrets from other OS users;
these instructions are not an OS sandbox against arbitrary code run as the owner.


## Accounting workspace additions

`list-journal` reads one newline-terminated JSON object from stdin (use `{}` for all
history). Optional fields are `limit` (1–50), `cursor`, `account_id`, `asset_id`, `from`, `to`,
`kind` (opening/expense/income/transfer), `category_id`, `tag_id`, `tag` (exact name, at most
80 characters), `search` (at most 200 characters), `order` (asc/desc), and
`summary_cursor`, and `value_summary` (boolean). It reads the additive `/journal` API with `transactions:read`.
With `value_summary: true`, `valued_summary` reports closing, income and expense
in the space's default currency using current reference rates and per-account
half-even rounding. Closing includes only Money-group accounts unless an account
is explicitly selected; income and expense preserve the existing flow selection.
Valued totals are independent of either cursor;
`valuation_complete: false` marks missing quotes on nonzero quantities.
Journal pages accept `limit` from 1 through 200 (default 50), subject to the existing response-byte bound. Changing page size restarts pagination.
Each current operation appears once with both user legs for a transfer and exact
asset quantities. Follow `next_cursor` for operations; follow `summary_next_cursor`
independently for additional units. Every continuation must include the initial
`ledger_version` and `selection_version` returned by the first page. On 412 discard
all collected pages and restart; never append a new snapshot to the old one.
Changing filters resets both cursors and versions. The legacy HTTP cursor-only
mode is best effort; the helper requires the version pair for either cursor.
Opening/change/closing totals use only account/asset/date scope. Matching change and
income/expense use all filters. Never sum different units or infer valuation from FX.

Transaction and transfer preview/commit input additionally accepts optional
`merchant` (optional seller/counterparty, at most 2,000 characters; null clears it),
`comment` (at most 2,000 characters) and `tags` (at most 16 unique nonempty names,
each at most 80 characters), plus `tag_ids` for exact existing tag identities. At most
16 combined names and IDs are accepted, with at most 800,000 bytes of JSON-encoded
tag names so a complete operation fits the bounded journal response. Use IDs to reuse imported names, including
commas, surrounding spaces and long names. Never trim or split names. Any nonempty
`tags` name path requires `configuration:write` at preview, commit and exact replay,
even when the name already exists; `tag_ids` reuse needs only the operation scopes.
Preserve these fields unchanged through confirmation, commit and retry. Missing names are created
atomically with the journal revision, audit and outbox. Preview and cancellation
create no metadata or financial effects. Use `list-journal` to inspect saved metadata.

`list-tags` reads the additive `GET /tags` endpoint, which uses `configuration:read` and stable UUID pages
(up to 200, bounded by response bytes). `tag_id` filters the full journal by an
existing tag identity, including imported names longer than manual-entry limits.


`list-journal` additionally accepts `state: "posted" | "deleted"` (posted by default). Deleted rows retain recognizable snapshot details but have no financial effect. `list-history` reads one stdin JSON line with `entry_id`, optional `limit` (1–20) and optional numeric revision `cursor`. Follow `next_cursor` for bounded complete historical snapshots and exact tag identities.

`preview-correction` reads `{ "command_id": "<uuid>", "correction": { ... } }`. The correction has `entry_id`, `expected_revision_id`, and `action` (`edit`, `delete`, or `restore`). Edit supplies exactly one `transaction` or `transfer` using the public API command shape (nested `amount` or `source_amount`/`destination_amount` with `asset_id` and canonical `quantity`). Restore supplies `restore_revision_id` naming a posted snapshot of this same entry; delete supplies neither. Opening corrections belong to account configuration.

Omit `merchant`, `comment`, `tags`, and `tag_ids` inside an edit to preserve current imported metadata exactly, including long comments and names. Explicit existing `tag_ids` reuse exact identities; explicit new `tags` names require `configuration:write` even on replay. Never truncate imported text to construct an unrelated correction. Both correction endpoints require `transactions:read` and `transactions:write`.

Show the full proposed snapshot and every projected balance, and obtain explicit confirmation (especially deletion). `commit-correction` reads the identical `command_id` and `correction` plus the returned local `receipt_handle`. The helper binds the complete normalized command, expected revision, selected restore snapshot and metadata; it hides the raw server receipt, retains an uncertain attempt for exact retry, and acknowledges only after delivery. A stale revision returns `journal_revision_conflict`: keep the draft, read current history, explain the differences, then obtain a new preview and confirmation. Deletion writes a posting-free tombstone; restoration creates a new revision. Original import replay cannot undo these corrections. Read the journal/history and affected balances after success.

## Personal display and account lifecycle

`get-currency-catalog --socket <socket>` reads all server-supported fiat definitions plus native BTC and ETH (`configuration:read`). It creates no assets. Before account creation, read all `list-assets` pages and reuse an existing code by ID, preserving its stored scale/network. Otherwise pass the chosen catalog definition unchanged as the inline `asset_policy.asset` to `create-account` or `create-wallet-account`; asset and account commit atomically. The catalog is not an exchange-rate source. Other tokens retain explicit network/contract definitions.

`list-assets --socket <socket> [--cursor <uuid>] [--limit <1..200>]` returns bounded asset pages (the server caps these at 50). `list-accounts` additionally accepts `--state active|archived`; omission retains the complete account list.


`set-asset-presentation --socket <socket>` reads one JSON line with `command_id`, `asset_id`, `expected_version`, `display_name` (string or null) and `short_designation` (string or null). It requires `configuration:write`. These are presentation labels only: never change code, kind, network, contract, scale, account binding, postings or infer an ISO/valuation mapping. Read `presentation_version` from `list-assets`. Get explicit owner approval of the labels, then use a stable command ID; retry indeterminate delivery only with identical input. A stale version requires rereading and fresh approval.

`set-account-archived --socket <socket>` reads `command_id`, `account_id`, `expected_version`, `archived` (boolean). It requires `accounts:write`; the version comes from `get-account`. Explicitly confirm archive or unarchive. Archive hides new-entry choices, never deletes or zeroes balances/history. Existing historical operations retain their original account and remain correctable. Exact retry has no second effect.

`list-entry-choices --socket <socket>` reads `kind` (`tag`, `expense` or `income`) with optional `search`, UUID `cursor` and `limit`. It requires **both** `transactions:read` and `configuration:read`. Results contain bounded Recent (by current revision confirmation time, then ledger version and exact identity), Frequent and remaining matches derived from this space's current nondeleted history. Always reuse exact IDs/names, including commas, whitespace and long imported names. Never infer financial usage from configuration-only reads or a partial journal page. These commands add no secret input method or browser persistence.

## Account organization

`set-account-organization --socket <absolute-socket>` accepts one JSON line with
`command_id`, `account_id`, `expected_version`, `name` (1–80 characters),
`group_name` (1–80 characters or null), and `favorite` (boolean). Show the exact
proposed name, group and favorite status and obtain owner confirmation first. It
requires `accounts:write`; the stable resource result replays without another
effect. A stale version requires a fresh account read and renewed confirmation.
Roles and historical revisions remain unchanged. Set `service_id` or `wallet_id` to move the account atomically. Either non-null choice clears the other. Null clears that field and omitting both preserves placement. Explicit owners are allowed for direct service accounts and block wallet attachment. Optional `asset_id` selects an existing asset, or `asset` accepts the exact selection supported by account creation. They are mutually exclusive. Currency correction requires no retained history or business/integration references, rechecked by the server; never relabel historical money. Omission preserves legacy behavior and replay identity.

`get-account-editability --socket <socket>` accepts one JSON line with `account_id`, requires `accounts:read`, and returns advisory `version`, `can_change_currency`, `can_delete`, `reason` and `has_explicit_owners`. `reason` is null, `history` or `linked`; zero balance does not prove eligibility. `delete-unused-account --socket <socket>` takes `command_id`, `account_id`, `expected_version` and requires `accounts:write`. Obtain explicit owner confirmation of permanent removal first. It retains a terminal identity for audit/replay, clears its placement and hides the account from ordinary active/archived reads. Exact create/delete replay cannot restore it. Used accounts must be archived instead. Retry uncertainty with the identical command; reread and reconfirm after stale-version rejection.

`list-accounts` also accepts `--search <name fragment>`, `--group-name <exact group>`
and `--favorite true|false`. Filters apply before UUID pagination; they do not
change journal scope or financial totals. Groups are optional account labels,
and favorite accounts remain one account each.

The journal's browser account filter uses the REST list's optional `order=usage`
mode. It additionally requires `transactions:read`: favorites first, then the
number of current posted non-opening operations confirmed within the last 30
days, then case-insensitive account name and UUID. The entire filtered directory
is ordered before pagination. Restart pagination after changing filters, account
organization or history. The schema-driven `valtally_listAccounts` MCP tool exposes the same optional mode
and checks the same scopes. The helper and compact `valtally_accounts` MCP tool
retain their accounts-only UUID directory.



## Category and tag management

`list-categories` and `list-tags` also accept `--state active|archived` and
`--search <literal-substring>`. Omit state to include historical archived references;
filters apply before bounded UUID pagination. Names do not establish identity.

`list-categories --direction expense|income` narrows the complete category collection
before pagination and combines with state and search. Omit direction for both types;
restart pagination after changing filters.

`get-category` and `get-tag` accept one JSON line with `resource_id` and require
`configuration:read`. Use the returned version to review a conflict.
`set-category` and `set-tag` accept one JSON line with `command_id`, `resource_id`,
`expected_version`, `archived` (boolean) and optional `name` (1–80 characters).
Omit name when only changing archive state, including for long imported names.
These writes require `configuration:write`; show the proposed change to the owner
before submitting it. Retain the same command ID and body for uncertain retries.
On 412, read the saved reference, review the differences and obtain a fresh explicit
save intent before using the new version and command ID. Never overwrite blindly.

Rename/archive never changes reference identity, category direction or old financial
postings. New operation choices omit archived references. Existing journal edits and
restores may retain their archived references; historical reads and import replay
remain available. Archiving is reversible and is not deletion or a financial correction.

## Per-unit reports and selected journal export

`get-period-report` reads one JSON line with required `asset_id` and `group`
(`categories` or `months`), plus optional `account_id`, `category_id`, `tag_id`, inclusive `from`/`to` dates,
`cursor` and `ledger_version`. It calls `getPeriodReport` with `transactions:read`.
Exact category expenses and monthly income/expense/change/closing values use current
posted revisions, including archived references. Monthly balances include prior
history within the same category/tag selection; filtered cumulative sums are not
whole-account balances. Months with no selected-period activity have no row. Transfers affect
balances but never become income/expense. Units are never converted or added together.

Follow `next_cursor` with the returned `ledger_version` for the next bounded page.
A 412 means financial revisions changed: discard the multi-page result and restart.
Labels reflect the configuration at each page read. Drill down with `list-journal`
using the same account/asset/date/category/tag selection and the row category or month range.

`export-journal` reads the `list-journal` JSON selection, without `summary_cursor` or `value_summary`,
plus optional `ledger_version` and `selection_version`. It calls `exportJournal`
with `transactions:read` and returns exact JSON operations (including every leg of a selected transfer),
`next_cursor`, `ledger_version` and `selection_version`, at most 50 operations per
page. Export starts without a cursor; continue with the returned cursor and both versions until the cursor
is null. Never label one page as the complete export. On 412 discard all collected
pages and restart. Text-filtered selections also reject account/category/tag
configuration changes; ID-filtered selections may show current labels. Do not emit
or retain an incomplete result as a successful export.

Keep decimal strings exact and private output within the owner's selected authority.
JSON export is machine-readable. The PWA's CSV encodes every data cell as quoted
text with a leading apostrophe, preserving exact digits and preventing spreadsheet
formula execution; doubled quotes protect embedded commas, quotes and newlines.
A converter must preserve equivalent text safety. Export is not a backup.

## Other migration sources

For non-EasyFinance sources the owner may additionally select `--source-profile` at startup; see [migration profiles](migration.md). The same staged-import commands apply.

## Services and wallets (manual structure)

These commands use JSON stdin and `--socket`, including list/get commands. All
resources belong to the selected space. `list-services`, `list-wallets` and
`list-wallet-references` accept `{ "limit": 200 }` with optional `cursor`; follow
`next_cursor` to null. `get-service`, `get-wallet` and `get-wallet-reference` accept
`resource_id`. Reads require `accounts:read`.

`set-service`, `set-wallet`, `set-wallet-reference` and `set-account-wallet` accept
`resource_id`, a stable UUID `command_id`, and `configuration`. Structure creation
uses a client-generated `resource_id` and `expected_version: 0`; edits use the
saved version. Configuration fields match the respective public OpenAPI bodies:

- Service: `expected_version`, `name`, `provider` (e.g. `kucoin`), `kind`
  (`bank|exchange|fintech|other`), `archived`. Multiple named profiles can share a provider.
- Wallet: `expected_version`, `name`, `service_id` (nullable), `kind`
  (`custodial|self_custody|bank|cash|other`), `archived`. Bank/custodial wallets need a
  service; self-custody/cash wallets are standalone.
- Reference: `expected_version`, `name`, `wallet_id`, `kind` (`address|card`),
  `network`, `address`, `last_four`, `archived`. Address needs network and public
  address with null last_four; card needs null network/address and optional four digits.
- Account membership: `expected_version` of the existing account and nullable
  `wallet_id`. Null detaches; account ID, role, asset and history are retained.

`create-wallet-account` accepts the same envelope; `resource_id` is the wallet ID
and `configuration` is the existing create-account body (`name`, `account_type`,
`accounting_role`, `asset_policy`). Asset selection accepts an existing `id` or the
complete inline definition (`code`, `kind`, `decimal_places`, `display_precision`,
`network`, `contract_address`). It atomically creates the account and attaches it,
returning `account_id`. It requires `accounts:write` and `configuration:write`;
other structural writes require `accounts:write`.

Obtain owner confirmation before writes. Retry an uncertain request with the exact
same identifiers and input. For 412, read the current resource, show differences,
and ask the owner to confirm a new command; never silently overwrite the draft.
Archive retains history and balances; new attachments require active parents.
A wallet contains at most one account per asset/role. Card references and public
addresses have no additional balance. Use distinct asset IDs/codes for network
variants; labels never merge financial identity. No key, seed, API secret, full card
number, external synchronization or AML check is accepted or performed here.


## Provider catalog and personal instances

`list-service-providers` accepts `{ "search": "Revolut", "limit": 30 }` with optional
`cursor`. Search is bounded to 80 characters and matches catalog names, aliases, codes,
regions and categories. Follow the returned code `next_cursor` to null; this cursor
is a provider code, not a UUID. Results combine the bundled catalog and this space's
custom definitions. `icon_url` is a local immutable PNG path or null; never fetch a
remote favicon from the helper or browser.

`set-custom-service-provider` accepts the usual `{ "resource_id": "<uuid>",
"command_id": "<uuid>", "configuration": { "expected_version": 0,
"name": "Community bank", "kind": "bank", "archived": false } }` envelope.
Kinds are `bank|exchange|fintech|other`. It requires `accounts:write`. Names are unique ignoring surrounding spaces and case within
a space. Retry the exact envelope on uncertain delivery. `get-custom-service-provider`
reads a definition by UUID. Shared catalog definitions cannot be edited through it.

Pass the selected result's `code` to `set-service.provider`; custom codes use
`custom.<resource_id>`. Set `set-service.name` independently for each personal
instance, e.g. Personal and Travel, and use the provider's kind. Existing free-form
provider codes remain readable and editable. Renaming a custom definition updates
its provider label without renaming its instances. Archiving it prevents new
attachments while retaining existing instances and all financial history.


`get-report-analysis` accepts optional `asset_id`, legacy `account_id`, `category_id`,
`tag_id`, `person_id`, `field_id`, `option_id`, `from`, and `to`. Include/exclude
`account_ids`, `exclude_account_ids`, `category_ids`, `exclude_category_ids`,
`tag_ids`, `exclude_tag_ids` are CSV strings of 1–50 UUIDs. Values within an included
list combine with OR; dimensions and legacy single IDs combine with AND. Exclusions
win; category lists include descendants and match allocations, not whole split entries.
Omit `asset_id` for all units converted into the space's primary fiat currency at
 today's cached reference rates, independently of operation dates. Complete aggregates
exclude openings and transfer principal; transfer fees are expenses. Exact half-even
category/month cells (`category_months`) sum to category, month and overall totals.
Use `get-report-tag-expenses` separately for each period. To match the displayed analysis, pass its `valuation_snapshot` as `report_valuation_snapshot`. Each selected expense
appears under every attached tag; an ID and name of `null` mean no tags. Tag amounts
overlap and use independent category/month conversion rounding, so do not sum them
or infer shares of the overall total from their sum. Groups are alphabetical and
page at 50 or fewer depending on bytes; pass `tag_cursor` with `tag_snapshot` until
`tag_next_cursor` is null. Restart on 412. A null amount means no available
valuation; `incomplete` marks groups with any missing rate.
Pass both `compare_from` and `compare_to` to read a second period under the same ledger
lock and rate snapshot; `comparison` contains totals, categories, days, months, category_months and missing assets.
Both periods support the same chart, cash-flow, table and matrix presentations.
For source drilldown, use `list-journal` with the same filters, `report_flows: true`,
`include_transfer_fees: true`, the clicked date range and optional exact `category_id`.
For a tag row, retain the original filters and add `report_tag_id` for its ID, or
`report_untagged: true` for the untagged row. These are additional AND restrictions.
For the chart's remaining categories, use `get-report-operations` with
`report_other: true`, `report_other_snapshot` from that period's `grouping_snapshot`,
and the original expense or income `kind`.
`get-report-operations` returns a bounded page ordered by the absolute selected
report contribution in the report currency. Pass the corresponding analysis
`valuation_snapshot` as `report_valuation_snapshot` to bind the displayed ledger and
rates. Set `order` to `asc` or `desc` and
carry its cursor, ledger version and selection version together. Missing rates sort
last with a null amount; changed rates or selections invalidate the continuation.
Source legs remain complete operations and can differ from these sorted amounts.
Rows and journal summaries still describe complete source operations within the account
scope; use report-analysis for selected allocation totals. Retain filters and both
continuation versions on subsequent pages. Do not calculate percentages from a zero
baseline or treat unvalued amounts as zero.
`unvalued_assets` explicitly marks incomplete totals. `get-valuation` accepts an
empty object and returns source rates for shared monetary display. Rates are
stored installation-wide in PostgreSQL and refreshed daily by the scheduler.
Reads never fetch prices. Google Finance supplies fiat with Frankfurter fallback;
CoinGecko supplies crypto. Only public instrument identities leave the server.
Use an optional quote.basis numerator/denominator for exact cross-rate calculation;
its decimal rate is a display value.

### Optional receipt items
Transaction protocol messages accept `items` with `name`, exact `amount` and optional `category_id`, `quantity`, `unit`, `unit_price`, `discount`. Quantity supports six decimal places; money uses the transaction asset precision. Maximum 200 items and 64,000 UTF-8 JSON bytes. Item totals must not exceed the operation total; the remainder uses the operation category. Example synthetic item: `{"name":"Synthetic milk","amount":"6","quantity":"3","unit":"unit","unit_price":"2"}`. Amounts are authoritative; arithmetic discrepancies must be reviewed rather than silently rounded.

Nonempty items select the additive `/itemized-transactions/preview` and `/itemized-transactions/commit` endpoints, with the same permissions, immutable identity and producer boundary. Both requests carry the same complete items; modifying a position invalidates the preview handle. No items retains the original endpoints and response shape. In journal corrections, omission preserves detail, `[]` clears it, and restore copies selected historical items. The PWA visibility preference never alters API permissions or deletes data. OCR has preparation code only and is not an available upload or automatic entry command.

Itemized transaction/correction protocol envelopes are bounded at 128 KiB to carry the 64,000-byte item collection plus existing metadata. Other decoded protocol commands retain the 16 KiB bound.

Bank-provider credential administration is owner-browser-session-only. The helper
and its PAT cannot register, read secret material or exercise bank credentials.
Never ask for a provider private key or SimpleFIN setup/access token in chat.
The configuration API does not itself authorize a bank or import its data.

### Direct bank history

Initial Enable Banking history uses the owner-session PWA at Settings → Bank
connections → Import bank history. These routes are not PAT/helper capabilities;
do not ask for the owner's cookie, provider key or continuation token. The owner
fetches and reviews history, maps an account, explicitly selects categories or
transfer counterparts, or links an existing transaction after reviewing exact-match
candidates, and confirms the batch. A link preserves bank provenance without
creating postings. Leave unresolved rows unselected; exclusion is permanent.
Actions, categories and existing tags can be assigned individually or to selected
rows, including selections hidden by search. Expense/income and transfer decisions
accept optional `tag_ids` (at most 16 distinct existing tags in the same space).
Tags are recorded only on newly created revisions; links and exclusions accept no
tag changes. Completed loads are hidden from the PWA confirmation queue, not erased.
Remote OAuth MCP exposes this workflow through readBankHistory/applyBankHistory
under its existing space-bound read/write grant; it does not expose bank secrets. Existing account
creation/opening preview commands remain available under their normal scope and
confirmation contracts. After the owner imports, use ordinary scoped journal and
balance reads to inspect the result. Pending observations are not Ledger postings.


### Property inventory

Each command takes one JSON line on standard input and `--socket <socket>`. Reads require `transactions:read` and writes require `transactions:write`.

| Command | JSON input |
| --- | --- |
| `list-property-objects` | `{}` returns up to 200 objects with their version, currency and latest valuation. |
| `list-property-valuations` | `{"object_id":"<uuid>"}`. Follow `next_cursor` as `cursor` for older dates. |
| `get-property-owners` | `{"object_id":"<uuid>"}` returns the object version and current household `person_ids`. |
| `set-property-owners` | `{"object_id":"<uuid>","command_id":"<new uuid>","body":{"expected_version":1,"person_ids":["<participant uuid>"]}}`. Choose up to 16 people from `get-household`. An empty list clears ownership. Archived owners may be retained. |
| `create-property-object` | `{"object_id":"<new uuid>","command_id":"<new uuid>","body":{"name":"Apartment","category":"real_estate","icon":"house","asset_id":"<space base asset UUID>","effective_date":"2026-01-01","quantity":"150000"}}` |
| `set-property-valuation` | `{"object_id":"<uuid>","command_id":"<new uuid>","body":{"expected_version":1,"effective_date":"2026-02-05","quantity":"152000"}}` |

The chosen currency stays with the object. A valuation on a new date extends history; using an existing date replaces that day's estimate. Zero is a valid amount. After user confirmation, retain the full request and command ID for safe retries. Refetch the object's version after a conflict before proposing a changed write. Objects contribute once to current and historical net worth. Their estimates do not change account balances or create journal entries. Existing ledger property accounts still contribute their signed balance, including archived accounts. Check for an existing representation before adding the same possession.

### Fixed account groups

Account reads expose `account_group`: `money`, `receivables`, `liabilities`, `investments`, or `property`. `create-account` and the `create-wallet-account` configuration accept the optional field. Omission defaults assets to `money` and liabilities to `liabilities`; explicit groups must match the financial role. A liability uses the `generic` account type. `list-accounts --account-group <code>` filters before pagination.

`set-account-organization` accepts optional `comment` (up to 2000 characters; null clears it and omission preserves it) and optional `account_group`; omission preserves it, including when an older client changes custom `group_name` or `favorite`. Reclassification never changes postings, asset identity or role. Confirm the proposed metadata edit and preserve the exact command on retry. Cross-role moves are rejected. Existing custom group labels remain separate.

`get-account-group-summary --socket <socket>` reads one JSON line `{}` and requires `transactions:read`. It returns all five groups with complete account/archived counts, original positions, quote provenance and signed reporting-currency subtotals. The separate property inventory contributes its valued subtotal to capital; `history_months` accepts `"1"`, `"6"` or `"12"` for dated capital. Each account is converted and rounded half-even once before grouping, so metadata reclassification cannot change capital. Totals cover all pages and include archived accounts. Missing quotes produce explicit partial valuations. Liability subtotals normally have a negative ledger sign; a positive liability position is an overpayment. Investment/property values are recorded balances, not automatic market appraisals. Principal lending, borrowing and repayment use transfers; interest/fees use income/expense.

### Current exchange rates

`get-valuation` lists every added asset, its explicit pricing code, nullable current quote,
and `configuration` (source, version, manual pair/rate/observed_at). It requires
`transactions:read`. `set-asset-rate` requires `configuration:write` and takes
`command_id`, `asset_id`, `expected_version`, `source` (`automatic`, `frankfurter`,
`google`, `coinbase`, `manual`), `quote_asset_id` (the current primary currency), and `rate`
(a positive exact decimal string for manual, null otherwise). Obtain explicit owner
confirmation of the pair, source and rate. Manual orientation is 1 asset = rate quote
asset; the server timestamps the observation. Fiat pairs expire after seven days,
other pairs after 24 hours. Changing primary currency leaves a manual quote missing
until explicitly replaced. No silent fallback, transaction-derived price or journal
rewrite occurs. Preserve command identity for uncertain-result retries; reread before
resolving a stale version. Legacy currency bindings still require explicit confirmation.

End-user modes are system (`automatic`, the default) and custom (`manual`). Legacy
`google`, `frankfurter` and `coinbase` values remain accepted automatic aliases.
Provider selection is installation policy, not a per-user choice. Current daily
snapshots and daily historical observations are separate shared series. Google
public pages are not an official rates API; parser failures use Frankfurter.
Missing or stale stored rates remain explicit. See the operator's
`docs/operations/system-rates.md` for scheduling and historical coverage.

## Category appearance

`create-category` and `set-category` accept optional `icon` (food, home, transport, shopping, health, leisure, income, other, groceries, cafe, car, clothing, electronics, tools, communication, subscriptions, travel, family, pets, education, payments, gift, charity or business; null clears), `color` (#RRGGBB or null), and integer `sort_order` (-1000000 through 1000000). Omission preserves saved metadata on edits. These fields never alter financial history, category parents or frozen budget membership. They are not accepted for tags. PWA icons and icon editing are always available. The default-off category appearance preference controls additional color and manual-order fields; disabling it preserves data. All 58 bundled categories receive icons when created. The upgrade assigns icons only to untouched existing templates; explicit edits and cleared icons remain unchanged.

`list-categories --order manual` orders by sort_order then UUID across pages. Omission keeps the existing ascending UUID order. Follow returned cursors without changing the mode, and restart pagination after reordering. Entry choices retain their existing recent/frequent ranking.

## Shared hierarchy and monthly budgets

`create-category` accepts optional `parent_id` (UUID or null); `set-category` accepts it to move a category, or null to make it top-level. Omission preserves the existing parent. Up to four levels, counting the root, and matching expense/income directions are allowed. Every level can be selected for an operation. Moving a branch validates its entire subtree; cycles and a fifth level are rejected. New-space defaults remain two levels. A parent with active children cannot be archived. Existing entry/category identities and budget membership snapshots remain unchanged.

The following commands read one JSON object from stdin and use `--socket`:

- `list-budgets` accepts `{ "month": "2026-09" }` and returns expense limits in `budgets` and income targets in `income_budgets`.
- `get-budget-activity`: `{ "budget_id": "<uuid>" }`, optional `cursor` and `ledger_version`; follow all pages, restart on 412.
- `set-budget`: `{ "budget_id": "<client-uuid>", "command_id": "<stable-uuid>", "month": "2026-09", "category_id": "<uuid>", "asset_id": "<uuid>", "expected_version": 0, "limit": "250", "archived": false }`.

Creation freezes the category and its current descendants. Category, asset, month and timezone are immutable. Later subcategories require a reviewed new future-month allocation; copying a prior limit does not silently modify past membership. Simultaneous active overlapping member sets are rejected even across currencies. Change the limit/archive flag with the current `version`; preserve exact command identity after uncertain transport. Budget reads require `budgets:read` and `transactions:read`; writes require `budgets:write` and `configuration:read`. Confirm planned changes with the owner. Disabling the plugin rejects its API while preserving saved plans.

Choose a category of the requested direction. The nonnegative `limit` is an expense cap or an income target. Income `actual` is the amount received. Its status is `pending` below target and `met` at or above target. A negative `remaining` means extra income or excess spending, respectively.

Actuals include matching current posted category portions, including split items and expense fees on transfers. They exclude transfer principal and opening balances and reflect corrections, deletion and restoration. If both historical and current rates are missing, `actual` and `remaining` are null. Report `known_actual` as a subtotal and identify `unvalued_asset_ids`. Keep currencies separate. Plans never roll over automatically.

Journal, journal export, period report and analysis commands accept `include_subcategories: true` with `category_id` to include its current descendants. Omission keeps exact-category matching. A category move advances the Ledger generation so existing report/export continuations must restart. Budget activity always uses its frozen member list.

## Dedicated debt accounts

- `delete-debt`: `{ "debt_id": "<uuid>", "command_id": "<uuid>", "expected_version": 1, "expected_ledger_version": "42" }`.
  Requires `accounts:write`, `configuration:write`, `transactions:read` and `transactions:write`.
  Obtain versions from `list-debts` and explicitly confirm removal of the debt and
  all current transactions on its dedicated account (funding, repayments, opening).
  Deletion is atomic, revises affected balances/reports and archives the account;
  immutable audit/history survives. Retry the exact command after an uncertain
  outcome. A stale version requires a fresh read and new confirmation.
- `list-debts`: `{}`. Requires `accounts:read` and `transactions:read`; returns the
  complete bounded set (up to 500 cards), current principal/repaid/remaining, state,
  and separate totals by asset identity. Filter locally by direction, counterparty
  and state. Due dates use the financial-space timezone.
- `set-debt`: `{ "debt_id": "<stable-client-uuid>", "command_id": "<stable-uuid>",
  "expected_version": 0, "direction": "lent", "counterparty": "Synthetic person",
  "due_date": null, "note": "", "account_id": null, "asset_id": "<uuid>" }`.
  Requires `accounts:write` and `configuration:write`. Confirm with the owner.
  Null account creates a zero-balance dedicated Ledger account atomically with
  metadata/result/audit/outbox. Existing account must belong to the space, match
  currency and direction/group, and have no debt card. Linking never posts an
  opening or duplicates balances. Edits retain account, asset and direction and
  use the current version. Retry the same ID, key and body after an unknown result.

`lent`: receivable asset account in `receivables` (Owed to me). Lending transfers
from the cash account to the debt account; repayment reverses it. `borrowed`:
liability account in `liabilities` (I owe). Borrowing transfers from the debt
account to cash; repayment reverses it. Cash and debt quantities stay exact.
Use the ordinary transfer preview/commit helpers and their confirmation protocol.

An already recorded debt uses its dedicated existing account, including opening
and historical repayments. For an unrecorded pre-existing debt, explicitly agree
on and create its opening balance through the normal opening preview/commit; do
not invent a present-day cash movement. A shared account for multiple debts must
first be explicitly allocated using transfers; never infer allocation from names.
The card includes all current account postings, including later edits/deletions/
restores. Principal means cumulative recorded increases, not a contractual loan
amount. Non-principal activity or negative remaining balance has `review` state;
inspect the journal rather than hiding it. Draft means no current movements.
Disabled plugins return 404; core accounts and historical journal remain usable.


### Create a debt with its initial cash movement

`create-funded-debt` accepts the same metadata as `set-debt`, with
`expected_version: 0`, `account_id: null`, and required
`funding: { "money_account_id": "<uuid>", "quantity": "100", "effective_date": "2026-09-21" }`.
It additionally requires `transactions:write`. Obtain explicit owner confirmation
of the complete amount/date/money-account/direction before this financial command.
The money account must be active, in the money group and use the debt's asset.
`lent` moves money from that account to the new receivable; `borrowed` reverses it.
Ledger validates and previews the transfer inside the same transaction that creates
the dedicated account and debt card. All writes/results/audit/outbox commit together;
invalid amount/date/account leaves neither an empty card nor a partial movement.
Preserve the full command, debt ID and command ID on retry after uncertain transport.
Use `set-debt` for metadata edits or linking an existing debt without new money movement.

## Payment calendar

`list-schedules`, `set-schedule` and `resolve-schedule` use JSON stdin and `--socket`,
like the personal-setup commands. All require `transactions:read`; writes also
require `transactions:write`. The Calendar plugin must be enabled.

- `list-schedules`: `{ "month": "2026-10" }`, optional `cursor`, `active_only`, and `view`. Use `view: "month"` for occurrences in the requested month, including archived history. Use `overdue` for unresolved schedules due before today in the space timezone and `management` for nonarchived schedules including completed ones. These last two views omit occurrence details. Omit `view` for the original schedule list. Follow every
  `next_cursor` for a complete month. Each schedule contains its exact template,
  monthly planned/posted/skipped occurrences and earliest unresolved `next_date`.
- `set-schedule`: client UUID `schedule_id`, stable UUID `command_id`,
  `expected_version: 0`, `archived: false`, `mode: "confirmation" | "automatic"`,
  `frequency: "once" | "daily" | "weekly" | "monthly" | "yearly"`, optional
  inclusive `end_date`, and `transaction` in the public TransactionCommand shape
  (nested `amount: {asset_id, quantity}`, no items) or TransferCommand shape
  (`source_account_id`, `destination_account_id`, nested `source_amount` and
  `destination_amount`, optional `fee`). Transfer amounts and fees stay fixed for
  every occurrence; no live exchange rate is substituted. The first date must be today
  or later in the space timezone. A template is limited to 8192 UTF-8 bytes.
- To change mode or stop a schedule, send its current `expected_version`, mode
  and archived flag, omitting transaction/frequency/end_date. Templates and anchors
  remain immutable. To edit unprocessed payments atomically, use a new `schedule_id`,
  `expected_version: 0`, the edited creation payload, and the paired
  `replaces_schedule_id` / `expected_replaced_version` from the saved source. The
  server archives the version-checked source and creates its successor in one
  transaction; never send separate stop/create requests for an edit. Processed
  history retains its original template and journal links. The next payment cannot
  precede the source's `next_date` and must be after every processed source occurrence; an
  overdue next date may be retained. Keeping the next date and frequency preserves
  the original anchor; changing either restarts recurrence on the selected date.
  Retry the identical replacement ID, command ID and payload after an unknown
  outcome. Saving a schedule never posts an occurrence. Stop is permanent.
- `resolve-schedule`: `schedule_id`, stable `command_id`, `expected_version`, `date`
  and `action: "post" | "skip"`. Only dates due today or earlier can be resolved.
  Retry identical inputs and IDs after an unknown result. One schedule/date posts
  at most once, including races with the worker; opposite decisions conflict.

Obtain explicit owner confirmation before creating/changing/cancelling a schedule
or posting/skipping an occurrence. For automatic mode, explain that this delegates
future **accounting entries** to the server, survives PAT expiry, and does not send
bank payments. While running, the server checks every minute and catches up after
restart. Each cycle is bounded; a backlog can take multiple cycles. Disabling the
Calendar plugin suspends automatic processing. Failed validation leaves a due
payment unresolved and visible for manual handling; it never guesses new amounts.

Month-end recurrence retains the original anchor (Jan 31 → Feb 28 → Mar 31).
Plans do not affect balances. Posted occurrences link stable journal identities;
later edits/deletions remain ordinary journal corrections and never repost the plan.
To make an existing transaction recurring, read its current revision and obtain
approval for a new first date; do not repost or rewrite the original operation.

### Historical observations and date valuation

These optional tools are independent of today's display rates and do not read journal
positions or recalculate budgets. All reads require `configuration:read`; mutations
require `configuration:write` and explicit owner confirmation of the exact input.

- `record-price-observation`: `command_id`, immutable client-generated `observation_id`,
  `base_asset_id`, `quote_asset_id`, exact positive `rate`, canonical millisecond UTC
  `observed_at` (years 0001–9999), `source` (default `manual`; 1–64 ASCII letters/digits,
  dots, underscores or hyphens, starting with a letter/digit), `priority` (0–1000).
  Orientation is `1 base = rate quote`. Preserve every field and both IDs on uncertain
  transport and replay; the response retains the original committed `rate_version`.
  Observations are immutable; a new price is a new observation.
- `list-price-observations`: exact oriented `base_asset_id`, `quote_asset_id`, optional
  UUID `cursor`, `limit` (1–100). Follow `next_cursor` for the complete ID-ordered list.
- `get-historical-rate-policy`: `asset_id`. `set-historical-rate-policy`: `asset_id`,
  `command_id`, `expected_version`, `max_age_seconds` (positive integer or `null` to
  restore default). Fiat defaults to 604800 seconds, crypto to 86400. Only stricter
  per-asset limits are accepted; a pair uses the smaller of its two asset limits.
- `calculate-historical-valuation`: `target_asset_id`, `positions` (1–100 exact
  `{asset_id, quantity}` objects), `at`, `effective_date`, `timezone`. Choose one:
  `at` is a canonical millisecond UTC instant with both other selectors null; or
  `at=null` with `effective_date` (0001-01-01 through 9999-12-30) and a frozen IANA
  `timezone`. Numeric-offset zone IDs are rejected. Instants include observations
  at the cutoff; dates use observations strictly before the next local midnight.

Candidates must satisfy cutoff and maximum age before ranking by priority ascending,
observed time descending, then immutable ID ascending across direct/inverse pairs.
If no space-owned observation qualifies, system-mode assets can use shared daily
USD components via `market_quote`. The response `rate_version` covers space-owned
settings/observations, not catalogue additions. No transaction execution-rate inference
occurs. Inversion and cross-rate calculation are exact
rational arithmetic; each supplied position rounds once half-even at target precision,
then the converted values sum. Output includes original observation/orientation,
cutoff, policy, rate version, known subtotal and separate unvalued positions. Present
`incomplete=true` prominently and preserve null values; never replace them with zero.
A successful write atomically advances the space rate version and emits one internal
`rate.updated` with only `{version:1, rate_version}`; it never publishes budget thresholds.

Transaction and transfer list cursors bind an immutable Ledger boundary and snapshot. Follow the returned token unchanged. A financial edit, deletion or insertion between pages returns `precondition_failed`; restart the list without a cursor. Never treat that refusal as an empty final page.


Category directories accept `order: "alphabetical"` for a name-sorted depth-first
view; UUID cursors continue after the selected branch position. Existing `id` and
`manual` ordering remain available. Entry choices preserve Recent/Frequent ranking
and return remaining categories in the same alphabetic tree order. Category choice
`name` remains the complete path; optional `category_name` and `depth` supply the
exact row label and indentation without parsing user names. Tags retain their
existing identity ordering. Usage-based choices still require transactions read
permission in addition to configuration read permission.

Bank review import/transfer decisions also accept an optional comment; omission retains the source description. Crypto grouped review uses OAuth MCP, not new local helper commands; see [MCP workflows](mcp.md#user-workflows-and-authority).

Journal column filters `merchant` and `comment` match case-insensitive literal substrings (up to 200 characters). `participant_id` selects the operation participant; `person_id` continues to select account ownership. `amount_min`/`amount_max` are inclusive, nonnegative canonical decimal bounds on the absolute net user-account leg amount and require `asset_id`; precision must match that asset. Transfers match if a visible account leg matches, including its net fee. These filters apply before pagination and to matching flow totals, and must stay unchanged with both continuation versions. They also apply to journal export.
