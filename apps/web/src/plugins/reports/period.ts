import { chartAtoms, chartQuantity } from './charts.js';
import { periodRange } from '../../routes/journal-period.js';
import type { ReportSettings } from './settings.js';

type DateRange = { from?: string; to?: string };
const dayMillis = 86400000;
function day(value: string) {
  return new Date(`${value}T00:00:00Z`);
}
function dateText(value: Date): string | undefined {
  return Number.isFinite(value.getTime()) &&
    value.getUTCFullYear() >= 1 &&
    value.getUTCFullYear() <= 9999
    ? value.toISOString().slice(0, 10)
    : undefined;
}
function shiftedMonth(value: string, count: number) {
  const date = day(value);
  const originalDay = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + count + 1, 0);
  date.setUTCDate(Math.min(originalDay, date.getUTCDate()));
  return dateText(date);
}

/** Calendar comparison is explicit and independent of the browser timezone. */
export function reportComparisonRanges(range: DateRange, settings: ReportSettings, today: string) {
  const current = { ...range };
  if (settings.comparison === 'off') return { current, comparison: undefined, invalid: false };
  if (settings.elapsed && current.from && current.to && current.from <= today && current.to > today)
    current.to = today;
  const valid = ({ from, to }: DateRange) =>
    Boolean(from && to && from <= to && dateText(day(from)) === from && dateText(day(to)) === to);
  if (!valid(current)) return { current, comparison: undefined, invalid: true };
  let comparison: DateRange;
  if (settings.comparison === 'custom') {
    comparison = {
      ...(settings.compare_from ? { from: settings.compare_from } : {}),
      ...(settings.compare_to ? { to: settings.compare_to } : {}),
    };
  } else if (settings.comparison === 'year') {
    comparison = {
      from: shiftedMonth(current.from!, -12),
      to: shiftedMonth(current.to!, -12),
    } as DateRange;
  } else {
    const originalEnd = day(range.to!);
    const nextDay = day(range.to!);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const wholeMonths = range.from!.endsWith('-01') && nextDay.getUTCDate() === 1;
    const elapsedDays = Math.round(
      (day(current.to!).getTime() - day(current.from!).getTime()) / dayMillis,
    );
    if (wholeMonths) {
      const start = day(range.from!);
      const width =
        (originalEnd.getUTCFullYear() - start.getUTCFullYear()) * 12 +
        originalEnd.getUTCMonth() -
        start.getUTCMonth() +
        1;
      const from = shiftedMonth(range.from!, -width);
      const previousEnd = day(range.from!);
      previousEnd.setUTCDate(0);
      const elapsedEnd = from ? day(from) : new Date(NaN);
      elapsedEnd.setUTCDate(elapsedEnd.getUTCDate() + elapsedDays);
      comparison = {
        from,
        to: dateText(
          current.to === range.to
            ? previousEnd
            : new Date(Math.min(previousEnd.getTime(), elapsedEnd.getTime())),
        ),
      } as DateRange;
    } else {
      const fullDays =
        Math.round((day(range.to!).getTime() - day(range.from!).getTime()) / dayMillis) + 1;
      const from = new Date(day(current.from!).getTime() - fullDays * dayMillis);
      comparison = {
        from: dateText(from),
        to: dateText(new Date(from.getTime() + elapsedDays * dayMillis)),
      } as DateRange;
    }
  }
  return {
    current,
    comparison: valid(comparison) ? comparison : undefined,
    invalid: !valid(comparison),
  };
}

export function reportMatrixMonths(
  months: readonly { month: string }[],
  range: DateRange,
  page: number,
) {
  const first = range.from?.slice(0, 7) ?? months[0]?.month;
  const last = range.to?.slice(0, 7) ?? months.at(-1)?.month;
  if (!first || !last || first > last) return { months: [] as string[], count: 0, page: 0 };
  const a = day(`${first}-01`),
    b = day(`${last}-01`);
  const count =
    (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth() + 1;
  const selectedPage = Math.max(0, Math.min(page, Math.ceil(count / 12) - 1));
  return {
    count,
    page: selectedPage,
    months: Array.from({ length: Math.min(12, count - selectedPage * 12) }, (_, index) => {
      const date = day(`${first}-01`);
      date.setUTCMonth(date.getUTCMonth() + selectedPage * 12 + index);
      return date.toISOString().slice(0, 7);
    }),
  };
}

export type ReportPeriod =
  'month' | 'lastMonth' | 'quarter' | 'year' | 'lastYear' | 'last12' | 'all' | 'custom';

/** Inclusive calendar presets use the financial space's local date. */
export function reportPeriodRange(
  period: ReportPeriod,
  today: string,
): { from?: string; to?: string } {
  if (period === 'lastMonth' || period === 'lastYear') {
    const unit = period === 'lastMonth' ? 'month' : 'year';
    const previous = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    previous.setUTCMonth(previous.getUTCMonth() - (unit === 'month' ? 1 : 12));
    return periodRange(unit, previous.toISOString().slice(0, 10));
  }
  if (period === 'last12') {
    const start = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    start.setUTCMonth(start.getUTCMonth() - 11);
    return { from: start.toISOString().slice(0, 10), to: today };
  }
  return periodRange(period, today);
}

export type ReportInterval = 'day' | 'week' | 'month' | 'quarter' | 'year';
export interface ReportBucket {
  key: string;
  from: string;
  to: string;
  income: string;
  expense: string;
}

/** Rebucket complete calendar-day aggregates without revaluing or rounding money. */
export function reportBuckets(
  days: readonly { date: string; income: string; expense: string }[],
  interval: ReportInterval,
  places: number,
): ReportBucket[] {
  const buckets = new Map<string, { from: string; to: string; income: bigint; expense: bigint }>();
  for (const day of days) {
    const { from, to } = periodRange(interval, day.date) as { from: string; to: string };
    const bucket = buckets.get(from) ?? { from, to, income: 0n, expense: 0n };
    bucket.income += chartAtoms(day.income, places);
    bucket.expense += chartAtoms(day.expense, places);
    buckets.set(from, bucket);
  }
  return [...buckets.values()]
    .sort((a, b) => a.from.localeCompare(b.from))
    .map((bucket) => ({
      key: bucket.from,
      from: bucket.from,
      to: bucket.to,
      income: chartQuantity(bucket.income, places),
      expense: chartQuantity(bucket.expense, places),
    }));
}

/** Intersect a clicked calendar bucket with its own report period. */
export function reportDrilldownRange(
  range: DateRange,
  selected: string | undefined,
  interval: ReportInterval,
): DateRange {
  if (!selected) return { ...range };
  const bucket = periodRange(interval, selected);
  return {
    from: range.from && range.from > bucket.from! ? range.from : bucket.from!,
    to: range.to && range.to < bucket.to! ? range.to : bucket.to!,
  };
}
