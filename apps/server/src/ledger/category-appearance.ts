/** Presentation only: no category identity, tree membership or financial effect. */
export const CATEGORY_ICONS = [
  'food',
  'home',
  'transport',
  'shopping',
  'health',
  'leisure',
  'income',
  'other',
  'groceries',
  'cafe',
  'car',
  'clothing',
  'electronics',
  'tools',
  'communication',
  'subscriptions',
  'travel',
  'family',
  'pets',
  'education',
  'payments',
  'gift',
  'charity',
  'business',
] as const;
export interface CategoryAppearance {
  readonly icon?: string | null;
  readonly color?: string | null;
  readonly sort_order?: number;
}
export function categoryAppearanceFields(
  value: CategoryAppearance,
): ('icon' | 'color' | 'sort_order')[] {
  const fields: ('icon' | 'color' | 'sort_order')[] = [];
  if (
    value.icon !== undefined &&
    value.icon !== null &&
    !(CATEGORY_ICONS as readonly string[]).includes(value.icon)
  )
    fields.push('icon');
  if (value.color !== undefined && value.color !== null && !/^#[0-9a-fA-F]{6}$/.test(value.color))
    fields.push('color');
  if (
    value.sort_order !== undefined &&
    (!Number.isSafeInteger(value.sort_order) || Math.abs(value.sort_order) > 1000000)
  )
    fields.push('sort_order');
  return fields;
}
/** An absent metadata extension retains legacy idempotency digests. */
export function categoryAppearanceDigest(value: CategoryAppearance): unknown[] {
  return value.icon === undefined && value.color === undefined && value.sort_order === undefined
    ? []
    : [{ category_appearance: categoryAppearanceChanges(value) }];
}
export function categoryAppearanceChanges(value: CategoryAppearance): CategoryAppearance {
  return {
    ...(value.icon === undefined ? {} : { icon: value.icon }),
    ...(value.color === undefined ? {} : { color: value.color }),
    ...(value.sort_order === undefined ? {} : { sort_order: value.sort_order }),
  };
}
