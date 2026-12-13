import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { spaceQueryKey } from '../../api/space-cache.js';
import { useBankReview } from './review-summary.js';

const activation = vi.hoisted(() => ({ enabled: true }));
vi.mock('../provider.js', () => ({ usePluginEnabled: () => activation.enabled }));

it('hides cached bank information immediately when activation is disabled', () => {
  const client = new QueryClient();
  client.setQueryData(spaceQueryKey('synthetic-space', 'bank-review'), [{ id: 'synthetic-bank' }]);
  function Summary() {
    return createElement(
      'output',
      null,
      JSON.stringify(useBankReview('synthetic-space').data ?? null),
    );
  }
  const render = () =>
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Summary)));
  try {
    activation.enabled = true;
    expect(render()).toContain('synthetic-bank');
    activation.enabled = false;
    expect(render()).not.toContain('synthetic-bank');
    expect(client.getQueryData(spaceQueryKey('synthetic-space', 'bank-review'))).toBeDefined();
  } finally {
    client.clear();
    activation.enabled = true;
  }
});
