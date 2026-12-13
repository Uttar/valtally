export type Frequency = 'once' | 'daily' | 'weekly' | 'monthly' | 'yearly';
export function validDate(value: string): boolean {
  return (
    /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  );
}
/** Calculate from the original anchor, so February never shifts March's day. */
export function occurrenceDate(start: string, frequency: Frequency, index: number): string | null {
  if (!validDate(start) || index < 0 || !Number.isSafeInteger(index)) return null;
  if (frequency === 'once') return index === 0 ? start : null;
  const date = new Date(`${start}T00:00:00Z`);
  if (frequency === 'daily' || frequency === 'weekly')
    date.setUTCDate(date.getUTCDate() + index * (frequency === 'weekly' ? 7 : 1));
  else {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + index * (frequency === 'yearly' ? 12 : 1));
    const end = new Date(date);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    date.setUTCDate(Math.min(day, end.getUTCDate()));
  }
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999) return null;
  return date.toISOString().slice(0, 10);
}
export function occurrenceIndex(start: string, frequency: Frequency, date: string): number | null {
  if (!validDate(date) || date < start) return null;
  const index =
    frequency === 'once'
      ? 0
      : frequency === 'daily' || frequency === 'weekly'
        ? Math.floor(
            (Date.parse(date) - Date.parse(start)) / 86400000 / (frequency === 'weekly' ? 7 : 1),
          )
        : Math.floor(
            ((Number(date.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
              Number(date.slice(5, 7)) -
              Number(start.slice(5, 7))) /
              (frequency === 'yearly' ? 12 : 1),
          );
  return occurrenceDate(start, frequency, index) === date ? index : null;
}
