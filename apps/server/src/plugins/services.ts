import { createCryptoReviewService } from '../ingestion/crypto/review.js';
import { catalogueCryptoMarket } from '../assets/market-crypto.js';
import { createCryptoSenderResolver, type CryptoSenderConfig } from '../ingestion/crypto/sender.js';
import type { IntegrationSettings } from '../access/integration-settings.js';
import { registerCryptoIntegrations } from './crypto/integration-settings.js';
import { createCryptoSenderCache } from '../ingestion/crypto/sender-cache.js';
import { createCryptoImportService } from '../ingestion/crypto/import.js';
import { DeBankProvider } from '../ingestion/crypto/debank.js';
import { CcxtProvider } from '../ingestion/crypto/ccxt.js';
import {
  CoinGeckoMarketDataProvider,
  type CoinGeckoConfig,
} from '../ingestion/crypto/coingecko.js';
import { CryptoProviderFailure } from '../ingestion/crypto/provider.js';
import { createCryptoConnectionsService } from '../ingestion/crypto/connections.js';
import { createBankWorkflowService } from '../ingestion/banking/workflow.js';
import { createBankHistoryService } from '../ingestion/banking/history.js';
import { createBankConnectionsService } from '../ingestion/banking/connections.js';
import { createBankCredentialsService } from '../ingestion/banking/credentials.js';
import type { Kysely } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import type { TransactionsService } from '../ledger/transactions.js';
import type { AssetsService } from '../assets/service.js';
import type { AccountsService } from '../ledger/accounts.js';
import type { CategoriesService } from '../ledger/categories.js';

/** Optional feature composition; Ingestion retains ownership of persisted source data. */
export function createBundledPluginServices(options: {
  db: Kysely<DatabaseSchema>;
  spaces: SpacesService;
  transactions: TransactionsService;
  masterKey: Buffer;
  assets: AssetsService;
  accounts: AccountsService;
  categories: CategoriesService;
  cryptoSender?: CryptoSenderConfig | undefined;
  cryptoMarketData?: CoinGeckoConfig | undefined;
  integrations?: IntegrationSettings['registry'];
}) {
  const integrationProviders = options.integrations
    ? registerCryptoIntegrations(
        options.integrations,
        options.cryptoMarketData,
        options.cryptoSender,
      )
    : undefined;
  return {
    marketData:
      integrationProviders?.marketData() ??
      new CoinGeckoMarketDataProvider(options.cryptoMarketData),
    cryptoSender: createCryptoSenderCache(
      options.db,
      integrationProviders
        ? (tx, context) => integrationProviders.sender(tx, context)
        : createCryptoSenderResolver(options.cryptoSender),
    ),
    cryptoReview: createCryptoReviewService(options.db, options.masterKey, options),
    cryptoImport: createCryptoImportService(options.db, options.masterKey, options),
    cryptoConnections: createCryptoConnectionsService(
      options.db,
      options.masterKey,
      (wallet, credentials) => {
        if (wallet.provider === 'debank' && credentials.access_key)
          return new DeBankProvider(credentials.access_key);
        if (wallet.provider === 'ccxt' && wallet.exchange)
          return new CcxtProvider(wallet.exchange, credentials);
        throw new CryptoProviderFailure('crypto_provider_rejected');
      },
      (trx) =>
        catalogueCryptoMarket(
          trx,
          integrationProviders?.marketData(trx) ??
            new CoinGeckoMarketDataProvider(options.cryptoMarketData),
        ),
    ),
    bankCredentials: createBankCredentialsService(options.db, options.masterKey),
    bankConnections: createBankConnectionsService(options.db, options.masterKey),
    bankWorkflow: createBankWorkflowService(options.db, options.accounts),
    bankHistory: createBankHistoryService(options.db, options.masterKey, options),
  };
}
