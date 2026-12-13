# MCP usage and intensity

Every completed `POST /mcp` emits one `mcp_request_completed` event through the
safe application logger. It shares the HTTP correlation `reqId`, environment,
release and versioned envelope. Each tool call dispatched by the SDK separately
emits `mcp_tool_completed`, including every call within a JSON-RPC batch. Keep
INFO enabled to retain successful activity.

| Field | Meaning |
| --- | --- |
| `authenticated` | Token and connection grant admitted at request start; later tool authorization can still fail |
| `client` | Verified OAuth client mapped to `chatgpt`, `claude` or `cli`; another trusted adapter uses `other`; unadmitted traffic is `unknown` |
| `method` | Closed MCP method name, including initialization/discovery/ping/notifications, or `batch`; unrecognized values become `unknown` |
| `tool` | Reviewed built-in/API tool name, `none` for other methods, or `unknown` |
| `outcome` | `success`, `notification`, `authentication_required`, `origin_not_allowed`, `protocol_error`, `tool_error`, `server_error`, `http_error` or `unknown` |
| `status`, `duration_ms` | Request event: HTTP status and elapsed time through response completion, including initial authorization. Tool event: invocation duration, without HTTP status or the initial admission time |

Success and notifications use INFO, expected rejections/tool/protocol errors use
WARNING, and unexpected exceptions or HTTP 5xx use ERROR. A tool's `isError: true`
and a JSON-RPC error are failures even when HTTP is 200. These are distinct MCP
[error mechanisms](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/servers/errors.md).
GET/DELETE transport rejection remains in the general HTTP log.

Arguments, results, exception text, client-supplied client names/user agents,
JSON-RPC IDs, credentials, user/session/grant/space IDs are never projected.
This supports aggregate usage, not unique-user analytics.

## Aggregate a saved log window

Export the chosen instance's JSON-lines application log with its normal operating
tools, then run the generic reporter with Node 24:

```sh
node scripts/summarize-mcp-usage.js --minutes 60 < events.jsonl
```

For a reproducible cutoff, add `--until 2026-10-04T12:00:00Z`. Collection, access,
retention and dashboards belong to the installation's own runbook.

Windows are `[from, until)`, between one minute and seven days; `until` defaults
to invocation time. Output contains only aggregate JSON:

- observed/admitted/rejected POST counts;
- completed dispatched tool attempts and failures, average completions/minute and
  peak observed UTC-minute count;
- per-tool and verified-client counts for tool attempts, method/outcome counts
  for all MCP POSTs;
- sparse UTC-minute tool-completion counts, mean/max invocation duration (no retained
  per-request samples or identities).

Count POSTs from `mcp_request_completed` and tools from `mcp_tool_completed`.
General HTTP events include nested API delegation and would inflate usage. The
`tool_attempts` fields count completed invocations dispatched to core, including
core argument/permission rejection and retries; these are not unique actions or
committed financial operations. Protocol-invalid calls and notifications do not
reach the tool handler and cannot inflate tool counts. Initialization, discovery,
ping and notifications stay in request/method totals. `by_outcome` counts POSTs;
`by_tool_outcome` counts tool invocations. Batches retain each tool's outcome and
duration; the POST reflects any server, protocol or tool error in that order.
Tool completion can be observed even if the outer HTTP response is interrupted.

The report validates the closed dimensions, schema and finite timings, ignores
unrelated/malformed records without printing them, and uses bounded aggregate
memory. `coverage=no_events_observed` means no matching valid records were observed;
it cannot establish zero usage. Otherwise coverage is `observed_events_only`:
rotation, container replacement, a higher log threshold, partial exports or
overlapping streams can lose or duplicate observations. Earlier logs cannot
reconstruct tool usage. These are operational counts, not billing records.
