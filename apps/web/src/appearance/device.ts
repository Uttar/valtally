import { resolveAppearance, type Appearance } from './definitions.js';

/** Non-sensitive device choices used before account preferences are available. */
export const DEVICE_APPEARANCE_KEYS = {
  mode: 'valtally.appearance.mode',
  theme: 'valtally.appearance.theme',
  layout: 'valtally.appearance.layout',
} as const;

export function readDeviceAppearance(): Appearance {
  try {
    return resolveAppearance(
      Object.fromEntries(
        Object.entries(DEVICE_APPEARANCE_KEYS).map(([key, storageKey]) => [
          key,
          globalThis.localStorage.getItem(storageKey),
        ]),
      ),
    );
  } catch {
    return resolveAppearance(null);
  }
}

export function rememberDeviceAppearance(appearance: Appearance): void {
  try {
    for (const key of ['mode', 'theme', 'layout'] as const)
      globalThis.localStorage.setItem(DEVICE_APPEARANCE_KEYS[key], appearance[key]);
  } catch {
    /* Appearance storage is optional and never holds financial data. */
  }
}
