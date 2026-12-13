import { OperatorRoute, AccountBillingSettings, SessionNavigation } from './edition/slots.js';
import { bundledApps } from './plugins/bundled.js';
import { PluginProvider } from './plugins/provider.js';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, type ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { Navigate, Route, Routes } from 'react-router';

import type { Space } from './api/generated/valtally.js';
import { useSession } from './auth/session.js';
import { LoginRoute } from './routes/login.js';
import { SpaceSwitcher } from './spaces/switcher.js';
import { problemMessage } from './auth/problems.js';
import { appearanceMessages } from './appearance/controls.js';
import { forgetSpaceSelection } from './spaces/selection.js';
import { ActiveSpaceContext, useCurrentSpace } from './spaces/current-space.js';
import styles from './styles/form.module.css';

// Fetch only code while the server revalidates the selected membership.
// A late Suspense fallback here would delay mounting all Overview queries.
function Workspace({ space, loading }: { space: Space | undefined; loading: ReactNode }) {
  const route = useQuery({
    queryKey: ['workspace-module'],
    queryFn: () => import('./routes/space.js'),
    staleTime: Infinity,
    // Onboarding and unavailable selections do not need this chunk.
    throwOnError: space !== undefined,
  });
  const SpaceRoute = route.data?.SpaceRoute;
  return SpaceRoute && space ? <SpaceRoute key={space.id} space={space} /> : loading;
}
const SettingsRoute = lazy(() =>
  import('./routes/settings.js').then((m) => ({ default: m.SettingsRoute })),
);
const OnboardingRoute = lazy(() =>
  import('./routes/onboarding.js').then((m) => ({ default: m.OnboardingRoute })),
);
const ExchangeRatesRoute = lazy(() =>
  import('./routes/exchange-rates.js').then((m) => ({ default: m.ExchangeRatesRoute })),
);
const IntegrationSettingsRoute = lazy(() =>
  import('./plugins/integrations/settings.js').then((m) => ({
    default: m.IntegrationSettingsRoute,
  })),
);
const McpAuthorizationRoute = lazy(() =>
  import('./routes/mcp-authorization.js').then((m) => ({ default: m.McpAuthorizationRoute })),
);
const InvitationsRoute = lazy(() =>
  import('./spaces/invitations.js').then((m) => ({ default: m.InvitationsRoute })),
);
const SetupRoute = lazy(() => import('./routes/setup.js').then((m) => ({ default: m.SetupRoute })));

const messages = defineMessages({
  bankConnections: {
    defaultMessage: 'Bank connections',
    description: 'Heading retained when the banking module is unavailable.',
  },
  loading: {
    defaultMessage: 'Loading…',
    description: 'Shown while the interface establishes the current session state.',
  },
  unavailable: {
    defaultMessage: 'Cannot reach Valtally. Try again shortly.',
    description: 'Shown when the session state cannot be read from the server at all.',
  },
});

/**
 * Which screen applies is decided by the server's session state and by whether a space
 * exists, never by what the browser remembers: the routes below are a view of that
 * state, not a substitute for an authorization check, which every request receives on
 * its own.
 */
export function App(): ReactNode {
  const intl = useIntl();
  const session = useSession();
  const authenticated = session.data?.data.authenticated === true;
  const current = useCurrentSpace(authenticated);

  if (session.isPending) {
    return (
      <div className={styles['page']}>
        <p role="status">{intl.formatMessage(messages.loading)}</p>
      </div>
    );
  }

  if (session.data === undefined) {
    return (
      <div className={styles['page']}>
        <p role="alert">{intl.formatMessage(messages.unavailable)}</p>
      </div>
    );
  }

  const { setup_required: setupRequired, read_only: readOnly } = session.data.data;

  const loading = (
    <div className={styles['page']}>
      <p role="status">{intl.formatMessage(messages.loading)}</p>
    </div>
  );

  const unavailableSpace =
    current.state === 'unavailable' ? (
      <div className={styles['page']}>
        <p role="alert">{intl.formatMessage(problemMessage('not_found'))}</p>
        <SpaceSwitcher unavailableId={current.spaceId} />
        <a href="/" onClick={() => forgetSpaceSelection(session.data?.data.user?.id)}>
          {intl.formatMessage(appearanceMessages.home)}
        </a>
      </div>
    ) : null;

  const signedIn = (): ReactNode => {
    if (current.state === 'pending') {
      return <Workspace space={undefined} loading={loading} />;
    }
    if (current.state === 'unavailable') return unavailableSpace;
    if (current.state === 'failed') {
      return (
        <div className={styles['page']}>
          <p role="alert">{intl.formatMessage(messages.unavailable)}</p>
        </div>
      );
    }
    // No space yet is what sends the owner into onboarding, which is the only place one
    // is created. Once one exists there is no route that offers to create another.
    return current.state === 'empty' ? (
      readOnly ? (
        <p role="alert">{intl.formatMessage(messages.unavailable)}</p>
      ) : (
        <OnboardingRoute />
      )
    ) : (
      <Workspace space={current.space} loading={loading} />
    );
  };

  /**
   * Settings needs a space, and whether one exists is not known on the first render of a
   * fresh page load. Waiting is the difference between opening the settings and being
   * bounced off them by a question that had not been answered yet.
   */
  const settings = (bank = false, callback = false, rates = false, crypto = false): ReactNode => {
    if (!authenticated) {
      return <Navigate to="/" replace />;
    }
    if (current.state === 'pending') {
      return loading;
    }
    if (current.state === 'unavailable') return unavailableSpace;
    if (current.state === 'failed') {
      return (
        <div className={styles['page']}>
          <p role="alert">{intl.formatMessage(messages.unavailable)}</p>
        </div>
      );
    }
    return current.state === 'empty' ? (
      <Navigate to="/" replace />
    ) : rates ? (
      <ExchangeRatesRoute space={current.space} />
    ) : bank || crypto ? (
      <IntegrationSettingsRoute
        key={current.space.id}
        space={current.space}
        {...(crypto ? { initialSection: 'crypto' as const } : {})}
        callback={callback}
      />
    ) : (
      <SettingsRoute key={current.space.id} space={current.space} tag={current.tag} />
    );
  };

  const routes = (
    <PluginProvider
      key={session.data.data.user?.id ?? 'anonymous'}
      actorId={authenticated ? session.data.data.user?.id : undefined}
      readOnly={readOnly === true}
    >
      {!readOnly ? (
        <SessionNavigation
          authenticated={authenticated}
          space={current.state === 'ready' ? current.space : null}
        />
      ) : null}
      {readOnly ? (
        <Routes>
          <Route path="/" element={signedIn()} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      ) : (
        <Routes>
          <Route
            path="/mcp/authorize"
            element={
              session.data.data.identity_provider ? (
                <Navigate to="/" replace />
              ) : authenticated ? (
                <McpAuthorizationRoute />
              ) : (
                <LoginRoute />
              )
            }
          />
          <Route
            path="/invitations"
            element={authenticated ? <InvitationsRoute /> : <LoginRoute returnTo="/invitations" />}
          />
          <Route
            path="/setup"
            element={setupRequired ? <SetupRoute /> : <Navigate to="/" replace />}
          />
          <Route
            path="/login"
            element={
              setupRequired ? (
                <Navigate to="/setup" replace />
              ) : authenticated ? (
                <Navigate to="/" replace />
              ) : (
                <LoginRoute />
              )
            }
          />
          <Route
            path="/operator"
            element={
              authenticated ? (
                <OperatorRoute key={session.data.data.user?.id} />
              ) : (
                <Navigate to="/login" replace />
              )
            }
          />
          <Route
            path="/plugins/server-integrations"
            element={
              authenticated ? (
                <Suspense fallback={loading}>
                  <bundledApps.integrations.Workspace />
                </Suspense>
              ) : (
                <Navigate to="/login" replace />
              )
            }
          />
          <Route
            path="/account/billing"
            element={
              authenticated ? (
                <AccountBillingSettings />
              ) : (
                <LoginRoute returnTo="/account/billing" />
              )
            }
          />
          <Route path="/settings" element={settings()} />
          <Route path="/settings/exchange-rates" element={settings(false, false, true)} />
          <Route path="/settings/integrations" element={settings(true)} />
          <Route
            path="/settings/crypto-connections"
            element={settings(false, false, false, true)}
          />
          <Route path="/settings/bank-connections" element={settings(true)} />
          <Route path="/bank-connections/callback" element={settings(true, true)} />
          <Route
            path="*"
            element={
              setupRequired ? (
                <Navigate to="/setup" replace />
              ) : authenticated ? (
                signedIn()
              ) : (
                <Navigate to="/login" replace />
              )
            }
          />
        </Routes>
      )}
    </PluginProvider>
  );
  return (
    <ActiveSpaceContext.Provider value={current.state === 'ready' ? current.space : undefined}>
      <Suspense fallback={loading}>{routes}</Suspense>
    </ActiveSpaceContext.Provider>
  );
}
