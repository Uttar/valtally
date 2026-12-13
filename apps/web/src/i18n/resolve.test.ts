import { describe, expect, it } from 'vitest';

import { matchSupportedLocale, resolveLocale } from './resolve.js';

/**
 * The resolution order the internationalization contract fixes: an explicit request,
 * then the account preference, then the preference this device kept from before sign-in,
 * then what the browser asks for, then the instance default.
 */
describe('locale resolution', () => {
  it('uses one canonical matcher for exact, regional, malformed, and unoffered values', () => {
    expect(matchSupportedLocale('en')).toBe('en');
    expect(matchSupportedLocale('en-XB')).toBe('en-XB');
    expect(matchSupportedLocale('ru-RU')).toBe('ru');
    expect(matchSupportedLocale('not_a_locale')).toBeUndefined();
    expect(matchSupportedLocale('fr-FR')).toBe('fr');
    expect(matchSupportedLocale('fr-CA')).toBe('fr');
    expect(matchSupportedLocale('de-DE')).toBeUndefined();
  });

  it('resolves French across browser, device and account preferences', () => {
    expect(resolveLocale({ browser: ['fr-FR', 'en'] })).toBe('fr');
    expect(resolveLocale({ account: 'fr', device: 'ru' })).toBe('fr');
    expect(resolveLocale({ account: null, device: 'fr-CA', browser: ['en'] })).toBe('fr');
    expect(resolveLocale({ requested: 'fr-FR', account: 'ru' })).toBe('fr');
  });

  it('prefers the account preference over the device and the browser', () => {
    expect(resolveLocale({ account: 'ru', device: 'en', browser: ['en-GB'] })).toBe('ru');
  });

  it('falls back to the device preference when the account states none', () => {
    expect(resolveLocale({ account: null, device: 'ru', browser: ['en-GB'] })).toBe('ru');
  });

  it('negotiates the browser languages when no preference is stored', () => {
    expect(resolveLocale({ browser: ['ru-RU', 'en-US'] })).toBe('ru');
  });

  it('falls back to the instance default when nothing the browser asks for is offered', () => {
    expect(resolveLocale({ browser: ['de-DE', 'es-ES'] })).toBe('en');
  });

  it('falls back to the instance default when asked for nothing at all', () => {
    expect(resolveLocale({})).toBe('en');
  });

  it('lets an explicit request override every stored preference', () => {
    expect(resolveLocale({ requested: 'en', account: 'ru', device: 'ru' })).toBe('en');
  });

  it('honours an explicit request for a development-only pseudolocale', () => {
    expect(resolveLocale({ requested: 'en-XB', account: 'ru' })).toBe('en-XB');
  });

  it('resolves an explicit regional request to its one offered locale', () => {
    expect(resolveLocale({ requested: 'ru-RU', account: 'en' })).toBe('ru');
  });

  it('does not turn a malformed or unoffered request into a stored-source fallback', () => {
    expect(resolveLocale({ requested: 'not_a_locale', account: 'ru' })).toBe('ru');
    expect(resolveLocale({ requested: 'de-DE', account: 'ru' })).toBe('ru');
  });

  it('never negotiates a browser language into a development-only pseudolocale', () => {
    expect(resolveLocale({ browser: ['en-XA', 'en-XB'] })).toBe('en');
  });

  it('resolves a regional preference to the registered locale it belongs to', () => {
    expect(resolveLocale({ account: 'ru-RU' })).toBe('ru');
  });

  it('ignores a stored preference naming a locale this release does not offer', () => {
    expect(resolveLocale({ account: 'de', device: 'ru' })).toBe('ru');
  });
});
