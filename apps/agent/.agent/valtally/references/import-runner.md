# Progressive MCP import executor

Use `scripts/import-runner.ts` with Node.js 24 in a private financial workspace.
It supports CSV sources parsed by the bundled EasyFinance or explicit migration
profile parser. Create missing metadata and approved openings first. Accounts,
assets, categories and tags must already exist and accounts must be usable for
import. Corrections, account unarchiving and new metadata remain separate approved
operations; do not run them concurrently with this executor.

A downloaded hosted SKILL.md alone is not the full package. Obtain these files
from the same server origin, preserving their paths below `/agent/`:
`scripts/import-runner.ts`, `scripts/import-data.ts`, `scripts/import-bridge.js`, `scripts/easyfinance.ts`,
`scripts/easyfinance-limits.ts`, `scripts/migration.ts`, `scripts/problem-details.ts`,
`references/import-runner.md`. The installed plugin/runtime artifact includes them.

## Unavailable session category

Keep the original category label in both the binding and candidates. Check the target
by its full path and direction, then copy its exact ID from the catalog. Never reconstruct
a UUID. Include the category direction. Legacy bindings with a missing or null direction
cannot resolve a directional proposal and require an explicit decision. With `configuration:read`, new sessions check category IDs before upload. A 422
`import_category` gives `category_not_found` or `category_direction_mismatch`. Follow
`errors[].pointer` such as `/bindings/2/id` (third binding) or `/decisions/0/decision/id`.
Refresh the catalog and verify the approved target before correcting it. For multiple
source files, runner row diagnostics add `session_file_handle` for the whole plan.
The draft-local `file_handle` remains `f1` for each single-file range. Exact retries
of an accepted plan keep the same session.

If a pinned category is missing or has the wrong direction, finalization returns
`resolving` with that decision unset. Read all proposal pages. The affected proposal's
`session_binding_issue` locates its first source record. The runner stops with
`invalid_category_id` before submitting that ID again. Keep the checkpoint. Reconcile the
current draft and previously applied ranges before continuing through native tools.
Verify the approved ID and direction against current categories, then use
`reviseImportDecisions` with the latest draft ETag. Review the resulting preview before
commit. The revision is draft-local. The immutable session and cached plan remain unchanged.
Do not restart the runner with a modified plan or overlap the range.

## Precision errors

Keep the original reporting quantity even when it has more decimal places than the account
asset. Account legs must fit the asset exactly. A 422 validation_failed may include
`import_precision` with `file_handle`, one-based original `record`, `field`, `allowed_precision`
and `actual_precision`. Append checks the declared input scales. Finalization and decision
changes check the mapped asset scales. Report the mismatch, retain the checkpoint and verify
the source and mapping before continuing. Never silently round or replace the draft.

## Private plan

Save a JSON plan locally. The executor reads/hashes/parses the selected source
files itself and never emits the whole dataset. Example with synthetic identities
(replace the IDs with actual unambiguous existing IDs):

```json
{
  "version": 1,
  "instance_origin": "https://your-valtally.example",
  "space_id": "11111111-1111-4111-8111-111111111111",
  "files": [{
    "path": "operations.csv",
    "sha256": "FULL_ORIGINAL_FILE_SHA256",
    "ranges": [{"start": 1, "count": 300}]
  }],
  "bindings": [
    {"kind":"asset","source_name":"Евро","id":"22222222-2222-4222-8222-222222222222"},
    {"kind":"account","source_name":"Bank","source_currency":"Евро","id":"33333333-3333-4333-8333-333333333333"},
    {"kind":"category","source_name":"Food","direction":"expense","id":"44444444-4444-4444-8444-444444444444"}
  ],
  "accepted_warnings": [],
  "target_balances": [{
    "account_id":"33333333-3333-4333-8333-333333333333",
    "asset_id":"22222222-2222-4222-8222-222222222222",
    "quantity":"-300"
  }]
}
```

`path` is relative to the plan. Pin the full original SHA-256, never a slice hash.
Omit `ranges` to import the whole selected file, progressively; otherwise supply
sorted, nonoverlapping original 1-based record ranges. This is not automatic
cross-source duplicate detection: approve missing ranges against existing history
before starting. Sources cannot overlap an existing active/uncertain import.
For another supported CSV dialect, supply `files[].profile` using the migration
profile contract. Source precision is preserved even when values are canonicalized.

Read `instance_origin` and the space ID from the live connection. Every callback
resume rechecks both; the bundled relay obtains a fresh connection response at
startup and passes it to every local step.

Bindings select IDs by exact kind/name/currency/direction; no fuzzy matching or
inferred currency identity. Tag bindings additionally require `target_name`, the
current name of the selected tag ID, because journal exports return tag names. List all target accounts (at most 200), including
those unchanged by the import. Targets are optional; when absent, expected final
balances are computed exactly from the authoritative baseline and selected rows.
Explicit targets must represent the balance after this import, not after unrelated
future corrections. Accepted warning codes apply only to this reviewed plan.

The executor fills up to 200 candidates per append within the measured complete
UTF-8 known MCP envelope fields (1 MiB minus a 4-KiB reserve for client IDs/metadata), checking the individual 48-KiB candidate limit. Set
`request_bytes` only for a documented smaller client/relay limit. Do not use
`JSON.length * 3`, arbitrary small row counts or assume that 48 KiB limits a batch.
The first four batch capacities are 20, 100, 250, 500; subsequent ones stay at 500.

## Client callback (preferred)

Import `runImport` and `approvePilot` from the installed `import-runner.ts` in a
Node-capable client host. Supply its existing authenticated native MCP callback:

```js
const result = await runImport(planPath, checkpointDirectory,
  (name, args) => client.callTool({name, arguments: args}), setupPlanApproved);
```

`client` means the client's already connected MCP session, not a new HTTP client
or a token the agent obtains. It returns the normal MCP `content` response. The
runner performs dependent calls sequentially without model intervention. It has
no credential handling, HTTP transport, PAT fallback or permission grant.

Only pass `setupPlanApproved=true` after the user approved the pinned setup/import
plan. It initializes a new checkpoint; later runs keep that approval bound to the
unchanged plan hash. The pilot returns `status=awaiting_pilot`, a preview handle
and a private preview file. Show all consequences and obtain confirmation of that
pilot and automatic continuation under this fixed plan. Then call
`approvePilot(checkpointDirectory, previewHandle)` and `runImport` again.
Neither a Boolean nor the local approval command independently proves a human reply.

## File relay for native tool orchestration

When the host cannot import Node modules alongside native tools, use these commands:

```text
node /installed/valtally/scripts/import-runner.ts next /private/plan.json /private/checkpoint --connection /private/live-connection.json --approved-plan
node /installed/valtally/scripts/import-runner.ts accept /private/checkpoint REQUEST_ID /private/response.json
node /installed/valtally/scripts/import-runner.ts approve-pilot /private/checkpoint PREVIEW_HANDLE
```

The next/accept commands are a diagnostic fallback and replay saved work on each invocation.
The ready `scripts/import-bridge.js` function expression uses start/serve/poll to keep one
Node process alive across requests. It runs in a
code-mode native-tool host. Read that small code file once and evaluate it, then
call the returned function with `{tools, toolNames, runner, plan, checkpoint,
approvedPlan, progress}`. `toolNames` is an explicit map from the declared MCP names
(e.g. `valtally_createImportDraft`) to the discovered callable names; `tools` is the
host's native tool object including `exec_command`, `write_stdin` and `apply_patch`. `runner`,
`plan` and `checkpoint` are absolute local paths. `progress` receives compact status
only; use the host's notification function. The bridge fetches a fresh connection,
forwards exact requests and saves responses without printing financial bodies.
Select Node 24 in the tool host's PATH. Use `request_bytes: 262144` for this relay's
bounded command-output channel; callback clients can use the larger default.
Await the running bridge with 30–60-second waits or events. On the pilot gate,
show the private preview and stop the bridge for explicit approval. After approval,
run `approve-pilot` and invoke the bridge again. It never approves a pilot itself.

For a different relay implementation, fetch `valtally_connection` freshly when
starting/resuming the loop and supply that private raw response via `--connection`.
A cached connection from an earlier run does not establish current authority.

`next` returns either one `{status:"request", request:{id,tool,arguments}}`, a pilot
review requirement, or compact completed status. Discover the callable native tool
corresponding to `request.tool`, pass `request.arguments` unchanged, save its raw
MCP result privately, and use `accept` with the matching request ID. Repeat `next`
until a pilot gate, error or completion. Forward structured tool data in code;
do not print request/response bodies to chat or concatenate full datasets into a
terminal command. Keep one active relay owner. The relay must detect truncated
command output and never parse/forward a partial request. Both the callback and bundled bridge avoid reconstructing the import after each response.
After a real process restart, the durable responses are replayed once. An idle worker exits
after two minutes without a response, leaving its pending command unchanged for recovery.

A shell without native MCP orchestration cannot execute this workflow by itself.
Do not extract OAuth secrets or bypass the connector to make it work. For a client
that cannot privately pass a bounded request/response, state this capability limit
and use the native tool workflow with the same checks.

## Recovery, checks and completion

Every request is recorded before delivery; its successful response is recorded
before advancing. Source and plan hashes are checked on continuation. A pending
request is retried unchanged, including its ETag/idempotency key or preview handle.
After a lost commit response, resume; never create a new preview or repartition.
Unknown/expired commit outcomes or rejected commands remain blocked for explicit
reconciliation. Do not delete a checkpoint to work around a conflict. Checkpoint directories are mode 0700 and runner-owned state files mode 0600;
relay files remain inside that private directory. Keep them outside engineering repos.

The executor creates one server import session with pinned source manifests, existing-ID
bindings and accepted warnings. Finalize reuses those bindings; unresolved proposals can be
resolved in one atomic request of up to 200 decisions. Existing account/asset mappings resolve
batch-only destination currency inference without another human decision.

The executor reads initial balances and their common ledger version, then checks affected
balances and verifyImportResults after each batch. That endpoint verifies source uniqueness,
counts, unchanged current revisions and the expected operation digest. Version 1 digest is
SHA-256 of JSON.stringify(expectedOperations.map(operationKey).sort()); operationKey retains
exact canonical quantities, date, kind, category ID, merchant, comment, sorted tag names and
both transfer legs. It preserves repeated identical operations as separate multiset members.
The ledger version must advance by exactly the committed entry count. A final verification of
all result IDs and target balances replaces the final full journal download. A corrected/deleted
import or unexplained concurrent ledger change stops continuation. A digest mismatch is not
permission to rewrite financial history.

After pilot approval, the executor renews the fully reviewed unchanged handle before committing.
No extra approval is needed when the server reports unchanged:true. Unknown commit delivery
still retries the same handle before any renewal. Completed checkpoints perform no more calls.
This workflow requires the session, bulk-decision, verification and refresh schemas from the
same server version. Old next/accept checkpoints are not silently upgraded: retain the matching
old runner and reconcile outstanding requests before moving to this executor.

For asynchronous execution, wait 30–60 seconds or for a progress/completion event.
Give compact applied/remaining progress at meaningful boundaries. A wait timeout
is not evidence that a financial commit failed. Do not cancel an in-flight write
merely to provide a progress update.
