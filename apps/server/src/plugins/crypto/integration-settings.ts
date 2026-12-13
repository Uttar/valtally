import type { IntegrationContext, IntegrationSettings } from '../../access/integration-settings.js';
import {
  CoinGeckoMarketDataProvider,
  type CoinGeckoConfig,
} from '../../ingestion/crypto/coingecko.js';
import {
  createCryptoSenderResolver,
  type CryptoSenderConfig,
  type SenderLookup,
} from '../../ingestion/crypto/sender.js';
import type { CryptoMarketDataProvider, CryptoTransaction } from '../../ingestion/crypto/model.js';
import { CryptoProviderFailure } from '../../ingestion/crypto/provider.js';

export function registerCryptoIntegrations(
  registry: IntegrationSettings['registry'],
  market?: CoinGeckoConfig,
  sender?: CryptoSenderConfig,
) {
  const keyField = {
    key: 'api_key',
    label: { en: 'API key', ru: 'API-ключ', fr: 'Clé API' },
    secret: true,
    required: true,
  };
  const validate = (values: Readonly<Record<string, string>>) => {
    if (!/^[\x21-\x7e]{1,512}$/.test(values['api_key'] ?? ''))
      return Promise.reject(new Error('invalid_api_key'));

    return Promise.resolve();
  };
  const coingecko = registry.register({
    id: 'coingecko',
    name: { en: 'CoinGecko', ru: 'CoinGecko', fr: 'CoinGecko' },
    fields: [
      keyField,
      {
        key: 'plan',
        label: { en: 'Plan', ru: 'Тариф', fr: 'Offre' },
        secret: false,
        required: true,
        options: ['demo', 'pro'],
      },
    ],
    environment: () =>
      Promise.resolve(
        market?.apiKey ? { api_key: market.apiKey, plan: market.plan ?? 'demo' } : null,
      ),
    validate,
  });
  const trongrid = registry.register({
    id: 'trongrid',
    name: { en: 'TronGrid', ru: 'TronGrid', fr: 'TronGrid' },
    fields: [keyField],
    environment: () => Promise.resolve(sender?.tronApiKey ? { api_key: sender.tronApiKey } : null),
    validate,
  });
  const helius = registry.register({
    id: 'helius',
    name: { en: 'Helius (Solana)', ru: 'Helius (Solana)', fr: 'Helius (Solana)' },
    fields: [keyField],
    environment: () =>
      Promise.resolve(sender?.solanaApiKey ? { api_key: sender.solanaApiKey } : null),
    validate,
  });
  let cached: { revision: number; provider: CoinGeckoMarketDataProvider } | undefined;
  async function marketProvider(context?: IntegrationContext) {
    const current = await coingecko(context);
    if (!current.values) {
      cached = undefined;
      throw new CryptoProviderFailure('crypto_provider_unavailable');
    }
    if (!cached || cached.revision !== current.version)
      cached = {
        revision: current.version,
        provider: new CoinGeckoMarketDataProvider({
          ...market,
          plan: current.values['plan'] as 'demo' | 'pro',
          apiKey: current.values['api_key']!,
        }),
      };
    return cached.provider;
  }
  const marketData = (context?: IntegrationContext): CryptoMarketDataProvider => ({
    id: 'coingecko',
    resolveAssets: async (...args) => (await marketProvider(context)).resolveAssets(...args),
    currentPrices: async (...args) => (await marketProvider(context)).currentPrices(...args),
    historicalPrices: async (...args) => (await marketProvider(context)).historicalPrices(...args),
  });
  return {
    marketData,
    async sender(tx: CryptoTransaction, context?: IntegrationContext): Promise<SenderLookup> {
      const network = (tx.network ?? '').toUpperCase();
      const chain = ['TRC20', 'TRX', 'TRON'].includes(network)
        ? 'tron'
        : ['SOL', 'SOLANA'].includes(network)
          ? 'solana'
          : null;
      if (!chain) return createCryptoSenderResolver()(tx);
      try {
        const current = await (chain === 'tron' ? trongrid(context) : helius(context));
        if (current.mode === 'disabled')
          return { status: 'unavailable', sender: null, network: chain };
        const key = current.values?.['api_key'];
        return createCryptoSenderResolver(
          key ? (chain === 'tron' ? { tronApiKey: key } : { solanaApiKey: key }) : {},
        )(tx);
      } catch {
        return { status: 'unavailable', sender: null, network: chain };
      }
    },
  };
}
