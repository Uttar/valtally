import { parseProjectionScopes, prepareLedgerReadScopes } from './ledger/projection-preparation.js';
import { configureLedgerReadProjections } from './ledger/read-projections.js';
import {
  activateOperationQuota,
  configureSpacePlanPolicy,
  loadSpacePlanPolicy,
} from './access/space-plan.js';
import { createReadReplica } from './read-replica.js';
import { createMetrics, startManagement } from './metrics.js';
import { createIntegrationSettings } from './access/integration-settings.js';
import { registerCryptoIntegrations } from './plugins/crypto/integration-settings.js';
import { createMarketStore } from './assets/market-repository.js';
import { startMarketRefreshWorker } from './assets/market-worker.js';
import { marketLoader, refreshMarketBatch } from './assets/market-refresh.js';
import { createAccountDeletion, startAccountDeletionWorker } from './access/account-deletion.js';
import { startCryptoSyncWorker } from './ingestion/crypto/worker.js';
import { loadBillingProvider } from './access/billing-provider.js';
import { createBillingService } from './access/billing.js';
import { createPluginAccessService } from './access/plugin-access.js';
import { loadIdentityProvider } from './access/identity-provider.js';
import { startBankSyncWorker } from './ingestion/banking/worker.js';
import { startScheduleWorker } from './plugins/calendar/worker.js';
import { createBundledPluginServices } from './plugins/services.js';
import { reservedPlugins } from './plugins/catalog.js';
import { loadLocalPlugins } from './plugins/loader.js';
import { fstatSync, writeSync } from 'node:fs';
import { createLocalAgentService, requireLocalAgent } from './access/local-agent.js';
import { createImportStagingService } from './ingestion/staging.js';
import { fileURLToPath } from 'node:url';

import { createPreferencesService } from './access/preferences.js';
import { createPersonalAccessTokensService } from './access/personal-access-tokens.js';
import { bootstrapLocalOwner, createAccessService } from './access/service.js';
import { createSpacesService } from './access/spaces.js';
import { maintainSetupAuthority } from './access/setup-authority.js';
import { createAssetsService } from './assets/service.js';
import { createAuditWriter } from './audit/service.js';
import { createMutationResults } from './commands/results.js';
import {
  ConfigurationError,
  loadAppMasterKey,
  loadMigrationConfig,
  loadServerConfig,
} from './config.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  createReadDatabase,
  sqlstateOf,
} from './database.js';
import { createOutboxWriter } from './events/outbox.js';
import { buildServer } from './http/server.js';
import { createDemoSessions } from './access/demo-sessions.js';
import { loadShell } from './http/shell.js';
import { createAccountsService } from './ledger/accounts.js';
import { createCategoriesService } from './ledger/categories.js';
import { createAccountOpeningsService } from './ledger/openings.js';
import { createTransactionsService } from './ledger/transactions.js';
import { createTransfersService } from './ledger/transfers.js';
import { createLogger, safeErrorType } from './logging.js';
import { loadMigrationCatalog } from './migration/catalog.js';
import { MigrationRefusedError, migrateToLatest, readSchemaState } from './migration/runner.js';
import { createOverviewService } from './reporting/overview.js';

/**
 * The forward migrations shipped alongside the compiled artifact. They are read from
 * disk rather than compiled in, so the SQL applied to a production database is the
 * same reviewable text that was committed.
 */
const MIGRATIONS_DIRECTORY = fileURLToPath(new URL('../migrations/', import.meta.url));

/**
 * The built application shell, copied into the image beside the compiled server. It is
 * read once at startup, so a deployment missing its frontend fails immediately rather
 * than on an operator's first request.
 */
const SHELL_DIRECTORY = fileURLToPath(new URL('../../web/dist/', import.meta.url));

const COMMANDS = [
  'serve',
  'migrate',
  'bootstrap-local',
  'local-agent',
  'rates-refresh',
  'ledger-prepare',
] as const;
type Command = (typeof COMMANDS)[number];

/**
 * Applies the artifact's forward migrations and exits. This runs as a separate
 * command, connected as the schema-owning role, so the serving process never holds
 * the privilege required to change a schema.
 */
async function migrate(): Promise<void> {
  const config = loadMigrationConfig(process.env);
  const logger = createLogger(config.logLevel);
  const known = await loadMigrationCatalog(MIGRATIONS_DIRECTORY);
  const database = createMigrationDatabase(config.migrationDatabaseUrl, logger);
  try {
    const result = await migrateToLatest(database.db, known);
    logger.info(
      {
        event: 'schema_current',
        state_before: result.stateBefore,
        applied_count: result.appliedVersions.length,
      },
      'schema is at the version this artifact knows',
    );
  } finally {
    await database.close();
  }
}

/** Bounded scheduler entry point. All pods sharing PostgreSQL share claims and history. */
async function refreshRates(): Promise<void> {
  const config = loadServerConfig(process.env);
  const logger = createLogger(config.logLevel);
  const masterKey = await loadAppMasterKey(config.appMasterKeySource);
  const database = createRuntimeDatabase(config.databaseUrl, logger);
  try {
    const known = await loadMigrationCatalog(MIGRATIONS_DIRECTORY);
    if ((await readSchemaState(database.db, known)) !== 'current')
      throw new Error('rates_schema_required');
    const settings = createIntegrationSettings(database.db, masterKey);
    const crypto = registerCryptoIntegrations(
      settings.registry,
      config.cryptoMarketData,
    ).marketData();
    const store = createMarketStore(database.db),
      deadline = Date.now() + 240000;
    const signal = AbortSignal.timeout(240000);
    let completed = 0,
      failed = 0;
    for (let batch = 0; batch < 16 && Date.now() < deadline; batch++) {
      const jobs = await store.claim(new Date(), 16);
      if (!jobs.length) break;
      const result = await refreshMarketBatch(
        store,
        jobs,
        marketLoader(jobs, crypto, undefined, signal),
      );
      completed += result.completed;
      failed += result.failed;
    }
    logger.info({ event: 'market_rates_refreshed', completed, failed });
    if (failed) process.exitCode = 1;
  } finally {
    masterKey.fill(0);
    await database.close();
  }
}

async function bootstrapLocal(): Promise<void> {
  const config = loadServerConfig(process.env);
  const logger = createLogger(config.logLevel);
  const database = createRuntimeDatabase(config.databaseUrl, logger);
  try {
    const known = await loadMigrationCatalog(MIGRATIONS_DIRECTORY);
    if ((await readSchemaState(database.db, known)) !== 'current') {
      throw new Error('local bootstrap requires current schema');
    }
    const created = await bootstrapLocalOwner({
      db: database.db,
      setupSecretPath: config.setupSecretPath,
    });
    process.stdout.write(created ? 'Local owner created.\n' : 'Existing owner retained.\n');
  } finally {
    await database.close();
  }
}

async function localAgent(): Promise<void> {
  requireLocalAgent(process.env['VALTALLY_LOCAL_AGENT_ENABLED']);
  const operation = process.argv[3];
  if (!['setup', 'grant', 'revoke'].includes(operation ?? ''))
    throw new Error('invalid_local_operation');
  if (operation !== 'setup' && process.argv.length !== 4)
    throw new Error('invalid_local_operation');
  // Grant material has no stdout/log route. The wrapper connects descriptor 3
  // directly to the helper receiver; interactive or missing descriptors fail closed.
  if (operation === 'grant') {
    const pipe = fstatSync(3);
    if (!pipe.isFIFO() && !pipe.isSocket()) throw new Error('local_private_pipe_required');
  }
  const config = loadServerConfig(process.env);
  const masterKey = await loadAppMasterKey(config.appMasterKeySource);
  const database = createRuntimeDatabase(config.databaseUrl, { error() {} });
  try {
    const known = await loadMigrationCatalog(MIGRATIONS_DIRECTORY);
    if ((await readSchemaState(database.db, known)) !== 'current')
      throw new Error('local_schema_required');
    const service = createLocalAgentService(database.db, masterKey);
    if (operation === 'grant') {
      const envelope = Buffer.from(JSON.stringify(await service.grant()));
      try {
        writeSync(3, envelope);
      } finally {
        envelope.fill(0);
      }
    } else {
      process.stdout.write(
        JSON.stringify(
          operation === 'setup'
            ? await service.setup(process.argv.slice(4))
            : await service.revoke(),
        ) + '\n',
      );
    }
  } finally {
    masterKey.fill(0);
    await database.close();
  }
}

/** Explicit operator scope arrives on stdin; stdout contains counts only. */
async function prepareLedger(): Promise<void> {
  const config = loadServerConfig(process.env);
  if (process.stdin.isTTY) throw new Error('ledger_projection_scope_pipe_required');
  const limit = 256 * 1024;
  // Streaming stdin is nonblocking; bound retained bytes before buffering a chunk.
  const chunks = await new Promise<Buffer[]>((resolve, reject) => {
    const buffered: Buffer[] = [];
    let total = 0;
    const cleanup = () => {
      process.stdin.removeListener('data', data);
      process.stdin.removeListener('end', end);
      process.stdin.removeListener('error', error);
    };
    const error = () => {
      cleanup();
      reject(new Error('invalid_ledger_projection_scopes'));
    };
    const end = () => {
      cleanup();
      resolve(buffered);
    };
    const data = (inputChunk: Buffer | string) => {
      const chunk = Buffer.isBuffer(inputChunk) ? inputChunk : Buffer.from(inputChunk);
      total += chunk.length;
      if (total > limit) {
        process.stdin.pause();
        cleanup();
        process.stdin.destroy();
        reject(new Error('invalid_ledger_projection_scopes'));
        return;
      }
      buffered.push(chunk);
    };
    process.stdin.on('data', data).once('end', end).once('error', error);
  });
  let input: unknown;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('invalid_ledger_projection_scopes');
  }
  const scopes = parseProjectionScopes(input);
  const database = createRuntimeDatabase(config.databaseUrl, createLogger(config.logLevel));
  configureLedgerReadProjections(database.db, config.ledgerReadProjections ?? true);
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    if (
      (await readSchemaState(database.db, await loadMigrationCatalog(MIGRATIONS_DIRECTORY))) !==
      'current'
    )
      throw new Error('ledger_projection_schema_required');
    const result = await prepareLedgerReadScopes(database.db, scopes, {
      signal: cancel.signal,
      onProgress: (progress) =>
        process.stdout.write(
          JSON.stringify({ event: 'ledger_projection_preparation', ...progress }) + '\n',
        ),
    });
    if (result.deferred || result.denied || result.mismatches) process.exitCode = 2;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await database.close();
  }
}

async function serve(): Promise<void> {
  const config = loadServerConfig(process.env);
  const distributionPlugins = await loadLocalPlugins(
    process.env['VALTALLY_DISTRIBUTION_PLUGIN_PATHS'],
    reservedPlugins,
  );
  const localPlugins = [
    ...distributionPlugins,
    ...(await loadLocalPlugins(process.env['VALTALLY_PLUGIN_PATHS'], [
      ...reservedPlugins,
      ...distributionPlugins.map((p) => p.manifest.id),
    ])),
  ];

  const appMasterKey = await loadAppMasterKey(config.appMasterKeySource);
  const logger = createLogger(config.logLevel);
  const known = await loadMigrationCatalog(MIGRATIONS_DIRECTORY);
  const metrics = config.management ? createMetrics() : undefined;
  const database = createRuntimeDatabase(
    config.databaseUrl,
    logger,
    metrics,
    config.databasePoolSize,
  );
  configureLedgerReadProjections(database.db, config.ledgerReadProjections ?? true);
  configureSpacePlanPolicy(database.db, await loadSpacePlanPolicy(process.env));
  await activateOperationQuota(database.db);
  const integrationSettings = createIntegrationSettings(database.db, appMasterKey);
  const identityProvider = await loadIdentityProvider(
    process.env['VALTALLY_IDENTITY_PROVIDER_PATH'],
    appMasterKey,
    process.env,
    integrationSettings.registry,
  );
  const billingProvider = await loadBillingProvider(process.env, integrationSettings.registry);
  const access = createAccessService({
    db: database.db,
    setupSecretPath: config.setupSecretPath,
  });
  const assets = createAssetsService();
  const spaces = createSpacesService({ db: database.db, assets });
  const audit = createAuditWriter();
  const mutations = createMutationResults();
  const outbox = createOutboxWriter();
  const personalAccessTokens = createPersonalAccessTokensService({
    db: database.db,
    masterKey: appMasterKey,
    audit,
  });
  const categories = createCategoriesService({ db: database.db, spaces, mutations, audit });
  const transfers = createTransfersService({
    db: database.db,
    spaces,
    assets,
    mutations,
    audit,
    outbox,
    masterKey: appMasterKey,
  });
  const importAccounts = createAccountsService({
    db: database.db,
    spaces,
    assets,
    mutations,
    audit,
    outbox,
  });
  const imports = createImportStagingService({
    db: database.db,
    masterKey: appMasterKey,
    spaces,
    assets,
    accounts: importAccounts,
    categories,
  });
  const transactions = createTransactionsService({
    db: database.db,
    spaces,
    assets,
    categories,
    mutations,
    audit,
    outbox,
    masterKey: appMasterKey,
  });
  const bankServices = createBundledPluginServices({
    integrations: integrationSettings.registry,
    cryptoMarketData: config.cryptoMarketData,
    cryptoSender: config.cryptoSender,
    db: database.db,
    masterKey: appMasterKey,
    spaces,
    assets,
    transactions,
    accounts: importAccounts,
    categories,
  });
  const billing = billingProvider ? createBillingService(database.db, billingProvider) : undefined;
  const pluginAccess = createPluginAccessService(database.db, billing?.priceId);
  const readDatabase = config.readDatabaseUrl
    ? createReadDatabase(config.readDatabaseUrl, logger, metrics, config.databasePoolSize)
    : undefined;
  const readReplica = readDatabase
    ? createReadReplica(readDatabase, (reason, sqlstate) => {
        logger.debug({ event: 'read_replica_fallback', reason, sqlstate });
      })
    : undefined;
  if (config.demo && !identityProvider) throw new Error('demo_accounts_require_hosted_identity');
  const demoSessions =
    config.demo && identityProvider
      ? createDemoSessions({
          db: database.db,
          ...config.demo,
          identityIssuer: identityProvider.issuer,
          masterKey: appMasterKey,
        })
      : undefined;
  const server = buildServer({
    demoSessions,
    metrics,
    readReplica,
    integrationSettings,
    pluginAccess,
    billing,
    identityProvider,
    publicOrigin: config.mcpPublicOrigin,
    localPlugins,
    ...bankServices,
    imports,
    db: database.db,
    knownMigrations: known,
    logger,
    access,
    personalAccessTokens,
    spaces,
    accounts: importAccounts,
    categories,
    openings: createAccountOpeningsService({
      db: database.db,
      spaces,
      assets,
      mutations,
      audit,
      outbox,
      masterKey: appMasterKey,
    }),
    transactions,
    transfers,
    overview: createOverviewService({ db: database.db, spaces, assets }),
    preferences: createPreferencesService(database.db),
    shell: await loadShell(SHELL_DIRECTORY),
    trustedProxies: config.trustedProxies,
  });

  const stopMarketRefresh = startMarketRefreshWorker(
    createMarketStore(database.db),
    bankServices.marketData,
    async () => (await readSchemaState(database.db, known)) === 'current',
    (result) => {
      if (result) logger.info({ event: 'market_rates_refreshed', ...result });
      else logger.warn({ event: 'market_rates_refresh_failed' });
    },
  );
  const stopAccountDeletion = startAccountDeletionWorker(
    createAccountDeletion(database.db, identityProvider, billing),
    async () => (await readSchemaState(database.db, known)) === 'current',
  );
  const stopCryptoSync = startCryptoSyncWorker(
    database.db,
    { spaces, cryptoConnections: bankServices.cryptoConnections },
    async () => (await readSchemaState(database.db, known)) === 'current',
    pluginAccess,
  );
  const stopBankSync = startBankSyncWorker(
    database.db,
    { spaces, ...bankServices },
    async () => (await readSchemaState(database.db, known)) === 'current',
    pluginAccess,
  );
  const stopSchedules = startScheduleWorker(
    database.db,
    { spaces, transactions, transfers, pluginAccess },
    async () => (await readSchemaState(database.db, known)) === 'current',
  );
  let management: Awaited<ReturnType<typeof startManagement>> | undefined;
  server.addHook('onClose', async () => {
    await management?.close();
    metrics?.close();
    await readDatabase?.close();
    await Promise.all([
      stopMarketRefresh(),
      stopSchedules(),
      stopBankSync(),
      stopCryptoSync(),
      stopAccountDeletion(),
    ]);
  });

  const authority = identityProvider
    ? undefined
    : maintainSetupAuthority({
        db: database.db,
        secretPath: config.setupSecretPath,
        logger,
        isSchemaCurrent: async () => (await readSchemaState(database.db, known)) === 'current',
      });

  // A stop signal drains in-flight requests and releases the pool, so an orchestrator
  // restarting the deployment never has to kill the process.
  let stopping = false;
  const stop = () => {
    if (stopping) {
      return;
    }
    stopping = true;
    authority?.stop();
    void server
      .close()
      .finally(() => database.close())
      .then(() => logger.info({ event: 'application_stopped' }))
      .catch((error: unknown) =>
        logger.error({ event: 'application_failed', err: error, sqlstate: sqlstateOf(error) }),
      );
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);

  try {
    if (config.management && metrics)
      management = await startManagement(config.management, metrics);
    await server.listen({ host: config.httpHost, port: config.httpPort });
    logger.info({ event: 'application_started' });
  } catch (error) {
    stopping = true;
    authority?.stop();
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
    try {
      await server.close();
    } catch {
      /* Preserve the startup failure while still closing the database. */
    } finally {
      await database.close();
      appMasterKey.fill(0);
    }
    throw error;
  }
}

function parseCommand(argv: readonly string[]): Command {
  const requested = argv[2] ?? 'serve';
  const command = COMMANDS.find((candidate) => candidate === requested);
  if (command === undefined) {
    throw new Error(`unknown command; expected one of: ${COMMANDS.join(', ')}`);
  }
  return command;
}

/**
 * A startup failure is reported by variable name, refusal reason, error type, and
 * SQLSTATE only. The value that caused it is never echoed, because the values this
 * process reads are credentials.
 */
function describeFailure(error: unknown): string {
  if (error instanceof ConfigurationError) {
    const detail = error.issues.map((issue) => `  ${issue.variable}: ${issue.code}`);
    return [error.message, ...detail].join('\n');
  }
  if (error instanceof MigrationRefusedError) {
    return `refusing to start: ${error.reason}`;
  }
  if (error instanceof Error) {
    if (
      [
        'local_agent_disabled',
        'local_owner_required',
        'local_space_ambiguous',
        'local_space_choices_required',
        'local_space_choices_conflict',
        'local_space_setup_failed',
        'local_private_pipe_required',
        'local_schema_required',
        'invalid_local_operation',
        'invalid_local_setup',
        'invalid_ledger_projection_scopes',
        'ledger_projection_scope_pipe_required',
        'ledger_projection_schema_required',
      ].includes(error.message)
    )
      return error.message;
    const sqlstate = sqlstateOf(error);
    return sqlstate === 'unknown'
      ? `failed to start: ${safeErrorType(error)}`
      : `failed to start: ${safeErrorType(error)} (SQLSTATE ${sqlstate})`;
  }
  return 'failed to start';
}

try {
  const command = parseCommand(process.argv);
  await (command === 'migrate'
    ? migrate()
    : command === 'ledger-prepare'
      ? prepareLedger()
      : command === 'rates-refresh'
        ? refreshRates()
        : command === 'local-agent'
          ? localAgent()
          : command === 'bootstrap-local'
            ? bootstrapLocal()
            : serve());
} catch (error) {
  if (
    process.argv[2] === 'local-agent' ||
    process.argv[2] === 'bootstrap-local' ||
    process.argv[2] === 'ledger-prepare'
  ) {
    process.stderr.write(`${describeFailure(error)}\n`);
  } else {
    createLogger('error', process.stderr).error({
      event: 'application_failed',
      err: error,
      sqlstate: sqlstateOf(error),
      error_code:
        error instanceof ConfigurationError
          ? 'configuration_invalid'
          : error instanceof MigrationRefusedError
            ? error.reason
            : 'internal_error',
    });
  }
  process.exitCode = 1;
}
