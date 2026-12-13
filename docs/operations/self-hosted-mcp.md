# Connect an agent to self-hosted Valtally

Valtally includes its own MCP OAuth flow using the existing local account. No
Keycloak or external identity service is needed. Hosted installations continue
to use their configured identity provider; local OAuth and PAT fallback are never
enabled alongside it.

The agent can read and maintain accounting records, including recording a transfer
you already made. Valtally cannot send bank payments or execute trades. A request
only to move real money should receive that explanation without connecting or
reading financial data; an ambiguous transfer request should first clarify whether
you mean a bank transfer or a ledger entry.

## Operator setup

Set `VALTALLY_PUBLIC_ORIGIN` to the exact browser-facing origin, such as
`https://finance.example.org`, and restart the application after applying its
normal forward migrations. Do not include a trailing slash or a path. HTTPS is
required except for `localhost`, `127.0.0.1` and `[::1]` development origins.
Discovery, OAuth and MCP use this configured value, never request Host headers.

The local `compose.yaml` uses `http://127.0.0.1:8080` by default and follows
[the selected local port](configuration.md#if-port-8080-is-busy). Keep the
public local login on loopback. For HTTPS use `compose.configured.yaml` and set
`VALTALLY_PUBLIC_ORIGIN` in your environment or `.env`. Leaving it empty there
disables local MCP.

The HTTPS proxy must forward `/mcp`, `/mcp/authorize`, `/mcp/oauth/*`,
`/.well-known/oauth-*`, `/agent/*` and the normal web/API routes. ChatGPT needs a
reachable HTTPS endpoint or a supported private-network tunnel. A local agent
can connect through your LAN or VPN. Self-hosting the database does not prevent
an agent from sharing MCP results with its cloud model provider.

## ChatGPT and OAuth-capable clients

1. In Valtally Settings → AI/API connections, copy the connector URL
   (`https://finance.example.org/mcp`). No client secret is needed.
2. Add that URL as a remote MCP connector in your application's settings and
   select OAuth with automatic client registration (DCR). In ChatGPT this
  requires the available developer-mode/custom-connector feature and workspace
   permission; see [OpenAI's setup guide](https://help.openai.com/en/articles/12584461-developer-mode-and-full-mcp-connectors-in-chatgpt).
   Do not enter the hosted `valtally-chatgpt` ID for a local server.
3. In your own browser, sign in to this Valtally instance, review the application
   name and return address, select a financial space and allow access. Write
   access is optional and starts unchecked. Cancel creates no grant.
4. Ask the agent to call `valtally_connection` and report the space and permissions.

OAuth uses Authorization Code + PKCE S256. Request `valtally.read`, optionally
`valtally.write`, and `offline_access` for automatic token renewal. Access tokens
last up to one hour. A new refresh token family lasts up to 30 days and rotation
preserves its deadline. Reconnect through OAuth when the credentials expire.

New browser approvals grant access until the user revokes it in Settings → AI
connections. Existing grants keep their agreed dates until explicitly approved
again. Older consent forms that promise 30 days still create finite grants.
Tokens also stop working when their grant expires, its permissions or duration
change, access is revoked, or the user leaves the space. The Settings application
groups are ChatGPT, Claude and other compatible agents. Revoking a group revokes
its OAuth connections for this account.

The discovery and registration flow follows [OpenAI's MCP OAuth requirements](https://developers.openai.com/plugins/build/auth).

## Agents using API tokens

1. Create a personal access token in Valtally Settings → AI/API connections.
   Include `space:read` and only the scopes needed for your task. The usual
   default read scopes support the basic MCP reads.
2. In your MCP client's private credential settings, configure Streamable HTTP
   at this instance's `/mcp` URL with `Authorization: Bearer <your token>`.
   Use a client's secure secret input/store, not a prompt or model-visible command.
3. Call `valtally_connection`. The token is already bound to its financial space;
   no separate OAuth grant is needed. Revoke it in the existing token list.

MCP preserves exact PAT permissions and expiry. Account/session-only operations
remain unavailable to PAT callers or return a browser handoff. Preview handles
are private to each credential. Approve the concrete effects before writing. A confirmed edit of one existing
transaction or transfer can be applied in a single call.

## Discovery and storage

`/.well-known/oauth-protected-resource/mcp` advertises `/mcp` and the local
authorization server; `/.well-known/oauth-authorization-server` publishes the
OAuth endpoints and S256 support. Client registration uses only public metadata
and stores no client secret. Registration is limited to 20 per minute and
1,000 pending clients. Unapproved registrations expire after one hour and are
reclaimed automatically on the next registration; approved clients persist.
Authorization codes expire after five minutes and are
consumed atomically. Codes and access/refresh credentials are stored only as
hashes; protocol state is persistent and tenant-scoped.

This implementation uses no client-metadata URL fetching (CIMD) or external
identity service. Use DCR-capable clients. Local browser password login, tenant
membership and the existing API-token revocation mechanism remain authoritative.

## Public financial catalog

Hosted adapters may select `McpIdentityProvider.toolProfile = 'financial'`.
This profile exposes only financial work in the connected space: ledger accounts,
journal, reports, budgets, debts, schedules, imports and already linked bank/crypto
data. Financial account ownership is household attribution, not login authority.
Both MCP profiles require separate account-wide consent when a hosted identity provider handles sign-in. Existing grants keep their selected-space rights. Select the client in Settings → AI connections, enable account-wide interface and module changes, save and reconnect. The connection tool reports the effective `account_settings_write` permission.

Use `valtally_getPreferences` for the current interface settings and ETag. To show receipt
items, call `valtally_updatePreferences` with the current `ui_locale`, `transaction_itemization: true`,
the ETag in `headers.if-match` and `confirmed: true`. Read again to verify. This changes
the account display across signed-in devices. Saved reports are scoped to the granted space.
The catalog also supports ordinary module activation, space settings, journal display,
budget guide, expanded account groups and configuration of existing crypto mappings and sync
intervals. Manage identity, sharing, credentials, subscriptions and server administration in the browser.

Use `valtally_applyJournalTransactionEdit` for an approved expense or income edit and
`valtally_applyJournalTransferEdit` for a transfer. Read the current revision, then
send its `expected_revision_id`, the complete replacement, `confirmed: true` and a
stable `headers.idempotency-key`. Retry an uncertain outcome with the identical
command and key. On a revision conflict, read the current entry before revising
the edit. Check journal history and the affected balances after success.

The server rejects excluded names even when called directly. Single journal edits,
deletions and restorations have separate preview/commit pairs; handles remain bound
to their action, space, connection and credential. Retained generic correction handles
can be retried through the corresponding typed commit with the same handle and approved
action; the server validates the stored command and preserves the idempotency key.
Do not create a replacement preview to retry an uncertain commit. Financial quantities, confirmation,
idempotency and existing permissions retain their normal contracts. Import reads hide
expired drafts and sessions without deleting stored data; staging writes and promotion
perform cleanup.

The hosted skill and contract fingerprints reflect the selected catalog. An adapter
that omits the profile keeps the existing general MCP catalog. Deploy the matching
product and adapter together after applying forward migrations; changing a plugin ZIP
alone does not change the server catalog.
