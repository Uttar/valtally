/**
 * The locale registry.
 *
 * It is the single owner of what a locale is here: its canonical BCP 47 tag, the name
 * it calls itself, its writing direction, whether it is ready to be offered to a
 * person, and how its catalog is fetched. Adding a locale is an entry in this table, a
 * catalog, and a test — no business module learns about it.
 *
 * Catalogs are fetched through `import()` so the browser downloads only the one locale
 * it resolved to. English is never fetched at all: it is the source locale, and its
 * messages are the `defaultMessage` already compiled into each component.
 */

import type { MessageFormatElement } from 'react-intl';

export type LocaleDirection = 'ltr' | 'rtl';

/**
 * `development` locales exist to be tested against, never to be offered as a choice.
 * The switcher lists production locales only; a development locale is reached solely
 * through an explicit request, which is how the localized browser suite selects one.
 */
export type LocaleReadiness = 'production' | 'development';

/**
 * A compiled catalog: message identifier to the message's pre-parsed ICU syntax tree.
 * Compiling ahead of time is what the internationalization contract means by generated
 * build output, and it keeps a message parser off the critical path of a locale switch.
 * A catalog arrives as JSON, whose inferred element type already satisfies this one.
 */
export type MessageCatalog = Readonly<Record<string, MessageFormatElement[]>>;

export interface LocaleEntry {
  readonly tag: string;
  readonly nativeName: string;
  readonly direction: LocaleDirection;
  readonly readiness: LocaleReadiness;
  loadCatalog(): Promise<MessageCatalog>;
}

/** English. Its messages live in the source, so it is the one locale with no catalog. */
export const SOURCE_LOCALE = 'en';

const SOURCE_CATALOG: MessageCatalog = {};

export const LOCALE_REGISTRY: readonly LocaleEntry[] = [
  {
    tag: SOURCE_LOCALE,
    nativeName: 'English',
    direction: 'ltr',
    readiness: 'production',
    loadCatalog: () => Promise.resolve(SOURCE_CATALOG),
  },
  {
    tag: 'ru',
    nativeName: 'Русский',
    direction: 'ltr',
    readiness: 'production',
    loadCatalog: async () => (await import('../../../../locales/compiled/ru.json')).default,
  },
  {
    tag: 'fr',
    nativeName: 'Français',
    direction: 'ltr',
    readiness: 'production',
    loadCatalog: async () => (await import('../../../../locales/compiled/fr.json')).default,
  },
  {
    // Chrome's expansion pseudolocale: accented and roughly a third longer than the
    // English it is generated from, so a layout that clips under translation clips here.
    tag: 'en-XA',
    nativeName: 'Pseudo (expansion)',
    direction: 'ltr',
    readiness: 'development',
    loadCatalog: async () => (await import('../../../../locales/compiled/en-XA.json')).default,
  },
  {
    // Chrome's bidirectional pseudolocale. Rendered right-to-left, which is what proves
    // the layout uses logical properties rather than physical left and right.
    tag: 'en-XB',
    nativeName: 'Pseudo (bidi)',
    direction: 'rtl',
    readiness: 'development',
    loadCatalog: async () => (await import('../../../../locales/compiled/en-XB.json')).default,
  },
];

/**
 * The canonical form of a tag, or `undefined` when it is not a well-formed one. Stored
 * preferences and request parameters are untrusted input, so a malformed tag is
 * rejected here rather than thrown from somewhere further in.
 */
export function canonicalTag(tag: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(tag)[0];
  } catch {
    return undefined;
  }
}

export function localeEntry(tag: string): LocaleEntry | undefined {
  const canonical = canonicalTag(tag);
  return canonical === undefined
    ? undefined
    : LOCALE_REGISTRY.find((entry) => entry.tag === canonical);
}

/** The locales a person may choose. Development locales are deliberately absent. */
export function productionLocales(): readonly LocaleEntry[] {
  return LOCALE_REGISTRY.filter((entry) => entry.readiness === 'production');
}

export function registeredTags(): readonly string[] {
  return LOCALE_REGISTRY.map((entry) => entry.tag);
}
