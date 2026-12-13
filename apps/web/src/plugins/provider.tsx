import { createContext, useContext, Suspense, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useIntl } from 'react-intl';
import { Link } from 'react-router';
import {
  listAccountPlugins,
  type ListAccountPlugins200PluginsItem,
} from '../api/generated/valtally.js';

import { pluginMessages } from './messages.js';
import { demoPlugins } from './bundled.js';
export { pluginMessages };
interface PluginContext {
  readonly actorId?: string | undefined;
  readonly plugins: readonly ListAccountPlugins200PluginsItem[];
  readonly ready: boolean;
  readonly failed: boolean;
  refresh(): Promise<unknown>;
}
const context = createContext<PluginContext>({
  plugins: [],
  ready: false,
  failed: false,
  refresh: async () => {},
});

export function PluginProvider({
  actorId,
  readOnly = false,
  children,
}: {
  actorId: string | undefined;
  readOnly?: boolean;
  children: ReactNode;
}) {
  const query = useQuery({
    queryKey: ['account-plugins', actorId],
    queryFn: () => listAccountPlugins(),
    enabled: actorId !== undefined,
    refetchOnWindowFocus: true,
    refetchInterval: 15000,
  });
  return (
    <context.Provider
      value={{
        actorId,
        plugins:
          actorId && query.data?.status === 200
            ? query.data.data.plugins.filter((plugin) =>
                plugin.source === 'bundled'
                  ? !readOnly || demoPlugins.has(plugin.id)
                  : !readOnly && !query.isError && query.isFetchedAfterMount,
              )
            : [],
        ready: query.data?.status === 200,
        failed: query.isError,
        refresh: query.refetch,
      }}
    >
      {children}
    </context.Provider>
  );
}
export const usePlugins = () => useContext(context);
export function usePluginEnabled(id: string) {
  return usePlugins().plugins.some(
    (plugin) => plugin.id === id && plugin.enabled && plugin.available,
  );
}
export function PluginBoundary({
  id,
  children,
  fallbackShell,
}: {
  id: string;
  children: ReactNode;
  fallbackShell?: (content: ReactNode) => ReactNode;
}) {
  const plugins = usePlugins();
  const intl = useIntl();
  const wrap = (content: ReactNode) => (fallbackShell ? fallbackShell(content) : content);
  const failure = (
    <div role="alert">
      {intl.formatMessage(pluginMessages.failed)}
      {
        // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Language-neutral layout spacing or separator.
        ' '
      }
      <button type="button" onClick={() => void plugins.refresh()}>
        {intl.formatMessage(pluginMessages.retry)}
      </button>
    </div>
  );
  if (!plugins.ready)
    return wrap(
      plugins.failed ? failure : <p role="status">{intl.formatMessage(pluginMessages.loading)}</p>,
    );
  if (!plugins.plugins.some((plugin) => plugin.id === id && plugin.enabled && plugin.available))
    return wrap(
      <div>
        <p>
          {intl.formatMessage(
            plugins.plugins.find((plugin) => plugin.id === id)?.access_reason === 'restricted'
              ? pluginMessages.restricted
              : pluginMessages.disabled,
          )}
        </p>
        <Link to="/settings#plugins">{intl.formatMessage(pluginMessages.settings)}</Link>
      </div>,
    );
  return (
    <>
      {plugins.failed ? failure : null}
      <Suspense fallback={<p role="status">{intl.formatMessage(pluginMessages.loading)}</p>}>
        {children}
      </Suspense>
    </>
  );
}
