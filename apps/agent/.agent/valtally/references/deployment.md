# From a cloned checkout to the requested result

Use this reference for local deployment, operational status/recovery, or connecting
an agent. For file-only assessment, go directly to [source assessment](source-assessment.md).
For an already connected financial task, use [commands](commands.md).

## Identify the starting state

The repository entry point is `apps/agent/.agent/valtally/SKILL.md`. From that
supplied path, identify the checkout root and verify that it contains `compose.yaml`,
`docker/local/` and `scripts/package-runtime-skill.js`. Respect that checkout's
applicable instructions. Do not clone another copy, fetch updates or edit product
code simply to operate it. An installed bundle is not a checkout: use the owner's
selected checkout if deployment is needed; ask for its location only if unknown.

Determine the requested outcome before doing setup:

- Start the application: use Docker below; no helper or financial configuration needed.
- Inspect a workbook: use approved file tools outside development; no server/PAT needed.
- Read/change finances: reuse a working helper, or prepare the agent connection below.
- Diagnose a problem: inspect the failing component, retaining working services/data.
- Request an unsupported feature: explain the gap and smallest next step. Product
  implementation belongs to a separate explicit development task with synthetic data.

## Deploy the empty local application

Check Docker Engine/Desktop, `docker compose version` and `docker buildx version`.
Confirm the selected Docker endpoint is local, including any `DOCKER_HOST` or
`DOCKER_CONTEXT` override; do not silently deploy to a remote context. An unavailable
daemon, missing Docker or host permission denial is an actionable prerequisite,
not a reason to install software, elevate privileges or change daemon permissions
without authority. Use the selected checkout as the command working directory.

Inspect `docker compose ps --all` for this project first. The default project is
`valtally-local-docker`, port `127.0.0.1:8080`. Preserve an existing selected instance;
do not replace another checkout's deployment or stop an unrelated port owner. A
request to start/restart this local instance authorizes its ordinary Compose action;
no separate approval is needed for that same requested action. For an existing
instance, read-only status does not authorize an update or migrations.

For an authorized first start:

```sh
docker compose up --build -d --wait
```

The containers generate independent persistent keys, initialize PostgreSQL, migrate
the schema, create `admin` / `admin` if no owner exists, then serve the PWA. Host
Node.js, pnpm, `.env` edits, PATs, test suites and demo seed commands are unnecessary.
The financial database stays empty: no space, accounts, transactions or imported history.
Do not choose a currency, opening balance or sample dataset for the user.

Check completion instead of treating detached startup as readiness:

```sh
docker compose ps --all
docker compose port app 8080
docker compose exec -T app node -e "fetch('http://127.0.0.1:8080/health/ready').then(r=>process.exit(r.status===200?0:1),()=>process.exit(1))"
```

On a cold build allow several minutes. Poll status at reasonable intervals; once
app is running, use the readiness probe. A nonzero probe is not success. If startup
stalls or fails, diagnose the first failing service; do not loop through rebuilds.
On success report the HTTP URL from the published address (default
`http://127.0.0.1:8080`), `admin` / `admin` for a fresh instance,
and that the user next creates a financial space only when ready to use finances.
For an existing owner retain their credentials; the startup does not reset them.

## Operate and recover without erasing data

- Status: `docker compose ps --all`; the public readiness probe above needs no PAT.
- Restart the selected running app: `docker compose restart app`. This does not
  rebuild code or apply a new schema. An authorized code update uses the `up --build`
  path, preserving all volumes; follow the checkout's update/backup policy first.
- Stop the selected stack: `docker compose down`. Named database and credential
  volumes remain. Never add `--volumes` or prune/reset/reseed as a routine fix.
- For a port conflict, leave the other service running. Use `VALTALLY_LOCAL_PORT`
  for the user's chosen host port. The in-container readiness probe stays on 8080.
- Missing stored credentials on initialized PostgreSQL: initialization intentionally
  refuses. Preserve the database plus all three credential volumes and explain the
  missing component; do not generate replacements or read their contents into chat.
- Runtime failure: inspect bounded logs for the failing service only. Use safe
  codes/statuses in reports; do not dump environments, `.env` files, Docker inspect
  output, database contents, raw receipts or financial payloads.

`compose.configured.yaml` is the separate operator-configured deployment. Use
`docker compose --file compose.configured.yaml ...` only when that deployment is
selected. Do not switch a retained deployment to the local default, adopt an older
`valtally-local` project or attach its volumes implicitly. Public/remote hosting,
TLS, private owner setup and recovery are separate operator decisions; the published
local login is not a production configuration. The repository's
`docs/operations/configuration.md` explains that deployment when available.

## Prepare the financial agent connection only when needed

### Local Docker: the agent configures its own connection

Use the Docker helper on macOS (Intel/Apple Silicon) and Linux. The localhost
`compose.yaml` enables a console-only local-agent capability. Docker access to this
selected installation is the authority; no HTTP route accepts a local bypass header
or trusts a client IP. The configured/remote deployment does not enable this mode.
Do not run native Linux installers, host Node/pnpm or repository verification to deploy.

After the application readiness check, the agent runs these commands itself, using
`valtally_checkout` for the verified absolute checkout path:

```sh
# Existing space: reuse it without changing any settings.
"$valtally_checkout/scripts/valtally-agent.sh" setup-local
# Only for a fresh space: use the user's chosen values, not invented defaults.
"$valtally_checkout/scripts/valtally-agent.sh" setup-local --currency EUR --timezone Europe/Paris --locale en
# Connect and run in the background. No owner terminal/token step.
"$valtally_checkout/scripts/valtally-agent.sh" connect-local
"$valtally_checkout/scripts/valtally-agent.sh" status
```

The two setup examples are alternatives. With no existing space, `setup-local`
requires explicit currency, IANA timezone and `en`/`ru` locale; a name is optional; obtain only
missing choices from the owner. Existing settings are preserved; incompatible setup
arguments fail rather than overwrite them. First application startup creates the
owner through the existing local bootstrap; setup never resets an owner's password.

The agent may select sources already authorized by the owner. Prepare a dedicated
external directory containing only the selected CSV/TSV and any mapping profile:

```sh
export VALTALLY_AGENT_SOURCE_DIR=/absolute/selected-import-directory
"$valtally_checkout/scripts/valtally-agent.sh" connect-local --sources '["/sources/history.csv"]'
"$valtally_checkout/scripts/valtally-agent.sh" source-analysis --limit 200
```

For mapped CSV/TSV also pass `--source-profile /sources/profile.json`; follow
[migration](migration.md). XLS/XLSX needs assessment and an approved export; changing
its extension is not an adapter. The directory is mounted read-only at `/sources`;
missing paths fail. Docker Desktop may ask the owner to share that folder. No host
home, database credentials or checkout is mounted into the helper. Keep the same
source-directory variable for subsequent commands; individual startup file selection
still limits what the parser reads. Do not broaden permissions or run as root to
bypass a source denial.

`connect-local` builds/starts only the helper and refuses an already live connection.
Reuse a working helper with `status`; finish uncertain commit recovery before changing
sources or reconnecting. Local grants use the existing space-bound API credential
contract with all ten supported finance scopes and an eight-hour expiry. They are
issued/audited as local-console authority, not password reauthentication. The wrapper
pipes them directly to the helper; never run the internal grant command separately,
redirect its credential pipe to a file, or add a tracing/printing intermediary.
Credentials stay in process memory and the helper socket in Linux tmpfs. Financial
calls still pass the public API's PAT scopes, RLS and receipt/idempotency checks.

Use [commands](commands.md) for the original task. Replace
`node scripts/helper.ts COMMAND --socket <absolute-socket>` with
`"$valtally_checkout/scripts/valtally-agent.sh" COMMAND`; all other flags and JSON
stdin stay the same. Inspect every import ambiguity, preview all consequences,
obtain confirmation and refetch balances after commit. Local setup never confirms
financial mutations on the owner's behalf.

When finished, `"$valtally_checkout/scripts/valtally-agent.sh" disconnect-local`
revokes local-console grants for this owner/space and stops only the helper. Manual
PATs, application services and data remain intact. After restart/expiry, the agent
can reconnect itself. An interrupted transfer may leave an unusable local grant until
expiry or `disconnect-local`; no raw key is persisted. If startup fails, inspect safe
status codes, preserve the original error, and do not infer an empty space. A stale
connection lock after a crashed start requires stopping/restarting only the helper,
after checking that no live connection or uncertain commit needs preservation.

Local-console commands reject remote Docker endpoints and custom Compose-file
overrides. Do not switch Docker contexts to acquire authority or enable this mode
on a remote/SaaS service. Docker access is a host capability, not an agent sandbox.

### Remote/SaaS or explicit manual connection

Only this path needs the owner to create/select a space in the PWA, open
**Settings → Personal access tokens**, verify their password and issue a scoped PAT.
Copy the displayed nonsecret **Financial space ID**. Import requires all ten scopes
listed in [commands](commands.md); choose fewer scopes for narrower work.

Prepare the Docker helper with `"$valtally_checkout/scripts/valtally-agent.sh" up`,
then the owner runs `"$valtally_checkout/scripts/valtally-agent.sh" connect --space-id <space-uuid>`
in a private terminal and enters the token at the hidden prompt. Keep that terminal
open; `stop` stops this helper. This Docker transport reaches the selected Compose
stack at `app:8080`. For a remote/SaaS URL, use the native helper's `--base-url` path
below (native Linux/Node 24); the local-console mode never connects remotely.
No credential belongs in chat, `.env`, a source file or command argument.

For an existing configured local stack's manual transport, set
`VALTALLY_COMPOSE_FILE` to its absolute Compose file and preserve the original
`COMPOSE_PROJECT_NAME`. The wrapper does not adopt another deployment automatically.

### Optional native Linux runtime

The existing Linux/Node 24 standalone installation is still available for a host
without Docker helper support. The following section applies only to that path.
It is not a macOS deployment prerequisite.

From a trusted selected checkout, the agent may build and install the dependency-free
bundle into a fresh private directory. Use absolute paths. This Bash example assumes
`valtally_checkout` has been set to that verified checkout path:

```sh
umask 077
valtally_runtime=$(mktemp -d "$HOME/.valtally-runtime.XXXXXXXX")
mkdir "$valtally_runtime/skills" "$valtally_runtime/workspace"
node "$valtally_checkout/scripts/package-runtime-skill.js" build "$valtally_runtime/bundle.json"
node "$valtally_checkout/scripts/package-runtime-skill.js" install "$valtally_runtime/bundle.json" "$valtally_runtime/skills"
```

Stop if either command fails. The installer validates the bundle and refuses unsafe
ancestors, symlinks and existing targets; do not weaken permissions or overwrite an
installation. Reuse a suitable existing installed bundle when available. Its entry
point is `$valtally_runtime/skills/valtally/SKILL.md`, helper path ends in
`valtally/scripts/helper.ts`, and the external workspace is
`$valtally_runtime/workspace`. Record these resolved nonsecret paths for the user.
No package-manager installation or source dependency build is needed.

The owner signs in, chooses the primary currency, timezone and report language,
and issues a PAT in Settings after reauthentication. Reuse an existing selected
space; do not invent financial assumptions or create a duplicate. Grant scopes for
the requested task: reads by default, the relevant write scopes for mutations, and
the full promotion matrix in [commands](commands.md) only for importing. The agent
cannot mint credentials, create spaces through the helper or expand PAT authority.

The owner starts the helper with the token on an inherited descriptor. They may use
an approved host credential broker. Alternatively, the following Bash recipe runs
in the owner's private terminal, **not an agent execution tool, transcript or chat**.
Before entering a token, replace the absolute paths, `<space-uuid>` and
`<verified-origin>`. Use the exact origin of the Valtally instance where the
owner issued the PAT. For local Compose, run `docker compose port app 8080`
from the selected checkout. Verify that `http://` plus the published loopback
address matches the signed-in browser origin. Stop on a mismatch. A different
service may own the default port.

```bash
set +x
umask 077
cd /absolute/financial-workspace
read -r -s -p 'Valtally PAT: ' valtally_pat
printf '\n'
exec 3< <(builtin printf '%s' "$valtally_pat")
unset valtally_pat
node /absolute/installed/valtally/scripts/helper.ts serve --base-url '<verified-origin>' --space-id '<space-uuid>' --socket /absolute/financial-workspace/helper.sock --token-fd 3
exec 3<&-
```

Keep the foreground helper running. The Bash builtin writes the exact token
bytes to the inherited pipe without a trailing newline. Do not substitute a
here-string or an external printf program. The token never appears in process
arguments, environment variables or visible output.
The owner may add explicitly selected `--sources` and `--source-profile`
options from [commands](commands.md) and [migration](migration.md); ask only for the
files needed by the task. Explain model-provider processing of selected financial
content and respect the owner's existing authorization.

The agent receives only the installed skill/helper paths, space ID, base URL and
socket path. Run `status` from the actual agent environment before financial work:

```sh
node /absolute/installed/valtally/scripts/helper.ts status --socket /absolute/financial-workspace/helper.sock
```

A denied socket, absent helper and an insufficient API scope are different failures.
Fix only the actual cause; repeated helper restarts do not fix host-policy `EPERM`.
Never claim an empty space after a failed read. Follow the command reference for
pagination, preview, explicit confirmation and authoritative refetch.

## Continue with the original user request

Deployment alone is complete after readiness and the login handoff; do not install
the helper or solicit a token unless the task needs it. For a combined setup/finance
request, complete local setup and connection yourself. Ask only for missing financial
choices; a private credential step belongs only to the remote/manual path.

If repository development instructions are active in this conversation, do not
introduce real financial files or API data here. Provide a short handoff for a new
finance session rooted in the prepared external workspace: installed skill path,
helper/socket paths, local URL, nonsecret space ID if known, original task and its
remaining step. No secrets, financial rows or copied development transcript belong
in it. A session already outside the checkout can continue directly after `status`.
Continue with source assessment, supported import or the selected financial operation;
retain all preview/confirmation requirements instead of treating setup approval as
permission to commit finances.
