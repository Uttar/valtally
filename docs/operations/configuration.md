# Self-hosting configuration

## Local quick start

Follow the [quick start](../../README.md#run-locally) with a running local Docker
daemon, BuildKit, Buildx and a current Docker Compose v2 or newer. Check with
`docker version`, `docker buildx version` and `docker compose version`. On Windows,
select Linux containers in Docker Desktop. No host Node.js, pnpm or `.env` is required.

The first build needs internet access and may take several minutes. The command
waits for the app to be ready. In `docker compose ps --all`, expect `initialize`
and `migrate` to exit with code 0 and `postgres` and `app` to be healthy.
If startup fails, check `docker compose logs --tail 50` for the failing service.
On older Windows checkouts with CRLF errors, use a fresh clone so Git applies
the repository's LF rules to shell scripts and SQL migrations.

The default project `valtally-local-docker` creates an empty instance at
<http://127.0.0.1:8080> with the public login `admin` / `admin`. Keep it on
loopback. All checkouts using this project name share the same instance.
Startup generates credentials, provisions PostgreSQL, migrates the database
and creates the first owner. Restarts preserve the owner and data.
Keep `postgres-data` and all three credential volumes together. Missing
credentials on an initialized database stop startup. `docker compose down`
retains the volumes. Adding `--volumes` erases the instance.

### If port 8080 is busy

Choose a free high port such as 18080. Add `VALTALLY_LOCAL_PORT=18080` to
`.env` next to `compose.yaml`, creating the file if needed. Repeat the quick
start and open <http://127.0.0.1:18080> using the port you chose.
Use `docker compose port app 8080` to check the published address. The local
MCP origin follows this port unless you explicitly set `VALTALLY_PUBLIC_ORIGIN`.

## Configure your own installation

Use `compose.configured.yaml` for private credentials and manual first-owner setup.
Create an owner-only `.env` from the example:

```sh
umask 077 && cp .env.example .env && chmod 600 .env
```

The expected mode is `0600`. Fill the three empty passwords and an independent app
master key using the example's generation recipe. Passwords must use URL-unreserved
characters (`A-Z`, `a-z`, `0-9`, `-._~`); `openssl rand -hex 24` fits. Do not percent-encode
a password: provisioning and URL parsing would then disagree. An unedited example
fails before startup. Git and Docker ignore real dotenv files; shell values override
Compose's `.env` values. The supported database name is fixed to `valtally`.

```sh
docker compose --file compose.configured.yaml up --build -d
```

Use a persistent local-filesystem PostgreSQL volume. The app terminates no TLS:
put a trusted HTTPS reverse proxy in front before network exposure and configure
its actual proxy addresses. Never expose PostgreSQL or the management listener.
Migration and serving must use the same product release. Do not run `bootstrap-local`
on a network-accessible installation.

For an existing PostgreSQL 17 volume moving to 17.12, keep the volume and roles.
Review the affected index types in the release notes and reindex matching indexes.
If you use incremental backups, take a new full backup after the upgrade before
starting a new incremental chain. [PostgreSQL 17.12 release notes](https://www.postgresql.org/docs/17/release-17-12.html).

## Database baseline and upgrades

New installations run `apps/server/migrations/0053_baseline.sql` once. The baseline
creates the complete schema and the runner records one row at version 53 in
`public.schema_migrations`. PostgreSQL roles and schema ownership are provisioned
separately before this step.

An existing installation with the complete original history through version 53
keeps all 53 rows, timestamps and application data. The runner compares every
version, name and SHA-256 checksum against the original identities in
`apps/server/src/migration/history.ts`. Both histories use the same forward
migrations from `0054` onward. Each file and its ledger entry commit together.

For a database or backup below version 53, first use a compatible earlier release
containing the original migrations to reach version 53. An incomplete or changed
history fails migration and readiness. Never delete or rewrite ledger entries.
Older releases expecting the original history cannot serve a fresh baseline database.

Keep the baseline and applied files immutable. Add one consecutive
`NNNN_lower_snake_case.sql` file per change with UTF-8 encoding and LF line endings.

## Required values

| Variable | Used by | Meaning |
| --- | --- | --- |
| `VALTALLY_POSTGRES_SUPERUSER` | PostgreSQL | Cluster superuser created on first start. Neither the migration command nor the serving process ever connects as this role. |
| `VALTALLY_POSTGRES_SUPERUSER_PASSWORD` | PostgreSQL | Superuser password. |
| `VALTALLY_MIGRATION_DB_PASSWORD` | PostgreSQL, migration command | Password for `valtally_migration`, the role that owns the schema. |
| `VALTALLY_RUNTIME_DB_PASSWORD` | PostgreSQL, serving process | Password for `valtally_runtime`, the role the application serves with. |
| `VALTALLY_APP_MASTER_KEY` | serving process | Independent key material for purpose-separated PAT digests. Use `hex:` followed by at least 64 lowercase hexadecimal characters, or `base64url:` followed by the canonical encoding of at least 32 bytes. |

## Compose options

These settings apply to `compose.configured.yaml`. For the local starter,
see [changing the local port](#if-port-8080-is-busy).

| Variable | Default | Meaning |
| --- | --- | --- |
| `VALTALLY_HTTP_PUBLISH` | `127.0.0.1:8080` | Host address the application port is published on. The default binds to the loopback interface only; publishing on a routable address exposes an untrusted network to a deployment that terminates no TLS of its own. |
| `VALTALLY_LOG_LEVEL` | `info` | One of `trace`, `debug`, `info`, `warn`, `error`, `fatal`. |
| `VALTALLY_ENVIRONMENT` | `unknown` | Deployment label for [operational logs](logging.md): `development`, `test`, `staging`, or `production`. Missing/unrecognized labels become `unknown`; `NODE_ENV` is not a deployment label. Local zero-configuration Compose sets `development`. |
| `VALTALLY_IMAGE` | `valtally:local` | Tag for the image this repository builds. The migration command and the serving process always run the same tag. |
| `VALTALLY_APP_COMMIT` | empty | Build-time source commit for the UI and server log `release`. Set the full lowercase 40-character Git hash when building with configured Compose, or pass `--build-arg VALTALLY_APP_COMMIT=HASH` to Docker. Local Vite builds read Git HEAD automatically; server logs use `unknown` without a valid supplied commit. The application version comes from the product package manifest. Settings and feedback use metadata embedded in the loaded UI bundle, including cached older clients. |

## Application options

Configured Compose supplies these variables; another deployment must pass them.

| Variable | Command | Default | Meaning |
| --- | --- | --- | --- |
| `VALTALLY_MIGRATION_DATABASE_URL` | `migrate` | required | PostgreSQL URL for `valtally_migration`. |
| `VALTALLY_DATABASE_URL` | `serve` | required | PostgreSQL URL for `valtally_runtime`. |
| `VALTALLY_DATABASE_POOL_SIZE` | `serve` | `10` | Maximum connections per runtime pool, an integer from 1 through 32. Also applies independently to the optional read pool. Include every app replica and background process when budgeting total database connections. |
| `VALTALLY_LEDGER_READ_PROJECTIONS` | `serve`, `ledger-prepare` | `enabled` | Exact Ledger read projections. `disabled` uses canonical reads and skips maintenance; other values refuse startup. Existing spaces require explicit preparation; see [the operator and rollback contract](../engineering/ledger-read-projections.md). |
| `VALTALLY_READ_DATABASE_URL` | `serve` | none | Optional physical hot-standby URL for selected financial reads. Unset/blank preserves one database; see [read replicas](read-replicas.md). |
| `VALTALLY_APP_MASTER_KEY` | `serve` | required, exclusive with `VALTALLY_APP_MASTER_KEY_FILE` | Canonical `hex:` or `base64url:` representation containing at least 256 bits. Compose passes this variable from `.env`. |
| `VALTALLY_APP_MASTER_KEY_FILE` | `serve` | required when the environment representation is absent | Absolute path to a regular, non-symlink file readable only by its owner. The file contains the same canonical representation and may end with one newline. Non-Compose secret-file deployments use this instead of the environment variable. |
| `VALTALLY_HTTP_HOST` | `serve` | `0.0.0.0` | Address the process listens on inside its container. |
| `VALTALLY_HTTP_PORT` | `serve` | `8080` | Port the process listens on inside its container. |
| `VALTALLY_PUBLIC_ORIGIN` | `serve` | none | Canonical browser-facing origin enabling self-hosted MCP without a hosted identity provider. HTTPS, or HTTP only on loopback. No path or trailing slash. The [local starter](#local-quick-start) defaults to the published loopback URL. See [MCP setup](self-hosted-mcp.md). |
| `VALTALLY_LOG_LEVEL` | both | `info` | As above. |
| `VALTALLY_SETUP_SECRET_PATH` | `serve` | `/run/valtally/setup-secret` | Absolute path of the file the one-time setup secret is written to. The image creates this directory owned by the runtime user with mode `700`. |
| `VALTALLY_TRUSTED_PROXIES` | `serve` | none | Comma-separated addresses or CIDR ranges whose forwarded client-address headers are honoured. Empty by default, so the connecting socket is the only source of a client address. Entries must be addresses or ranges; a hostname is rejected, because matching one would need a lookup an attacker could influence. |
| `VALTALLY_COINGECKO_API_KEY` | `serve` | none | Optional market-data API key; 1–512 printable ASCII characters without spaces. Omission leaves the market-data provider unconfigured. |
| `VALTALLY_TRONGRID_API_KEY` | `serve` | none | Optional fixed-mainnet TronGrid sender lookup key; 1–512 printable ASCII characters without spaces. Keyless requests are attempted but may be limited or rejected. |
| `VALTALLY_SOLANA_HELIUS_API_KEY` | `serve` | none | Optional Helius mainnet sender lookup key; 1–512 printable ASCII characters without spaces. Omission uses the limited public Solana mainnet RPC. No custom endpoint URLs are accepted. |
| `VALTALLY_COINGECKO_PLAN` | `serve` | `demo` | Market-data endpoint plan, either `demo` or `pro`, used with the API key. |

Database URLs use `postgres:` or `postgresql:` and include host/database. Exactly
one master-key source is required. Missing, conflicting, malformed or short keys,
and unreadable/symlinked/non-regular/group-readable files, stop startup before a
DB connection or HTTP listener. Diagnostics identify variables/refusal codes only.
Retain the master key with protected backups: it also protects encrypted integrations.

## Integration settings

The **Server integrations** plugin (`/plugins/server-integrations`) lets the local
installation owner manage CoinGecko, TronGrid and Helius. Trusted optional adapters
may register more settings. Financial-space ownership, Pro and PATs do not confer
installation authority. Writes need a browser session, same-origin CSRF, recent
identity confirmation and `If-Match`; stale saves return 412.

Each integration uses environment fallback, an encrypted saved override, or explicit
disable. Saved settings take precedence. New work resolves the current revision;
admitted work may finish with its previous snapshot. Disable retains configuration,
cached results and financial history. **Use server environment** removes the override.
Secrets are never returned; an empty secret field preserves the existing value.
Saving settings and minimized audit is atomic. Disabling the admin plugin hides its
tools for that account; configured integrations continue running.

Per-user bank/exchange credentials stay in their connection forms. Database access,
master keys, identity setup and plugin installation stay deployment configuration.

## Shared spaces

In **Settings → Sharing**, a space owner can invite an editor or revoke their
access. Revocation preserves the member's operations and the space's financial
history. Their personal tokens and AI connections for that space are revoked;
access to other spaces is unchanged. Rejoining requires a new invitation sent
after revocation and explicit acceptance. An old invitation cannot restore access.
Transfer ownership before removing an owner; you cannot revoke your own access.

## Database authority

- `valtally_migration` owns the database/schema and runs migrations only.
- `valtally_runtime` has no database or schema ownership, `CREATE` privilege, or DDL authority.
  It receives only explicit runtime grants and cannot bypass RLS.
- `valtally_dispatcher` is provisioned dormant, without a password/domain grants.
  No serving command uses it. Future worker authority must be granted explicitly.

None of those three roles is a superuser. `PUBLIC` has neither database `CONNECT`
nor schema `CREATE`. The cluster superuser is separate and is not an application role.

## First owner

Configured instances start without an owner. After readiness, retrieve the one-use key:

```sh
docker compose --file compose.configured.yaml exec app cat /run/valtally/setup-secret
```

Open the app, choose username/password and enter **Setup key**. Successful creation
closes bootstrap permanently and removes the secret/file. While still open, restarting
the app replaces the secret. Only its digest is stored in the database.
Loopback setup may omit the key; a supplied wrong key always fails. Forwarded addresses
are honored only from `VALTALLY_TRUSTED_PROXIES`. Keep bootstrap behind trusted networking.
There is no shipped password-reset/reopen-bootstrap recovery command. Deleting the
local owner does not reopen bootstrap; a new installation needs a separate empty database.

## Local agent authority

Only the default local Compose app sets `VALTALLY_LOCAL_AGENT_ENABLED=1`. It enables
console-only setup/grant/revoke via `scripts/valtally-agent.sh`, with a local Docker
socket; HTTP authentication is unchanged. The default elsewhere is disabled.
The eight-hour service credential stays in a private pipe/helper and has the existing
space-bound finance scopes. Setup uses explicit space choices, never resets a password
or confirms an import. Disconnect revokes console grants while preserving manual PATs.
See [runtime helper](runtime-skill.md); do not enable this as a remote access shortcut.

## Rotate database passwords

The first-run provisioning does not run again on an existing data volume, so changing
`.env` alone does not change a password already stored in PostgreSQL. Change both, and
do it without ever typing the new value into a command.

1. Read the new password into the environment without echoing it or recording it in
   shell history. In `bash` or `zsh`:

   ```
   read -rs VALTALLY_NEW_PASSWORD && export VALTALLY_NEW_PASSWORD
   ```

2. Hand it to PostgreSQL through the environment rather than through an argument, so it
   appears in neither a process listing nor the server log:

   ```
   docker compose --file compose.configured.yaml exec -T -e VALTALLY_NEW_PASSWORD postgres \
     sh -c 'psql --set ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"' <<'SQL'
   SET log_statement = 'none';
   SET log_min_error_statement = 'panic';
   \getenv new_password VALTALLY_NEW_PASSWORD
   ALTER ROLE valtally_runtime PASSWORD :'new_password';
   SQL
   ```

   `\getenv` reads the value from the container-side psql environment.
   `log_statement = 'none'` suppresses successful statement logging, while
   `log_min_error_statement = 'panic'` keeps an ordinary failure from logging the
   expanded statement. This uses the same environment-to-psql transport as first-run
   provisioning in `docker/postgres/passwords.sql` without putting the credential in
   the example command or either statement-log path.

3. Put the same value in `.env`, then recreate the affected containers.
4. `unset VALTALLY_NEW_PASSWORD`.

Use `valtally_migration` in step 2 to rotate the migration role instead.

## Private metrics and logs

`VALTALLY_METRICS_ENABLED=true` enables only `GET /metrics` on a separate listener.
`VALTALLY_METRICS_HOST` defaults to `127.0.0.1`; `VALTALLY_METRICS_PORT` defaults to
9464 and must differ from the public port. Network bindings require protected collector
access; never route this port through the public gateway. Listener failure fails startup.

Prometheus metrics cover HTTP/MCP duration, in-flight work, database pool/acquisition,
process CPU/RAM/uptime and event-loop delay. Labels are bounded route/method/status,
tool/outcome/pool dimensions; no user, space, credentials, SQL or dynamic URL. Durations
use seconds. Aggregate histogram buckets/sums/counts, not averages of pod percentiles;
`mcp_internal` represents delegated API work, not a second external request.
See [logging](logging.md) and [MCP usage](mcp-usage.md) for safe event interpretation.

## Optional distribution components

`VALTALLY_DISTRIBUTION_PLUGIN_PATHS` is an optional JSON array of absolute plugin package
directories, installed by a trusted distribution. It defaults to no packages and is
loaded alongside `VALTALLY_PLUGIN_PATHS`; the operator list is preserved. Invalid or
duplicate IDs fail startup. Neither variable downloads code or changes stored grants.
The standalone image requires neither variable nor a hosted frontend.

Billing adapters may declare `mode` and `webhookSignatureHeader` under API v1; prices
carry the adapter currency. Old v1 binaries retain the sandbox/signature defaults in
`access/billing-compatibility.ts`. New adapters must explicitly declare metadata.

Identity adapters supply hosted MCP client IDs and an optional `callbackPort`.
`mcp/setup-compatibility.ts` preserves the fixed callback for installed v1 adapters
with the original three clients; other clients receive no default port. Self-hosted
DCR/PAT instructions remain independent of this metadata.

Identity adapter API v1 also supports optional `onUserRegistered({ userId, userEmail? })`.
Core dispatches it in the background after the first federated sign-in commits a
new local actor and session and the login response finishes, including a first
external-provider sign-in. The browser receives its session cookies and redirect
without awaiting notification delivery or seeing a delivery status. `userId` is the local Valtally actor ID;
`userEmail` is the verified provider claim when available. Repeated sign-ins and
reauthentication do not notify; incomplete provider registrations are not local
accounts. Delivery is best effort within the current process, without a durable queue,
shutdown drain or retry. Process termination or a response that never finishes can
lose a notification. Synchronous throws and rejected callbacks produce a sanitized
warning without changing the completed login response. Adapters must bound
delivery work and fix the recipient in operator configuration. Existing adapters
without this hook and local self-hosted accounts retain their current behavior.

### Public demo sign-in

Hosted installations can opt in with `VALTALLY_DEMO_ACCOUNTS`. Its value is a
JSON array of up to twenty records. Each record has the four fields
`username`, `subject`, `actorId` and `spaceId`. Use a public alias such as
`demo1` and three distinct resource references from the hosted identity and
product. Each resource reference is a UUID. Duplicate aliases, subjects, actors
and spaces are refused. An absent variable or an empty array disables demo
sign-in.

Create and populate a dedicated fictional space through the normal application
first. Name it with the exact alias followed by ` · ` and the English profile
name. Its owner must be a dedicated hosted account with the configured subject.
Verify the space and actor IDs independently. Sign out the private writer and
disable its hosted login before publishing the alias. Keep real data and external
provider credentials out of demo spaces.

Set `VALTALLY_DEMO_PASSWORD_SHA256` to the lowercase SHA-256 digest of a
cryptographically random password generated from at least 32 random bytes.
The same password serves every configured alias. Keep the password and its
verifier in private operator configuration and share the password only with
intended demo visitors. Configured aliases require a valid verifier.

Visitors select **Explore a demo** on the login screen and enter their demo
alias and the shared demo password. The dedicated browser cookie can read
that space and sign out.
The demo session cannot authorize ledger or configuration writes, integrations,
account changes, or delegated credentials. Removing or changing a mapping invalidates its demo cookies. A password
rotation invalidates all demo cookies after the rollout. Earlier product builds reject the separate demo
credential and its reserved issuer. Keep the private writer disabled across
rollouts and rollback.

Demo sessions expire after one hour. Admission removes expired and revoked
demo sessions for that alias, and caps active sessions per alias and client.
Demo financial reads use read-only database transactions and existing market
observations. Seed and verify the space's market coverage before activation.
