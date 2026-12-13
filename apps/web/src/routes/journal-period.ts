export type Period = 'all' | 'day' | 'week' | 'month' | 'quarter' | 'year' | 'custom';
const iso = (date: Date) => date.toISOString().slice(0, 10);
// Keep one formatter per purpose. Never retain a date, an amount or a space identifier.
function dateFormatter(create: (key: string) => Intl.DateTimeFormat) {
  let last: { key: string; format: Intl.DateTimeFormat } | undefined;
  return (key: string) => {
    if (!last || key !== last.key) last = { key, format: create(key) };
    return last.format;
  };
}
const todayFormatter = dateFormatter(
  (timeZone) =>
    new Intl.DateTimeFormat('en', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }),
);
const dayFormatter = dateFormatter(
  (locale) =>
    new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }),
);
const monthFormatter = dateFormatter(
  (locale) =>
    new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    }),
);
export function localToday(timezone: string): string {
  const parts = todayFormatter(timezone).formatToParts(new Date());
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export function periodRange(period: Period, anchor: string): { from?: string; to?: string } {
  if (period === 'all' || period === 'custom') return {};
  const start = new Date(`${anchor}T00:00:00Z`);
  if (period === 'week') start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  if (period === 'month' || period === 'quarter' || period === 'year') start.setUTCDate(1);
  if (period === 'quarter') start.setUTCMonth(Math.floor(start.getUTCMonth() / 3) * 3);
  if (period === 'year') start.setUTCMonth(0);
  const end = new Date(start);
  if (period === 'day' || period === 'week')
    end.setUTCDate(end.getUTCDate() + (period === 'week' ? 7 : 1));
  else end.setUTCMonth(end.getUTCMonth() + (period === 'year' ? 12 : period === 'quarter' ? 3 : 1));
  end.setUTCDate(end.getUTCDate() - 1);
  return { from: iso(start), to: iso(end) };
}
export function shiftPeriod(period: Period, from: string, to: string, direction: number): string {
  const date = new Date(`${from}T00:00:00Z`);
  if (period === 'month' || period === 'quarter' || period === 'year')
    date.setUTCMonth(
      date.getUTCMonth() + direction * (period === 'year' ? 12 : period === 'quarter' ? 3 : 1),
    );
  else
    date.setUTCDate(
      date.getUTCDate() +
        direction * (Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1),
    );
  return iso(date);
}
/** A calendar date stays a calendar date in every locale and space timezone. */
export function displayDate(date: string, locale: string): string {
  return dayFormatter(locale).format(new Date(`${date}T00:00:00Z`));
}

/** A report month is a calendar label, independent of browser timezone. */
export function displayMonth(month: string, locale: string): string {
  return monthFormatter(locale).format(new Date(`${month}-01T00:00:00Z`));
}
