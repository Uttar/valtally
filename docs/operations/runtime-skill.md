# Agent helper and runtime skill

For MCP clients, start with [self-hosted MCP](self-hosted-mcp.md). The helper below
supports selected-file analysis/import and local API work. Connection setup never
authorizes a financial write; each import requires reviewed consequences and confirmation.

## From a clone

Give the agent the absolute path to `apps/agent/.agent/valtally/SKILL.md` and your
request. Its references route deployment, source assessment, imports and accounting.
A read-only spreadsheet assessment needs no server/token. Starting the application
uses the [Docker quick start](../../README.md); a fresh instance has no financial data.

With access to the default localhost Docker installation, the agent can connect:

```sh
./scripts/valtally-agent.sh setup-local
./scripts/valtally-agent.sh connect-local
./scripts/valtally-agent.sh status
```

To create a new space, supply your chosen settings instead of the first command:

```sh
./scripts/valtally-agent.sh setup-local --name 'My finances' --currency EUR --timezone Europe/Paris --locale en
```

macOS and Linux use Docker/Compose. Setup preserves existing space settings/passwords.
Console authority issues an eight-hour space-bound credential privately through a pipe;
the agent does not receive its bytes. `disconnect-local` revokes console grants and
stops the helper while preserving application data and manual PATs. Reconnect after expiry.

For imports, point `VALTALLY_AGENT_SOURCE_DIR` at the authorized external directory
and pass selected `/sources/...` files to `connect-local`. The mount is read-only;
use `--source-profile` for mapped CSV/TSV. Follow the canonical
[deployment/import instructions](../../apps/agent/.agent/valtally/references/deployment.md)
for exact arguments, reviewed mappings, confirmation and recovery.

Personal financial work takes place in an external finance workspace. Selected data
may reach your chosen model provider. Repository development remains synthetic-only.
Console access is not a sandbox for someone who already controls Docker.

## Manual/remote helper

For remote instances use their OAuth MCP flow, or explicitly select the PAT helper.
Create a scoped, space-bound token in Settings → AI/API connections after recent
authentication. Supply it through the helper's private prompt/inherited descriptor,
never command arguments, environment variables or chat. See
[commands](../../apps/agent/.agent/valtally/references/commands.md) for scopes/startup.
Native helper execution is supported on Linux with Node 24; macOS uses Docker.

The helper has no npm runtime dependencies and accesses only the public HTTP API.
It is installed separately from the server on the owner's agent host.

## Standalone Linux installation

Build the data-only artifact from a trusted checkout with Node 24:

```sh
node scripts/package-runtime-skill.js build /tmp/valtally-skill-1.0.0.json
```

Transfer that artifact and its version's installer through your trusted channel.
Hashes detect corruption, not an untrusted distributor. Choose a fresh private path:

```sh
umask 077
mkdir "$HOME/.valtally-skills"
node /absolute/trusted/package-runtime-skill.js install /tmp/valtally-skill-1.0.0.json "$HOME/.valtally-skills"
```

The installer refuses existing targets, symbolic-link components, unexpected content,
unsupported versions and unsafe ownership/write permissions. Ancestors must belong to
the user/root and deny group/other writes, except trusted sticky shared directories;
the final directory must be user-owned and private. Never loosen shared permissions to
bypass refusal. Inspect interrupted partial installs before manual cleanup or retry.

Start an agent session outside every development checkout with the installed skill,
helper and socket paths. Verify `status` from the actual agent environment: a successful
owner-side check does not establish agent access. A live socket returning `EPERM` is a
host-policy problem; repeated helper restarts cannot repair it. Do not grant blanket
network/filesystem exceptions. OS/container isolation is needed if the agent must not
read other owner files. Server scopes, RLS, receipts and idempotency remain authoritative.
