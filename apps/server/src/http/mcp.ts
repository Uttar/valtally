import { OperationLimitReached } from '../ledger/operation-quota.js';
import { readFile } from 'node:fs/promises';
import { MCP_IMPORT_ASSET_PATHS, mcpSkill } from '../mcp/skill.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { McpIdentity } from '../../identity-provider.js';
import type { AiConnectionProvider } from '../access/ai-connections.js';
import type { AiConnections } from '../access/ai-connections.js';
import { AiConnectionFailure } from '../access/ai-connections.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import { mcpInstructions, MCP_TOOLS, mcpError, type createMcpTools } from '../mcp/tools.js';

export function registerMcp(
  server: FastifyInstance,
  provider: AiConnectionProvider,
  connections: Pick<AiConnections, 'authorize'>,
  call: ReturnType<typeof createMcpTools>,
  additionalTools: () => import('@modelcontextprotocol/sdk/types.js').Tool[] = () => [],
  metrics?: import('../metrics.js').Metrics,
) {
  const oauth = provider.mcp;
  if (!oauth) return;
  // Only the instruction text depends solely on the registered tool profile.
  const instructions = mcpInstructions(oauth.toolProfile);
  server.get('/agent/SKILL.md', (_request, reply) =>
    reply
      .type('text/markdown; charset=utf-8')
      .send(mcpSkill(oauth.resource, provider.local === true, oauth)),
  );
  for (const path of MCP_IMPORT_ASSET_PATHS) {
    const source = new URL(
      `../../../agent/${path.endsWith('.md') ? '.agent' : 'src'}/valtally/${path}`,
      import.meta.url,
    );
    server.get(`/agent/${path}`, async (_request, reply) =>
      reply.type('text/plain; charset=utf-8').send(await readFile(source, 'utf8')),
    );
  }
  const metadataUrl = `${provider.publicOrigin}/.well-known/oauth-protected-resource/mcp`;
  const metadata = () => ({
    resource: oauth.resource,
    authorization_servers: [provider.issuer],
    scopes_supported: ['valtally.read', 'valtally.write'],
    bearer_methods_supported: ['header'],
    resource_name: 'Valtally',
  });
  server.get('/.well-known/oauth-protected-resource/mcp', metadata);
  server.get('/.well-known/oauth-protected-resource', metadata);
  server.route({
    method: ['GET', 'DELETE'],
    url: '/mcp',
    handler: (_request, reply) => reply.header('allow', 'POST').code(405).send(),
  });
  const identities = new WeakMap<FastifyRequest, McpIdentity>();
  const usage = new WeakMap<
    FastifyRequest,
    {
      authenticated: boolean;
      client: string;
      method: string;
      tool: string;
      outcome: string;
    }
  >();
  // OAuth probes can arrive without JSON. Challenge them before Fastify parses
  // their bodies, while keeping authenticated requests subject to normal parsing.
  const authenticate = async (request: FastifyRequest, reply: FastifyReply) => {
    const observation = {
      authenticated: false,
      client: 'unknown',
      method: 'unknown',
      tool: 'none',
      outcome: 'authentication_required',
    };
    usage.set(request, observation);
    if (
      request.headers.cookie ||
      (request.headers.origin !== undefined &&
        ![provider.publicOrigin, 'https://chatgpt.com', 'https://claude.ai'].includes(
          request.headers.origin,
        ))
    ) {
      observation.outcome = 'origin_not_allowed';
      return reply.code(403).send({ error: 'origin_not_allowed' });
    }
    const presented = /^Bearer ([^\s]{1,16384})$/.exec(request.headers.authorization ?? '')?.[1];
    let identity;
    try {
      if (!presented) throw new Error();
      identity = await oauth.verify(presented);
      await connections.authorize(identity, false, async () => Promise.resolve(undefined));
      identities.set(request, identity);
      observation.authenticated = true;
      observation.client =
        identity.clientId === 'valtally-chatgpt'
          ? 'chatgpt'
          : identity.clientId === 'valtally-claude'
            ? 'claude'
            : identity.clientId === 'valtally-cli'
              ? 'cli'
              : 'other';
      observation.outcome = 'http_error';
    } catch {
      return reply
        .header(
          'www-authenticate',
          `Bearer resource_metadata="${metadataUrl}", scope="valtally.read"`,
        )
        .code(401)
        .send({ error: 'authentication_required' });
    }
  };
  const completed = async (request: FastifyRequest, reply: FastifyReply) => {
    const observation = usage.get(request);
    const outcome =
      reply.statusCode >= 500 ? 'server_error' : (observation?.outcome ?? 'http_error');
    const level =
      outcome === 'success' || outcome === 'notification'
        ? 'info'
        : outcome === 'server_error'
          ? 'error'
          : 'warn';
    const log =
      level === 'info'
        ? request.log.info.bind(request.log)
        : level === 'error'
          ? request.log.error.bind(request.log)
          : request.log.warn.bind(request.log);
    log({
      event: 'mcp_request_completed',
      ...observation,
      outcome,
      status: reply.statusCode,
      duration_ms: reply.elapsedTime,
    });
  };
  server.post(
    '/mcp',
    { bodyLimit: 1048576, onRequest: authenticate, onResponse: completed },
    async (request, reply) => {
      const identity = identities.get(request)!;
      const observation = usage.get(request)!;
      const body = request.body as { method?: unknown; params?: { name?: unknown } } | null;
      observation.method = Array.isArray(body)
        ? 'batch'
        : typeof body?.method === 'string'
          ? body.method
          : 'unknown';
      observation.tool =
        observation.method === 'tools/call'
          ? typeof body?.params?.name === 'string'
            ? body.params.name
            : 'unknown'
          : 'none';
      // One stateless SDK instance per request: no shared OAuth identity or transport session.
      const mcp = new Server(
        { name: 'valtally', version: '1.0.0' },
        { capabilities: { tools: {} }, instructions },
      );
      mcp.setRequestHandler(ListToolsRequestSchema, async () =>
        Promise.resolve({
          tools: [...MCP_TOOLS, ...additionalTools()],
        }),
      );
      mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        const started = performance.now();
        let outcome = 'server_error';
        try {
          const result = await call(identity, params.name, params.arguments ?? {});
          outcome = result.isError === true ? 'tool_error' : 'success';
          return result;
        } catch (error) {
          if (error instanceof OperationLimitReached) {
            outcome = 'tool_error';
            return mcpError('operation_limit_reached', {
              status: 409,
              quota: error.quota,
              correlation_id: request.id,
            });
          }
          if (error instanceof AiConnectionFailure) {
            outcome = 'tool_error';
            if (error.code === 'authentication_required' || error.code === 'insufficient_scope') {
              return {
                ...mcpError(error.code, {
                  status: error.code === 'insufficient_scope' ? 403 : 401,
                  correlation_id: request.id,
                }),
                _meta: {
                  'mcp/www_authenticate': [
                    `Bearer resource_metadata="${metadataUrl}", error="${error.code === 'insufficient_scope' ? 'insufficient_scope' : 'invalid_token'}", error_description="Authorize Valtally access in account settings", scope="valtally.read${error.code === 'insufficient_scope' ? ' valtally.write' : ''}"`,
                  ],
                },
              };
            }
            return mcpError(error.code, {
              status: error.code === 'not_found' ? 404 : 403,
              correlation_id: request.id,
            });
          }
          if (error instanceof ConfigurationFailure) {
            outcome = 'tool_error';
            return mcpError(error.code, { correlation_id: request.id });
          }
          observation.outcome = 'server_error';
          return mcpError('operation_failed', { correlation_id: request.id });
        } finally {
          metrics?.tools([...MCP_TOOLS, ...additionalTools()].map((tool) => tool.name));
          metrics?.tool(params.name, outcome, (performance.now() - started) / 1000);
          const level =
            outcome === 'success' ? 'info' : outcome === 'tool_error' ? 'warn' : 'error';
          const log =
            level === 'info'
              ? request.log.info.bind(request.log)
              : level === 'error'
                ? request.log.error.bind(request.log)
                : request.log.warn.bind(request.log);
          log({
            event: 'mcp_tool_completed',
            authenticated: true,
            client: observation.client,
            method: 'tools/call',
            tool: params.name,
            outcome,
            duration_ms: performance.now() - started,
          });
        }
      });
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      try {
        await mcp.connect(transport);
        const headers = new Headers();
        for (const name of ['accept', 'content-type', 'mcp-protocol-version']) {
          const value = request.headers[name];
          if (typeof value === 'string') headers.set(name, value);
        }
        const response = await transport.handleRequest(
          new Request(oauth.resource, {
            method: 'POST',
            headers,
            body: JSON.stringify(request.body),
          }),
          { parsedBody: request.body },
        );
        for (const name of ['content-type', 'mcp-protocol-version']) {
          const value = response.headers.get(name);
          if (value) reply.header(name, value);
        }
        const responseBody = response.body ? await response.text() : undefined;
        // The stateless SDK transport is configured for JSON. Inspect only protocol
        // outcome flags; never project result content, error text or JSON-RPC IDs.
        type RpcOutcome = { error?: unknown; result?: { isError?: boolean } };
        const rpc = responseBody
          ? (JSON.parse(responseBody) as RpcOutcome | RpcOutcome[])
          : undefined;
        const results = Array.isArray(rpc) ? rpc : [rpc];
        if (observation.outcome !== 'server_error') {
          observation.outcome = results.some((result) => result?.error)
            ? 'protocol_error'
            : results.some((result) => result?.result?.isError === true)
              ? 'tool_error'
              : response.status === 202
                ? 'notification'
                : response.ok && results.every((result) => result?.result)
                  ? 'success'
                  : 'http_error';
        }
        return reply.code(response.status).send(responseBody);
      } finally {
        await mcp.close();
      }
    },
  );
}
