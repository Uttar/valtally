import {
  bundledApps,
  workspaceViews,
  type WorkspaceView,
  pluginLabel,
} from '../plugins/bundled.js';
import { appLink, localApps } from '../plugins/contributions.js';
import { usePlugins } from '../plugins/provider.js';
import { useDemoReadOnly } from '../auth/session.js';
import { useAppearance } from '../appearance/provider.js';
import { useEffect, useRef, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router';
import { defineMessage, useIntl } from 'react-intl';
import { appearanceMessages, NavigationIcon } from '../appearance/controls.js';
import styles from '../appearance/shell.module.css';
import { messages } from './workspace-messages.js';
const moreMessage = defineMessage({
  defaultMessage: 'More',
  description: 'Open the remaining mobile navigation destinations.',
});

/** Shared destinations keep management and settings inside the same application. */
export function WorkspaceNavigation({
  active,
  onNavigate,
  accountsRef,
}: {
  readonly active:
    | 'home'
    | 'journal'
    | 'accounts'
    | WorkspaceView
    | `plugin:${string}`
    | 'integrations'
    | 'settings';
  readonly onNavigate?: (section: 'home' | 'journal' | 'accounts' | WorkspaceView) => void;
  readonly accountsRef?: Ref<HTMLButtonElement>;
}): ReactNode {
  const intl = useIntl();
  const more = useRef<HTMLDetailsElement>(null);
  const { mobile } = useAppearance();
  const readOnly = useDemoReadOnly();
  const { plugins } = usePlugins();
  const enabled = new Set(
    plugins
      .filter((item) => item.enabled && item.available && item.source === 'bundled')
      .map(({ id }) => id),
  );
  useEffect(() => {
    if (more.current) more.current.open = false;
  }, [active]);
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !more.current?.contains(event.target) && more.current)
        more.current.open = false;
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  const destinations = [
    { key: 'home', to: '/?view=home', message: appearanceMessages.home },
    { key: 'journal', to: '/', message: messages.journal },
    { key: 'accounts', to: '/?view=accounts', message: messages.accounts },
    ...workspaceViews
      .filter((key) => enabled.has(bundledApps[key].id) || active === key)
      .map((key) => ({ key, to: `/?view=${key}`, message: bundledApps[key].title })),
    ...(!readOnly
      ? localApps(plugins, 'navigation').map((plugin) => ({
          key: `plugin:${plugin.id}` as const,
          to: appLink(plugin.id),
          name: pluginLabel(plugin, intl).name,
        }))
      : []),
    {
      key: 'integrations',
      to: '/plugins/server-integrations',
      message: bundledApps.integrations.title,
    },
    { key: 'settings', to: '/settings', message: appearanceMessages.settings },
  ] as const;
  const visible = destinations
    .filter(({ key }) => !readOnly || (key !== 'settings' && key !== 'integrations'))
    .filter(({ key }) => key !== 'integrations' || enabled.has(bundledApps.integrations.id));
  const render = (destination: (typeof destinations)[number]) => {
    if ('name' in destination)
      return (
        <Link
          key={destination.key}
          to={destination.to}
          aria-current={active === destination.key ? 'page' : undefined}
          onClick={() => {
            if (more.current) more.current.open = false;
          }}
        >
          <NavigationIcon name="plugin" />
          <bdi title={destination.name}>{destination.name}</bdi>
        </Link>
      );
    const { key, to, message } = destination;
    const content = (
      <>
        <NavigationIcon name={key} />
        {intl.formatMessage(message)}
      </>
    );
    const closeMore = () => {
      if (more.current) more.current.open = false;
    };
    return onNavigate && key !== 'settings' && key !== 'integrations' ? (
      <button
        key={key}
        type="button"
        ref={key === 'accounts' ? accountsRef : undefined}
        aria-current={active === key ? 'page' : undefined}
        onClick={() => {
          closeMore();
          onNavigate(key);
        }}
      >
        {content}
      </button>
    ) : (
      <Link
        key={key}
        to={to}
        aria-current={active === key ? 'page' : undefined}
        onClick={closeMore}
      >
        {content}
      </Link>
    );
  };
  return (
    <nav
      className={styles['navigation']}
      aria-label={intl.formatMessage(appearanceMessages.navigation)}
    >
      {(mobile ? visible.slice(0, 3) : visible).map(render)}
      {mobile ? (
        <details
          ref={more}
          className={styles['moreNavigation']}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}
        >
          <summary data-active={visible.slice(3).some((destination) => destination.key === active)}>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="5" cy="12" r="2" />
              <circle cx="12" cy="12" r="2" />
              <circle cx="19" cy="12" r="2" />
            </svg>
            {intl.formatMessage(moreMessage)}
          </summary>
          <div className={styles['morePanel']}>{visible.slice(3).map(render)}</div>
        </details>
      ) : null}
    </nav>
  );
}
