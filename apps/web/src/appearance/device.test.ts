import { afterEach, expect, it, vi } from 'vitest';
import { readDeviceAppearance, rememberDeviceAppearance } from './device.js';

afterEach(() => vi.unstubAllGlobals());

it('remembers explicit and system appearance across a fresh device read', () => {
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  for (const mode of ['light', 'dark', 'system'] as const) {
    const appearance = { mode, theme: 'indigo', layout: 'summary-first' };
    rememberDeviceAppearance(appearance);
    expect(readDeviceAppearance()).toEqual(appearance);
    expect(stored.size).toBe(3);
  }
});

it('uses safe defaults when browser storage is blocked', () => {
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('synthetic denied storage');
    },
    setItem: () => {
      throw new Error('synthetic denied storage');
    },
  });
  expect(() =>
    rememberDeviceAppearance({ mode: 'light', theme: 'leaf', layout: 'journal' }),
  ).not.toThrow();
  expect(readDeviceAppearance()).toEqual({ mode: 'system', theme: 'leaf', layout: 'journal' });
});
