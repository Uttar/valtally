import { describe, expect, it } from 'vitest';
import { addTrialMonths, admitsOperationDelta, effectiveSpacePlan } from './space-plan.js';

describe('space operation policy', () => {
  it('uses clamped UTC calendar months and preserves the time of day', () => {
    expect(addTrialMonths(new Date('2026-12-31T10:11:12.345Z'), 2).toISOString()).toBe(
      '2027-02-28T10:11:12.345Z',
    );
    expect(addTrialMonths(new Date('2027-12-31T10:00:00Z'), 2).toISOString()).toBe(
      '2028-02-29T10:00:00.000Z',
    );
  });
  it('expires at the exact deadline and retains confirmed paid access despite renewal failure', () => {
    const deadline = new Date('2026-10-13T10:00:00Z');
    expect(
      effectiveSpacePlan(
        {
          trialEndsAt: deadline,
          paidUntil: null,
          paidFrom: null,
          entitlementState: 'none',
          complimentary: false,
        },
        deadline,
      ),
    ).toBe('free');
    expect(
      effectiveSpacePlan(
        {
          trialEndsAt: deadline,
          paidUntil: new Date('2026-11-13T10:00:00Z'),
          paidFrom: deadline,
          entitlementState: 'confirmed',
          complimentary: false,
        },
        deadline,
      ),
    ).toBe('pro');
  });
  it('admits complete net-zero and negative commands above quota, but rejects positive growth', () => {
    expect(admitsOperationDelta('free', 1001n, 1001n, 1000n)).toBe(true);
    expect(admitsOperationDelta('free', 1001n, 1000n, 1000n)).toBe(true);
    expect(admitsOperationDelta('free', 999n, 1000n, 1000n)).toBe(true);
    expect(admitsOperationDelta('free', 999n, 1001n, 1000n)).toBe(false);
    expect(admitsOperationDelta('trial', 20000n, 20050n, 1000n)).toBe(true);
    expect(admitsOperationDelta('unlimited', 20000n, 20050n, 1000n)).toBe(true);
  });
  it('keeps independent complimentary grants through a refunded or disputed payment', () => {
    expect(
      effectiveSpacePlan(
        {
          trialEndsAt: new Date(0),
          paidUntil: new Date('2099-01-01'),
          paidFrom: new Date(0),
          entitlementState: 'revoked',
          complimentary: true,
        },
        new Date(),
      ),
    ).toBe('pro');
    expect(
      effectiveSpacePlan(
        {
          trialEndsAt: new Date(0),
          paidUntil: new Date('2099-01-01'),
          paidFrom: new Date(0),
          entitlementState: 'suspended',
          complimentary: false,
        },
        new Date(),
      ),
    ).toBe('free');
  });
});
