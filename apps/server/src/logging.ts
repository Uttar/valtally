import { pino, type DestinationStream, type Logger } from 'pino';
import { ConfigurationError, type LogLevel } from './config.js';
import { PROBLEM_CODES } from './http/problem.js';
import { MCP_OPERATIONS, MCP_CORRECTION_TOOL_NAMES } from './mcp/operations.js';
import {
  MCP_BUILTIN_TOOL_NAMES,
  MCP_USAGE_CLIENTS,
  MCP_USAGE_METHODS,
  MCP_USAGE_OUTCOMES,
} from './mcp/usage-fields.js';
import { PROVIDER_ERROR_CODES } from './ingestion/banking/enable-banking.js';

const MESSAGES = {
  http_request_completed: 'HTTP request completed',
  mcp_request_completed: 'MCP request completed',
  mcp_tool_completed: 'MCP tool completed',
  bank_provider_failure: 'Bank provider request failed',
  database_connection_failed: 'Database connection failed',
  idle_database_connection_failed: 'Idle database connection failed',
  database_unavailable: 'Database unavailable',
  setup_authority_unavailable: 'Setup authority unavailable',
  schema_current: 'Schema is current',
  application_started: 'Application started',
  application_stopped: 'Application stopped',
  application_failed: 'Application failed',
  diagnostic: 'Diagnostic details omitted',
} as const;

const ERROR_TYPES = [
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'URIError',
  'EvalError',
  'AggregateError',
  'DatabaseError',
] as const;
const SEVERITY = {
  trace: 'DEBUG',
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARNING',
  error: 'ERROR',
  fatal: 'CRITICAL',
} as const;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MCP_TOOL_NAMES = [
  'none',
  'unknown',
  ...MCP_BUILTIN_TOOL_NAMES,
  ...MCP_CORRECTION_TOOL_NAMES,
  ...MCP_OPERATIONS.map(([name]) => `valtally_${name}`),
];

function member(value: unknown, choices: readonly string[], fallback = 'unknown'): string {
  return typeof value === 'string' && choices.includes(value) ? value : fallback;
}

export function safeErrorType(error: unknown): string {
  return member(error instanceof Error ? error.name : undefined, ERROR_TYPES, 'Error');
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function sqlstate(value: unknown): string {
  return typeof value === 'string' && /^[0-9A-Z]{5}$/.test(value) ? value : 'unknown';
}

function nonnegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function requestBinding(bindings: Record<string, unknown>): Record<string, unknown> {
  const reqId = bindings['reqId'];
  return typeof reqId === 'string' && UUID.test(reqId) ? { reqId } : {};
}

/** Project fields by event. Never stringify an exception, payload or caller message. */
function project(
  event: keyof typeof MESSAGES,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  switch (event) {
    case 'mcp_request_completed':
    case 'mcp_tool_completed':
      return {
        authenticated: fields['authenticated'] === true,
        client: member(fields['client'], MCP_USAGE_CLIENTS),
        method: member(fields['method'], MCP_USAGE_METHODS),
        tool: member(fields['tool'], MCP_TOOL_NAMES),
        outcome: member(fields['outcome'], MCP_USAGE_OUTCOMES),
        status: event === 'mcp_request_completed' ? nonnegative(fields['status']) : undefined,
        duration_ms: nonnegative(fields['duration_ms']),
      };
    case 'http_request_completed': {
      const request = record(fields['req']);
      const route = record(request['routeOptions'])['url'];
      return {
        method: member(request['method'], [
          'GET',
          'HEAD',
          'POST',
          'PUT',
          'PATCH',
          'DELETE',
          'OPTIONS',
          'TRACE',
          'CONNECT',
        ]),
        // This is Fastify's registered route template, never request.url or params.
        route: typeof route === 'string' ? route : 'unmatched',
        status: nonnegative(fields['status']),
        duration_ms: nonnegative(fields['duration_ms']),
        error_code:
          typeof fields['error_code'] === 'string' &&
          (PROBLEM_CODES as readonly string[]).includes(fields['error_code'])
            ? fields['error_code']
            : undefined,
      };
    }
    case 'bank_provider_failure':
      return {
        provider: 'enable_banking',
        code: member(fields['code'], [
          'bank_provider_unavailable',
          'bank_provider_rejected',
          'bank_provider_unsupported',
          'bank_authorization_invalid',
        ]),
        operation: member(fields['operation'], [
          'institutions',
          'authorization',
          'application',
          'session',
          'balances',
          'transactions',
          'local_validation',
        ]),
        provider_http_status:
          typeof fields['provider_http_status'] === 'number' &&
          Number.isInteger(fields['provider_http_status']) &&
          fields['provider_http_status'] >= 100 &&
          fields['provider_http_status'] <= 599
            ? fields['provider_http_status']
            : null,
        reason: member(fields['reason'], [
          'http_error',
          'signing',
          'transport',
          'response',
          'local_validation',
          'authorization_url_invalid',
          'authorization_url_scheme',
          'authorization_url_host',
          'authorization_url_port',
          'authorization_url_credentials',
          'authorization_url_fragment',
          'authorization_url_path',
          'balance_account_id',
          'balance_list',
          'balance_record',
          'balance_amount_object',
          'balance_amount',
          'balance_currency',
          'balance_type',
          'balance_reference_date',
          'balance_last_change_date_time',
        ]),
        provider_error:
          fields['provider_error'] == null
            ? null
            : member(
                fields['provider_error'],
                [...PROVIDER_ERROR_CODES, 'unrecognized', 'unreadable'],
                'unrecognized',
              ),
        callback_sha256:
          typeof fields['callback_sha256'] === 'string' &&
          /^[a-f0-9]{64}$/.test(fields['callback_sha256'])
            ? fields['callback_sha256']
            : null,
        callback_registered:
          typeof fields['callback_registered'] === 'boolean' ? fields['callback_registered'] : null,
        application_matches:
          typeof fields['application_matches'] === 'boolean' ? fields['application_matches'] : null,
      };
    case 'database_connection_failed':
    case 'idle_database_connection_failed':
      return {
        error_type: member(fields['type'], ERROR_TYPES, 'Error'),
        sqlstate: sqlstate(fields['sqlstate']),
      };
    case 'database_unavailable':
      return { sqlstate: sqlstate(fields['sqlstate']) };
    case 'setup_authority_unavailable':
      return { error_type: safeErrorType(fields['err']) };
    case 'schema_current':
      return {
        state_before: member(fields['state_before'], [
          'uninitialized',
          'current',
          'behind',
          'ahead',
          'diverged',
        ]),
        applied_count: nonnegative(fields['applied_count']),
      };
    case 'application_failed':
      return {
        error_code: member(
          fields['error_code'],
          ['configuration_invalid', 'schema_ahead', 'schema_diverged'],
          'internal_error',
        ),
        error_type: safeErrorType(fields['err']),
        sqlstate: sqlstate(fields['sqlstate']),
        ...(fields['err'] instanceof ConfigurationError
          ? {
              config_issues: fields['err'].issues.map(({ variable, code }) => ({
                variable: member(variable, [
                  'VALTALLY_DATABASE_URL',
                  'VALTALLY_MIGRATION_DATABASE_URL',
                  'VALTALLY_HTTP_PORT',
                  'VALTALLY_LOG_LEVEL',
                  'VALTALLY_SETUP_SECRET_PATH',
                  'VALTALLY_TRUSTED_PROXIES',
                  'VALTALLY_APP_MASTER_KEY',
                  'VALTALLY_APP_MASTER_KEY_FILE',
                  'VALTALLY_COINGECKO_API_KEY',
                  'VALTALLY_COINGECKO_PLAN',
                ]),
                code: member(code, [
                  'missing',
                  'conflicting',
                  'invalid_key',
                  'invalid_postgres_url',
                  'invalid_port',
                  'invalid_log_level',
                  'invalid_path',
                  'invalid_trusted_proxy',
                  'unreadable',
                  'unsafe_file',
                ]),
              })),
            }
          : {}),
      };
    default:
      return {};
  }
}

/** Trusted code can use Pino normally; only admitted diagnostic data reaches its stream. */
export function createLogger(level: LogLevel, destination?: DestinationStream): Logger {
  const commit = process.env['VALTALLY_APP_COMMIT'];
  const base = {
    schema_version: 1,
    service: 'valtally-server',
    environment: member(process.env['VALTALLY_ENVIRONMENT'], [
      'development',
      'test',
      'staging',
      'production',
    ]),
    release: typeof commit === 'string' && /^[a-f0-9]{40}$/.test(commit) ? commit : 'unknown',
  };
  const logger = pino(
    {
      level,
      base,
      messageKey: 'message',
      formatters: {
        level: (label, value) => ({ level: value, severity: SEVERITY[label as LogLevel] }),
      },
      hooks: {
        logMethod(args, method) {
          const fields = record(args[0]);
          const event = member(
            fields['event'],
            Object.keys(MESSAGES),
            'diagnostic',
          ) as keyof typeof MESSAGES;
          method.call(this, { event, ...project(event, fields) }, MESSAGES[event]);
        },
      },
    },
    destination,
  );
  // Pino resets child binding formatters. Project before it serializes bindings;
  // descendants inherit these methods. Formatting/prefix overrides are not admitted.
  const child = Reflect.get(logger, 'child');
  logger.child = function (this: Logger, bindings, options) {
    return child.call(
      this,
      requestBinding(bindings),
      options?.level === undefined ? undefined : { level: options.level },
    );
  } as typeof logger.child;
  const setBindings = Reflect.get(logger, 'setBindings');
  logger.setBindings = function (bindings) {
    setBindings.call(this, requestBinding(bindings));
  };
  return logger;
}
