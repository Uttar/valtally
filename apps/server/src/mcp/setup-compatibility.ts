import type { McpIdentityProvider } from '../../identity-provider.js';

type HostedSetup = Pick<McpIdentityProvider, 'clients' | 'callbackPort' | 'toolProfile'>;

/** Deprecated v1 fallback for installed adapters with the original fixed clients. */
export function compatibleMcpSetup(setup?: HostedSetup): HostedSetup | undefined {
  if (
    setup?.callbackPort === undefined &&
    setup?.clients.length === 3 &&
    ['valtally-chatgpt', 'valtally-claude', 'valtally-cli'].every((id) =>
      setup.clients.some((client) => client.id === id),
    )
  )
    return { ...setup, callbackPort: 53682 };
  return setup;
}
