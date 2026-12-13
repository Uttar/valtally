import { displayDate } from '../../routes/journal-period.js';

/** Match both copied visible dates and exact ISO dates, including locale spacing. */
export function matchesScheduleSearch(
  text: readonly (string | null | undefined)[],
  dates: readonly (string | null | undefined)[],
  query: string,
  locale: string,
): boolean {
  const normalize = (value: string) =>
    value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase(locale);
  const needle = normalize(query);
  if (!needle) return true;
  return normalize(
    [...text, ...dates.flatMap((date) => (date ? [date, displayDate(date, locale)] : []))]
      .filter(Boolean)
      .join(' '),
  ).includes(needle);
}

/** Seed conversion after today; the already recorded transaction must not be repeated today. */
export function nextMonthlyPaymentDate(original: string, today: string): string {
  const day = Number(original.slice(-2));
  const date = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  for (let i = 0; i < 2; i++) {
    const last = new Date(date);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    const candidate = new Date(date);
    candidate.setUTCDate(Math.min(day, last.getUTCDate()));
    if (candidate.toISOString().slice(0, 10) > today) return candidate.toISOString().slice(0, 10);
    date.setUTCMonth(date.getUTCMonth() + 1);
  }
  return today;
}
