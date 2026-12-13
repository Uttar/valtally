import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'github-ci',
          // Only cheap primitives; server boot and process relays stay in local smoke.
          include: [
            'apps/server/src/mcp/ui-parity.test.ts',
            'apps/server/src/ledger/opening-command.test.ts',
            'apps/server/src/ledger/transaction-command.test.ts',
            'apps/server/src/ledger/transfer-command.test.ts',
            'apps/server/src/access/personal-access-token.test.ts',
            'apps/server/src/ingestion/candidate.test.ts',
            'apps/server/src/http/preconditions.test.ts',
            'apps/web/src/i18n/money.test.ts',
          ],
          environment: 'node',
          maxWorkers: 2,
          testTimeout: 5_000,
          hookTimeout: 10_000,
        },
      },
      {
        test: {
          name: 'smoke',
          // Deliberately bounded: do not replace this allowlist with a unit glob.
          include: [
            'apps/server/src/metrics.test.ts',
            'apps/agent/src/import-runner.test.ts',
            'apps/server/test/smoke/http.test.ts',
            'apps/server/test/smoke/server-integrations.test.ts',
            'apps/server/test/smoke/system-rates.test.ts',
            'apps/server/src/assets/market-worker.test.ts',
            'apps/server/test/smoke/mcp-usage.test.ts',
            'apps/server/test/smoke/self-hosted-mcp.test.ts',
            'apps/server/src/logging.test.ts',
            'apps/server/src/migration/catalog.test.ts',
            'apps/server/src/mcp/ui-parity.test.ts',
            'apps/server/src/ledger/opening-command.test.ts',
            'apps/server/src/ledger/transaction-command.test.ts',
            'apps/server/src/ledger/transfer-command.test.ts',
            'apps/server/src/ledger/service-catalog.test.ts',
            'apps/server/src/access/personal-access-token.test.ts',
            'apps/server/src/ingestion/candidate.test.ts',
            'apps/server/src/ingestion/resolution.test.ts',
            'apps/server/src/ingestion/banking/identity-compatibility.test.ts',
            'apps/server/src/ingestion/repository.test.ts',
            'apps/server/src/http/import-origin.test.ts',
            'apps/server/src/http/preconditions.test.ts',
            'apps/web/src/i18n/money.test.ts',
            'apps/web/src/routes/display-money.test.ts',
            'apps/web/src/routes/exchange-rates.test.ts',
            'apps/web/scripts/bank-mock-api.test.ts',
            'apps/web/src/i18n/resolve.test.ts',
            'apps/web/src/i18n/integration-messages.test.ts',
            'apps/web/src/routes/journal-period.test.ts',
            'apps/web/src/styles/text-wrapping.test.ts',
          ],
          environment: 'node',
          maxWorkers: 2,
          testTimeout: 5_000,
          hookTimeout: 10_000,
        },
      },
      {
        test: {
          name: 'unit',
          include: ['apps/*/src/**/*.test.ts', 'apps/server/test/smoke/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['apps/*/test/integration/**/*.test.ts'],
          environment: 'node',
          hookTimeout: 60_000,
          testTimeout: 60_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
