import { createServer } from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hasActiveDelegation } from './access/delegation.js';

export interface ManagementConfig {
  readonly host: string;
  readonly port: number;
}
export function loadManagementConfig(
  env: Readonly<Record<string, string | undefined>>,
  httpPort: number,
): ManagementConfig | undefined {
  const enabled = env['VALTALLY_METRICS_ENABLED'];
  if (enabled === undefined || enabled === 'false') return undefined;
  if (enabled !== 'true') throw new Error('invalid VALTALLY_METRICS_ENABLED');
  const host = env['VALTALLY_METRICS_HOST'] ?? '127.0.0.1';
  const port = Number(env['VALTALLY_METRICS_PORT'] ?? 9464);
  if (!['127.0.0.1', '::1', '0.0.0.0', '::'].includes(host))
    throw new Error('invalid VALTALLY_METRICS_HOST');
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === httpPort)
    throw new Error('invalid VALTALLY_METRICS_PORT');
  return { host, port };
}
const bounds = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
type PoolName = 'runtime' | 'read';
interface PoolState {
  total: number;
  idle: number;
  waiting: number;
}
export interface PoolObserver {
  register(name: PoolName, read: () => PoolState): void;
  acquired(name: PoolName, seconds: number, ok: boolean): void;
}
export type Metrics = ReturnType<typeof createMetrics>;
export function createMetrics() {
  const routes = new Set<string>(),
    tools = new Set<string>();
  const pools = new Map<PoolName, () => PoolState>();
  const histograms = new Map<
    string,
    { name: string; labels: Record<string, string>; count: number; sum: number; buckets: number[] }
  >();
  let inFlight = 0;
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  function histogram(name: string, labels: Record<string, string>, seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    const key = name + JSON.stringify(labels);
    let row = histograms.get(key);
    if (!row) {
      row = { name, labels, count: 0, sum: 0, buckets: bounds.map(() => 0) };
      histograms.set(key, row);
    }
    row.count++;
    row.sum += seconds;
    bounds.forEach((bound, i) => {
      if (seconds <= bound) row.buckets[i]!++;
    });
  }
  const metrics = {
    route(route: string) {
      if (routes.size < 512) routes.add(route);
    },
    tools(names: readonly string[]) {
      for (const name of names) if (tools.size < 512) tools.add(name);
    },
    request(
      method: string,
      route: string | undefined,
      channel: 'http' | 'mcp_internal',
      status: number,
      seconds: number,
    ) {
      histogram(
        'valtally_http_request_duration_seconds',
        {
          method: methods.has(method) ? method : 'OTHER',
          route: route && routes.has(route) ? route : 'unmatched',
          channel,
          status: status >= 100 && status < 600 ? Math.floor(status / 100) + 'xx' : 'aborted',
        },
        seconds,
      );
    },
    tool(name: string, outcome: string, seconds: number) {
      histogram(
        'valtally_mcp_tool_duration_seconds',
        {
          tool: tools.has(name) ? name : 'unknown',
          outcome: ['success', 'tool_error', 'server_error'].includes(outcome)
            ? outcome
            : 'server_error',
        },
        seconds,
      );
    },
    register(name: PoolName, read: () => PoolState) {
      pools.set(name, read);
    },
    acquired(name: PoolName, seconds: number, ok: boolean) {
      histogram(
        'valtally_database_acquire_duration_seconds',
        { pool: name, outcome: ok ? 'success' : 'error' },
        seconds,
      );
    },
    attach(server: FastifyInstance) {
      const observations = new WeakMap<
        FastifyRequest,
        { started: number; channel: 'http' | 'mcp_internal'; done: boolean }
      >();
      server.addHook('onRoute', (route) => metrics.route(route.url));
      server.addHook('onRequest', async (request, reply) => {
        const observation = {
          started: performance.now(),
          channel: hasActiveDelegation() ? ('mcp_internal' as const) : ('http' as const),
          done: false,
        };
        observations.set(request, observation);
        inFlight++;
        const { raw: response } = reply;
        response.once('close', () => {
          if (observation.done) return;
          observation.done = true;
          inFlight--;
          metrics.request(
            request.method,
            request.routeOptions.url,
            observation.channel,
            response.writableFinished ? reply.statusCode : 0,
            (performance.now() - observation.started) / 1000,
          );
        });
      });
      server.addHook('onResponse', async (request, reply) => {
        const observation = observations.get(request);
        if (!observation || observation.done) return;
        observation.done = true;
        inFlight--;
        metrics.request(
          request.method,
          request.routeOptions.url,
          observation.channel,
          reply.statusCode,
          (performance.now() - observation.started) / 1000,
        );
      });
    },
    render() {
      const lines: string[] = [];
      const labels = (values: Record<string, string>) =>
        '{' +
        Object.entries(values)
          .map(([key, value]) => key + '=' + JSON.stringify(value))
          .join(',') +
        '}';
      const types = new Set<string>();
      for (const row of histograms.values()) {
        if (!types.has(row.name)) {
          lines.push('# TYPE ' + row.name + ' histogram');
          types.add(row.name);
        }
        bounds.forEach((bound, i) =>
          lines.push(
            row.name +
              '_bucket' +
              labels({ ...row.labels, le: String(bound) }) +
              ' ' +
              row.buckets[i],
          ),
        );
        lines.push(
          row.name + '_bucket' + labels({ ...row.labels, le: '+Inf' }) + ' ' + row.count,
          row.name + '_count' + labels(row.labels) + ' ' + row.count,
          row.name + '_sum' + labels(row.labels) + ' ' + row.sum,
        );
      }
      lines.push('# TYPE valtally_http_in_flight gauge', 'valtally_http_in_flight ' + inFlight);
      const cpu = process.cpuUsage();
      lines.push(
        '# TYPE valtally_process_cpu_seconds_total counter',
        'valtally_process_cpu_seconds_total ' + (cpu.user + cpu.system) / 1e6,
        '# TYPE valtally_process_resident_memory_bytes gauge',
        'valtally_process_resident_memory_bytes ' + process.memoryUsage().rss,
        '# TYPE valtally_process_uptime_seconds gauge',
        'valtally_process_uptime_seconds ' + process.uptime(),
        '# TYPE valtally_event_loop_delay_seconds gauge',
        'valtally_event_loop_delay_seconds ' + (Number.isFinite(loop.mean) ? loop.mean / 1e9 : 0),
      );
      for (const [name, read] of pools) {
        const state = read();
        for (const field of ['total', 'idle', 'waiting'] as const)
          lines.push(
            `valtally_database_pool_connections{pool="${name}",state="${field}"} ${state[field]}`,
          );
      }
      return lines.join('\n') + '\n';
    },
    close() {
      loop.disable();
    },
  };
  return metrics;
}
export async function startManagement(config: ManagementConfig, metrics: Metrics) {
  const server = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/metrics') {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    response.end(metrics.render());
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  const address = server.address();
  return {
    origin: `http://${config.host.includes(':') ? '[' + config.host + ']' : config.host}:${typeof address === 'object' && address ? address.port : config.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections();
      }),
  };
}
