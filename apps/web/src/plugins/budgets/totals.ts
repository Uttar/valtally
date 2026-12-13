import { itemAtoms } from '../../routes/transaction-items.js';

type Period = { plan: string | null; actual: string | null };

// A saved zero is a plan. An absent plan or an entirely future period has no total.
export function budgetTotals(periods: Period[], scale: number) {
  const sum = (field: keyof Period) =>
    periods.reduce<bigint | null>((total, period) => {
      const value = period[field];
      return value === null ? total : (total ?? 0n) + itemAtoms(value, scale);
    }, null);
  return { plan: sum('plan'), actual: sum('actual') };
}

export function budgetNet(
  income: ReturnType<typeof budgetTotals>,
  expenses: ReturnType<typeof budgetTotals>,
) {
  const difference = (field: keyof Period) => {
    const received = income[field],
      spent = expenses[field];
    return received === null || spent === null ? null : received - spent;
  };
  return { plan: difference('plan'), actual: difference('actual') };
}
