import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { belongsToSpace, refreshSpaceQueries, spaceQueryKey } from './space-cache.js';

describe('space cache ownership', () => {
  it('refreshes all owned surfaces without matching incidental text or another tenant', async () => {
    const client = new QueryClient();
    const owned = [
      'calendar',
      'wallet-balances',
      'account-group-summary',
      'household',
      'valuation',
      'bank-review',
      'bank-mapping-accounts',
      'account-inventory',
      'wallet-catalog',
      'wallet-references',
    ].map((family) => spaceQueryKey('a', family));
    owned.forEach((key) => client.setQueryData(key, { synthetic: true }));
    const generated = ['/api/v1/spaces/a/journal', { limit: '50' }];
    client.setQueryData(generated, { synthetic: true });
    const others = [
      spaceQueryKey('b', 'calendar', 'a'),
      ['/api/v1/spaces/ab/journal'],
      ['entry-last-account', 'actor', 'a'],
    ];
    others.forEach((key) => client.setQueryData(key, { synthetic: true }));
    await refreshSpaceQueries(client, 'a');
    for (const key of [...owned, generated])
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    for (const key of others) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    expect(belongsToSpace('a')({ queryKey: ['/api/v1/spaces/a'] })).toBe(true);
    client.clear();
  });
});
