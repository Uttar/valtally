import type { Category } from '../api/generated/valtally.js';
import { defineMessages, useIntl } from 'react-intl';
import styles from './workspace.module.css';
import iconStyles from './category-appearance.module.css';
const icons = {
  food: 'M5 3v7m3-7v7M3 3v5a3 3 0 0 0 6 0V3M6 11v10M17 3c-3 3-3 7 0 9h3V3h-3m3 9v9',
  home: 'm3 11 9-8 9 8M5 10v11h5v-7h4v7h5V10',
  transport:
    'M7 3h10a3 3 0 0 1 3 3v11H4V6a3 3 0 0 1 3-3ZM4 11h16M12 3v8M7 20l-2 2m12-2 2 2M7 14h1m8 0h1',
  shopping: 'M5 7h14l2 14H3L5 7Zm3 0V6a4 4 0 0 1 8 0v1',
  health: 'M9 3h6v6h6v6h-6v6H9v-6H3V9h6V3Z',
  leisure: 'M9 18V5l11-2v13M9 9l11-2M9 18c0 4-6 4-6 1s6-4 6-1Zm11-2c0 4-6 4-6 1s6-4 6-1Z',
  income: 'M4 17 10 11l4 4 6-10M14 5h6v6M3 21h18',
  other: 'm12 3 9 9-9 9-9-9 9-9Z',
  groceries: 'M3 4h2l3 12h11l2-9H6M9 20h1m7 0h1M12 3v7m-3-4 3-3 3 3',
  cafe: 'M4 8h12v8a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8Zm12 1h2a3 3 0 0 1 0 6h-2M7 2v3m5-3v3M3 23h15',
  car: 'm3 10 3-6h12l3 6v9H3v-9Zm0 0h18M6 14h2m8 0h2M5 19v3m14-3v3',
  clothing: 'm8 3-6 4 3 5 3-2v11h8V10l3 2 3-5-6-4c0 5-8 5-8 0Z',
  electronics: 'M3 4h18v13H3V4Zm5 17h8m-4-4v4',
  tools: 'm14 3-3 3 2 5 5 2 3-3a6 6 0 0 1-8 7l-6 5-4-4 6-6a6 6 0 0 1 5-9Z',
  communication: 'M7 2h10v20H7V2Zm0 4h10M10 18h4',
  subscriptions: 'M4 5h16v15H4V5ZM8 2v6m8-6v6M4 10h16m-10 3 5 3-5 2v-5Z',
  travel: 'm21 3-3 10-5 1-1 7-3-3v-5l-6-3 2-2 7 1 6-6h3Z',
  family:
    'M9 7a3 3 0 1 0-6 0 3 3 0 0 0 6 0Zm12 0a3 3 0 1 0-6 0 3 3 0 0 0 6 0ZM2 21v-6a4 4 0 0 1 7-2m13 8v-6a4 4 0 0 0-7-2M14 15a2 2 0 1 0-4 0 2 2 0 0 0 4 0Zm-6 7v-2a4 4 0 0 1 8 0v2',
  pets: 'M9 14c2-4 4-4 6 0l3 4c1 4-5 3-6 2-1 1-7 2-6-2l3-4ZM5 5c3 0 3 5 0 5s-3-5 0-5Zm6-3c3 0 3 5 0 5s-3-5 0-5Zm7 2c3 0 3 5 0 5s-3-5 0-5Zm3 8h.1',
  education: 'm2 8 10-5 10 5-10 5L2 8Zm4 3v6c3 4 9 4 12 0v-6M22 8v9',
  payments: 'M6 3h12v19l-3-2-3 2-3-2-3 2V3Zm3 5h6m-6 4h6m-6 4h3',
  gift: 'M3 8h18v5H3V8Zm2 5v8h14v-8M12 8v13M12 8C3 9 5 1 9 3l3 5Zm0 0c9 1 7-7 3-5l-3 5Z',
  charity: 'M12 12 6 6c-4-5-8 3-4 5l10 10 10-10c4-2 0-10-4-5l-6 6Z',
  business: 'M3 7h18v14H3V7Zm5 0V3h8v4M3 12c5 4 13 4 18 0m-9 1v4',
} as const;
const decorations = {
  ...icons,
  house: icons.home,
  building: 'M4 21h16M6 21V3h12v18M9 6h1m4 0h1M9 10h1m4 0h1M9 14h1m4 0h1M11 21v-4h2v4',
  sailboat: 'M3 16h18l-3 5H6l-3-5Zm9-13v11H4l8-11Zm3 2 5 9h-5V5Z',
  gem: 'm3 9 4-5h10l4 5-9 12L3 9Zm0 0h18M8 9l4 12 4-12',
  coins:
    'M3 7c0-4 14-4 14 0s-14 4-14 0Zm0 0v4c0 4 14 4 14 0V7M6 15v3c0 4 15 4 15 0v-6m-4-3c5 1 5 5-1 6',
  watch: 'm9 6 1-4h4l1 4m-6 12 1 4h4l1-4M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-7-4v4l3 2',
  box: 'm3 7 9-4 9 4v11l-9 4-9-4V7Zm0 0 9 4 9-4m-9 4v11',
} as const;
const messages = defineMessages({
  business: { defaultMessage: 'Business', description: 'Category icon choice.' },
  charity: { defaultMessage: 'Charity', description: 'Category icon choice.' },
  gift: { defaultMessage: 'Gifts', description: 'Category icon choice.' },
  payments: { defaultMessage: 'Payments', description: 'Category icon choice.' },
  education: { defaultMessage: 'Education', description: 'Category icon choice.' },
  pets: { defaultMessage: 'Pets', description: 'Category icon choice.' },
  family: { defaultMessage: 'Family', description: 'Category icon choice.' },
  travel: { defaultMessage: 'Travel', description: 'Category icon choice.' },
  subscriptions: { defaultMessage: 'Subscriptions', description: 'Category icon choice.' },
  communication: { defaultMessage: 'Communication', description: 'Category icon choice.' },
  tools: { defaultMessage: 'Tools and repairs', description: 'Category icon choice.' },
  electronics: { defaultMessage: 'Electronics', description: 'Category icon choice.' },
  clothing: { defaultMessage: 'Clothing', description: 'Category icon choice.' },
  car: { defaultMessage: 'Car', description: 'Category icon choice.' },
  cafe: { defaultMessage: 'Cafe', description: 'Category icon choice.' },
  groceries: { defaultMessage: 'Groceries', description: 'Category icon choice.' },
  icon: { defaultMessage: 'Category icon', description: 'Optional category appearance control.' },
  color: { defaultMessage: 'Category color', description: 'Optional decorative category color.' },
  noColor: {
    defaultMessage: 'No color',
    description: 'Category has no assigned decorative color.',
  },
  clear: { defaultMessage: 'Clear color', description: 'Remove an optional category color.' },
  none: { defaultMessage: 'No icon', description: 'Keep the category name without an icon.' },
  order: {
    defaultMessage: 'Display order (lower first)',
    description: 'Explicit category management order; ties use stable identity.',
  },
  food: { defaultMessage: 'Food', description: 'Category icon choice.' },
  home: { defaultMessage: 'Home', description: 'Category icon choice.' },
  transport: { defaultMessage: 'Transport', description: 'Category icon choice.' },
  shopping: { defaultMessage: 'Shopping', description: 'Category icon choice.' },
  health: { defaultMessage: 'Health', description: 'Category icon choice.' },
  leisure: { defaultMessage: 'Leisure', description: 'Category icon choice.' },
  income: { defaultMessage: 'Income', description: 'Category icon choice.' },
  other: { defaultMessage: 'Other', description: 'Category icon choice.' },
});
export interface CategoryAppearanceDraft {
  icon: Exclude<Category['icon'], undefined>;
  color: string | null;
  sort_order: number;
}
export const emptyCategoryAppearance: CategoryAppearanceDraft = {
  icon: null,
  color: null,
  sort_order: 0,
};
export function CategoryDecoration({
  icon,
  color,
}: {
  icon?: string | null;
  color?: string | null;
}) {
  const validColor = color && /^#[0-9a-fA-F]{6}$/.test(color) ? color : null;
  if (!icon || !Object.hasOwn(decorations, icon)) {
    return validColor ? (
      <span
        className={iconStyles['colorMarker']}
        aria-hidden="true"
        style={{ backgroundColor: validColor }}
      />
    ) : null;
  }
  return (
    <span className={iconStyles['decoration']} aria-hidden="true" data-category-icon={icon}>
      {validColor ? (
        <span className={iconStyles['tint']} style={{ backgroundColor: validColor }} />
      ) : null}
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={decorations[icon as keyof typeof decorations]} />
      </svg>
    </span>
  );
}
export function DecorationChoices<T extends string | null>({
  name,
  legend,
  options,
  value,
  onChange,
}: {
  name: string;
  legend: string;
  options: readonly { icon: T; label: string }[];
  value: T;
  onChange: (icon: T) => void;
}) {
  return (
    <fieldset className={iconStyles['picker']}>
      <legend>{legend}</legend>
      <div className={iconStyles['choices']}>
        {options.map(({ icon, label }) => (
          <label key={icon ?? 'none'} className={iconStyles['choice']} title={label}>
            <input
              type="radio"
              name={name}
              value={icon ?? ''}
              checked={value === icon}
              onChange={() => onChange(icon)}
            />
            {icon ? (
              <CategoryDecoration icon={icon} />
            ) : (
              <svg
                aria-hidden="true"
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              >
                <path d="m6 6 12 12M6 18 18 6" />
              </svg>
            )}
            <span className={iconStyles['label']}>{label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
export function CategoryAppearanceFields({
  value,
  onChange,
  advanced = true,
}: {
  advanced?: boolean;
  value: CategoryAppearanceDraft;
  onChange: (value: CategoryAppearanceDraft) => void;
}) {
  const intl = useIntl();
  return (
    <>
      <DecorationChoices
        name="category-icon"
        legend={intl.formatMessage(messages.icon)}
        options={([null, ...Object.keys(icons)] as CategoryAppearanceDraft['icon'][]).map(
          (icon) => ({
            icon,
            label: intl.formatMessage(icon ? messages[icon] : messages.none),
          }),
        )}
        value={value.icon}
        onChange={(icon) => onChange({ ...value, icon })}
      />
      {advanced ? (
        <>
          <label className={styles['field']}>
            {intl.formatMessage(messages.color)}
            <input
              className={styles['colorInput']}
              type="color"
              value={value.color ?? '#808080'}
              onChange={(e) => onChange({ ...value, color: e.target.value })}
            />
            <small>{value.color ?? intl.formatMessage(messages.noColor)}</small>
          </label>
          <button
            type="button"
            disabled={!value.color}
            onClick={() => onChange({ ...value, color: null })}
          >
            {intl.formatMessage(messages.clear)}
          </button>
          <label className={styles['field']}>
            {intl.formatMessage(messages.order)}
            <input
              type="number"
              min={-1000000}
              max={1000000}
              step={1}
              required
              value={Number.isFinite(value.sort_order) ? value.sort_order : ''}
              onChange={(e) => onChange({ ...value, sort_order: e.target.valueAsNumber })}
            />
          </label>
        </>
      ) : null}
    </>
  );
}
