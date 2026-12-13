import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';

import {
  getListSpacesQueryKey,
  useCreateSpace,
  type CreateSpaceBody,
} from '../api/generated/valtally.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf, rejectedFields } from '../auth/session.js';
import { useLocaleChoice } from '../i18n/provider.js';
import { SOURCE_LOCALE, productionLocales } from '../i18n/registry.js';
import { currencyChoices, timeZoneChoices } from '../spaces/choices.js';
import { ChoiceField, FormAlert, SubmitButton } from './credential-form.js';
import { SignedInPanel } from './signed-in.js';

/**
 * Creating the one financial space.
 *
 * Its language, its timezone, and the asset it reports in are three separate questions,
 * asked separately and answered independently — the interface language above them is a
 * fourth, and changing it here changes none of the three.
 *
 * The fields are held in state so that changing the language mid-form re-renders the
 * labels and the currency names without disturbing anything already entered.
 */

const messages = defineMessages({
  title: {
    defaultMessage: 'Set up your finances',
    description: 'Heading of the screen that creates the financial space.',
  },
  currency: {
    defaultMessage: 'Reporting currency',
    description: 'Label for the field choosing the currency the space reports in.',
  },
  currencyError: {
    defaultMessage: 'Choose a currency from the list.',
    description: 'Error shown when the submitted reporting currency is not a known one.',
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
    defaultMessage: 'Continue',
    description: 'Button that submits the space creation form.',
  },
});

/** The zone the browser is already in is the likeliest answer, so it is the default. */
function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * The space's language starts from the one the interface is in, which is usually what
 * someone wants — unless the interface is running in a development pseudolocale, which a
 * space may not be set to. A select holding a value none of its options carry does not
 * look empty: the browser reselects the first option, so the screen would read `English`
 * while the form submitted the pseudolocale and the server refused it.
 */
function offerableSpaceLanguage(locale: string): string {
  return productionLocales().some((entry) => entry.tag === locale) ? locale : SOURCE_LOCALE;
}

export function OnboardingRoute(): ReactNode {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const { locale } = useLocaleChoice();
  const createSpace = useCreateSpace();

  const [currency, setCurrency] = useState('EUR');
  const [timezone, setTimezone] = useState(browserTimeZone);
  const [spaceLanguage, setSpaceLanguage] = useState(() => offerableSpaceLanguage(locale));

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    createSpace.mutate(
      {
        data: {
          timezone,
          default_locale: spaceLanguage,
          base_asset: { code: currency },
        } as CreateSpaceBody,
      },
      {
        onSuccess: (created) => {
          // A 201 establishes that the one allowed space exists. Replace the confirmed
          // empty list before revalidating so a slow or failed read cannot reopen the
          // creation form and offer the same mutation twice.
          queryClient.setQueryData(getListSpacesQueryKey({ limit: '100' }), {
            data: { spaces: [created.data], next_cursor: null },
            status: 200,
            headers: created.headers,
          });
          void queryClient.invalidateQueries({ queryKey: getListSpacesQueryKey() });
        },
      },
    );
  };

  const rejected = rejectedFields(createSpace.error);
  const languageChoices = productionLocales().map((entry) => ({
    value: entry.tag,
    label: entry.nativeName,
  }));

  return (
    <SignedInPanel heading={intl.formatMessage(messages.title)}>
      {createSpace.error === null ? null : (
        <FormAlert message={problemMessage(problemCodeOf(createSpace.error))} />
      )}
      <form name="space" onSubmit={submit} noValidate>
        <ChoiceField
          name="base_asset_code"
          label={messages.currency}
          value={currency}
          options={currencyChoices(locale)}
          onChange={setCurrency}
          invalid={rejected.includes('base_asset/code')}
          errorMessage={messages.currencyError}
        />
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
        <SubmitButton label={messages.submit} busy={createSpace.isPending} />
      </form>
    </SignedInPanel>
  );
}
