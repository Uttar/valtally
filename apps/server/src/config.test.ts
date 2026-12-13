import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { ConfigurationError, loadMigrationConfig, loadServerConfig } from './config.js';

// A synthetic marker that must never survive into an error, log line, or message.
const SECRET_MARKER = 'do-not-disclose-9f2c1a';
const appMasterKey = `base64url:${randomBytes(32).toString('base64url')}`;

const validServerEnv = {
  VALTALLY_DATABASE_URL: `postgresql://valtally_runtime:${SECRET_MARKER}@db:5432/valtally`,
  VALTALLY_APP_MASTER_KEY: appMasterKey,
};

describe('loadServerConfig', () => {
  it('applies documented defaults for every optional variable', () => {
    const config = loadServerConfig({ ...validServerEnv });

    expect(config.databaseUrl === validServerEnv.VALTALLY_DATABASE_URL).toBe(true);
    expect(config.databasePoolSize).toBe(10);
    expect(config.httpHost).toBe('0.0.0.0');
    expect(config.httpPort).toBe(8080);
    expect(config.logLevel).toBe('info');
    expect(config.setupSecretPath).toBe('/run/valtally/setup-secret');
    expect(config.trustedProxies).toEqual([]);
    expect(config.appMasterKeySource.kind).toBe('environment');
    expect(
      config.appMasterKeySource.kind === 'environment' &&
        config.appMasterKeySource.representation === appMasterKey,
    ).toBe(true);
  });

  it('reads a bounded database pool budget without changing the default', () => {
    expect(
      loadServerConfig({ ...validServerEnv, VALTALLY_DATABASE_POOL_SIZE: '2' }).databasePoolSize,
    ).toBe(2);
    for (const value of ['0', '-1', '33', '1.5', SECRET_MARKER]) {
      try {
        loadServerConfig({ ...validServerEnv, VALTALLY_DATABASE_POOL_SIZE: value });
        expect.unreachable('invalid pool budget must fail closed');
      } catch (error) {
        expect((error as ConfigurationError).issues).toContainEqual({
          variable: 'VALTALLY_DATABASE_POOL_SIZE',
          code: 'invalid_pool_size',
        });
        expect(String(error)).not.toContain(value);
      }
    }
  });

  it('requires exactly one app master key source', () => {
    try {
      loadServerConfig({ VALTALLY_DATABASE_URL: validServerEnv.VALTALLY_DATABASE_URL });
      expect.unreachable('missing app master key configuration must fail closed');
    } catch (error) {
      expect((error as ConfigurationError).issues).toEqual([
        { variable: 'VALTALLY_APP_MASTER_KEY', code: 'missing' },
      ]);
    }
  });

  it('rejects conflicting environment and file-secret sources', () => {
    try {
      loadServerConfig({
        ...validServerEnv,
        VALTALLY_APP_MASTER_KEY_FILE: '/run/secrets/valtally-app-master-key',
      });
      expect.unreachable('ambiguous app master key configuration must fail closed');
    } catch (error) {
      expect((error as ConfigurationError).issues).toEqual([
        { variable: 'VALTALLY_APP_MASTER_KEY', code: 'conflicting' },
        { variable: 'VALTALLY_APP_MASTER_KEY_FILE', code: 'conflicting' },
      ]);
    }
  });

  it.each(['relative/key', './key', 'key'])('rejects the unsafe key-file path %s', (value) => {
    try {
      loadServerConfig({
        VALTALLY_DATABASE_URL: validServerEnv.VALTALLY_DATABASE_URL,
        VALTALLY_APP_MASTER_KEY_FILE: value,
      });
      expect.unreachable('relative app master key path must fail closed');
    } catch (error) {
      expect((error as ConfigurationError).issues).toEqual([
        { variable: 'VALTALLY_APP_MASTER_KEY_FILE', code: 'invalid_path' },
      ]);
    }
  });

  it('reads explicit values for every optional variable', () => {
    const config = loadServerConfig({
      ...validServerEnv,
      VALTALLY_HTTP_HOST: '127.0.0.1',
      VALTALLY_HTTP_PORT: '9001',
      VALTALLY_LOG_LEVEL: 'warn',
      VALTALLY_SETUP_SECRET_PATH: '/var/lib/valtally/setup-secret',
      VALTALLY_TRUSTED_PROXIES: '10.0.0.8, 192.168.0.0/16, ::1',
    });

    expect(config.httpHost).toBe('127.0.0.1');
    expect(config.httpPort).toBe(9001);
    expect(config.logLevel).toBe('warn');
    expect(config.setupSecretPath).toBe('/var/lib/valtally/setup-secret');
    expect(config.trustedProxies).toEqual(['10.0.0.8', '192.168.0.0/16', '::1']);
  });

  it('trusts no proxy until an operator names one', () => {
    expect(loadServerConfig({ ...validServerEnv }).trustedProxies).toEqual([]);
    expect(
      loadServerConfig({ ...validServerEnv, VALTALLY_TRUSTED_PROXIES: '  ' }).trustedProxies,
    ).toEqual([]);
  });

  it.each(['relative/path', 'setup-secret', './setup-secret'])(
    'rejects the non-absolute setup secret path %s',
    (value) => {
      try {
        loadServerConfig({ ...validServerEnv, VALTALLY_SETUP_SECRET_PATH: value });
        expect.unreachable('invalid configuration must fail closed');
      } catch (error) {
        expect((error as ConfigurationError).issues).toEqual([
          { variable: 'VALTALLY_SETUP_SECRET_PATH', code: 'invalid_path' },
        ]);
      }
    },
  );

  it.each(['proxy.internal', '10.0.0.256', '10.0.0.0/33', '10.0.0.0/', '/16'])(
    'rejects the trusted proxy entry %s, because a hostname or bad range cannot be matched',
    (value) => {
      try {
        loadServerConfig({ ...validServerEnv, VALTALLY_TRUSTED_PROXIES: value });
        expect.unreachable('invalid configuration must fail closed');
      } catch (error) {
        expect((error as ConfigurationError).issues).toEqual([
          { variable: 'VALTALLY_TRUSTED_PROXIES', code: 'invalid_trusted_proxy' },
        ]);
      }
    },
  );

  it('fails closed when the database URL is absent', () => {
    expect(() => loadServerConfig({})).toThrow(ConfigurationError);
    expect(() => loadServerConfig({})).toThrow(/VALTALLY_DATABASE_URL/);
  });

  it('treats a blank database URL as absent', () => {
    try {
      loadServerConfig({ ...validServerEnv, VALTALLY_DATABASE_URL: '   ' });
      expect.unreachable('blank configuration must fail closed');
    } catch (error) {
      expect((error as ConfigurationError).issues).toEqual([
        { variable: 'VALTALLY_DATABASE_URL', code: 'missing' },
      ]);
    }
  });

  it.each([
    ['not-a-url', 'invalid_postgres_url'],
    ['mysql://user:pw@db:3306/valtally', 'invalid_postgres_url'],
    ['postgresql:///valtally', 'invalid_postgres_url'],
    ['postgresql://valtally_runtime:pw@db:5432/', 'invalid_postgres_url'],
  ])('rejects the database URL %s', (value, code) => {
    try {
      loadServerConfig({ ...validServerEnv, VALTALLY_DATABASE_URL: value });
      expect.unreachable('invalid configuration must fail closed');
    } catch (error) {
      expect((error as ConfigurationError).issues).toEqual([
        { variable: 'VALTALLY_DATABASE_URL', code },
      ]);
    }
  });

  it.each(['0', '-1', '65536', 'http', '80.5'])('rejects the HTTP port %s', (value) => {
    try {
      loadServerConfig({ ...validServerEnv, VALTALLY_HTTP_PORT: value });
      expect.unreachable('invalid configuration must fail closed');
    } catch (error) {
      expect((error as ConfigurationError).issues).toEqual([
        { variable: 'VALTALLY_HTTP_PORT', code: 'invalid_port' },
      ]);
    }
  });

  it('rejects an unknown log level', () => {
    try {
      loadServerConfig({ ...validServerEnv, VALTALLY_LOG_LEVEL: 'verbose' });
      expect.unreachable('invalid configuration must fail closed');
    } catch (error) {
      expect((error as ConfigurationError).issues).toEqual([
        { variable: 'VALTALLY_LOG_LEVEL', code: 'invalid_log_level' },
      ]);
    }
  });

  it('reports every offending variable at once instead of only the first', () => {
    try {
      loadServerConfig({
        VALTALLY_HTTP_PORT: 'http',
        VALTALLY_LOG_LEVEL: 'verbose',
        VALTALLY_TRUSTED_PROXIES: 'proxy.internal',
      });
      expect.unreachable('invalid configuration must fail closed');
    } catch (error) {
      expect((error as ConfigurationError).issues.map((issue) => issue.variable)).toEqual([
        'VALTALLY_DATABASE_URL',
        'VALTALLY_HTTP_PORT',
        'VALTALLY_LOG_LEVEL',
        'VALTALLY_TRUSTED_PROXIES',
        'VALTALLY_APP_MASTER_KEY',
      ]);
    }
  });

  it('never discloses a rejected value', () => {
    try {
      loadServerConfig({
        VALTALLY_DATABASE_URL: `postgresql://valtally_runtime:${SECRET_MARKER}@db:5432/`,
        VALTALLY_HTTP_PORT: SECRET_MARKER,
        VALTALLY_LOG_LEVEL: SECRET_MARKER,
        VALTALLY_SETUP_SECRET_PATH: SECRET_MARKER,
        VALTALLY_TRUSTED_PROXIES: SECRET_MARKER,
      });
      expect.unreachable('invalid configuration must fail closed');
    } catch (error) {
      const serialised = JSON.stringify({
        message: (error as Error).message,
        stack: (error as Error).stack,
        issues: (error as ConfigurationError).issues,
      });
      const markerExposed = serialised.includes(SECRET_MARKER);
      expect(markerExposed, 'configuration diagnostics exposed a secret marker').toBe(false);
    }
  });
});

describe('loadMigrationConfig', () => {
  it('reads the migration role URL and ignores the runtime role URL', () => {
    const config = loadMigrationConfig({
      ...validServerEnv,
      VALTALLY_MIGRATION_DATABASE_URL: 'postgresql://valtally_migration:pw@db:5432/valtally',
    });

    expect(config).toEqual({
      migrationDatabaseUrl: 'postgresql://valtally_migration:pw@db:5432/valtally',
      logLevel: 'info',
    });
  });

  it('fails closed when the migration role URL is absent', () => {
    try {
      loadMigrationConfig({ ...validServerEnv });
      expect.unreachable('invalid configuration must fail closed');
    } catch (error) {
      expect((error as ConfigurationError).issues).toEqual([
        { variable: 'VALTALLY_MIGRATION_DATABASE_URL', code: 'missing' },
      ]);
    }
  });
});
it('validates the Ledger projection rollback switch before connecting', () => {
  expect(loadServerConfig(validServerEnv).ledgerReadProjections).toBe(true);
  expect(
    loadServerConfig({ ...validServerEnv, VALTALLY_LEDGER_READ_PROJECTIONS: 'enabled' })
      .ledgerReadProjections,
  ).toBe(true);
  expect(
    loadServerConfig({ ...validServerEnv, VALTALLY_LEDGER_READ_PROJECTIONS: 'disabled' })
      .ledgerReadProjections,
  ).toBe(false);
  try {
    loadServerConfig({ ...validServerEnv, VALTALLY_LEDGER_READ_PROJECTIONS: SECRET_MARKER });
    expect.unreachable('unknown projection mode');
  } catch (error) {
    expect((error as ConfigurationError).issues).toContainEqual({
      variable: 'VALTALLY_LEDGER_READ_PROJECTIONS',
      code: 'invalid_read_projections',
    });
    expect(String(error)).not.toContain(SECRET_MARKER);
  }
});
