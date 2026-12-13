import { pluginLabel } from './bundled.js';
import { appLink } from './contributions.js';
import styles from '../styles/form.module.css';
import { usePluginSwitch } from './switch.js';
import { useIntl } from 'react-intl';
import { Link } from 'react-router';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from '../routes/credential-form.js';
import { pluginMessages, usePlugins } from './provider.js';

export function PluginSettings() {
  const intl = useIntl();
  const plugins = usePlugins();
  const { busy, error, saved, toggle } = usePluginSwitch();
  return (
    <div id="plugins">
      {plugins.failed ? (
        <p role="alert">
          {intl.formatMessage(pluginMessages.failed)}
          {
            // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Language-neutral layout spacing or separator.
            ' '
          }
          <button type="button" onClick={() => void plugins.refresh()}>
            {intl.formatMessage(pluginMessages.retry)}
          </button>
        </p>
      ) : !plugins.ready ? (
        <p role="status">{intl.formatMessage(pluginMessages.loading)}</p>
      ) : null}
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
      {saved ? <p role="status">{intl.formatMessage(pluginMessages.saved)}</p> : null}
      {plugins.plugins.map((plugin) => {
        const label = pluginLabel(plugin, intl);
        return (
          <div key={plugin.id} className={styles['preferenceItem']}>
            <label className={styles['preferenceChoice']}>
              <input
                type="checkbox"
                checked={plugin.enabled}
                disabled={busy || !plugin.available}
                onChange={(event) => void toggle(plugin, event.target.checked)}
              />
              {
                // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Language-neutral layout spacing or separator.
                ' '
              }
              <bdi>{label.name}</bdi>
            </label>
            <p>
              <bdi>{label.description}</bdi>
            </p>
            {plugin.access_reason === 'restricted' ? (
              <p>{intl.formatMessage(pluginMessages.restricted)}</p>
            ) : null}
            {plugin.access_reason === 'pro_required' ? (
              <Link to="/settings#subscription">
                {intl.formatMessage(pluginMessages.proRequired)}
              </Link>
            ) : null}
            {plugin.enabled && plugin.id === 'server-integrations' ? (
              <Link to="/plugins/server-integrations">
                {intl.formatMessage(pluginMessages.open)}
              </Link>
            ) : plugin.enabled && plugin.app_url ? (
              <Link to={appLink(plugin.id)}>{intl.formatMessage(pluginMessages.open)}</Link>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
