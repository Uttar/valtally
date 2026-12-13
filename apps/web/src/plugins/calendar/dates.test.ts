import { expect, it } from 'vitest';
import { nextMonthlyPaymentDate } from './dates.js';
it('starts a copied schedule strictly after today without reposting the existing operation', () => {
  expect(nextMonthlyPaymentDate('2026-09-22', '2026-09-22')).toBe('2026-10-22');
  expect(nextMonthlyPaymentDate('2026-01-31', '2026-02-01')).toBe('2026-02-28');
  expect(nextMonthlyPaymentDate('2026-01-31', '2026-02-28')).toBe('2026-03-31');
});
