/** Local, versioned merchant dictionary. No fuzzy matches, remote lookup or model inference. */
const merchants = [
  {
    key: 'uber-eats',
    match: /^uber\s*eats(?:\b|\*)/u,
    categories: ['restaurants', 'ресторан', 'рестораны', 'кафе и рестораны', 'доставка еды'],
  },
  { key: 'uber', match: /^uber(?:\b|\*)/u, categories: ['taxi', 'такси'] },
  { key: 'bolt', match: /^bolt(?:\b|\*)/u, categories: ['taxi', 'такси'] },
  { key: 'lyft', match: /^lyft(?:\b|\*)/u, categories: ['taxi', 'такси'] },
  { key: 'starbucks', match: /^starbucks(?:\b|\*)/u, categories: ['coffee', 'кофе', 'кофейни'] },
  { key: 'carrefour', match: /^carrefour(?:\b|\*)/u, categories: ['groceries', 'продукты'] },
  { key: 'lidl', match: /^lidl(?:\b|\*)/u, categories: ['groceries', 'продукты'] },
  { key: 'netflix', match: /^netflix(?:\b|\*)/u, categories: ['subscriptions', 'подписки'] },
  { key: 'spotify', match: /^spotify(?:\b|\*)/u, categories: ['subscriptions', 'подписки'] },
] as const;
const normalize = (text: string) =>
  text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
export function merchantKey(description: string): string {
  const value = normalize(description);
  return merchants.find((m) => m.match.test(value))?.key ?? value;
}
// Build once for the actor's current page. Conflicting history suppresses dictionary fallback.
export function bankCategoryLookup(
  categories: readonly { id: string; name: string; direction: string }[],
  examples: readonly { comment: string | null; entry_kind: string; category_id: string }[],
) {
  const active = new Map(categories.map((c) => [c.id, c.direction]));
  const personal = new Map<string, string | null>();
  for (const example of examples) {
    if (!example.comment || active.get(example.category_id) !== example.entry_kind) continue;
    const key = example.entry_kind + '/' + merchantKey(example.comment);
    const previous = personal.get(key);
    personal.set(
      key,
      previous === undefined || previous === example.category_id ? example.category_id : null,
    );
  }
  const expenses = Map.groupBy(
    categories.filter((category) => category.direction === 'expense'),
    (category) => normalize(category.name),
  );
  return (description: string, direction: 'expense' | 'income') => {
    const key = merchantKey(description);
    if (!key) return null;
    const match = personal.get(direction + '/' + key);
    if (match === null) return null;
    if (match !== undefined) return { category_id: match, source: 'history' as const };
    if (direction !== 'expense') return null;
    const merchant = merchants.find((m) => m.key === key);
    if (!merchant) return null;
    const matches = merchant.categories.flatMap((name) => expenses.get(name) ?? []);
    return matches.length === 1
      ? { category_id: matches[0]!.id, source: 'dictionary' as const }
      : null;
  };
}
