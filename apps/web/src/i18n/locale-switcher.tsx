import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, type ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';

import {
  getGetPreferencesQueryKey,
  getUpdatePreferencesMutationOptions,
  useGetPreferences,
  useGetSession,
  useUpdatePreferences,
  type UpdatePreferencesBody,
} from '../api/generated/valtally.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import styles from '../styles/form.module.css';
import { useLocaleChoice } from './provider.js';
import { localeEntry, productionLocales } from './registry.js';

const preferenceWrites = { mutationKey: getUpdatePreferencesMutationOptions().mutationKey! };

/**
 * Choosing the interface language.
 *
 * A native select, because a single choice from a short list is exactly what one is, and
 * the browser already announces it, operates it from the keyboard, and draws its focus
 * ring. It precedes authentication/setup fields and lives in General settings once the
 * workspace is available.
 *
 * Only production locales are offered. A development pseudolocale is reachable through
 * an explicit request and, when one is active, appears here as the current selection so
 * the control still describes what is on screen.
 */

const messages = defineMessages({
  label: {
    defaultMessage: 'Language',
    description: 'Label of the control that changes the interface language.',
  },
});

type AccountLocale = NonNullable<UpdatePreferencesBody['ui_locale']>;

export function LocaleSwitcher(): ReactNode {
  const intl = useIntl();
  const id = useId();
  const { locale, choose } = useLocaleChoice();
  const queryClient = useQueryClient();

  const session = useGetSession();
  const authenticated = session.data?.data.authenticated === true;
  const preferences = useGetPreferences({ query: { enabled: authenticated } });
  const updatePreferences = useUpdatePreferences();
  const pendingWrites = useIsMutating(preferenceWrites);
  const writing = useRef(false);

  const offered = productionLocales();
  const active = localeEntry(locale);
  const options =
    active === undefined || offered.some((entry) => entry.tag === locale)
      ? offered
      : [...offered, active];

  const tag = preferences.data?.status === 200 ? preferences.data.headers.get('etag') : null;
  const accountReady =
    preferences.isSuccess && !preferences.isFetching && !preferences.isError && tag !== null;

  const change = (chosen: string): void => {
    if (!authenticated) {
      choose(chosen);
      return;
    }
    if (!accountReady || writing.current || queryClient.isMutating(preferenceWrites) > 0) {
      return;
    }
    writing.current = true;
    // Production locales are exactly the locales an account may be set to, which
    // `contract.test.ts` holds the registry and the committed contract to.
    updatePreferences.mutate(
      { data: { ui_locale: chosen as AccountLocale }, headers: { 'if-match': tag } },
      {
        onSuccess: (updated) => {
          if (updated.status === 200) {
            queryClient.setQueryData(getGetPreferencesQueryKey(), updated);
            choose(chosen);
          }
        },
        onSettled: () => {
          void queryClient
            .invalidateQueries({ queryKey: getGetPreferencesQueryKey() })
            .finally(() => {
              writing.current = false;
            });
        },
      },
    );
  };

  const failure = preferences.isError
    ? problemMessage(problemCodeOf(preferences.error))
    : updatePreferences.isError
      ? problemMessage(problemCodeOf(updatePreferences.error))
      : undefined;

  return (
    <>
      <div className={styles['switcher']}>
        <label className={styles['switcherLabel']} htmlFor={id}>
          {intl.formatMessage(messages.label)}
        </label>
        <select
          className={styles['switcherSelect']}
          disabled={authenticated && (!accountReady || pendingWrites > 0)}
          id={id}
          name="locale"
          value={locale}
          onChange={(event) => {
            change(event.target.value);
          }}
        >
          {options.map((entry) => (
            <option key={entry.tag} value={entry.tag}>
              {entry.nativeName}
            </option>
          ))}
        </select>
      </div>
      {failure === undefined ? null : (
        <p className={styles['alert']} role="alert">
          {intl.formatMessage(failure)}
        </p>
      )}
    </>
  );
}
