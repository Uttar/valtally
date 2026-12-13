import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  layouts,
  themes,
  builtInLayout,
  builtInTheme,
  resolveAppearance,
  resolveMode,
  validateLayout,
  validateTheme,
} from './definitions.js';

describe('reviewed declarative appearance', () => {
  it('resolves explicit modes and follows the OS only for system or invalid preferences', () => {
    expect(resolveMode('system', true)).toBe('dark');
    expect(resolveMode('light', true)).toBe('light');
    expect(resolveMode('dark', false)).toBe('dark');
    expect(resolveMode('unexpected', true)).toBe('dark');
  });
  it('accepts the built-in declarations but refuses executable or unknown fields', () => {
    expect(themes).toHaveLength(2);
    expect(layouts).toHaveLength(2);
    expect(themes.every(validateTheme)).toBe(true);
    expect(validateTheme(builtInTheme)).toBe(true);
    expect(
      validateTheme({ ...builtInTheme, light: { ...builtInTheme.light, ink: '#ffffff' } }),
    ).toBe(false);
    expect(validateLayout(builtInLayout)).toBe(true);
    for (const extra of [
      { css: 'url(https://invalid.example)' },
      { callback: () => null },
      { version: 2 },
      { id: '../outside' },
    ]) {
      expect(validateTheme({ ...builtInTheme, ...extra })).toBe(false);
    }
    expect(validateLayout({ ...builtInLayout, desktop: ['journal'] })).toBe(false);
    expect(validateLayout({ ...builtInLayout, component: 'third-party' })).toBe(false);
    expect(validateLayout({ ...builtInLayout, mobile: ['filters', 'filters', 'journal'] })).toBe(
      false,
    );
  });
  it('rejects hidden executable properties and transparent business text', () => {
    let invoked = false;
    const hostile = { ...builtInTheme };
    Object.defineProperty(hostile, 'light', {
      get() {
        invoked = true;
        return builtInTheme.light;
      },
    });
    expect(validateTheme(hostile)).toBe(false);
    expect(invoked).toBe(false);
    expect(validateTheme({ ...builtInTheme, [Symbol('hidden')]: () => null })).toBe(false);
    expect(
      validateTheme({ ...builtInTheme, light: { ...builtInTheme.light, ink: '#ffffff00' } }),
    ).toBe(false);
    expect(
      validateTheme({
        ...builtInTheme,
        light: { ...builtInTheme.light, accent: 'url(https://invalid.example)' },
      }),
    ).toBe(false);
    expect(resolveAppearance(hostile)).toEqual({
      mode: 'system',
      theme: 'leaf',
      layout: 'journal',
    });
  });
  it('refuses hidden fields and executable or extended region arrays without invoking them', () => {
    const hidden = { ...builtInTheme };
    Object.defineProperty(hidden, 'css', { value: 'unreviewed', enumerable: false });
    expect(validateTheme(hidden)).toBe(false);
    const extended = [...builtInLayout.desktop];
    Object.defineProperty(extended, 'callback', { value: () => null });
    expect(validateLayout({ ...builtInLayout, desktop: extended })).toBe(false);
    let invoked = false;
    const executable = [...builtInLayout.mobile];
    Object.defineProperty(executable, '0', {
      get() {
        invoked = true;
        return 'filters';
      },
    });
    expect(validateLayout({ ...builtInLayout, mobile: executable })).toBe(false);
    expect(invoked).toBe(false);
  });
  it('retains only known appearance identities and falls back from malformed stored packs', () => {
    expect(resolveAppearance({ mode: 'dark', theme: 'leaf', layout: 'summary-first' })).toEqual({
      mode: 'dark',
      theme: 'leaf',
      layout: 'summary-first',
    });
    expect(
      resolveAppearance({ mode: 'invalid', theme: 'remote-pack', layout: 'omit-confirmation' }),
    ).toEqual({ mode: 'system', theme: 'leaf', layout: 'journal' });
    expect(resolveAppearance(null)).toEqual({ mode: 'system', theme: 'leaf', layout: 'journal' });
  });
});

describe('same-origin appearance bootstrap', () => {
  const source = readFileSync(new URL('../../public/appearance.js', import.meta.url), 'utf8');
  it('applies only a saved explicit mode before the application starts', () => {
    for (const mode of ['light', 'dark', 'system', 'invalid', null]) {
      const dataset: Record<string, string> = {};
      const reads: string[] = [];
      runInNewContext(source, {
        document: { documentElement: { dataset } },
        localStorage: {
          getItem(key: string) {
            reads.push(key);
            return mode;
          },
        },
      });
      expect(reads).toEqual(['valtally.appearance.mode']);
      expect(dataset).toEqual(mode === 'light' || mode === 'dark' ? { appearance: mode } : {});
    }
  });
  it('leaves the CSS system fallback intact when storage is unavailable', () => {
    const dataset = {};
    expect(() => {
      runInNewContext(source, {
        document: { documentElement: { dataset } },
        get localStorage() {
          throw new Error('synthetic denied storage');
        },
      });
    }).not.toThrow();
    expect(dataset).toEqual({});
  });
});
