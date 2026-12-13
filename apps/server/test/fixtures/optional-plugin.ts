import type { InstalledPlugin } from '../../src/plugins/sdk.js';
export const optionalPlugin: InstalledPlugin = {
  manifest: {
    id: 'synthetic-paid',
    name: 'Synthetic paid plugin',
    description: '',
    version: '1.0.0',
    sdkVersion: 1,
    defaultEnabled: true,
    defaultRequiresPro: true,
  },
  source: 'local',
  setup(context) {
    const { http } = context;
    http.get('/status', { config: { bearerScopes: ['accounts:read'] } }, (request) =>
      Promise.resolve(context.principal(request)),
    );
  },
};
