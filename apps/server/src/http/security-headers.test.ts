import { describe, expect, it } from 'vitest';

import { CONTENT_SECURITY_POLICY, SECURITY_HEADERS } from './security-headers.js';

function directive(name: string): string | undefined {
  return CONTENT_SECURITY_POLICY.split('; ').find((part) => part.startsWith(`${name} `));
}

describe('the Content-Security-Policy served with the application shell', () => {
  it('denies everything that is not explicitly allowed', () => {
    expect(directive('default-src')).toBe("default-src 'none'");
  });

  it('allows only same-origin script, style, font, image, and API access', () => {
    expect(directive('script-src')).toBe("script-src 'self'");
    expect(directive('style-src')).toBe("style-src 'self'");
    expect(directive('font-src')).toBe("font-src 'self'");
    expect(directive('img-src')).toBe("img-src 'self' data:");
    expect(directive('connect-src')).toBe("connect-src 'self'");
  });

  it('permits no inline or evaluated script', () => {
    expect(CONTENT_SECURITY_POLICY.includes('unsafe-inline')).toBe(false);
    expect(CONTENT_SECURITY_POLICY.includes('unsafe-eval')).toBe(false);
  });

  it('closes framing, base rewriting, plugins, and form navigation', () => {
    expect(directive('frame-ancestors')).toBe("frame-ancestors 'none'");
    expect(directive('base-uri')).toBe("base-uri 'none'");
    expect(directive('object-src')).toBe("object-src 'none'");
    expect(directive('form-action')).toBe("form-action 'none'");
  });
});

describe('the default security headers', () => {
  it('names every header in lower case, as the response layer expects', () => {
    for (const name of Object.keys(SECURITY_HEADERS)) {
      expect(name).toBe(name.toLowerCase());
    }
  });

  it('carries the Content-Security-Policy itself', () => {
    expect(SECURITY_HEADERS['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
  });

  it('refuses content sniffing, referrer leakage, and framing', () => {
    expect(SECURITY_HEADERS['x-content-type-options']).toBe('nosniff');
    expect(SECURITY_HEADERS['referrer-policy']).toBe('no-referrer');
    expect(SECURITY_HEADERS['x-frame-options']).toBe('DENY');
  });

  it('isolates the browsing context and its resources', () => {
    expect(SECURITY_HEADERS['cross-origin-opener-policy']).toBe('same-origin');
    expect(SECURITY_HEADERS['cross-origin-resource-policy']).toBe('same-origin');
  });

  it('denies the device capabilities this product never uses', () => {
    const policy = SECURITY_HEADERS['permissions-policy'] ?? '';

    for (const capability of ['camera', 'geolocation', 'microphone', 'payment', 'usb']) {
      expect(policy.includes(`${capability}=()`)).toBe(true);
    }
  });

  it('asks for a year of HTTPS without claiming authority over sibling hosts', () => {
    expect(SECURITY_HEADERS['strict-transport-security']).toBe('max-age=31536000');
  });
});
