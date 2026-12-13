/**
 * The locales this release ships a complete message catalog for.
 *
 * One list, read by the runtime schemas that validate a request, by the services that
 * store a locale, and by the contract the browser is generated from. Development-only
 * pseudolocales are deliberately absent: they are a rendering mode for the browser
 * suite, never something an account or a space can be set to.
 */
export const UI_LOCALES = ['en', 'ru', 'fr'] as const;

export type UiLocale = (typeof UI_LOCALES)[number];

export function isUiLocale(value: string): value is UiLocale {
  return (UI_LOCALES as readonly string[]).includes(value);
}

/**
 * Narrows a locale read back from storage. Only validated values are ever written, so a
 * stored locale outside this set means the database disagrees with the release, which is
 * worth failing on rather than rendering.
 */
export function requireUiLocale(value: string): UiLocale {
  if (!isUiLocale(value)) {
    throw new Error('a stored locale is not one this release ships');
  }
  return value;
}
