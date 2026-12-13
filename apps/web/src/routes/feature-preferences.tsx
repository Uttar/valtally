import { useQueryClient } from '@tanstack/react-query';
import { defineMessages, useIntl } from 'react-intl';
import {
  useGetPreferences,
  useUpdatePreferences,
  getGetPreferencesQueryKey,
} from '../api/generated/valtally.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from './credential-form.js';
import styles from '../styles/form.module.css';

const features = defineMessages({
  fx_fees: {
    defaultMessage: 'Explicit transfer fees',
    description:
      'Opt into source-currency fee controls on same-currency and currency exchange transfers.',
  },
  historical_rates: {
    defaultMessage: 'Historical rates and date valuation',
    description: 'Opt into separate historical price settings and calculator.',
  },
  category_appearance: {
    defaultMessage: 'Category colors and display order',
    description:
      'Opt into category color controls and manual management ordering; icons are always available.',
  },
});
export type OptionalFeature = keyof typeof features | 'quick_undo' | 'journal_url_state';
export function useOptionalFeature(feature: OptionalFeature): boolean {
  const preferences = useGetPreferences();
  return preferences.data?.status === 200 && preferences.data.data[feature] === true;
}

export function FeaturePreferences() {
  const intl = useIntl();
  const client = useQueryClient();
  const preferences = useGetPreferences();
  const update = useUpdatePreferences();
  const current = preferences.data?.status === 200 ? preferences.data : undefined;
  const tag = current?.headers.get('etag');
  return (
    <>
      {(Object.keys(features) as (keyof typeof features)[]).map((feature) => (
        <div key={feature} className={styles['preferenceItem']}>
          <label className={styles['preferenceChoice']}>
            <input
              type="checkbox"
              checked={current?.data[feature] ?? false}
              disabled={!tag || preferences.isFetching || update.isPending}
              onChange={(event) => {
                if (!tag || !current) return;
                update.mutate(
                  {
                    data: { ui_locale: current.data.ui_locale, [feature]: event.target.checked },
                    headers: { 'if-match': tag },
                  },
                  {
                    onSuccess: (result) => {
                      if (result.status === 200)
                        client.setQueryData(getGetPreferencesQueryKey(), result);
                    },
                    onSettled: () => {
                      void client.invalidateQueries({ queryKey: getGetPreferencesQueryKey() });
                    },
                  },
                );
              }}
            />
            {intl.formatMessage(features[feature])}
          </label>
        </div>
      ))}
      {preferences.error || update.error ? (
        <FormAlert message={problemMessage(problemCodeOf(preferences.error ?? update.error))} />
      ) : null}
    </>
  );
}
