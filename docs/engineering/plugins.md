# Trusted plugins (experimental SDK 1)

The product bundles account-controlled capabilities and can load operator-installed
local packages. Installation, activation and authorization are separate. Financial
domain tables remain with their owning module; plugins do not get a database handle.

## Authority and lifecycle

Only an operator can install package code through `VALTALLY_PLUGIN_PATHS`, a JSON
array of absolute reviewed package directories available inside the container.
Restart after changing it. There is no HTTP install/update/execute endpoint. Install
package dependencies beforehand and mount packages read-only. Invalid manifests,
escaping entries, duplicate/reserved IDs, incompatible SDK or failed factories stop startup.

Packages are fully trusted in-process JavaScript with Node/network access. SDK ownership
conventions are not a sandbox. Review tenant isolation, privacy and disposal before
installation. An account toggle cannot make untrusted code safe.

Settings → Features changes only the authenticated account's activation. Session writes
require origin/CSRF and `If-Match` on `preference_version`; stale changes return 412.
Access owns actor-scoped `user_plugins` and append-only `user_plugin_events` with forced
RLS and atomic changes/audit. Missing preferences use manifest defaults/version zero;
explicit preferences survive restart, package removal and reinstallation.

Every admitted request rechecks activation/authorization. Disabling blocks new routes
and bundles and unmounts UI after inventory refresh; admitted work may finish. It does
not delete connections, history, credentials or preferences, or revoke bank consent.
Re-enable before completing bank authorization. PATs retain their existing owner, space
and scope restrictions; local package routes also require space membership.

[The catalog](../../apps/server/src/plugins/catalog.ts) supplies reserved IDs and defaults.
[The registrations](../../apps/server/src/plugins/bundled.ts) bind each ID to its owner.
The authenticated actor's access policy and saved choice apply across their spaces.

| ID | Default | Scope of the switch |
| --- | --- | --- |
| `reports` | On | Analysis workspace and report service |
| `calendar` | On | Schedules, payment reminders, budget projections and automatic processing |
| `budgets` | On | Planning, budget activity and budget-scoped journal queries |
| `debts` | On | Debt cards, funding and repayment tools |
| `enable-banking` | On | Bank connections, review and sync |
| `crypto` | Off | Portfolios, review and sync, including actors without a saved choice |
| `valtally-imports` | On | File sessions, staging, promotion, cancellation and result verification |
| `valtally-property` | On | Object inventory, ownership and valuations |
| `server-integrations` | On for administrators | Installation settings UI and routes |

File import and property management keep their established URLs, operation IDs,
scopes and confirmation flows. Check both new reserved IDs for clashes with local
packages and retained account policies before upgrading. Resolve any conflict before
starting the new version. Never reuse an ID for an unrelated package. Switching off
file imports leaves draft expiry running. Re-enable to resume or verify a promotion.
Disabling property tools keeps dated valuations in net worth and missing-price warnings.
An open import or property editor pauses in the current tab on deactivation. Keep the
same page, account and space open. Use the inline switch to resume after access is
restored and retry an uncertain result with the original identity. Refreshing the
page or navigating away discards in-memory state. Expired source cleanup still runs
inside the authenticated same-space staging or promotion transaction before checking
scope and activation. Promotion admission shares its original deadline.
Core accounts, journal, posted history, exports and shared market data remain available.
Optional transaction fields and journal display choices retain their existing account
preferences. They do not have a second switch in the plugin inventory.

`manifest.defaultRequiresPro` supplies an installation default; a saved administrator
policy overrides it. `VALTALLY_DISTRIBUTION_PLUGIN_PATHS` uses the same trusted loader
as `VALTALLY_PLUGIN_PATHS`, without replacing operator-installed plugins. Duplicate
package IDs fail startup.

Optional hosted policies can additionally require effective Pro and individual grants;
both conditions apply when configured. Restriction denies with 404, missing Pro with
403. Core owns enforcement and audit; provider subscriptions are optional adapters.

The shared `server-integrations` plugin is administrator-only: local instance owner
or live hosted operator, never merely a space owner/Pro holder. Inventory, activation,
routes and bundles enforce that distinction. Disabling its page does not stop shared
integrations. Access retains encrypted settings, recent-auth/version checks and audit.

## Package contract


Start from [a browser-only package](../../examples/plugins/journal-shortcuts)
or [a server and browser package](../../examples/plugins/account-summary).
Copy the directory outside the product checkout, choose a unique ID and edit its
manifest and entries. No host registry edits, React imports or product rebuild are
needed. See [manifest types](../../apps/server/plugin-manifest.d.ts), [server SDK](../../apps/server/src/plugins/sdk.ts)
and [browser types](../../apps/web/src/plugins/sdk.ts). Product artifacts export the
declarations as `plugin-manifest` and `plugin-browser`.

The exported `PluginPackage` type describes the input entries. The normalized
`PluginManifest` omits server and browser file paths.

- `package.json` with `valtally.id`, `name`, `description`, `version` (x.y.z),
  `sdkVersion: 1`, `defaultEnabled` and at least one of `server: "./server.js"`
  and `app: "./app.js"`. IDs match `[a-z][a-z0-9-]{0,63}`. Bundled IDs are reserved.
  Optional `translations.ru` and `translations.fr` each supply `name` (1–100 characters)
  and `description` (up to 500). English metadata provides the fallback.
- A server entry exports an ESM default factory `(api) => void | Promise<void>`. Entries must be real
  `.js` files within the package; escaping symlinks are refused. Node dependencies
  must already exist. The host never runs package installation scripts.
- An optional self-contained browser ESM bundle, at most 2 MiB, exporting
  `mount(element, context)` and returning a cleanup function (sync or async).
  Bundle dependencies and styles as allowed by the host CSP; there are no React
  shims, arbitrary asset paths, remote scripts or implicit bundler execution.

The server factory runs once at boot and registers through `api.http`, a Fastify
scope prefixed with `/api/v1/spaces/:space_id/plugins/<id>`. Keep normal JSON schemas
and response limits on contributed routes. `api.principal(request)` supplies the
host-verified actor and space; `api.finance.overview(request)` performs a bound core
read with exact decimal strings and rechecks membership and `transactions:read` in the same transaction. No database or master key is supplied through the
SDK. Financial writes use existing preview/commit APIs and existing domain owners.
`api.onDispose(callback)` runs callbacks in reverse registration order at process
shutdown, including cleanup registered before a factory failure. Do not launch
account background jobs: SDK 1 has no account-aware scheduler or settings callbacks.
Per-account activation never runs or disposes a process-global factory.

The PWA exposes an Open link in Settings for enabled local apps. `context` contains
`financialSpaceId`, `locale`, `signal` and `request(path, options)`. The request bridge
is relative to `/api/v1/spaces/<current-space>/`, includes the host's CSRF handling,
and refuses traversal to another space/origin. Thus a connector can fetch normalized
drafts from its own `plugins/<id>/...` endpoint and submit the selected result through
existing core preview/commit endpoints. Display user confirmation before mutations.
Never retain financial data in module globals: browser modules are cached across
mounts. Use only mount-local state, honor the abort signal and clean up subscriptions.
Names and descriptions render as text. Support English, Russian and French and use
`context.formatDecimal(quantity)` for canonical exact quantities. Keep approval,
idempotency keys and preconditions with the existing API operation. The request
result includes response headers for ETags. After a successful confirmed mutation,
`await context.refreshSpace()` refetches current space views.

### Browser contributions

Declare unique `valtally.surfaces` in the manifest only when shipping an app.
Omitting the array keeps the existing Settings → Open page with `context.surface`
equal to `page`. Enabled local apps can opt in to any combination below.

| Declaration | Where it appears | Host interaction |
| --- | --- | --- |
| `navigation` | Sidebar and mobile More | Opens the standalone page. Rendering a link runs no package code. |
| `overview` | Home | `openJournal(search)` filters posted history across all dates. |
| `journal` | Posted journal, outside bank and crypto review | Same action. Supply a nonblank search up to 200 characters on user request. |
| `accounts` | Account browsing, outside the editor | Read the current space or show a summary. |
| `entry` | New unscheduled operation in edit mode | Subscribe to draft changes and offer an optional comment. |

`context.entry.subscribe(listener)` sends a snapshot of mode, merchant and comment
immediately and on changes. It returns an unsubscribe function. Use
`context.entry.suggestComment(text)` to propose up to 2,000 characters, or pass
`null` to withdraw. The host offers a button only while the comment is empty.
Accepting uses the ordinary dirty-state and preview-reset logic. The plugin cannot
approve or post through this hook. Inside a form use `type="button"` for every
custom action. Review scripts as trusted same-origin code before enabling them.
Avoid module-level side effects. One package can have concurrent mounts.

Each mount gets its own child element and abort signal. Changing actor, space,
locale, package version or surface creates a fresh instance. Bump the manifest
version whenever the bundle changes. Inventory failure or loss of activation
removes local contributions. Failed mounts offer a per-instance retry.
Always return cleanup, even if there is no state to release. Late cleanup only
owns the detached child. Demo mode admits a fixed set of bundled modules.

For a first run set
`VALTALLY_PLUGIN_PATHS='["/absolute/path/to/journal-shortcuts"]'`, restart and
turn on Journal shortcuts in Settings → Features. Select a search in Journal or
open a blank expense and accept the suggested comment. Cancel the form to leave
financial data unchanged. Disable the package to remove both contributions.
To uninstall, remove the directory from the configuration and restart. Keep its
ID for reinstalls. Browser declarations never add API routes or MCP tools.

To try the example in a source deployment, set
`VALTALLY_PLUGIN_PATHS='["/absolute/checkout/examples/plugins/account-summary"]'`
in the serving process. It reads only the current account's authorized space balances.
Local plugin route contracts belong to their packages; committed OpenAPI/client output
includes core and bundled routes, independent of operator-installed packages.

## Debts


The bundled `debts` plugin is enabled by default and has a main-workspace entry.
It owns only space-bound counterparty, due date, note and dedicated-account mapping.
Ledger owns account creation, openings, transfers, balances and immutable history.
One debt uses one single-asset account: `receivables` / asset for money lent,
`liabilities` / liability for money borrowed. Several debts with the same person
use separate cards/accounts. Existing dedicated accounts may be linked without
posting or duplicating balances; shared balances require explicit allocation first.
The New debt form requires amount, date and a money account; `createFundedDebt`
atomically creates the dedicated Ledger account, card and initial transfer. The
legacy `setDebt` endpoint can still create an empty draft for API compatibility. The payment drawer uses normal preview/commit transfers in either direction.
Metadata writes use `accounts:write` and `configuration:write`; reads require
`accounts:read` and `transactions:read`. The helper exposes `list-debts` and `set-debt`.

Current posted account increases are cumulative principal; decreases are repayments.
Opening amounts are already part of principal. Due dates use the space timezone.
Non-principal activity and negative remaining amounts require review; they are not
silently dropped. The complete bounded list supports direction/person/state filters
and separate unconverted totals by asset identity. Account history opens the shared
journal for normal edit/delete/restore. Disabling preserves accounts and history.

The funded creation endpoint requires `accounts:write`, `configuration:write` and
`transactions:write`. Its replay digest includes every funding field; partial
failure rolls back all owners together. Linking an already recorded account stays
separate and never adds a cash movement. The helper command is `create-funded-debt`.

## Verification

Keep activation, admission, disposal, same-account authorization and retained-data
regressions. Database/browser/provider qualification is separate from bounded
[task smoke](delivery-quality.md); a passing check never proves untrusted-code isolation.
