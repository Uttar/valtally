#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { MCP_OPERATIONS, MCP_CORRECTION_TOOL_NAMES } from '../apps/server/src/mcp/operations.ts';
import {
  MCP_BUILTIN_TOOL_NAMES,
  MCP_USAGE_CLIENTS,
  MCP_USAGE_METHODS,
  MCP_USAGE_OUTCOMES,
} from '../apps/server/src/mcp/usage-fields.ts';

// Operator utility: Node 24's built-in type stripping loads the closed catalogs.
let minutes, until;
try {
  const { values } = parseArgs({
    options: { minutes: { type: 'string', default: '60' }, until: { type: 'string' } },
  });
  minutes = Number(values.minutes);
  until = values.until === undefined ? Date.now() : Date.parse(values.until);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080 || !Number.isFinite(until))
    throw new Error();
} catch {
  process.stderr.write(
    'Usage: node scripts/summarize-mcp-usage.js --minutes 1..10080 [--until ISO_TIMESTAMP]\n',
  );
  process.exit(1);
}
const from = until - minutes * 60000;
const tools = new Set([
  'none',
  'unknown',
  ...MCP_BUILTIN_TOOL_NAMES,
  ...MCP_CORRECTION_TOOL_NAMES,
  ...MCP_OPERATIONS.map(([name]) => `valtally_${name}`),
]);
const report = {
  window: { from: new Date(from).toISOString(), until: new Date(until).toISOString(), minutes },
  coverage: 'no_events_observed',
  observed_requests: 0,
  authenticated_requests: 0,
  rejected_requests: 0,
  tool_attempts: 0,
  tool_failures: 0,
  tool_attempts_per_minute: 0,
  peak_tool_attempts_per_minute: 0,
  tool_duration_ms: { mean: null, max: null },
  by_method: {},
  by_tool: {},
  by_client: {},
  by_outcome: {},
  by_tool_outcome: {},
  tool_attempts_by_minute: {},
};
const increment = (counts, key) => {
  counts[key] = (counts[key] ?? 0) + 1;
};
let toolDuration = 0;
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    continue;
  }
  if (
    !row ||
    row.schema_version !== 1 ||
    row.service !== 'valtally-server' ||
    !['mcp_request_completed', 'mcp_tool_completed'].includes(row.event) ||
    !Number.isFinite(row.time) ||
    row.time < from ||
    row.time >= until ||
    typeof row.authenticated !== 'boolean' ||
    !MCP_USAGE_CLIENTS.includes(row.client) ||
    !MCP_USAGE_METHODS.includes(row.method) ||
    !MCP_USAGE_OUTCOMES.includes(row.outcome) ||
    !tools.has(row.tool) ||
    !Number.isFinite(row.duration_ms) ||
    row.duration_ms < 0
  )
    continue;
  if (row.event === 'mcp_request_completed') {
    if (!Number.isInteger(row.status) || row.status < 100 || row.status > 599) continue;
    report.observed_requests++;
    if (row.authenticated) report.authenticated_requests++;
    else report.rejected_requests++;
    increment(report.by_method, row.method);
    increment(report.by_outcome, row.outcome);
  } else {
    if (
      !row.authenticated ||
      row.method !== 'tools/call' ||
      row.tool === 'none' ||
      !['success', 'tool_error', 'server_error'].includes(row.outcome)
    )
      continue;
    report.tool_attempts++;
    if (row.outcome !== 'success') report.tool_failures++;
    increment(report.by_tool, row.tool);
    increment(report.by_client, row.client);
    increment(report.by_tool_outcome, row.outcome);
    increment(
      report.tool_attempts_by_minute,
      new Date(Math.floor(row.time / 60000) * 60000).toISOString(),
    );
    toolDuration += row.duration_ms;
    report.tool_duration_ms.max = Math.max(report.tool_duration_ms.max ?? 0, row.duration_ms);
  }
}
// Only fixed catalogs and at most 10,081 UTC-minute bins are retained in memory.
report.coverage =
  report.observed_requests || report.tool_attempts ? 'observed_events_only' : 'no_events_observed';
report.tool_attempts_per_minute = report.tool_attempts / minutes;
report.peak_tool_attempts_per_minute = Math.max(
  0,
  ...Object.values(report.tool_attempts_by_minute),
);
report.tool_duration_ms.mean = report.tool_attempts ? toolDuration / report.tool_attempts : null;
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
