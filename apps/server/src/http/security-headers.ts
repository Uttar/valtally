/**
 * The headers every response carries. They are set unconditionally rather than per
 * route, so a route added later cannot forget them.
 *
 * The policy is deny-by-default and allows only same-origin resources. The frontend
 * build emits no inline script, so nothing here needs `unsafe-inline`, a nonce, or a
 * hash allowance; `form-action 'none'` means a form that somehow escaped its handler
 * cannot navigate anywhere at all.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': CONTENT_SECURITY_POLICY,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': [
    'accelerometer=()',
    'camera=()',
    'geolocation=()',
    'microphone=()',
    'payment=()',
    'usb=()',
  ].join(', '),
  // Ignored by a browser on the loopback deployments M0 ships, and already correct for
  // the first operator who puts a TLS-terminating proxy in front of one. It claims no
  // authority over sibling hosts, which a self-host operator may use for other things.
  'strict-transport-security': 'max-age=31536000',
};
