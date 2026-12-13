import { defineMessages, useIntl } from 'react-intl';
import { useId, type ReactNode } from 'react';
import { useAppearance } from './provider.js';
import { resolveAppearance } from './definitions.js';
import styles from './shell.module.css';
import formStyles from '../styles/form.module.css';
import { problemMessage } from '../auth/problems.js';
export const appearanceMessages = defineMessages({
  saving: {
    defaultMessage: 'Saving appearance…',
    description: 'Status while the account appearance preference is being saved.',
  },
  saved: {
    defaultMessage: 'Appearance saved.',
    description: 'Confirmation that the account appearance preference was saved.',
  },
  currentBalance: {
    defaultMessage: 'Current balance',
    description: 'All-date balance of current non-deleted postings on Home.',
  },
  homeScope: {
    defaultMessage:
      'All accounts and all dates, using current entries only. Balance includes all postings; income, expense and net flow cover that same scope. Currencies stay separate.',
    description: 'Home resets journal filters to the complete all-date current-entry scope.',
  },
  assetIdentity: {
    defaultMessage: '{label} · {code}',
    description: 'Readable asset designation with its distinct immutable accounting code.',
  },
  settings: {
    defaultMessage: 'Settings',
    description: 'Navigation to existing space and account security settings.',
  },
  filters: {
    defaultMessage: 'Filters',
    description: 'Expand the complete journal filter and period controls on mobile.',
  },
  balances: {
    defaultMessage: 'Balances and flows',
    description: 'Expand the authoritative per-currency summary on mobile.',
  },
  appearance: {
    defaultMessage: 'Appearance',
    description: 'Account or pre-sign-in device appearance mode selector label.',
  },
  system: {
    defaultMessage: 'System',
    description: 'Follow the operating system light or dark appearance.',
  },
  light: { defaultMessage: 'Light', description: 'Use the built-in light appearance.' },
  dark: { defaultMessage: 'Dark', description: 'Use the built-in dark appearance.' },
  customize: {
    defaultMessage: 'Theme & layout',
    description: 'Disclosure for the reviewed bundled appearance declarations.',
  },
  theme: {
    defaultMessage: 'Color theme',
    description: 'Choose a reviewed bundled color declaration.',
  },
  indigo: { defaultMessage: 'Indigo', description: 'Name of the alternative purple theme.' },
  layout: {
    defaultMessage: 'Workspace layout',
    description: 'Choose supported trusted workspace region placements.',
  },
  journal: {
    defaultMessage: 'Journal first',
    description: 'Default account rail and filter-first journal layout name.',
  },
  summaryFirst: {
    defaultMessage: 'Summary first',
    description:
      'Alternative layout with summaries before filters and the desktop account rail at the end.',
  },
  home: {
    defaultMessage: 'Home',
    description: 'Navigate to the supported account overview and journal preview.',
  },
  scope: {
    defaultMessage:
      'Each currency is separate. Balance: selected accounts and period. Flows: all matching entries. Accounts: <account>{accounts}</account>.',
    description: 'Scope of the four authoritative per-asset summary cards.',
  },
  details: {
    defaultMessage: 'Balance and matching-flow details',
    description:
      'Disclosure retaining opening balances, archived effects and complete scope details.',
  },
  brand: {
    defaultMessage: 'Valtally',
    description: 'Application wordmark and home link accessible name.',
  },
  navigation: {
    defaultMessage: 'Workspace navigation',
    description: 'Accessible name for supported desktop and mobile destinations.',
  },
});
export function AppearanceControls(): ReactNode {
  const intl = useIntl();
  const id = useId();
  const { preferences, setPreferences, disabled, saving, saved, failure } = useAppearance();
  const t = (key: keyof typeof appearanceMessages) => intl.formatMessage(appearanceMessages[key]);
  return (
    <div className={styles['appearanceControls']}>
      <label htmlFor={id}>{t('appearance')}</label>
      <select
        id={id}
        data-appearance-mode
        disabled={disabled}
        value={preferences.mode}
        onChange={(event) =>
          setPreferences(resolveAppearance({ ...preferences, mode: event.target.value }))
        }
      >
        {(['system', 'light', 'dark'] as const).map((mode) => (
          <option key={mode} value={mode}>
            {t(mode)}
          </option>
        ))}
      </select>
      <details>
        <summary>{t('customize')}</summary>
        <div className={styles['appearanceOptions']}>
          <label>
            <span id={`${id}-theme`}>{t('theme')}</span>
            <select
              aria-labelledby={`${id}-theme`}
              disabled={disabled}
              value={preferences.theme}
              onChange={(event) => setPreferences({ ...preferences, theme: event.target.value })}
            >
              <option value="leaf">{t('brand')}</option>
              <option value="indigo">{t('indigo')}</option>
            </select>
          </label>
          <label>
            <span id={`${id}-layout`}>{t('layout')}</span>
            <select
              aria-labelledby={`${id}-layout`}
              disabled={disabled}
              value={preferences.layout}
              onChange={(event) => setPreferences({ ...preferences, layout: event.target.value })}
            >
              <option value="journal">{t('journal')}</option>
              <option value="summary-first">{t('summaryFirst')}</option>
            </select>
          </label>
        </div>
      </details>
      <span role="status">{saving ? t('saving') : saved ? t('saved') : ''}</span>
      {failure === undefined ? null : (
        <p className={formStyles['alert']} role="alert">
          {intl.formatMessage(problemMessage(failure))}
        </p>
      )}
    </div>
  );
}

export function NavigationIcon({
  name,
}: {
  readonly name:
    | 'home'
    | 'journal'
    | 'accounts'
    | 'reports'
    | 'debts'
    | 'budgets'
    | 'calendar'
    | 'settings'
    | 'plugin'
    | 'integrations';
}): ReactNode {
  const paths = {
    home: 'M3 11 12 3 21 11 M5 10v11h5v-7h4v7h5V10',
    journal: 'M5 3h14v18H5z M8 7h8 M8 11h8 M8 15h5',
    accounts: 'M3 6h17v14H3z M3 6V4h15 M15 11h6v5h-6z',
    debts: 'M4 7h16 M16 3l4 4-4 4 M20 17H4 M8 13l-4 4 4 4',
    calendar: 'M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4 M7 14h2 M12 14h2 M17 14h1 M7 18h2 M12 18h2',
    budgets: 'M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4 M7 14h4 M7 17h8',
    reports: 'M4 3v18h17 M8 16v-5 M13 16V7 M18 16V4',
    plugin: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M17.5 14v7 M14 17.5h7',
    integrations: 'M12 3v5 M12 16v5 M3 12h5 M16 12h5 M8 8h8v8H8z',
    settings: 'M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 9v6 M10 15v6',
  };
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
