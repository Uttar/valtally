import { currencyName } from '../i18n/currency-name.js';

/**
 * The choices onboarding and the settings offer, taken from the runtime's own CLDR data
 * rather than from a list kept here. A currency's name is localized; an IANA zone name
 * is an identifier and is not.
 */

/** Currencies, each labelled in the interface language. */
export function currencyChoices(
  locale: string,
): readonly { readonly value: string; readonly label: string }[] {
  return Intl.supportedValuesOf('currency')
    .map((code) => ({ value: code, label: `${code} — ${currencyName(code, 'fiat', locale)}` }))
    .sort((left, right) => left.value.localeCompare(right.value));
}

/** IANA zone names. They are identifiers, so they read the same in every language. */
export function timeZoneChoices(): readonly { readonly value: string; readonly label: string }[] {
  return ['UTC', ...Intl.supportedValuesOf('timeZone')]
    .map((zone) => ({ value: zone, label: zone }))
    .sort((left, right) => left.value.localeCompare(right.value));
}
