import { describe, expect, it } from 'vitest';
import type { ListJournal200OperationsItem as Operation } from '../../api/generated/valtally.js';
import { mergeDebtActivityPages } from './activity-page.js';
const row = (n: number, date = '2026-09-01') =>
  ({
    id: `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`,
    effective_date: date,
  }) as Operation;
const key = (r: Operation) => `${r.effective_date}:${r.id}`;
describe('counterparty journal union', () => {
  it('paginates interleaved accounts and overlapping operations without gaps or duplicates', () => {
    const a = Array.from({ length: 125 }, (_, i) => row(250 - i * 2));
    const b = Array.from({ length: 125 }, (_, i) => row(249 - i * 2));
    b.push(...a.slice(0, 12));
    b.sort((left, right) => (key(left) < key(right) ? 1 : -1));
    let cursor: string | null = null;
    const seen: string[] = [];
    do {
      const pages = [a, b].map((source) => {
        const remaining = source.filter((r) => !cursor || key(r) < cursor);
        return {
          operations: remaining.slice(0, 50),
          next_cursor: remaining.length > 50 ? key(remaining[49]!) : null,
        };
      });
      const result = mergeDebtActivityPages(pages);
      seen.push(...result.operations.map((r) => r.id));
      cursor = result.next_cursor;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 250 }, (_, i) => row(250 - i).id));
  });
  it('does not skip unread rows behind a short byte-bounded account page', () => {
    const sources = [
      Array.from({ length: 100 }, (_, i) => row(150 - i)),
      Array.from({ length: 50 }, (_, i) => row(50 - i)),
    ];
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const result = mergeDebtActivityPages(
        sources.map((source, index) => {
          const remaining = source.filter((r) => !cursor || key(r) < cursor);
          const limit = index === 0 ? 10 : 50;
          return {
            operations: remaining.slice(0, limit),
            next_cursor: remaining.length > limit ? key(remaining[limit - 1]!) : null,
          };
        }),
      );
      seen.push(...result.operations.map((r) => r.id));
      cursor = result.next_cursor;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 150 }, (_, i) => row(150 - i).id));
  });
  it('orders dates before stable IDs and handles empty and terminal pages', () => {
    expect(mergeDebtActivityPages([])).toEqual({ operations: [], next_cursor: null });
    const earlier = row(9, '2025-01-01');
    const later = row(1);
    expect(
      mergeDebtActivityPages([
        { operations: [earlier], next_cursor: null },
        { operations: [later], next_cursor: null },
      ]),
    ).toEqual({ operations: [later, earlier], next_cursor: null });
  });
});
