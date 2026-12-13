import { match } from '@formatjs/intl-localematcher';

import { SOURCE_LOCALE, localeEntry, productionLocales } from './registry.js';

/**
 * Which locale the interface runs in, decided in the order the internationalization
 * contract fixes: an explicit request, the account preference, the preference this
 * device kept from before anyone signed in, what the browser asks for, and finally the
 * instance default.
 *
 * Every source is untrusted — a URL parameter, a stored string, a header the browser
 * derived — so each is checked against the registry rather than believed.
 */
export interface LocalePreferences {
  /** An explicit `?locale=` request. It outranks everything, for this page load only. */
  readonly requested?: string | null | undefined;
  /** `UserPreferences.ui_locale`, absent until the owner states one. */
  readonly account?: string | null | undefined;
  /** What this browser chose, possibly before any session existed. */
  readonly device?: string | null | undefined;
  /** `navigator.languages`, in the browser's own order of preference. */
  readonly browser?: readonly string[] | undefined;
}

/**
 * `match` answers with its fallback when nothing fits, so the fallback has to be a tag
 * that cannot also be a real answer. `und` is BCP 47's own "undetermined".
 */
const NO_MATCH = 'und';

/**
 * Negotiates against the locales a person may actually be given. Development locales
 * are excluded here on purpose: a browser asking for `en-XA` is asking for English.
 */
function negotiate(requested: readonly string[]): string | undefined {
  if (requested.length === 0) {
    return undefined;
  }
  const offered = productionLocales().map((entry) => entry.tag);
  let chosen: string;
  try {
    chosen = match([...requested], offered, NO_MATCH);
  } catch {
    return undefined;
  }
  return chosen === NO_MATCH ? undefined : chosen;
}

/**
 * A stated preference. An exact registered tag is taken as stated, which is the only
 * way a development locale is ever selected; anything else — `ru-RU`, say — is
 * negotiated down to the locale it belongs to, and an unoffered language yields nothing
 * so the next source is consulted.
 */
export function matchSupportedLocale(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined || value === '') {
    return undefined;
  }
  const exact = localeEntry(value);
  return exact === undefined ? negotiate([value]) : exact.tag;
}

export function resolveLocale(preferences: LocalePreferences): string {
  return (
    matchSupportedLocale(preferences.requested) ??
    matchSupportedLocale(preferences.account) ??
    matchSupportedLocale(preferences.device) ??
    negotiate(preferences.browser ?? []) ??
    SOURCE_LOCALE
  );
}
