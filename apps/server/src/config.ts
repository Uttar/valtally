/**
 * Non-secret configuration validation.
 *
 * Configuration is validated before anything connects or listens, and a rejected
 * value is never echoed: an operator gets the variable name and a stable issue
 * code, never the content of a connection URL or any other supplied value.
 */

import { constants, type promises as fsPromises } from 'node:fs';
import { open } from 'node:fs/promises';
import { isIP } from 'node:net';
import { parseDemoAccounts, type DemoAccount } from './access/demo-sessions.js';
import { loadManagementConfig, type ManagementConfig } from './metrics.js';

export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type ConfigIssueCode =
  | 'missing'
  | 'conflicting'
  | 'invalid_key'
  | 'invalid_postgres_url'
  | 'invalid_port'
  | 'invalid_pool_size'
  | 'invalid_read_projections'
  | 'invalid_log_level'
  | 'invalid_path'
  | 'invalid_trusted_proxy'
  | 'invalid_public_origin'
  | 'invalid_demo_accounts'
  | 'unreadable'
  | 'unsafe_file';

export interface ConfigIssue {
  readonly variable: string;
  readonly code: ConfigIssueCode;
}

export class ConfigurationError extends Error {
  readonly issues: readonly ConfigIssue[];

  constructor(issues: readonly ConfigIssue[]) {
    super(`invalid configuration: ${issues.map((issue) => issue.variable).join(', ')}`);
    this.name = 'ConfigurationError';
    this.issues = issues;
  }
}

export interface ServerConfig {
  readonly management?: ManagementConfig | undefined;
  readonly cryptoSender?: import('./ingestion/crypto/sender.js').CryptoSenderConfig | undefined;
  readonly mcpPublicOrigin?: string | undefined;
  readonly cryptoMarketData?:
    { readonly plan: 'demo' | 'pro'; readonly apiKey: string } | undefined;
  readonly databaseUrl: string;
  readonly databasePoolSize: number;
  readonly ledgerReadProjections?: boolean | undefined;
  readonly readDatabaseUrl?: string | undefined;
  readonly httpHost: string;
  readonly httpPort: number;
  readonly logLevel: LogLevel;
  readonly setupSecretPath: string;
  readonly trustedProxies: readonly string[];
  readonly appMasterKeySource: AppMasterKeySource;
  readonly demo?: { readonly accounts: readonly DemoAccount[]; readonly passwordDigest: string };
}

export type AppMasterKeySource =
  | { readonly kind: 'environment'; readonly representation: string }
  | { readonly kind: 'file'; readonly path: string };

const APP_MASTER_KEY_VARIABLE = 'VALTALLY_APP_MASTER_KEY';
const APP_MASTER_KEY_FILE_VARIABLE = 'VALTALLY_APP_MASTER_KEY_FILE';
const APP_MASTER_KEY_MINIMUM_BYTES = 32;
const APP_MASTER_KEY_MAXIMUM_REPRESENTATION_BYTES = 1024;

export interface MigrationConfig {
  readonly migrationDatabaseUrl: string;
  readonly logLevel: LogLevel;
}

type Env = Readonly<Record<string, string | undefined>>;

class IssueCollector {
  readonly issues: ConfigIssue[] = [];

  add(variable: string, code: ConfigIssueCode): void {
    this.issues.push({ variable, code });
  }

  throwIfAny(): void {
    if (this.issues.length > 0) {
      throw new ConfigurationError(this.issues);
    }
  }
}

function present(env: Env, variable: string): string | undefined {
  const raw = env[variable];
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

function readPostgresUrl(env: Env, variable: string, issues: IssueCollector): string {
  const value = present(env, variable);
  if (value === undefined) {
    issues.add(variable, 'missing');
    return '';
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    issues.add(variable, 'invalid_postgres_url');
    return '';
  }

  const hasDatabaseName = url.pathname.length > 1;
  if (
    (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') ||
    url.hostname === '' ||
    !hasDatabaseName
  ) {
    issues.add(variable, 'invalid_postgres_url');
    return '';
  }

  return value;
}

function readPort(env: Env, variable: string, fallback: number, issues: IssueCollector): number {
  const value = present(env, variable);
  if (value === undefined) {
    return fallback;
  }
  if (!/^\d+$/.test(value)) {
    issues.add(variable, 'invalid_port');
    return fallback;
  }
  const port = Number.parseInt(value, 10);
  if (port < 1 || port > 65535) {
    issues.add(variable, 'invalid_port');
    return fallback;
  }
  return port;
}

function readLogLevel(env: Env, issues: IssueCollector): LogLevel {
  const value = present(env, 'VALTALLY_LOG_LEVEL');
  if (value === undefined) {
    return 'info';
  }
  const level = LOG_LEVELS.find((candidate) => candidate === value);
  if (level === undefined) {
    issues.add('VALTALLY_LOG_LEVEL', 'invalid_log_level');
    return 'info';
  }
  return level;
}

/**
 * Where the one-time setup secret is written for the operator to read. The image
 * creates this directory and `docs/operations/configuration.md` documents reading it;
 * a verification check reads this exact line so the three cannot disagree.
 */
export const DEFAULT_SETUP_SECRET_PATH = '/run/valtally/setup-secret';

/**
 * An absolute path is required, because a relative one would resolve against whatever
 * working directory the process happened to start in and the documented retrieval
 * procedure would then point at a file that does not exist.
 */
function readSetupSecretPath(env: Env, issues: IssueCollector): string {
  const fallback = DEFAULT_SETUP_SECRET_PATH;
  const value = present(env, 'VALTALLY_SETUP_SECRET_PATH');
  if (value === undefined) {
    return fallback;
  }
  if (!value.startsWith('/')) {
    issues.add('VALTALLY_SETUP_SECRET_PATH', 'invalid_path');
    return fallback;
  }
  return value;
}

/** An address or a CIDR range. A hostname is refused: it cannot be matched against
 * a connecting peer without a resolution step an attacker could influence. */
function isProxyEntry(value: string): boolean {
  const separator = value.indexOf('/');
  if (separator === -1) {
    return isIP(value) !== 0;
  }
  const family = isIP(value.slice(0, separator));
  const prefix = value.slice(separator + 1);
  if (family === 0 || !/^\d{1,3}$/.test(prefix)) {
    return false;
  }
  return Number.parseInt(prefix, 10) <= (family === 4 ? 32 : 128);
}

/**
 * Forwarded client addresses are honoured only from these peers. The list is empty by
 * default, so an unconfigured deployment reads the connecting socket and a forwarded
 * header cannot claim loopback authority.
 */
function readTrustedProxies(env: Env, issues: IssueCollector): readonly string[] {
  const value = present(env, 'VALTALLY_TRUSTED_PROXIES');
  if (value === undefined) {
    return [];
  }
  const entries = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (entries.length === 0 || !entries.every(isProxyEntry)) {
    issues.add('VALTALLY_TRUSTED_PROXIES', 'invalid_trusted_proxy');
    return [];
  }
  return entries;
}

function readAppMasterKeySource(env: Env, issues: IssueCollector): AppMasterKeySource {
  const representation = env[APP_MASTER_KEY_VARIABLE];
  const path = present(env, APP_MASTER_KEY_FILE_VARIABLE);
  const hasRepresentation = representation !== undefined && representation !== '';

  if (hasRepresentation && path !== undefined) {
    issues.add(APP_MASTER_KEY_VARIABLE, 'conflicting');
    issues.add(APP_MASTER_KEY_FILE_VARIABLE, 'conflicting');
    return { kind: 'environment', representation: representation ?? '' };
  }
  if (hasRepresentation) {
    return { kind: 'environment', representation: representation ?? '' };
  }
  if (path === undefined) {
    issues.add(APP_MASTER_KEY_VARIABLE, 'missing');
    return { kind: 'environment', representation: '' };
  }
  if (!path.startsWith('/')) {
    issues.add(APP_MASTER_KEY_FILE_VARIABLE, 'invalid_path');
  }
  return { kind: 'file', path };
}

function appMasterKeyError(variable: string, code: ConfigIssueCode): ConfigurationError {
  return new ConfigurationError([{ variable, code }]);
}

function decodeAppMasterKey(representation: string, variable: string): Buffer {
  if (
    Buffer.byteLength(representation, 'utf8') > APP_MASTER_KEY_MAXIMUM_REPRESENTATION_BYTES ||
    representation.trim() !== representation
  ) {
    throw appMasterKeyError(variable, 'invalid_key');
  }

  let material: Buffer;
  if (representation.startsWith('base64url:')) {
    const encoded = representation.slice('base64url:'.length);
    if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
      throw appMasterKeyError(variable, 'invalid_key');
    }
    material = Buffer.from(encoded, 'base64url');
    if (material.toString('base64url') !== encoded) {
      throw appMasterKeyError(variable, 'invalid_key');
    }
  } else if (representation.startsWith('hex:')) {
    const encoded = representation.slice('hex:'.length);
    if (!/^(?:[0-9a-f]{2})+$/.test(encoded)) {
      throw appMasterKeyError(variable, 'invalid_key');
    }
    material = Buffer.from(encoded, 'hex');
  } else {
    throw appMasterKeyError(variable, 'invalid_key');
  }

  if (material.byteLength < APP_MASTER_KEY_MINIMUM_BYTES) {
    throw appMasterKeyError(variable, 'invalid_key');
  }
  return material;
}

/** Loads the raw key before the serving process connects or listens. */
async function openAppMasterKeyFile(path: string): Promise<fsPromises.FileHandle> {
  try {
    return await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ELOOP') {
      throw appMasterKeyError(APP_MASTER_KEY_FILE_VARIABLE, 'unsafe_file');
    }
    throw appMasterKeyError(APP_MASTER_KEY_FILE_VARIABLE, 'unreadable');
  }
}

async function readAppMasterKeyFile(file: fsPromises.FileHandle): Promise<string> {
  try {
    return await file.readFile('utf8');
  } catch {
    throw appMasterKeyError(APP_MASTER_KEY_FILE_VARIABLE, 'unreadable');
  }
}

function stripOneTrailingLineBreak(contents: string): string {
  if (contents.endsWith('\r\n')) return contents.slice(0, -2);
  return contents.endsWith('\n') ? contents.slice(0, -1) : contents;
}

/** Loads the raw key before the serving process connects or listens. */
export async function loadAppMasterKey(source: AppMasterKeySource): Promise<Buffer> {
  if (source.kind === 'environment') {
    return decodeAppMasterKey(source.representation, APP_MASTER_KEY_VARIABLE);
  }

  const file = await openAppMasterKeyFile(source.path);
  try {
    const metadata = await file.stat();
    if (
      !metadata.isFile() ||
      (metadata.mode & 0o077) !== 0 ||
      metadata.size < 1 ||
      metadata.size > APP_MASTER_KEY_MAXIMUM_REPRESENTATION_BYTES
    ) {
      throw appMasterKeyError(APP_MASTER_KEY_FILE_VARIABLE, 'unsafe_file');
    }
    const representation = stripOneTrailingLineBreak(await readAppMasterKeyFile(file));
    return decodeAppMasterKey(representation, APP_MASTER_KEY_FILE_VARIABLE);
  } finally {
    await file.close();
  }
}

export function loadServerConfig(env: Env): ServerConfig {
  const issues = new IssueCollector();
  const mcpPublicOrigin = present(env, 'VALTALLY_PUBLIC_ORIGIN');
  if (mcpPublicOrigin !== undefined) {
    try {
      const url = new URL(mcpPublicOrigin);
      if (
        url.origin !== mcpPublicOrigin ||
        url.username ||
        url.password ||
        (url.protocol !== 'https:' &&
          !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
      )
        throw new Error();
    } catch {
      issues.add('VALTALLY_PUBLIC_ORIGIN', 'invalid_public_origin');
    }
  }
  const databaseUrl = readPostgresUrl(env, 'VALTALLY_DATABASE_URL', issues);
  const projectionMode = present(env, 'VALTALLY_LEDGER_READ_PROJECTIONS') ?? 'enabled';
  if (projectionMode !== 'enabled' && projectionMode !== 'disabled')
    issues.add('VALTALLY_LEDGER_READ_PROJECTIONS', 'invalid_read_projections');
  const pool = present(env, 'VALTALLY_DATABASE_POOL_SIZE') ?? '10';
  const databasePoolSize = Number(pool);
  if (
    !/^\d+$/.test(pool) ||
    !Number.isSafeInteger(databasePoolSize) ||
    databasePoolSize < 1 ||
    databasePoolSize > 32
  )
    issues.add('VALTALLY_DATABASE_POOL_SIZE', 'invalid_pool_size');
  const readDatabaseUrl =
    present(env, 'VALTALLY_READ_DATABASE_URL') === undefined
      ? undefined
      : readPostgresUrl(env, 'VALTALLY_READ_DATABASE_URL', issues);
  const httpHost = present(env, 'VALTALLY_HTTP_HOST') ?? '0.0.0.0';
  const httpPort = readPort(env, 'VALTALLY_HTTP_PORT', 8080, issues);
  const management = loadManagementConfig(env, httpPort);
  const logLevel = readLogLevel(env, issues);
  const setupSecretPath = readSetupSecretPath(env, issues);
  const trustedProxies = readTrustedProxies(env, issues);
  const appMasterKeySource = readAppMasterKeySource(env, issues);
  const demoValue = present(env, 'VALTALLY_DEMO_ACCOUNTS');
  let demoAccounts: readonly DemoAccount[] = [];
  if (demoValue !== undefined) {
    try {
      demoAccounts = parseDemoAccounts(demoValue);
    } catch {
      issues.add('VALTALLY_DEMO_ACCOUNTS', 'invalid_demo_accounts');
    }
  }
  const demoPasswordDigest = present(env, 'VALTALLY_DEMO_PASSWORD_SHA256');
  if (demoPasswordDigest === undefined) {
    if (demoAccounts.length) issues.add('VALTALLY_DEMO_PASSWORD_SHA256', 'missing');
  } else if (!/^[a-f0-9]{64}$/.test(demoPasswordDigest)) {
    issues.add('VALTALLY_DEMO_PASSWORD_SHA256', 'invalid_key');
  }
  const marketKey = present(env, 'VALTALLY_COINGECKO_API_KEY');
  const marketPlan = present(env, 'VALTALLY_COINGECKO_PLAN') ?? 'demo';
  if (!['demo', 'pro'].includes(marketPlan)) issues.add('VALTALLY_COINGECKO_PLAN', 'invalid_key');
  if (marketKey !== undefined && !/^[\x21-\x7e]{1,512}$/.test(marketKey))
    issues.add('VALTALLY_COINGECKO_API_KEY', 'invalid_key');
  const tronApiKey = present(env, 'VALTALLY_TRONGRID_API_KEY');
  const solanaApiKey = present(env, 'VALTALLY_SOLANA_HELIUS_API_KEY');
  for (const [variable, value] of [
    ['VALTALLY_TRONGRID_API_KEY', tronApiKey],
    ['VALTALLY_SOLANA_HELIUS_API_KEY', solanaApiKey],
  ] as const) {
    if (value !== undefined && !/^[\x21-\x7e]{1,512}$/.test(value))
      issues.add(variable, 'invalid_key');
  }
  issues.throwIfAny();
  return {
    cryptoSender: {
      ...(tronApiKey ? { tronApiKey } : {}),
      ...(solanaApiKey ? { solanaApiKey } : {}),
    },
    cryptoMarketData: marketKey
      ? { plan: marketPlan as 'demo' | 'pro', apiKey: marketKey }
      : undefined,
    databaseUrl,
    databasePoolSize,
    ledgerReadProjections: projectionMode === 'enabled',
    management,
    readDatabaseUrl,
    mcpPublicOrigin,
    httpHost,
    httpPort,
    logLevel,
    setupSecretPath,
    trustedProxies,
    appMasterKeySource,
    ...(demoAccounts.length && demoPasswordDigest
      ? { demo: { accounts: demoAccounts, passwordDigest: demoPasswordDigest } }
      : {}),
  };
}

export function loadMigrationConfig(env: Env): MigrationConfig {
  const issues = new IssueCollector();
  const migrationDatabaseUrl = readPostgresUrl(env, 'VALTALLY_MIGRATION_DATABASE_URL', issues);
  const logLevel = readLogLevel(env, issues);
  issues.throwIfAny();
  return { migrationDatabaseUrl, logLevel };
}
