import { Suspense, useState, useEffect, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { useDemoReadOnly, problemCodeOf } from '../auth/session.js';
import { problemMessage } from '../auth/problems.js';
import { FormAlert } from '../routes/credential-form.js';
import { PluginBoundary, pluginMessages, usePlugins } from './provider.js';
import { usePluginSwitch } from './switch.js';
import { bundledApps } from './bundled.js';

/** The enclosing session and SpaceRoute are keyed by actor and space.
 * Keep an opened form's exact replay state in memory until its route closes.
 * Never use this for local scripts, which must be disposed on deactivation. */
export function DraftPluginBoundary({
  id,
  visible = true,
  children,
}: {
  id: typeof bundledApps.property.id | typeof bundledApps.imports.id;
  visible?: boolean;
  children: (active: boolean) => ReactNode;
}) {
  const inventory = usePlugins();
  const intl = useIntl();
  const demo = useDemoReadOnly();
  const { busy, error, toggle } = usePluginSwitch();
  const plugin = inventory.plugins.find((item) => item.source === 'bundled' && item.id === id);
  const enabled = !!plugin?.enabled && plugin.available;
  const [opened, setOpened] = useState(false);
  const active = enabled && visible;
  useEffect(() => {
    if (active) setOpened(true);
  }, [active]);
  return (
    <>
      {visible && !enabled ? (
        opened && !demo && plugin?.available ? (
          <div>
            <p role="status">{intl.formatMessage(pluginMessages.paused)}</p>
            {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
            <button type="button" disabled={busy} onClick={() => void toggle(plugin, true)}>
              {intl.formatMessage(pluginMessages.resume)}
            </button>
          </div>
        ) : (
          <PluginBoundary id={id}>{null}</PluginBoundary>
        )
      ) : null}
      {opened || active ? (
        <div hidden={!active} inert={!active}>
          <Suspense fallback={<p role="status">{intl.formatMessage(pluginMessages.loading)}</p>}>
            {children(active)}
          </Suspense>
        </div>
      ) : null}
    </>
  );
}
