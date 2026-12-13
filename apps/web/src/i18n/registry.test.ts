import { describe, expect, it } from 'vitest';

import {
  LOCALE_REGISTRY,
  SOURCE_LOCALE,
  localeEntry,
  productionLocales,
  registeredTags,
} from './registry.js';

/**
 * The registry is the single owner of what a locale is in this application. Adding one
 * changes this table, its catalog, and these tests — never a business module.
 */
describe('the locale registry', () => {
  it('describes every locale with a tag, a native name, a direction, and readiness', () => {
    for (const entry of LOCALE_REGISTRY) {
      expect(entry.tag).toMatch(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);
      expect(entry.nativeName.length).toBeGreaterThan(0);
      expect(['ltr', 'rtl']).toContain(entry.direction);
      expect(['production', 'development']).toContain(entry.readiness);
      expect(typeof entry.loadCatalog).toBe('function');
    }
  });

  it('registers each tag exactly once', () => {
    expect(registeredTags()).toEqual([...new Set(registeredTags())]);
  });

  it('ships exactly the production locales this release promises', () => {
    expect(productionLocales().map((entry) => entry.tag)).toEqual(['en', 'ru', 'fr']);
  });

  it('makes the source locale a left-to-right production locale', () => {
    const source = localeEntry(SOURCE_LOCALE);

    expect(source?.readiness).toBe('production');
    expect(source?.direction).toBe('ltr');
  });

  it('registers the generated pseudolocales as development-only, the bidi one right-to-left', () => {
    expect(localeEntry('en-XA')).toMatchObject({ readiness: 'development', direction: 'ltr' });
    expect(localeEntry('en-XB')).toMatchObject({ readiness: 'development', direction: 'rtl' });
  });

  it('does not recognise a tag it has not registered', () => {
    expect(localeEntry('de')).toBeUndefined();
  });

  it('names the source locale in its own language, like every other entry', () => {
    expect(localeEntry('en')?.nativeName).toBe('English');
    expect(localeEntry('ru')?.nativeName).toBe('Русский');
  });
});
