import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { FormattedMessage, IntlProvider } from 'react-intl';
import { useNavigate } from 'react-router';
import { RecoveryScreen, recoveryMessages } from '../recovery.js';
import {
  getGetPreferencesQueryKey,
  useGetPreferences,
  useGetSession,
} from '../api/generated/valtally.js';
import { readDeviceLocale, rememberDeviceLocale } from './device.js';
import {
  SOURCE_LOCALE,
  localeEntry,
  type LocaleDirection,
  type MessageCatalog,
} from './registry.js';
import { matchSupportedLocale, resolveLocale } from './resolve.js';

/**
 * Which language the interface is in, and how to change it.
 *
 * The catalog for the resolved locale is fetched before it is applied, so a switch never
 * shows a screen half-translated, and the component tree is never unmounted to do it —
 * which is what lets a half-filled form survive someone changing the language.
 */

export interface LocaleChoice {
  readonly locale: string;
  readonly direction: LocaleDirection;
  /**
   * Remembers the choice on this device, and on the account when one is signed in.
   * Declared as a property rather than a method, because callers destructure it and a
   * method signature would carry a `this` nobody binds.
   */
  readonly choose: (tag: string) => void;
}

const LocaleContext = createContext<LocaleChoice | undefined>(undefined);

export function useLocaleChoice(): LocaleChoice {
  const choice = useContext(LocaleContext);
  if (choice === undefined) {
    throw new Error('the interface language is only available inside the locale provider');
  }
  return choice;
}

/** An explicit `?locale=` request, read once: it names this page load, not this URL. */
function requestedLocale(): string | null {
  return new URLSearchParams(globalThis.location.search).get('locale');
}

interface Applied {
  readonly locale: string;
  readonly messages: MessageCatalog;
}

export function LocaleProvider({ children }: { readonly children: ReactNode }): ReactNode {
  const navigate = useNavigate();
  const [requested, setRequested] = useState(requestedLocale);
  const [device, setDevice] = useState(readDeviceLocale);
  const [catalogFailure, setCatalogFailure] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [applied, setApplied] = useState<Applied | undefined>(undefined);

  const session = useGetSession();
  const authenticated = session.data?.data.authenticated === true;
  const preferences = useGetPreferences({ query: { enabled: authenticated } });
  // The generated envelope is a union of the success and failure shapes, so the status
  // is what narrows it. A failure never reaches here — the client throws — but the type
  // is honest that it could.
  const account =
    preferences.data?.status === 200 ? (preferences.data.data.ui_locale ?? null) : null;

  const resolved = resolveLocale({
    requested,
    account,
    device,
    browser: globalThis.navigator.languages,
  });

  // An explicit request is honoured for this page load and remembered, so signing out or
  // following a link does not silently drop back to another language.
  useEffect(() => {
    const matched = matchSupportedLocale(requested);
    if (matched !== undefined) {
      rememberDeviceLocale(matched);
    }
  }, [requested]);

  useEffect(() => {
    const entry = localeEntry(resolved);
    if (entry === undefined) {
      return undefined;
    }
    let current = true;
    setCatalogFailure(false);
    void entry
      .loadCatalog()
      .then((messages) => {
        if (current) {
          // Applied together, so the locale and the messages can never disagree.
          setApplied({ locale: entry.tag, messages });
        }
      })
      .catch(() => {
        if (current) setCatalogFailure(true);
      });
    return () => {
      current = false;
    };
  }, [resolved, catalogAttempt]);

  const direction = localeEntry(applied?.locale ?? SOURCE_LOCALE)?.direction ?? 'ltr';

  useEffect(() => {
    if (applied !== undefined) {
      document.documentElement.lang = applied.locale;
      document.documentElement.dir = direction;
    }
  }, [applied, direction]);

  // Only before the very first catalog arrives. A later switch keeps rendering the
  // language already on screen until the next one is ready.
  if (applied === undefined) {
    return (
      <IntlProvider locale={SOURCE_LOCALE} defaultLocale={SOURCE_LOCALE}>
        <RecoveryScreen loading={!catalogFailure} />
      </IntlProvider>
    );
  }

  const choose = (tag: string): void => {
    const matched = matchSupportedLocale(tag);
    if (matched === undefined) {
      return;
    }
    setRequested(null);
    rememberDeviceLocale(matched);
    setDevice(matched);
    const url = new URL(globalThis.location.href);
    if (url.searchParams.has('locale')) {
      url.searchParams.delete('locale');
      void navigate(
        { pathname: url.pathname, search: url.search, hash: url.hash },
        { replace: true, preventScrollReset: true },
      );
    }
  };

  return (
    <LocaleContext.Provider value={{ locale: applied.locale, direction, choose }}>
      <IntlProvider
        locale={applied.locale}
        defaultLocale={SOURCE_LOCALE}
        messages={applied.messages}
      >
        {catalogFailure && (
          <div role="alert">
            <FormattedMessage {...recoveryMessages.languageFailed} />
            <button type="button" onClick={() => setCatalogAttempt((attempt) => attempt + 1)}>
              <FormattedMessage {...recoveryMessages.retry} />
            </button>
          </div>
        )}
        {children}
      </IntlProvider>
    </LocaleContext.Provider>
  );
}

export { getGetPreferencesQueryKey };
