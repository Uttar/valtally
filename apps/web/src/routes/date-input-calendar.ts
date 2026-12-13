/** Civil dates only: UTC is an arithmetic container, never the user's timezone. */
export function calendarDate(year: number, month: number, day: number): string {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.toISOString().slice(0, 10);
}

export function calendarDays(month: string, firstDay: number): readonly (string | null)[] {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const start = new Date(`${month}-01T00:00:00Z`);
  const offset = (start.getUTCDay() - firstDay + 7) % 7;
  const length = new Date(0);
  length.setUTCFullYear(year, number, 0);
  const days: (string | null)[] = Array.from({ length: offset }, () => null);
  for (let day = 1; day <= length.getUTCDate(); day++) days.push(calendarDate(year, number, day));
  while (days.length % 7) days.push(null);
  return days;
}

export function moveCalendarDate(value: string, amount: number, unit: 'day' | 'month'): string {
  const date = new Date(`${value}T00:00:00Z`);
  if (unit === 'day') date.setUTCDate(date.getUTCDate() + amount);
  else {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + amount + 1, 0);
    date.setUTCDate(Math.min(day, date.getUTCDate()));
  }
  const year = date.getUTCFullYear();
  return year < 1 ? '0001-01-01' : year > 9999 ? '9999-12-31' : date.toISOString().slice(0, 10);
}

export function calendarValue(day: string, type: string, previous: string): string {
  return type === 'month'
    ? day.slice(0, 7)
    : type === 'datetime-local'
      ? `${day}${previous.slice(10) || 'T00:00'}`
      : day;
}

export function withinDateBounds(value: string, min?: string, max?: string): boolean {
  // Native datetime-local permits an omitted seconds segment for zero seconds.
  const normalized = (date: string) => (date.length === 16 ? `${date}:00` : date);
  return (
    (!min || normalized(value) >= normalized(min)) && (!max || normalized(value) <= normalized(max))
  );
}

/** A fixed visible order; storage and API values remain ISO civil dates. */
export function formatDateInputValue(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
}

export function parseDateInputValue(value: string): string | undefined {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) return undefined;
  const year = Number(match[3]),
    month = Number(match[2]),
    day = Number(match[1]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  return calendarDate(year, month, day) === iso ? iso : undefined;
}

/** Numeric month text avoids the browser/OS choosing a different UI language. */
export function formatMonthInputValue(value: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  return match ? `${match[2]}/${match[1]}` : value;
}
export function parseMonthInputValue(value: string): string | undefined {
  const match = /^(0[1-9]|1[0-2])\/(\d{4})$/.exec(value);
  return match && match[2] !== '0000' ? `${match[2]}-${match[1]}` : undefined;
}
