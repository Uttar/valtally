import { expect, it } from 'vitest';
import { billingPlan } from './billing.js';

it('expires Pro at the exact paid boundary and refuses unpaid states', () => {
  const now = Date.parse('2026-09-29T12:00:00Z');
  expect(billingPlan('active', new Date(now + 1), now)).toBe('pro');
  expect(billingPlan('active', new Date(now), now)).toBe('free');
  expect(billingPlan('active', null, now)).toBe('free');
  for (const status of ['none', 'incomplete', 'past_due', 'unpaid', 'canceled'])
    expect(billingPlan(status, new Date(now + 1000), now)).toBe('free');
});
