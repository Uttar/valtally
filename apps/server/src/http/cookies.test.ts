import { describe, expect, it } from 'vitest';

import { LIMITS } from '../limits.js';
import {
  CLEARED_COOKIE_OPTIONS,
  CREDENTIAL_COOKIE_OPTIONS,
  CSRF_COOKIE,
  CSRF_HEADER,
  SESSION_COOKIE,
} from './cookies.js';

describe('credential cookie names', () => {
  it('uses the __Host- prefix, which binds a cookie to this exact origin', () => {
    expect(SESSION_COOKIE.startsWith('__Host-')).toBe(true);
    expect(CSRF_COOKIE.startsWith('__Host-')).toBe(true);
  });

  it('keeps the session and CSRF cookies distinct', () => {
    expect(new Set<string>([SESSION_COOKIE, CSRF_COOKIE]).size).toBe(2);
  });

  it('names the CSRF request header in lower case', () => {
    expect(CSRF_HEADER).toBe(CSRF_HEADER.toLowerCase());
  });
});

describe('credential cookie attributes', () => {
  it('sets exactly the attributes the __Host- prefix requires', () => {
    expect(CREDENTIAL_COOKIE_OPTIONS.secure).toBe(true);
    expect(CREDENTIAL_COOKIE_OPTIONS.path).toBe('/');
    expect(Object.hasOwn(CREDENTIAL_COOKIE_OPTIONS, 'domain')).toBe(false);
  });

  it('keeps the value away from script and away from cross-site navigation', () => {
    expect(CREDENTIAL_COOKIE_OPTIONS.httpOnly).toBe(true);
    expect(CREDENTIAL_COOKIE_OPTIONS.sameSite).toBe('lax');
  });

  it('expires in the browser no later than the server-side absolute expiry', () => {
    expect(CREDENTIAL_COOKIE_OPTIONS.maxAge).toBe(LIMITS.session.absoluteSeconds);
  });

  it('clears through the same attributes, which is what makes the removal take effect', () => {
    expect(CLEARED_COOKIE_OPTIONS.maxAge).toBe(0);
    expect(CLEARED_COOKIE_OPTIONS.path).toBe(CREDENTIAL_COOKIE_OPTIONS.path);
    expect(CLEARED_COOKIE_OPTIONS.secure).toBe(CREDENTIAL_COOKIE_OPTIONS.secure);
    expect(CLEARED_COOKIE_OPTIONS.httpOnly).toBe(CREDENTIAL_COOKIE_OPTIONS.httpOnly);
    expect(CLEARED_COOKIE_OPTIONS.sameSite).toBe(CREDENTIAL_COOKIE_OPTIONS.sameSite);
    expect(Object.hasOwn(CLEARED_COOKIE_OPTIONS, 'domain')).toBe(false);
  });
});
