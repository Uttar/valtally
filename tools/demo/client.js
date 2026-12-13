/* global fetch, AbortSignal */
import { randomUUID } from 'node:crypto';
import { URL } from 'node:url';

export function validateOrigin(value) {
  const url = new URL(value);
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('demo seeding requires a direct loopback HTTP origin');
  }
  return url.origin;
}

export function createDemoClient(origin) {
  origin = validateOrigin(origin);
  const cookies = new Map();
  let csrf;
  async function request(path, body, extra = {}, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(`${origin}/api/v1${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(35000),
      headers: {
        origin,
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(body === undefined
          ? {}
          : { 'content-type': 'application/json', 'idempotency-key': randomUUID() }),
        ...(csrf ? { 'x-valtally-csrf': csrf } : {}),
        ...extra,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0];
      const equals = pair.indexOf('=');
      cookies.set(pair.slice(0, equals), pair.slice(equals + 1));
    }
    // Never reflect financial response bodies, cookies, receipts or server diagnostics.
    if (!response.ok) {
      const error = new Error(`demo API request failed (${response.status})`);
      error.httpStatus = response.status;
      throw error;
    }
    if (response.status === 204) return { data: null, etag: response.headers.get('etag') };
    const data = await response.json();
    if (data.csrf_token) csrf = data.csrf_token;
    return { data, etag: response.headers.get('etag') };
  }
  return request;
}
