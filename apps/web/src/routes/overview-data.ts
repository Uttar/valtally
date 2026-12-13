import { convertDisplayQuantity } from './display-conversion.js';
import type {
  GetOverviewPeriod200,
  GetValuation200,
  ListSchedules200SchedulesItem,
  TransactionCommand,
} from '../api/generated/valtally.js';
import { itemAtoms, itemAmountFromAtoms } from './transaction-items.js';

export function shiftOverviewMonth(month: string, offset: number) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}
export function rollingStart(today: string, months: number) {
  const month = shiftOverviewMonth(today.slice(0, 7), -months);
  const last = new Date(`${month}-01T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return `${month}-${String(Math.min(Number(today.slice(8)), last.getUTCDate())).padStart(2, '0')}`;
}
export function nextSixDays(today: string) {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 6);
  return date.toISOString().slice(0, 10);
}
/** Only bounded geometry becomes a Number; monetary amounts remain exact integers. */
export function share(value: bigint, total: bigint) {
  return total > 0n && value >= 0n ? Number((value * 10000n) / total) / 10000 : undefined;
}
export function expenseRows(report: GetOverviewPeriod200) {
  const scale = report.asset.decimal_places;
  const ranked = report.categories
    .filter((row) => row.id !== null && itemAtoms(row.expense, scale) !== 0n)
    .sort((a, b) => {
      const left = itemAtoms(a.expense, scale),
        right = itemAtoms(b.expense, scale);
      return left === right ? a.id!.localeCompare(b.id!) : left > right ? -1 : 1;
    });
  const selected = ranked.slice(0, 5).map((row) => ({ ...row, other: false }));
  if (ranked.length > 5)
    selected.push({
      id: 'other',
      name: '',
      other: true,
      expense: itemAmountFromAtoms(
        ranked.slice(5).reduce((sum, row) => sum + itemAtoms(row.expense, scale), 0n),
        scale,
      ),
    });
  const uncategorized = report.categories.find(
    (row) => row.id === null && itemAtoms(row.expense, scale) !== 0n,
  );
  if (uncategorized) selected.push({ ...uncategorized, other: false });
  return {
    rows: selected,
    excluded: ranked
      .slice(0, 5)
      .map((row) => row.id!)
      .join(','),
  };
}
export function upcomingPayments(
  schedules: readonly ListSchedules200SchedulesItem[],
  today: string,
) {
  const through = nextSixDays(today);
  const entries = schedules.filter(
    (s): s is ListSchedules200SchedulesItem & { transaction: TransactionCommand } =>
      !s.archived && 'direction' in s.transaction && s.transaction.direction === 'expense',
  );
  const payments = entries
    .flatMap((schedule) =>
      schedule.occurrences
        .filter(
          (o) => o.status === 'planned' && o.effective_date >= today && o.effective_date <= through,
        )
        .map((o) => ({ ...o, schedule })),
    )
    .sort(
      (a, b) =>
        a.effective_date.localeCompare(b.effective_date) ||
        a.schedule.id.localeCompare(b.schedule.id),
    );
  const overdue = entries
    .filter((s) => s.next_date && s.next_date < today)
    .sort((a, b) => a.next_date!.localeCompare(b.next_date!) || a.id.localeCompare(b.id));
  const totals = new Map<
    string,
    { schedule: ListSchedules200SchedulesItem & { transaction: TransactionCommand }; atoms: bigint }
  >();
  for (const { schedule } of payments) {
    const previous = totals.get(schedule.transaction.amount.asset_id);
    totals.set(schedule.transaction.amount.asset_id, {
      schedule,
      atoms:
        (previous?.atoms ?? 0n) +
        itemAtoms(schedule.transaction.amount.quantity, schedule.decimal_places),
    });
  }
  return { payments, overdue, totals: [...totals.values()] };
}

export function valueUpcoming(
  payments: ReturnType<typeof upcomingPayments>['payments'],
  valuation: GetValuation200,
) {
  let atoms = 0n;
  const missing = new Set<string>();
  for (const { schedule } of payments) {
    const row = valuation.rates.find(
      (rate) => rate.asset.id === schedule.transaction.amount.asset_id,
    );
    if (!row?.quote) {
      missing.add(schedule.asset_code);
      continue;
    }
    atoms += itemAtoms(
      convertDisplayQuantity(
        schedule.transaction.amount.quantity,
        { decimal_places: schedule.decimal_places },
        valuation.asset,
        row.quote,
      ),
      valuation.asset.decimal_places,
    );
  }
  return {
    quantity: itemAmountFromAtoms(atoms, valuation.asset.decimal_places),
    missing: [...missing],
  };
}
