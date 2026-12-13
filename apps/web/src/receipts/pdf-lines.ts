/** PDF geometry uses numbers; monetary text is never converted to Number. */
export function pdfTextLines(items: readonly unknown[]): string {
  if (items.length > 5000) throw new Error('receipt_layout_unsupported');
  const words: { x: number; y: number; text: string }[] = [];
  let characters = 0;
  for (const value of items) {
    if (!value || typeof value !== 'object' || !('str' in value)) continue;
    const item = value as { str: string; transform: number[] };
    if (
      typeof item.str !== 'string' ||
      item.str.length > 10000 ||
      !Array.isArray(item.transform) ||
      item.transform.length !== 6
    )
      throw new Error('receipt_layout_unsupported');
    characters += item.str.length;
    const x = item.transform[4]!;
    const y = item.transform[5]!;
    if (characters > 250000 || !Number.isFinite(x) || !Number.isFinite(y))
      throw new Error('receipt_layout_unsupported');
    words.push({ x, y, text: item.str });
  }
  words.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; words: typeof words }[] = [];
  for (const word of words) {
    let row = rows.at(-1);
    if (!row || Math.abs(row.y - word.y) >= 0.8) {
      row = { y: word.y, words: [] };
      rows.push(row);
    }
    row.words.push(word);
  }
  return rows
    .map((row) =>
      row.words
        .sort((a, b) => a.x - b.x)
        .map((word) => word.text)
        .join(' '),
    )
    .join('\n');
}
