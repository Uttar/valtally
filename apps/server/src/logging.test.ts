import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createLogger } from './logging.js';
import { ConfigurationError, loadServerConfig } from './config.js';

afterEach(() => vi.unstubAllEnvs());

it('emits an exact versioned envelope and Google severity for every Pino level', () => {
  vi.stubEnv('VALTALLY_ENVIRONMENT', 'test');
  vi.stubEnv('VALTALLY_APP_COMMIT', 'a'.repeat(40));
  const lines: string[] = [];
  const logger = createLogger('trace', { write: (line) => lines.push(line) });
  const levels = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
  for (const level of levels) logger[level]({ event: 'application_started' });
  for (const [index, line] of lines.entries()) {
    const row: unknown = JSON.parse(line);
    expect(row).toEqual({
      schema_version: 1,
      level: (index + 1) * 10,
      severity: ['DEBUG', 'DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL'][index],
      time: expect.any(Number) as unknown,
      service: 'valtally-server',
      environment: 'test',
      release: 'a'.repeat(40),
      event: 'application_started',
      message: 'Application started',
    });
  }
  expect(lines).toHaveLength(6);
});

it('drops arbitrary fields, exception text, messages and child bindings before serialization', () => {
  const marker = 'VAL175_PRIVATE_CANARY';
  vi.stubEnv('VALTALLY_ENVIRONMENT', marker);
  vi.stubEnv('VALTALLY_APP_COMMIT', marker);
  const lines: string[] = [];
  const logger = createLogger('info', { write: (line) => lines.push(line) });
  const reqId = randomUUID();
  const error = Object.assign(new Error(marker, { cause: new Error(marker) }), {
    name: marker,
    token: marker,
  });
  logger
    .child({ reqId, user: marker, headers: { authorization: marker } })
    .error({ event: 'application_failed', err: error, body: marker, password: marker }, marker);
  logger.info({ event: marker, response: marker, message: marker }, marker);
  logger.error(error);
  logger.info('%s', marker);
  logger.child({ reqId: marker }).warn({ event: 'database_unavailable', sqlstate: marker });
  expect(lines.join('')).not.toContain(marker);
  expect(JSON.parse(lines[0]!)).toMatchObject({
    reqId,
    event: 'application_failed',
    message: 'Application failed',
    environment: 'unknown',
    release: 'unknown',
  });
  for (const line of lines.slice(1, 4)) {
    expect(JSON.parse(line)).toMatchObject({
      event: 'diagnostic',
      message: 'Diagnostic details omitted',
    });
  }
  expect(JSON.parse(lines[4]!)).toMatchObject({ sqlstate: 'unknown' });

  const nested = logger.child({ reqId, user: marker }).child(
    { secret: marker },
    {
      level: 'debug',
      msgPrefix: marker,
      formatters: { bindings: () => ({ secret: marker }), log: () => ({ secret: marker }) },
      serializers: { event: () => marker },
    },
  );
  nested.setBindings({ password: marker });
  nested.debug({ event: 'application_started', secret: marker });
  expect(lines.join('')).not.toContain(marker);
  expect(JSON.parse(lines[5]!)).toMatchObject({
    reqId,
    level: 20,
    severity: 'DEBUG',
    event: 'application_started',
  });
});

it('reports closed configuration issues without logging rejected values or exception text', () => {
  const marker = 'PRIVATE_CONFIGURATION_CANARY';
  const lines: string[] = [];
  const logger = createLogger('error', { write: (line) => lines.push(line) });
  try {
    loadServerConfig({
      VALTALLY_DATABASE_URL: `amqp://${marker}`,
      VALTALLY_APP_MASTER_KEY: `hex:${'ab'.repeat(32)}`,
    });
    expect.unreachable('invalid configuration must fail closed');
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationError);
    logger.error({ event: 'application_failed', error_code: 'configuration_invalid', err: error });
  }
  const untrustedError = new ConfigurationError([{ variable: marker, code: 'invalid_key' }]);
  Reflect.set(untrustedError.issues[0]!, 'code', marker);
  logger.error({
    event: 'application_failed',
    error_code: 'configuration_invalid',
    err: untrustedError,
    config_issues: [{ variable: marker, code: marker }],
  });
  expect(lines).toHaveLength(2);
  expect(lines.join('')).not.toContain(marker);
  expect(JSON.parse(lines[0]!)).toMatchObject({
    event: 'application_failed',
    error_code: 'configuration_invalid',
    config_issues: [{ variable: 'VALTALLY_DATABASE_URL', code: 'invalid_postgres_url' }],
  });
  expect(JSON.parse(lines[1]!)).toMatchObject({
    config_issues: [{ variable: 'unknown', code: 'unknown' }],
  });
});
