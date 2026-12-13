import { Component, type ReactNode } from 'react';
import { defineMessages, IntlProvider, useIntl } from 'react-intl';
import { SOURCE_LOCALE } from './i18n/registry.js';
import styles from './styles/form.module.css';

export const recoveryMessages = defineMessages({
  loading: {
    defaultMessage: 'Loading…',
    description: 'Initial application catalog loading status.',
  },
  failed: {
    defaultMessage: 'This screen could not be opened.',
    description: 'Safe fallback when a screen fails to render, without exposing diagnostics.',
  },
  retry: {
    defaultMessage: 'Reload screen',
    description: 'Reload after an unexpected rendering failure.',
  },
  languageFailed: {
    defaultMessage: 'The language could not be loaded. Try again.',
    description: 'Catalog download failed; the previous interface language is retained.',
  },
});

export function RecoveryScreen({ loading = false }: { readonly loading?: boolean }): ReactNode {
  const intl = useIntl();
  return (
    <main className={styles['panel']}>
      <p role={loading ? 'status' : 'alert'}>
        {intl.formatMessage(loading ? recoveryMessages.loading : recoveryMessages.failed)}
      </p>
      {!loading && (
        <button
          type="button"
          className={styles['submit']}
          onClick={() => globalThis.location.reload()}
        >
          {intl.formatMessage(recoveryMessages.retry)}
        </button>
      )}
    </main>
  );
}

/** Rendering errors never expose server prose, financial payloads or stack traces. */
export class ScreenBoundary extends Component<
  { readonly children: ReactNode; readonly fallback?: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    return this.state.failed ? (this.props.fallback ?? <RecoveryScreen />) : this.props.children;
  }
}

/** Available even when the locale or appearance provider itself cannot initialize. */
export function RootRecovery(): ReactNode {
  return (
    <IntlProvider locale={SOURCE_LOCALE} defaultLocale={SOURCE_LOCALE}>
      <RecoveryScreen />
    </IntlProvider>
  );
}
