import { describe, expect, it } from 'vitest';

import { LIMITS, loginCooldownSeconds } from './limits.js';

describe('the versioned limits this slice applies', () => {
  it('carries the specification defaults it claims', () => {
    expect(LIMITS.loginFailures.limit).toBe(5);
    expect(LIMITS.loginFailures.windowSeconds).toBe(15 * 60);
    expect(LIMITS.requestBodyBytes).toBe(1024 * 1024);
    expect(LIMITS.session.idleSeconds).toBe(24 * 60 * 60);
    expect(LIMITS.session.absoluteSeconds).toBe(30 * 24 * 60 * 60);
    expect(LIMITS.session.recentPasswordSeconds).toBe(15 * 60);
  });
});

describe('login cooldown', () => {
  it('does not lock an account before the failure limit is exceeded', () => {
    expect(loginCooldownSeconds(0)).toBe(0);
    expect(loginCooldownSeconds(4)).toBe(0);
    expect(loginCooldownSeconds(5)).toBe(0);
  });

  it('locks for the base interval on the first failure past the limit', () => {
    expect(loginCooldownSeconds(6)).toBe(LIMITS.loginFailures.cooldownBaseSeconds);
  });

  it('doubles the cooldown for each further failure', () => {
    expect(loginCooldownSeconds(7)).toBe(120);
    expect(loginCooldownSeconds(8)).toBe(240);
    expect(loginCooldownSeconds(9)).toBe(480);
  });

  it('caps the cooldown so a lock cannot grow without bound', () => {
    expect(loginCooldownSeconds(20)).toBe(LIMITS.loginFailures.cooldownMaxSeconds);
    expect(loginCooldownSeconds(1000)).toBe(LIMITS.loginFailures.cooldownMaxSeconds);
  });
});
