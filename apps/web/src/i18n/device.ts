/**
 * The language this browser chose.
 *
 * It is kept on the device rather than on the account because it is chosen before any
 * account exists — the switcher is on the bootstrap and sign-in screens — and because it
 * describes this browser, not the person using it. Sign-out therefore leaves it alone:
 * it carries nothing about who was signed in, and clearing it would silently return the
 * next screen to a language nobody asked for.
 */

export const DEVICE_LOCALE_KEY = 'valtally.locale';

export function readDeviceLocale(): string | null {
  try {
    return globalThis.localStorage.getItem(DEVICE_LOCALE_KEY);
  } catch {
    // A browser with storage denied still gets an interface; it just forgets the choice.
    return null;
  }
}

export function rememberDeviceLocale(tag: string): void {
  try {
    globalThis.localStorage.setItem(DEVICE_LOCALE_KEY, tag);
  } catch {
    // As above: remembering is a convenience, never a requirement.
  }
}
