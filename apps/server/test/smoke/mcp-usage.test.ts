import { OperationLimitReached } from '../../src/ledger/operation-quota.js';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import Fastify, { LogController, type FastifyBaseLogger } from 'fastify';
import { expect, it } from 'vitest';
import type { IdentityProvider, McpIdentity } from '../../identity-provider.js';
import { AiConnectionFailure, type AiConnections } from '../../src/access/ai-connections.js';
import { registerMcp } from '../../src/http/mcp.js';
import { createLogger } from '../../src/logging.js';
import { MCP_TOOLS, type createMcpTools } from '../../src/mcp/tools.js';
import { MCP_OPERATIONS, MCP_CORRECTION_TOOL_NAMES } from '../../src/mcp/operations.js';

const canary = 'PRIVATE_MCP_CANARY';
const identity: McpIdentity = {
  issuer: 'https://identity.example',
  subject: canary,
  sessionId: canary,
  clientId: 'valtally-chatgpt',
  issuedAt: 1,
  expiresAt: 2,
  scopes: ['valtally.read'],
};
const headers = {
  authorization: `Bearer ${canary}`,
  accept: 'application/json, text/event-stream',
  'content-type': 'application/json',
  'x-correlation-id': canary,
};

function fixture(call: ReturnType<typeof createMcpTools>) {
  const lines: string[] = [];
  const logger = (): FastifyBaseLogger =>
    createLogger('info', {
      write: (line) => lines.push(line),
    });
  const app = Fastify({
    loggerInstance: logger(),
    logController: new LogController({ disableRequestLogging: true }),
    requestIdHeader: false,
    genReqId: () => randomUUID(),
  });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-correlation-id', request.id);
  });
  const provider = {
    publicOrigin: 'https://app.example',
    issuer: identity.issuer,
    mcp: {
      resource: 'https://app.example/mcp',
      clients: [],
      verify: () => Promise.resolve(identity),
    },
  } as unknown as IdentityProvider;
  const connections = { authorize: () => Promise.resolve(undefined) } as unknown as AiConnections;
  registerMcp(app, provider, connections, call);
  const send = (payload: unknown, extraHeaders = {}) =>
    app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { ...headers, ...extraHeaders },
      payload: JSON.stringify(payload),
    });
  return { app, lines, send };
}

it('counts MCP outcomes once, including HTTP-200 tool and protocol failures, without content', async () => {
  const { app, lines, send } = fixture((_identity, _name, args) => {
    const mode = (args as { mode?: string }).mode;
    if (mode === 'throw') return Promise.reject(new Error(canary));
    if (mode === 'denied') return Promise.reject(new AiConnectionFailure('insufficient_scope'));
    return Promise.resolve({
      isError: mode === 'error',
      content: [{ type: 'text', text: canary }],
    });
  });
  try {
    const cases = [
      {
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: canary, version: canary },
        },
        outcome: 'success',
        tool: 'none',
        status: 200,
      },
      { method: 'tools/list', params: {}, outcome: 'success', tool: 'none', status: 200 },
      { method: 'ping', params: {}, outcome: 'success', tool: 'none', status: 200 },
      {
        method: 'tools/call',
        params: { name: 'valtally_connection', arguments: { private: canary } },
        outcome: 'success',
        tool: 'valtally_connection',
        status: 200,
      },
      {
        method: 'tools/call',
        params: { name: 'valtally_listAccounts', arguments: { mode: 'error', private: canary } },
        outcome: 'tool_error',
        tool: 'valtally_listAccounts',
        status: 200,
      },
      {
        method: 'tools/call',
        params: { name: 'valtally_accounts', arguments: { mode: 'throw' } },
        outcome: 'server_error',
        tool: 'valtally_accounts',
        status: 200,
      },
      {
        method: 'tools/call',
        params: { name: 'valtally_accounts', arguments: { mode: 'denied' } },
        outcome: 'tool_error',
        tool: 'valtally_accounts',
        status: 200,
      },
      {
        method: canary,
        params: { private: canary },
        outcome: 'protocol_error',
        tool: 'none',
        status: 200,
      },
      {
        method: 'tools/call',
        params: { name: canary, arguments: [] },
        outcome: 'protocol_error',
        tool: 'unknown',
        status: 200,
      },
    ];
    for (const row of cases) {
      const response = await send({
        jsonrpc: '2.0',
        id: canary,
        method: row.method,
        params: row.params,
      });
      expect(response.statusCode).toBe(row.status);
      const events = lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter(
          (event) =>
            event['event'] === 'mcp_request_completed' &&
            event['reqId'] === response.headers['x-correlation-id'],
        );
      expect(events).toHaveLength(1);
      expect(events[0]).toEqual({
        schema_version: 1,
        time: expect.any(Number) as number,
        service: 'valtally-server',
        environment: expect.any(String) as string,
        release: expect.any(String) as string,
        event: 'mcp_request_completed',
        message: 'MCP request completed',
        reqId: response.headers['x-correlation-id'],
        authenticated: true,
        client: 'chatgpt',
        method: row.method === canary ? 'unknown' : row.method,
        tool: row.tool,
        outcome: row.outcome,
        status: row.status,
        duration_ms: expect.any(Number) as number,
        severity:
          row.outcome === 'success' ? 'INFO' : row.outcome === 'server_error' ? 'ERROR' : 'WARNING',
        level: row.outcome === 'success' ? 30 : row.outcome === 'server_error' ? 50 : 40,
      });
      expect(events[0]!['duration_ms']).toBeGreaterThanOrEqual(0);
    }
    expect(lines.join('')).not.toContain(canary);
  } finally {
    await app.close();
  }
});

it('separates rejected traffic and notifications from authenticated tool attempts', async () => {
  let calls = 0;
  const { app, lines, send } = fixture(() => {
    calls++;
    return Promise.resolve({ content: [] });
  });
  try {
    const unauthorized = await app.inject({ method: 'POST', url: '/mcp', payload: canary });
    expect(unauthorized.statusCode).toBe(401);
    const forbidden = await send({ private: canary }, { cookie: canary });
    expect(forbidden.statusCode).toBe(403);
    const malformed = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers,
      payload: `{${canary}`,
    });
    expect(malformed.statusCode).toBe(400);
    const notification = await send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notification.statusCode).toBe(202);
    const ignored = await send({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'valtally_connection' },
    });
    expect(ignored.statusCode).toBe(202);
    expect(calls).toBe(0);
    expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toMatchObject([
      {
        event: 'mcp_request_completed',
        authenticated: false,
        client: 'unknown',
        method: 'unknown',
        outcome: 'authentication_required',
      },
      {
        event: 'mcp_request_completed',
        authenticated: false,
        client: 'unknown',
        method: 'unknown',
        outcome: 'origin_not_allowed',
      },
      {
        event: 'mcp_request_completed',
        authenticated: true,
        client: 'chatgpt',
        method: 'unknown',
        outcome: 'http_error',
      },
      {
        event: 'mcp_request_completed',
        authenticated: true,
        client: 'chatgpt',
        method: 'notifications/initialized',
        outcome: 'notification',
      },
      {
        event: 'mcp_request_completed',
        authenticated: true,
        method: 'tools/call',
        outcome: 'notification',
      },
    ]);
    expect(lines.join('')).not.toContain(canary);
  } finally {
    await app.close();
  }
});

it('keeps simultaneous tool outcomes separate', async () => {
  const { app, lines, send } = fixture(async (_identity, _name, args) => {
    const fail = (args as { fail: boolean }).fail;
    await new Promise((resolve) => setTimeout(resolve, fail ? 1 : 10));
    return { isError: fail, content: [] };
  });
  try {
    const responses = await Promise.all(
      [false, true].map((fail) =>
        send({
          jsonrpc: '2.0',
          id: canary,
          method: 'tools/call',
          params: { name: 'valtally_connection', arguments: { fail } },
        }),
      ),
    );
    expect(lines).toHaveLength(4);
    for (const [index, response] of responses.entries()) {
      expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toContainEqual(
        expect.objectContaining({
          reqId: response.headers['x-correlation-id'],
          outcome: index === 0 ? 'success' : 'tool_error',
        }),
      );
    }
  } finally {
    await app.close();
  }
});

it('counts each dispatched tool in a mixed batch and preserves protocol response behavior', async () => {
  const { app, lines, send } = fixture((_identity, _name, args) => {
    const mode = (args as { mode?: string }).mode;
    if (mode === 'throw') return Promise.reject(new Error(canary));
    return Promise.resolve({
      isError: mode === 'error',
      content: [{ type: 'text', text: canary }],
    });
  });
  try {
    const response = await send([
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'valtally_connection', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'valtally_accounts', arguments: { mode: 'error' } },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'valtally_listAccounts', arguments: { mode: 'throw' } },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ]);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toHaveLength(3);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const calls = events.filter((row) => row['event'] === 'mcp_tool_completed');
    expect(calls).toHaveLength(3);
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'valtally_connection',
          outcome: 'success',
          severity: 'INFO',
        }),
        expect.objectContaining({
          tool: 'valtally_accounts',
          outcome: 'tool_error',
          severity: 'WARNING',
        }),
        expect.objectContaining({
          tool: 'valtally_listAccounts',
          outcome: 'server_error',
          severity: 'ERROR',
        }),
      ]),
    );
    for (const row of calls) {
      expect(row['reqId']).toBe(response.headers['x-correlation-id']);
      expect(row['duration_ms']).toBeGreaterThanOrEqual(0);
      expect(Object.keys(row).sort()).toEqual(
        [
          'schema_version',
          'level',
          'severity',
          'time',
          'service',
          'environment',
          'release',
          'event',
          'message',
          'reqId',
          'authenticated',
          'client',
          'method',
          'tool',
          'outcome',
          'duration_ms',
        ].sort(),
      );
    }
    expect(events.filter((row) => row['event'] === 'mcp_request_completed')).toMatchObject([
      { method: 'batch', tool: 'none', outcome: 'server_error', status: 200 },
    ]);
    expect(lines.join('')).not.toContain(canary);
    const mixed = await send([
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'valtally_connection' } },
      { jsonrpc: '2.0', id: 5, method: canary },
    ]);
    expect(mixed.statusCode).toBe(200);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({
      event: 'mcp_request_completed',
      method: 'batch',
      outcome: 'protocol_error',
    });
  } finally {
    await app.close();
  }
});

it('projects only bounded MCP dimensions and recognizes the complete declared tool inventory', () => {
  const lines: string[] = [];
  const log = createLogger('info', { write: (line) => lines.push(line) });
  log.info({
    event: 'mcp_request_completed',
    method: canary,
    tool: canary,
    client: canary,
    outcome: canary,
    authenticated: canary,
    status: Infinity,
    duration_ms: -1,
    arguments: canary,
    result: canary,
    actor_id: canary,
    session_id: canary,
  });
  expect(JSON.parse(lines[0]!)).toMatchObject({
    event: 'mcp_request_completed',
    method: 'unknown',
    tool: 'unknown',
    client: 'unknown',
    outcome: 'unknown',
    authenticated: false,
  });
  expect(lines.join('')).not.toContain(canary);
  for (const name of [
    ...MCP_TOOLS.map((tool) => tool.name),
    ...MCP_OPERATIONS.map(([name]) => `valtally_${name}`),
    ...MCP_CORRECTION_TOOL_NAMES,
  ]) {
    log.info({ event: 'mcp_request_completed', method: 'tools/call', tool: name });
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ tool: name });
  }
});

it('reports only MCP events in an explicit window with separate tool intensity and failures', () => {
  const until = '2026-10-04T10:02:00.000Z';
  const at = (seconds: number) => Date.parse('2026-10-04T10:00:00Z') + seconds * 1000;
  const event = {
    schema_version: 1,
    event: 'mcp_request_completed',
    service: 'valtally-server',
    authenticated: true,
    method: 'tools/call',
    tool: 'valtally_connection',
    client: 'chatgpt',
    outcome: 'success',
    status: 200,
    duration_ms: 100,
    time: at(5),
  };
  const rows = [
    event,
    { ...event, time: at(40), outcome: 'tool_error', duration_ms: 300 },
    { ...event, time: at(65), outcome: 'server_error', duration_ms: 500 },
    { ...event, time: at(0), method: 'initialize', tool: 'none' },
    {
      ...event,
      time: at(60),
      authenticated: false,
      method: 'unknown',
      tool: 'none',
      client: 'unknown',
      outcome: 'authentication_required',
      status: 401,
    },
    { ...event, time: at(-1) },
    { ...event, time: at(80), outcome: 'notification', status: 202 },
    { ...event, time: at(120) },
    { ...event, event: 'http_request_completed' },
    { ...event, client: canary },
    { ...event, tool: canary },
    { ...event, duration_ms: -10 },
    { ...event, event: 'mcp_tool_completed' },
    {
      ...event,
      event: 'mcp_tool_completed',
      time: at(40),
      outcome: 'tool_error',
      duration_ms: 300,
    },
    {
      ...event,
      event: 'mcp_tool_completed',
      time: at(65),
      outcome: 'server_error',
      duration_ms: 500,
    },
    { ...event, event: 'mcp_tool_completed', tool: canary },
    { ...event, event: 'mcp_tool_completed', authenticated: false },
  ];
  const result = spawnSync(
    process.execPath,
    ['scripts/summarize-mcp-usage.js', '--minutes', '2', '--until', until],
    {
      cwd: new URL('../../../..', import.meta.url),
      encoding: 'utf8',
      input: rows.map((row) => JSON.stringify(row)).join('\n') + `\n${canary}\n`,
    },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).not.toContain(canary);
  expect(JSON.parse(result.stdout)).toMatchObject({
    window: { from: '2026-10-04T10:00:00.000Z', until, minutes: 2 },
    observed_requests: 6,
    authenticated_requests: 5,
    rejected_requests: 1,
    tool_attempts: 3,
    tool_failures: 2,
    tool_attempts_per_minute: 1.5,
    peak_tool_attempts_per_minute: 2,
    tool_duration_ms: { mean: 300, max: 500 },
    by_tool: { valtally_connection: 3 },
    by_client: { chatgpt: 3 },
    by_outcome: {
      success: 2,
      tool_error: 1,
      server_error: 1,
      authentication_required: 1,
      notification: 1,
    },
    tool_attempts_by_minute: { '2026-10-04T10:00:00.000Z': 2, '2026-10-04T10:01:00.000Z': 1 },
  });
});

it('reports no observed data distinctly and rejects invalid report windows without echoing input', () => {
  const run = (minutes: string) =>
    spawnSync(process.execPath, ['scripts/summarize-mcp-usage.js', '--minutes', minutes], {
      cwd: new URL('../../../..', import.meta.url),
      encoding: 'utf8',
      input: '',
    });
  const empty = run('60');
  expect(empty.status, empty.stderr).toBe(0);
  expect(JSON.parse(empty.stdout)).toMatchObject({
    observed_requests: 0,
    tool_attempts: 0,
    coverage: 'no_events_observed',
    tool_duration_ms: { mean: null, max: null },
  });
  const invalid = run(canary);
  expect(invalid.status).toBe(1);
  expect(invalid.stderr + invalid.stdout).not.toContain(canary);
});

it('preserves typed quota diagnostics when a dedicated MCP tool fails at its outer commit', async () => {
  const quota = {
    financial_space_id: randomUUID(),
    usage: '7',
    operation_limit: '7',
    state: 'free' as const,
    trial_ends_at: '2026-01-01T00:00:00.000Z',
  };
  const { app, send, lines } = fixture(() => Promise.reject(new OperationLimitReached(quota)));
  try {
    const response = await send({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'valtally_commit_transaction', arguments: {} },
    });
    const result = response.json<{ result: { isError: boolean; content: { text: string }[] } }>()
      .result;
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      code: 'operation_limit_reached',
      status: 409,
      quota,
      recovery: 'change_capacity_or_entitlement_then_retry',
    });
    expect(lines.join('')).not.toContain(quota.financial_space_id);
    expect(lines.join('')).not.toContain('server_error');
  } finally {
    await app.close();
  }
});
