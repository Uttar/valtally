import { AccountDeletionSettings } from '../auth/account-deletion.js';
import { integrationMessages } from '../plugins/integrations/messages.js';
import { JournalExportSettings, journalExportMessages } from './journal-export.js';
import { SectionNavigation } from './section-navigation.js';
import { SpaceSharing } from '../spaces/sharing.js';
import { BillingSettings } from '../edition/slots.js';
import { OperatorLink } from '../edition/slots.js';
import { IdentitySettings } from '../auth/identity.js';
import { HistoricalRatesSettings } from './historical-rates.js';
import { PluginSettings } from '../plugins/settings.js';
import { usePluginEnabled } from '../plugins/provider.js';
import { rateMessages } from './exchange-rates.js';
import { Link, useLocation } from 'react-router';
import { PrimaryCurrencySettings } from './primary-currency.js';
import { FeaturePreferences } from './feature-preferences.js';
import { ItemizationPreference } from './transaction-items.js';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';

import {
  getGetSpaceQueryKey,
  getGetSpaceQueryOptions,
  getListSpacesQueryKey,
  useUpdateSpaceSettings,
  type Space,
  type UpdateSpaceSettingsBody,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf, rejectedFields } from '../auth/session.js';
import { productionLocales } from '../i18n/registry.js';
import { timeZoneChoices } from '../spaces/choices.js';
import styles from '../styles/form.module.css';
import settings from './settings.module.css';
import { ChoiceField, FormAlert, SubmitButton } from './credential-form.js';
import { WorkspaceNavigation } from './workspace-navigation.js';
import { SignedInPanel } from './signed-in.js';
import { PageHeading } from './page-heading.js';
import { AppearanceControls } from '../appearance/controls.js';
import { LocaleSwitcher } from '../i18n/locale-switcher.js';
import { AiConnections } from './ai-connections.js';
import { PersonalAccessTokens } from './personal-access-tokens.js';
import { applicationBuild } from '../build-info.js';

/**
 * Changing a space's settings.
 *
 * Currency, locale and timezone remain independent. Changing reporting currency
 * changes valuation and display, never the original ledger amounts.
 *
 * Every change states the precondition the server issued, so a settings screen left open
 * in another tab cannot quietly overwrite a newer one.
 */

const messages = defineMessages({
  about: {
    defaultMessage: 'About the application',
    description: 'Settings card with UI build information.',
  },
  version: {
    defaultMessage: 'Application version',
    description: 'Version of the currently loaded UI build.',
  },
  banks: {
    defaultMessage: 'Bank connections',
    description: 'Settings link to direct bank provider connections.',
  },
  title: { defaultMessage: 'Settings', description: 'Heading of the space settings screen.' },
  navigation: {
    defaultMessage: 'Settings sections',
    description: 'Accessible name for navigation between settings sections.',
  },
  general: {
    defaultMessage: 'General',
    description: 'Settings section for currency, timezone and report language.',
  },
  features: {
    defaultMessage: 'Features',
    description: 'Settings section for optional features and plugins.',
  },
  access: {
    defaultMessage: 'Access & account',
    description: 'Settings section for sharing, identity and subscription.',
  },
  connections: {
    defaultMessage: 'AI & API',
    description: 'Settings section for AI connections and personal API tokens.',
  },
  appearance: {
    defaultMessage: 'Appearance & language',
    description: 'Settings card for personal appearance and interface language.',
  },
  regional: {
    defaultMessage: 'Regional settings',
    description: 'Heading for timezone and shared report language settings.',
  },
  currencies: {
    defaultMessage: 'Currencies & rates',
    description: 'Heading for the primary currency and exchange rate settings.',
  },
  languageHint: {
    defaultMessage:
      'This sets the language of shared reports. Choose your interface language in Appearance & language.',
    description: 'Explain that report and interface languages are independent.',
  },
  timezone: {
    defaultMessage: 'Timezone',
    description: 'Label for the field choosing the timezone the space counts days in.',
  },
  timezoneError: {
    defaultMessage: 'Choose a time zone from the list.',
    description: 'Error shown when the submitted timezone is not a known one.',
  },
  spaceLanguage: {
    defaultMessage: 'Report language',
    description: "Label for the space's own language, used for shared output.",
  },
  spaceLanguageError: {
    defaultMessage: 'Choose a supported language.',
    description: 'Error shown when the submitted space language is not one of the shipped ones.',
  },
  submit: {
    defaultMessage: 'Save settings',
    description: 'Button that submits the space settings form.',
  },
  saved: {
    defaultMessage: 'Settings saved.',
    description: 'Confirmation shown after the space settings are stored.',
  },
  current: {
    defaultMessage: 'Current saved settings',
    description: 'Heading above server values shown after a stale settings write.',
  },
});

interface CurrentSettings {
  readonly space: Space;
  readonly tag: string;
}

export function SettingsRoute({
  space,
  tag,
}: {
  readonly space: Space;
  /** The precondition the server issued for this space, required to change it. */
  readonly tag: string | undefined;
}): ReactNode {
  const intl = useIntl();
  const location = useLocation();
  const requestedSection =
    location.hash.slice(1) ||
    (new URLSearchParams(location.search).has('billing') ? 'access' : 'general');
  const section =
    requestedSection === 'plugins'
      ? 'features'
      : requestedSection === 'subscription'
        ? 'access'
        : ((['features', 'access', 'connections', 'export'] as const).find(
            (key) => key === requestedSection,
          ) ?? 'general');
  // Delay unopened sections, then keep visited forms mounted to preserve drafts and retries.
  const [visited, setVisited] = useState<string[]>([section]);
  useEffect(() => {
    setVisited((old) => (old.includes(section) ? old : [...old, section]));
  }, [section]);
  const mounted = (key: typeof section) => section === key || visited.includes(key);
  const cryptoEnabled = usePluginEnabled('crypto');
  const bankingEnabled = usePluginEnabled('enable-banking');
  const currentId = useId();
  const queryClient = useQueryClient();
  const updateSettings = useUpdateSpaceSettings();

  const [timezone, setTimezone] = useState(space.timezone);
  const [spaceLanguage, setSpaceLanguage] = useState<string>(space.default_locale);
  const [draftTag, setDraftTag] = useState(tag);
  const [current, setCurrent] = useState<CurrentSettings | undefined>(undefined);

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const writeTag = current?.tag ?? draftTag;
    if (writeTag === undefined) {
      return;
    }
    updateSettings.mutate(
      {
        spaceId: space.id,
        data: {
          timezone,
          default_locale: spaceLanguage,
        } as UpdateSpaceSettingsBody,
        headers: { 'if-match': writeTag },
      },
      {
        onSuccess: (saved) => {
          const savedTag = saved.status === 200 ? saved.headers.get('etag') : null;
          if (saved.status === 200 && savedTag !== null) {
            setTimezone(saved.data.timezone);
            setSpaceLanguage(saved.data.default_locale);
            setDraftTag(savedTag);
          }
          setCurrent(undefined);
          void queryClient.invalidateQueries({ queryKey: getGetSpaceQueryKey(space.id) });
          void queryClient.invalidateQueries({ queryKey: getListSpacesQueryKey() });
        },
        onError: (error) => {
          if (!(error instanceof ApiProblem) || error.status !== 412) {
            return;
          }
          void queryClient
            .fetchQuery(getGetSpaceQueryOptions(space.id))
            .then((fresh) => {
              const freshTag = fresh.status === 200 ? fresh.headers.get('etag') : null;
              if (fresh.status === 200 && freshTag !== null) {
                setCurrent({ space: fresh.data, tag: freshTag });
              }
            })
            .catch(() => {
              // The original localized conflict remains visible; no untrusted diagnostic
              // text from the failed refresh is introduced as a second error taxonomy.
            });
        },
      },
    );
  };

  const rejected = rejectedFields(updateSettings.error);
  const languageChoices = productionLocales().map((entry) => ({
    value: entry.tag,
    label: entry.nativeName,
  }));

  return (
    <SignedInPanel
      heading="Valtally"
      wide
      navigation={<WorkspaceNavigation active="settings" />}
      destination="overview"
    >
      <div className={styles['settingsPage']}>
        <PageHeading title={intl.formatMessage(messages.title)} />
        <div className={settings['layout']}>
          <SectionNavigation
            current={intl.formatMessage(
              section === 'export' ? journalExportMessages.title : messages[section],
            )}
            className={settings['navigation']}
            label={intl.formatMessage(messages.navigation)}
          >
            {(['general', 'features', 'access', 'connections', 'export'] as const).map((key) => (
              <Link
                key={key}
                to={{ search: location.search, hash: `#${key}` }}
                aria-current={section === key ? 'page' : undefined}
              >
                {intl.formatMessage(key === 'export' ? journalExportMessages.title : messages[key])}
              </Link>
            ))}
          </SectionNavigation>
          <div className={settings['content']}>
            <section
              className={settings['section']}
              hidden={section !== 'export'}
              aria-label={intl.formatMessage(journalExportMessages.title)}
            >
              <section className={styles['settingsCard']}>
                {section === 'export' ? <JournalExportSettings spaceId={space.id} /> : null}
              </section>
            </section>
            {mounted('general') ? (
              <section
                className={settings['section']}
                hidden={section !== 'general'}
                aria-label={intl.formatMessage(messages.general)}
              >
                <section className={`${styles['settingsCard']} ${settings['personalPreferences']}`}>
                  <h2>{intl.formatMessage(messages.appearance)}</h2>
                  <LocaleSwitcher />
                  <AppearanceControls />
                </section>
                <section className={styles['settingsCard']}>
                  <h2>{intl.formatMessage(messages.regional)}</h2>
                  {updateSettings.error === null ? null : (
                    <FormAlert message={problemMessage(problemCodeOf(updateSettings.error))} />
                  )}
                  {updateSettings.isSuccess ? (
                    <p role="status">{intl.formatMessage(messages.saved)}</p>
                  ) : null}
                  {current === undefined ? null : (
                    <section aria-labelledby={currentId}>
                      <h2 id={currentId}>{intl.formatMessage(messages.current)}</h2>
                      <dl className={styles['summary']}>
                        {[
                          { label: messages.timezone, value: current.space.timezone },
                          { label: messages.spaceLanguage, value: current.space.default_locale },
                        ].map((row) => (
                          <div className={styles['summaryRow']} key={row.label.defaultMessage}>
                            <dt className={styles['summaryLabel']}>
                              {intl.formatMessage(row.label)}
                            </dt>
                            <dd className={styles['summaryValue']}>
                              <bdi>{row.value}</bdi>
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </section>
                  )}
                  <form name="space-settings" onSubmit={submit} noValidate>
                    <ChoiceField
                      name="timezone"
                      label={messages.timezone}
                      value={timezone}
                      options={timeZoneChoices()}
                      onChange={setTimezone}
                      invalid={rejected.includes('timezone')}
                      errorMessage={messages.timezoneError}
                    />
                    <ChoiceField
                      name="default_locale"
                      label={messages.spaceLanguage}
                      value={spaceLanguage}
                      options={languageChoices}
                      onChange={setSpaceLanguage}
                      invalid={rejected.includes('default_locale')}
                      errorMessage={messages.spaceLanguageError}
                    />
                    <p className={styles['hint']}>{intl.formatMessage(messages.languageHint)}</p>
                    <SubmitButton label={messages.submit} busy={updateSettings.isPending} />
                  </form>
                </section>
                <section className={styles['settingsCard']}>
                  <h2>{intl.formatMessage(messages.currencies)}</h2>
                  <PrimaryCurrencySettings space={space} />
                  <div className={settings['links']}>
                    <Link to="/settings/exchange-rates">
                      {intl.formatMessage(rateMessages.title)}
                    </Link>
                    {cryptoEnabled || bankingEnabled ? (
                      <Link to="/settings/integrations">
                        {intl.formatMessage(integrationMessages.title)}
                      </Link>
                    ) : null}
                  </div>
                </section>
                <HistoricalRatesSettings space={space} />
                <section className={styles['settingsCard']}>
                  <h2>{intl.formatMessage(messages.about)}</h2>
                  <dl className={styles['summary']}>
                    <div className={styles['summaryRow']}>
                      <dt className={styles['summaryLabel']}>
                        {intl.formatMessage(messages.version)}
                      </dt>
                      <dd className={styles['summaryValue']}>
                        <bdi>{applicationBuild.version}</bdi>
                      </dd>
                    </div>
                  </dl>
                </section>
              </section>
            ) : null}
            {mounted('features') ? (
              <section
                className={settings['section']}
                hidden={section !== 'features'}
                aria-label={intl.formatMessage(messages.features)}
              >
                <section className={styles['settingsCard']}>
                  <ItemizationPreference />
                  <FeaturePreferences />
                  <PluginSettings />
                </section>
              </section>
            ) : null}
            {mounted('access') ? (
              <section
                className={settings['section']}
                hidden={section !== 'access'}
                aria-label={intl.formatMessage(messages.access)}
              >
                <SpaceSharing spaceId={space.id} />
                <IdentitySettings />
                <BillingSettings timeZone={space.timezone} space={space} />
                <OperatorLink />
                {section === 'access' ? <AccountDeletionSettings /> : null}
              </section>
            ) : null}
            {mounted('connections') ? (
              <section
                className={settings['section']}
                hidden={section !== 'connections'}
                aria-label={intl.formatMessage(messages.connections)}
              >
                <section className={styles['settingsCard']}>
                  <AiConnections spaceId={space.id} />
                  <PersonalAccessTokens spaceId={space.id} />
                </section>
              </section>
            ) : null}
          </div>
        </div>
      </div>
    </SignedInPanel>
  );
}
