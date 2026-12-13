# Application operational logs

The server writes one JSON object per line through Pino. Records have
`schema_version: 1`, numeric Pino `level`, Google `severity`, Unix-millisecond
`time`, fixed `service: valtally-server`, `environment`, `release`, `event` and a
fixed `message`. The environment is the explicit `VALTALLY_ENVIRONMENT` deployment
label; a release is the full source commit supplied by `VALTALLY_APP_COMMIT`.
Unset/unrecognized metadata is `unknown`, never inferred from a hostname, path or
production-mode Node runtime. Docker embeds the existing build commit argument
in the runtime image. Set the environment explicitly in your deployment.

| Pino level | Google severity |
| --- | --- |
| trace, debug | DEBUG |
| info | INFO |
| warn | WARNING |
| error | ERROR |
| fatal | CRITICAL |

The mapping uses the structured `severity` field supported by
[Google Cloud Logging](https://cloud.google.com/logging/docs/structured-logging).
Collection, routing, access, dashboards and alert policies are deployment concerns;
this format does not itself enable collection.

## HTTP completion

Each completed HTTP request emits `http_request_completed` with `reqId`, method,
registered route template (or `unmatched`), status and `duration_ms`. Expected API
problems additionally carry the existing closed `error_code`. The response's
`x-correlation-id` is the same server-generated UUID. Incoming IDs are never trusted
as logging context. No request-start record is emitted. Successful health/live and
health/ready requests are suppressed; failed probes remain visible.

Responses below 400 use INFO, 4xx use WARNING, and 5xx use ERROR. Filter on event and
status/error code when alerting: an authentication rejection or validation failure
is not an unexpected server failure. A handled domain failure may have a separate
diagnostic event as well as its single HTTP completion; do not count every log line
as a separate failed request.

## Other admitted events

| Event | Additional fields |
| --- | --- |
| `mcp_request_completed` | Admitted client category, method/tool catalog entry, authentication admission, outcome, HTTP status and duration; see [MCP usage](mcp-usage.md) |
| `mcp_tool_completed` | Verified client category, reviewed tool name, outcome and invocation duration; one per dispatched call, including batches |
| `bank_provider_failure` | Fixed provider, closed code/operation/reason/provider-error enums, bounded HTTP status, callback SHA-256 and two nullable booleans; no provider response or callback URL |
| `database_connection_failed`, `idle_database_connection_failed` | Closed `error_type`, syntactically valid SQLSTATE or `unknown` |
| `database_unavailable` | SQLSTATE or `unknown` |
| `setup_authority_unavailable` | Closed `error_type` |
| `schema_current` | Closed prior schema state and count of applied migrations |
| `application_started`, `application_stopped` | None |
| `application_failed` | Closed failure code/type and SQLSTATE; configuration failures also include `config_issues` with closed variable/refusal-code pairs; no exception text |
| `diagnostic` | None; fallback for an unrecognized logging call |

The logger projects event-specific fields, replaces caller messages and discards
unknown fields and child bindings. Only a valid request UUID survives in child
bindings. Exception name/message/stack/cause, raw paths, queries, headers, cookies,
body, financial data, provider prose and identifiers are not diagnostic fields.
Route templates originate in trusted Fastify registration, not incoming URLs.
SQLSTATE and SHA-256 are restricted formats, not general-purpose text fields.

This is a data-admission boundary for the core's trusted logging producers, not a
sandbox for extensions: trusted code can write directly to stdout or replace logger
configuration. New events/fields or producer changes require privacy review and a
synthetic canary regression. In-process adapter contracts remain unchanged. Local
operator CLI output and retained financial/identity audit are separate surfaces.

Use the existing synthetic logger regressions when changing this boundary; current
executed coverage follows [verification](../engineering/delivery-quality.md).
