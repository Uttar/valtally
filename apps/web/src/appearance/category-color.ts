/** Theme-owned categorical slots in fixed order; the hash pins a category to one slot. */
export function categoryColor(id: string): string {
  let hash = 0;
  for (const letter of id) hash = (hash * 31 + letter.charCodeAt(0)) | 0;
  return `var(--chart-${(Math.abs(hash) % 8) + 1})`;
}
