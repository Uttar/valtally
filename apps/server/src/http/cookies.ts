import type { CookieSerializeOptions } from '@fastify/cookie';

import { LIMITS } from '../limits.js';

/**
 * Both credentials travel under the `__Host-` prefix, which a browser accepts only
 * when the cookie is `Secure`, has `Path=/`, and carries no `Domain`. That makes the
 * cookie unforgeable by a sibling host and unsettable by a subdomain, which no cookie
 * attribute alone can achieve.
 */
export const SESSION_COOKIE = '__Host-valtally_session';
export const DEMO_SESSION_COOKIE = '__Host-valtally_demo_session';
export const CSRF_COOKIE = '__Host-valtally_csrf';

/**
 * The CSRF token is delivered to the client in the response body and returned in this
 * header. The cookie stays `HttpOnly`, so the value the server compares against is one
 * that page script never reads out of storage.
 */
export const CSRF_HEADER = 'x-valtally-csrf';

export const CREDENTIAL_COOKIE_OPTIONS: CookieSerializeOptions = {
  secure: true,
  httpOnly: true,
  path: '/',
  sameSite: 'lax',
  // The server remains authoritative on idle and absolute expiry; this only stops a
  // browser from holding a value the server would refuse anyway.
  maxAge: LIMITS.session.absoluteSeconds,
};

/**
 * A browser replaces a cookie only when the replacement matches on name, path, and
 * domain, so clearing has to repeat the attributes rather than send a bare name.
 */
export const CLEARED_COOKIE_OPTIONS: CookieSerializeOptions = {
  secure: true,
  httpOnly: true,
  path: '/',
  sameSite: 'lax',
  maxAge: 0,
};
