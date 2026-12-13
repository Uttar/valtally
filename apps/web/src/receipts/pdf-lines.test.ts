import { expect, it } from 'vitest';
import { pdfTextLines } from './pdf-lines.js';
const word = (str: string, x: number, y: number) => ({ str, transform: [1, 0, 0, 1, x, y] });
it('reconstructs lines from geometry without parsing monetary text', () => {
  expect(
    pdfTextLines([
      word('999999999999.99', 200, 20),
      word('Synthetic', 10, 20.1),
      word('Heading', 10, 30),
    ]),
  ).toBe('Heading\nSynthetic 999999999999.99');
});
it('rejects oversized text, excessive text items and invalid geometry', () => {
  expect(() => pdfTextLines([word('x'.repeat(10001), 0, 0)])).toThrow('receipt_layout_unsupported');
  expect(() => pdfTextLines(Array.from({ length: 5001 }, () => word('x', 0, 0)))).toThrow(
    'receipt_layout_unsupported',
  );
  expect(() => pdfTextLines([word('x', NaN, 0)])).toThrow('receipt_layout_unsupported');
});
