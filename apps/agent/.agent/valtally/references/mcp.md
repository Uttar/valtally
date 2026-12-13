# Hosted connection

Start from the public endpoint and client ID in Settings → AI connections. Read
`/agent/SKILL.md` on that origin for the complete, server-matched MCP workflow.
Install it in the agent's supported skill location where supported; preserve any
existing local-deployment skill. Do not ask the user to clone the repository.

Use native OAuth authorization with PKCE. The user completes the provider's browser
login/consent, while the MCP client stores and refreshes credentials outside the
model context. No PAT, token prompt, shell credential export or clipboard token is
part of this consumer flow. If a client cannot do OAuth MCP, explain that limitation.
Desktop connector installation can require user interaction in application settings.
New grants approved in the Valtally browser last until the user revokes access in
Settings → AI connections. Existing time-limited grants keep their displayed expiry
until explicitly approved again. OAuth credentials expire separately.

Only the hosted skill's listed capabilities are available through MCP. Existing
helper commands in other references do not imply MCP support for them. Writes require explicit confirmation of their effects. The hosted progressive-import workflow
allows automatic subsequent batches only after the user confirms the pilot and fixed full plan. When using a preview/commit pair, the write requires an unchanged-handle commit and authoritative verification. Reuse approval for unchanged effects; preview renewal alone does not require another human reply. Other mutations use
the declared concurrency headers and a stable idempotency key. Secret/account
authorization operations return browser handoffs, never credential inputs. Unknown commit outcomes must retry the same handle, never a new preview.


For CSV setup/import, follow the hosted skill's structure-first flow: inventory/reuse resources,
create approved missing metadata and openings, then confirm a pilot (up to 20 records), verify
it, and continue sequentially with 100 → 250 → at most 500 records per atomic batch. MCP range
fields preserve original file hashes and record numbers. Before setup writes, check that the callable
draft tool exposes both `body.files[].record_start` and `body.files[].source_row_count`.
Both are required for progressive ranges; they remain optional as a pair for legacy whole-file drafts.
These are import metadata, not CSV columns. If unavailable, stop this workflow and use the hosted
skill's schema diagnostics. Report the missing capability without assuming a plugin update is the fix;
do not silently switch the approved import mode. Never split/re-hash sources to simulate
batching. Read and verify each complete preview and result. Stop for changed assumptions,
validation errors, mismatched totals or unresolved delivery. Retry an uncertain commit with its
same handle; retain checkpoints. Existing full-file drafts and local helper commands are not
silently converted into ranges. Applied batches become visible after commit/refetch; drafts do not.

Use the bundled executor described in [import execution](import-runner.md) when the
client supports the native-tool callback/file relay. Parse large files locally,
maximize append occupancy using actual UTF-8 bytes and both row/envelope limits,
verify each batch's operations and affected balances, then reconcile once at the
end. Completed checkpoints are terminal unless source/state changes justify a new
review. Wait 30–60 seconds or for execution events, not repeated short polls.


On servers exposing createImportSession and verifyImportResults, pin common bindings once,
pass session_id on every draft, and verify each result by exact operation digest plus affected
balances. Final verification covers result IDs and target balances, without another history
export. Use reviseImportDecisions for unresolved proposals. A fully reviewed import preview
can be renewed with preview_handle and refresh:true when its complete plan/resources remain
unchanged. For multiple journal corrections use the declared batch preview/commit pair and
its combined balance changes. Export requests accept up to 1000 operations subject to the byte
bound and snapshot continuation; this is separate from import verification.

## User workflows and authority

The current server publishes an explicit disposition for every built-in user API
operation. Use `tools/list` and that server's `/agent/SKILL.md` as the live catalog;
local helper names are a separate transport. An operation classified as a browser
handoff returns `browser_action_required`, a fixed URL and `executed:false`.
It performs no read or mutation on behalf of the user. Login/setup, sharing and
ownership, account deletion, billing, feedback, credential entry/revocation and
operator/server administration retain browser authority. Provider callbacks are
service endpoints, never commands to invoke as a financial agent.

- Accounts and organization: inventory assets, accounts, services, wallets,
  categories and tags, following cursors. Pass the service instance ID as `service_id` in
  `createAccount` or `setAccountOrganization` to place an account directly under it.
  Use account editability checks before
  currency correction or deleting an unused account. Household people, owners,
  participants and custom fields are attribution, not access control.
- Rich transactions: use `valtally_previewTransaction` / `valtally_commitTransaction`
  for merchant, comments, tags, participant and custom fields. Nonempty items use
  `valtally_previewItemizedTransaction` / `valtally_commitItemizedTransaction`.
  The short `valtally_preview_transaction` alias covers only its declared basic
  fields. For an approved single edit on a server that exposes
  `valtally_applyJournalTransactionEdit` or `valtally_applyJournalTransferEdit`, send
  the complete replacement, current `expected_revision_id`, `confirmed:true` and a stable
  idempotency key. Retry a lost response with the identical command and key. Read
  the entry again on a revision conflict. Use the matching preview/commit pair for
  projected effects, transfer creation, deletion or restoration. Preserve exact quantities and omitted metadata.
- Reports: use overview, period, group, valuation and analysis tools with the
  desired filters and complete export pagination. `getPreferences` includes only
  the grant's report presets. `updatePreferences.report_presets` replaces that
  selection, preserves other spaces and rejects foreign IDs. Preserve `ui_locale`
  and the returned ETag. Omission preserves presets; `[]` clears this space only.
  There are at most 30 presets per account. Apply a preset by passing its saved
  period, filters and asset to the relevant report tool. Relative periods resolve in
  the space timezone. Optional `settings` saves mode, chart, presentation, interval,
  sort, search, comparison (off/previous/year/custom), elapsed and custom compare dates.
  Set `show_all_categories` to true to show each positive spending or income category
  on the category chart. By default the chart groups categories after the first eight.
  Legacy presets omit settings. Analysis supports paired `compare_from`/`compare_to`,
  exact `category_months`, and 1–50 CSV include/exclude UUIDs for accounts, category
  branches and tags. OR within included lists, AND across dimensions; exclusions win.
  Use identical filters with `listJournal.report_flows=true`, `include_transfer_fees=true`
  and the clicked dates/category for drilldown. Full source operation amounts need not
  equal selected allocation cells. Both periods return totals, categories, days, months and category_months under one ledger/rate snapshot; unavailable
  valuation and zero comparison baselines must not produce misleading percentages.
- Budgets, debts and calendar: use their list/activity and versioned mutation
  tools. `listBudgets` returns income targets in `income_budgets` and
  `getBudgetOverview` returns them in `income`. Report net only when both overview sections are complete and
  both `groups` arrays are nonempty. Subtract expenses from income using the
  `months` summaries. Sum only saved plans and available actuals separately.
  If either side has no plan or no actual for the whole period, leave that
  difference unknown. Explicit zero amounts still count. Use the chosen category and `body.limit` for the approved income target or expense cap.
  Neither plan posts money. Funded debt creation does post the initial
  transfer; do not duplicate it with an opening. Explain all dedicated-account
  history removed by debt deletion. Calendar automatic mode creates accounting
  entries, never bank payments. Confirm recurrence and posting authority.
- Rates: current display quotes, dated observations, freshness policy and historical
  valuation are distinct. Never substitute a transaction's execution ratio for a
  market quote, or missing valuation for zero.
- Account settings: `getPreferences` / `updatePreferences` expose language,
  `transaction_itemization` for receipt visibility, `budget_baseline`, other feature switches and `appearance`: `mode` (`system`, `light`, `dark`),
  `theme` (`leaf`, `indigo`), `layout` (`journal`, `summary-first`). Signed-in UI
  consumes the same settings. Read first; preserve `ui_locale`, send `If-Match`
  and `confirmed:true`. Omission preserves appearance; `null` uses the device
  fallback. A 412 requires a new read and review. `listAccountPlugins` /
  `setAccountPlugin` manage account activation, not installation or operator grants.
  On hosted Valtally, check `account_settings_write` in `valtally_connection` before changing account settings. Writing only the connected space’s report presets with unchanged locale and current ETag needs only space write access. If the account-wide permission is false, the user can enable account-wide settings for this client in Settings → AI connections and reconnect.
- Space settings: use getSpace/updateSpaceSettings for currency, timezone and locale. Use getSpaceDisplayPreferences/updateSpaceDisplayPreferences to read and change saved journal columns, order, page size, period, dates and expanded account groups with expected_version and confirmed:true.
- Crypto: `listCryptoConnections`, `readCryptoPortfolio` and
  `listCryptoTransactions` read this actor's private connections in the granted
  space. For portfolio start with `query.view: summary` (limit up to 50, default 20)
  and follow `next_cursor`. Snapshot arrays in this view are placeholders, not
  evidence of zero positions. Read each connection's `assets`, `balances`,
  `positions` and `prices` views using `connection_id` and limit up to 100.
  Continue with `page.next_offset` as `offset` and `page.version` as `version`;
  412 means the snapshot changed, so discard collected pages and restart.
  Follow history cursors. `syncCryptoConnection`, `readCryptoPriceHistory`
  and `lookupCryptoTransactionSender` can contact providers and cache results;
  they require write authority and explicit confirmation. Price history requires
  `query.limit` (up to 100); continue with `page.next_offset`/`page.version` and
  unchanged asset/range. Query `limit` and `offset` are decimal strings
  (for example `"100"`), matching the HTTP contract. Crypto responses are capped at 900000 UTF-8 bytes and
  pages also shrink to fit. On `payload_too_large`, narrow the page or selection;
  a single oversized item needs browser review rather than truncation. Respect busy/backoff,
  pending and incomplete coverage; inclusive portfolio totals must not be added
  to their components or to Ledger balances. Unsupported sender lookup is unknown.
- Crypto journal import: `previewCryptoTransactionImport` is a read without a
  signed receipt. Require `supported:true`; review the source amount/asset,
  mapping, type, date, source revision and Ledger version. `importCryptoTransaction`
  is a direct confirmed write with those unchanged versions, `reviewed:true`,
  `mapping_confirmed:true` and one stable idempotency key. On uncertain delivery,
  retry exactly that input/key before a new preview. Refetch journal and balances.
  Never reinterpret unsupported fees, trades or rewards as ordinary deposits.
  Crypto data tools require OAuth MCP; PATs do not gain this authority.

- Grouped crypto journal review: use readCryptoReviewSettings (all pages) to inspect exact source-asset bindings; use setCryptoReviewSettings with expected_version and confirmed:true for mappings and loading frequency. A new binding requires mapping_confirmed:true. In Settings → Integrations, replace read-only credentials on the existing connection and confirm the same wallet/exchange account/subaccount; this retains provenance. Never send secrets through MCP. Follow readCryptoReview next_cursor pages; for each component, follow next_matches_offset using transaction_id, match_component_id and matches_offset (retaining fee_basis when selected). Keep ledger/settings/timezone/source versions unchanged when combining pages; reread and review again if any version changes. Then review every principal, swap destination and fee, mapped account, category/fee category, tags/comment and proposed links. This is an ordinary read, not a signed-receipt preview. Optional source_amounts contains original source facts, not executable components; never post it directly. Where fee_basis_required, show those facts, ask for the actual fee interpretation, reread that transaction with transaction_id and fee_basis, and show the recalculated components. Missing actual fee evidence and unsupported/unconfirmed shapes remain unposted. After approval of the concrete batch, call applyCryptoReview with confirmed:true, body.reviewed:true, unchanged ledger_version/settings_version/timezone and source revisions, the selected fee_basis and a stable idempotency key (maximum 50 source groups). Omitted rows stay pending; skip durably excludes; link supplies exact component/entry/revision IDs for the principal and any existing fees, while unlinked fees require fee_category_id and are created atomically. Never link two components to one entry. Retry an uncertain result with the identical body/key before reading a replacement plan. Refetch review state, journal and balances; response id is the source connection ID. Never fall back to generic posting or the legacy importer after a failed review. Crypto data remains OAuth-only; PAT/helper authority does not expand.

A connection selects one financial space. Do not supply a routing `space_id` or
infer the current space; use an explicitly authorized connection for another space.
The `space_id` inside a report preset must equal the granted space. A disabled
plugin returns an error rather than empty finances.

Preview lifetime and retry retention are separate. The short convenience handles
are retained until expiry plus one day; canonical API handles for two days after
creation. A new preview can be created while previous handles are pending. Retry a
preview-based commit with its original handle while it is retained and authorized.

Responsive breakpoints, open panels, page navigation, temporary filters and file
saving remain browser interactions. Their financial queries and export content
have API equivalents. Third-party plugin routes need their own reviewed API/MCP
contract; do not assume they are tools. The bundled account-summary example's
outcome is covered by core overview/balance tools.
