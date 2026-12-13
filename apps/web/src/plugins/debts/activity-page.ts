import type { ListJournal200, ListJournal200OperationsItem } from '../../api/generated/valtally.js';

// Each account page uses the same global (date, entry ID) boundary as the journal.
// Size-bounded responses may be shorter than 50 rows. Never emit beyond the
// newest unfinished account boundary: it can still contain intervening entries.
export function mergeDebtActivityPages(
  pages: Pick<ListJournal200, 'operations' | 'next_cursor'>[],
) {
  const unique = new Map<string, ListJournal200OperationsItem>();
  for (const page of pages) for (const row of page.operations) unique.set(row.id, row);
  const ordered = [...unique.values()].sort((a, b) => {
    const left = `${a.effective_date}:${a.id}`;
    const right = `${b.effective_date}:${b.id}`;
    return left < right ? 1 : left > right ? -1 : 0;
  });
  const boundary = pages.reduce<string | null>(
    (latest, page) =>
      page.next_cursor && (!latest || page.next_cursor > latest) ? page.next_cursor : latest,
    null,
  );
  const operations = ordered
    .filter((row) => !boundary || `${row.effective_date}:${row.id}` >= boundary)
    .slice(0, 50);
  const last = operations.at(-1);
  return {
    operations,
    next_cursor:
      last && (ordered.length > 50 || pages.some((p) => p.next_cursor))
        ? `${last.effective_date}:${last.id}`
        : null,
  };
}
