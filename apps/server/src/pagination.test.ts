import { expect, it } from 'vitest';
import { boundedJsonPage } from './pagination.js';

it('retains complete large-comment rows and exposes every row through advancing pages below the transport cap', () => {
  const rows = Array.from({ length: 100 }, (_, index) => ({ index, comment: 'x'.repeat(40000) }));
  const recovered: number[] = [];
  let offset = 0;
  while (offset < rows.length) {
    const page = boundedJsonPage(rows.slice(offset, offset + 100), 900000);
    expect(page.length > 0 && page.length < 100).toBe(true);
    expect(Buffer.byteLength(JSON.stringify({ consequences: page })) < 1048576).toBe(true);
    expect(page.every((row) => row.comment.length === 40000)).toBe(true);
    recovered.push(...page.map((row) => row.index));
    offset += page.length;
  }
  expect(recovered).toEqual(rows.map((row) => row.index));
});
