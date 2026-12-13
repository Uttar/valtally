import { describe, it, expect } from 'vitest';
import { debtProgress } from './service.js';
describe('dedicated debt principal', () => {
  it('keeps exact receivable and liability signs through partial and final repayments', () => {
    expect(debtProgress(10000n, 3000n, 'lent', null, '2026-09-21')).toEqual({
      principal: 10000n,
      repaid: 3000n,
      remaining: 7000n,
      state: 'open',
    });
    expect(debtProgress(2000n, 8000n, 'borrowed', null, '2026-09-21')).toEqual({
      principal: 8000n,
      repaid: 2000n,
      remaining: 6000n,
      state: 'open',
    });
    expect(debtProgress(10000n, 10000n, 'lent', '2026-09-20', '2026-09-21').state).toBe('settled');
    expect(debtProgress(900719925474099300n, 1n, 'lent', null, '2026-09-21').remaining).toBe(
      900719925474099299n,
    );
  });
  it('distinguishes drafts, due-today, overdue and financial anomalies', () => {
    expect(debtProgress(0n, 0n, 'lent', '2026-01-01', '2026-09-21').state).toBe('draft');
    expect(debtProgress(1n, 0n, 'lent', '2026-09-21', '2026-09-21').state).toBe('open');
    expect(debtProgress(1n, 0n, 'lent', '2026-09-20', '2026-09-21').state).toBe('overdue');
    expect(debtProgress(100n, 101n, 'lent', null, '2026-09-21')).toMatchObject({
      remaining: -1n,
      state: 'review',
    });
    expect(debtProgress(100n, 0n, 'lent', null, '2026-09-21', true).state).toBe('review');
  });
});
