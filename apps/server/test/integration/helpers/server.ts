import { createBankCredentialsService } from '../../../src/ingestion/banking/credentials.js';
import { createImportStagingService } from '../../../src/ingestion/staging.js';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';

import { createPreferencesService } from '../../../src/access/preferences.js';
import { createPersonalAccessTokensService } from '../../../src/access/personal-access-tokens.js';
import { createAccessService, type AccessService } from '../../../src/access/service.js';
import { createSpacesService } from '../../../src/access/spaces.js';
import { createAssetsService } from '../../../src/assets/service.js';
import { createAuditWriter } from '../../../src/audit/service.js';
import { createMutationResults } from '../../../src/commands/results.js';
import { createRuntimeDatabase, type Database } from '../../../src/database.js';
import { createOutboxWriter } from '../../../src/events/outbox.js';
import { buildServer } from '../../../src/http/server.js';
import { loadShell } from '../../../src/http/shell.js';
import { createAccountsService } from '../../../src/ledger/accounts.js';
import { createCategoriesService } from '../../../src/ledger/categories.js';
import { createAccountOpeningsService } from '../../../src/ledger/openings.js';
import { createTransactionsService } from '../../../src/ledger/transactions.js';
import { createTransfersService } from '../../../src/ledger/transfers.js';
import { createLogger } from '../../../src/logging.js';
import { loadMigrationCatalog, type KnownMigration } from '../../../src/migration/catalog.js';
import { productionMigrationsDirectory } from './fixtures.js';
import type { TestDatabase } from './postgres.js';
import { createOverviewService } from '../../../src/reporting/overview.js';

export interface CapturedLog {
  readonly lines: string[];
  text(): string;
}

export function captureLog(): {
  destination: { write(line: string): void };
  captured: CapturedLog;
} {
  const lines: string[] = [];
  return {
    destination: {
      write(line: string) {
        lines.push(line);
      },
    },
    captured: { lines, text: () => lines.join('') },
  };
}

/**
 * A stand-in for the built frontend: the integration suite asserts how the shell is
 * served — headers, caching, fallback — which does not depend on what the shell
 * contains. What it actually contains is graded in a real browser instead.
 */
async function writeShellFixture(directory: string): Promise<void> {
  await mkdir(join(directory, 'assets'), { recursive: true });
  await writeFile(
    join(directory, 'index.html'),
    [
      '<!doctype html>',
      '<html lang="en">',
      '<head><meta charset="utf-8"><title>Valtally</title>',
      '<script type="module" src="/assets/app-0000.js"></script></head>',
      '<body><div id="root"></div></body>',
      '</html>',
      '',
    ].join('\n'),
    'utf8',
  );
  await writeFile(
    join(directory, 'assets', 'large-0000.js'),
    '// synthetic asset\n'.repeat(200),
    'utf8',
  );
  await writeFile(join(directory, 'assets', 'app-0000.js'), 'export {};\n', 'utf8');
}

export interface TestServerOptions {
  readonly appMasterKey?: Buffer;
  readonly database: TestDatabase;
  readonly connectionString?: string;
  readonly databasePoolSize?: number;
  readonly knownMigrations?: readonly KnownMigration[];
  readonly trustedProxies?: readonly string[];
  readonly extend?: (server: FastifyInstance) => void;
}

export interface TestServerFixture {
  readonly server: FastifyInstance;
  readonly captured: CapturedLog;
  readonly access: AccessService;
  readonly runtime: Database;
  readonly setupSecretPath: string;
  close(): Promise<void>;
}

export async function startTestServer(options: TestServerOptions): Promise<TestServerFixture> {
  const { destination, captured } = captureLog();
  const logger = createLogger('info', destination);
  const runtime = createRuntimeDatabase(
    options.connectionString ?? options.database.runtimeUrl,
    logger,
    undefined,
    options.databasePoolSize,
  );
  const workspace = await mkdtemp(join(tmpdir(), 'valtally-server-'));
  const shellDirectory = join(workspace, 'shell');
  await writeShellFixture(shellDirectory);
  const setupSecretPath = join(workspace, 'setup-secret');
  const access = createAccessService({ db: runtime.db, setupSecretPath });

  const assets = createAssetsService();
  const spaces = createSpacesService({ db: runtime.db, assets });
  const audit = createAuditWriter();
  const appMasterKey =
    options.appMasterKey === undefined ? randomBytes(32) : Buffer.from(options.appMasterKey);
  const mutations = createMutationResults();
  const outbox = createOutboxWriter();
  const personalAccessTokens = createPersonalAccessTokensService({
    db: runtime.db,
    masterKey: appMasterKey,
    audit,
  });
  const categories = createCategoriesService({ db: runtime.db, spaces, mutations, audit });
  const transfers = createTransfersService({
    db: runtime.db,
    spaces,
    assets,
    mutations,
    audit,
    outbox,
    masterKey: appMasterKey,
  });
  const importAccounts = createAccountsService({
    db: runtime.db,
    spaces,
    assets,
    mutations,
    audit,
    outbox,
  });
  const imports = createImportStagingService({
    db: runtime.db,
    masterKey: appMasterKey,
    spaces,
    assets,
    accounts: importAccounts,
    categories,
  });
  const server = buildServer({
    bankCredentials: createBankCredentialsService(runtime.db, appMasterKey),
    imports,
    db: runtime.db,
    spaces,
    accounts: importAccounts,
    categories,
    openings: createAccountOpeningsService({
      db: runtime.db,
      spaces,
      assets,
      mutations,
      audit,
      outbox,
      masterKey: appMasterKey,
    }),
    transactions: createTransactionsService({
      db: runtime.db,
      spaces,
      assets,
      categories,
      mutations,
      audit,
      outbox,
      masterKey: appMasterKey,
    }),
    transfers,
    overview: createOverviewService({ db: runtime.db, spaces, assets }),
    preferences: createPreferencesService(runtime.db),
    knownMigrations:
      options.knownMigrations ?? (await loadMigrationCatalog(productionMigrationsDirectory())),
    logger,
    access,
    personalAccessTokens,
    shell: await loadShell(shellDirectory),
    trustedProxies: options.trustedProxies ?? [],
  });
  options.extend?.(server);
  await server.ready();

  return {
    server,
    captured,
    access,
    runtime,
    setupSecretPath,
    close: async () => {
      await server.close();
      await runtime.close();
      await rm(workspace, { recursive: true, force: true });
    },
  };
}
