import { useDisplayMoney } from './display-money.js';
import { Fragment, useId, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { defineMessages, useIntl } from 'react-intl';
import {
  useGetPreferences,
  useUpdatePreferences,
  getGetPreferencesQueryKey,
  useGetCategory,
  type TransactionCommand,
  type AccountAsset,
} from '../api/generated/valtally.js';
import {
  MoneyField,
  parseExactMoneyInput,
  formatExactDecimal,
  formatExactMoney,
} from '../i18n/money.js';
import { EntryPicker } from './entry-picker.js';
import { FormAlert } from './credential-form.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import styles from './workspace.module.css';
import form from '../styles/form.module.css';

export const itemMessages = defineMessages({
  enabled: {
    defaultMessage: 'Transaction itemization',
    description: 'User preference showing line item controls.',
  },
  hint: {
    defaultMessage:
      'Show line items and category allocations in expenses and income. Turning this off keeps saved line items.',
    description: 'Explain the default-off itemization preference.',
  },
  title: { defaultMessage: 'Items', description: 'Transaction itemization section.' },
  add: { defaultMessage: 'Add item', description: 'Append a manual transaction item.' },
  newItem: { defaultMessage: 'New item', description: 'Receipt row with no name yet.' },
  checkItem: {
    defaultMessage: 'Check item',
    description: 'Collapsed receipt row has invalid fields.',
  },
  checkCalculation: {
    defaultMessage: 'Check calculation',
    description: 'Collapsed receipt row has inconsistent quantity, price and total.',
  },
  done: {
    defaultMessage: 'Done',
    description: 'Collapse the current receipt item and keep its draft.',
  },
  unavailableCategory: {
    defaultMessage: 'Category name unavailable',
    description: 'A category name could not be resolved in a receipt allocation.',
  },
  overrideCategory: {
    defaultMessage: 'Item-specific category',
    description: 'An item has a category override whose name is unavailable.',
  },
  inheritedCategory: {
    defaultMessage: 'Transaction category',
    description: 'Default category for an item without an override.',
  },
  nonnegative: {
    defaultMessage: 'Enter zero or a positive amount.',
    description: 'Item amount, price and discount cannot be negative.',
  },
  positiveQuantity: {
    defaultMessage: 'Enter a quantity greater than zero.',
    description: 'Receipt item quantity must be positive.',
  },
  remove: { defaultMessage: 'Remove item', description: 'Remove one draft item.' },
  up: { defaultMessage: 'Move item up', description: 'Move this draft item one position earlier.' },
  down: {
    defaultMessage: 'Move item down',
    description: 'Move this draft item one position later.',
  },
  position: {
    defaultMessage: 'Item {position} of {count}',
    description: 'Accessible current item position and item count.',
  },
  name: {
    defaultMessage: 'Item name',
    description: 'Description of an individual purchased item.',
  },
  amount: {
    defaultMessage: 'Total ({currency})',
    description: 'Final receipt item amount after discounts, labelled with its currency code.',
  },
  quantity: {
    defaultMessage: 'Quantity',
    description: 'Optional count or weight for a transaction item.',
  },
  unit: {
    defaultMessage: 'Unit',
    description: 'Optional measurement unit for a transaction item.',
  },
  price: {
    defaultMessage: 'Unit price',
    description: 'Optional price per unit for a transaction item.',
  },
  discount: {
    defaultMessage: 'Item discount',
    description: 'Optional discount recorded on a transaction item.',
  },
  category: {
    defaultMessage: 'Item category',
    description: 'Choose an existing category for this item.',
  },
  inherit: {
    defaultMessage: 'Use transaction category',
    description: 'Clear an item category override.',
  },
  more: {
    defaultMessage: 'Quantity, price and discount',
    description: 'Reveal optional item detail fields.',
  },
  remainder: {
    defaultMessage: 'Without itemization: {amount}',
    description: 'Exact undetailed remainder allocated to the operation category.',
  },
  excess: {
    defaultMessage: 'Item totals exceed the transaction amount.',
    description: 'Reject overspecified transaction items.',
  },
  invalid: {
    defaultMessage: 'Check item names, amounts and optional quantities.',
    description: 'Invalid manual itemization fields.',
  },
  mismatch: {
    defaultMessage:
      'Quantity × unit price − discount differs from the item total. Check these values; the item total is used.',
    description: 'Visible exact item arithmetic discrepancy without automatic rounding.',
  },
  allocation: {
    defaultMessage: 'Category allocation',
    description: 'Confirmed distribution of the operation amount across categories.',
  },
  saved: {
    defaultMessage: 'Preference saved.',
    description: 'Successful itemization preference update.',
  },
});
export type Item = NonNullable<TransactionCommand['items']>[number];
export type ItemDraft = {
  key: string;
  name: string;
  amount: string;
  quantity: string;
  unit: string;
  unit_price: string;
  discount: string;
  category_id?: string;
  locale: string;
  invalidLocaleFields?: readonly string[];
};
export function itemDrafts(items: readonly Item[], locale: string): ItemDraft[] {
  return items.map((i) => ({
    key: crypto.randomUUID(),
    name: i.name,
    amount: formatExactDecimal(i.amount, locale),
    quantity: i.quantity === undefined ? '' : formatExactDecimal(i.quantity, locale),
    unit: i.unit ?? '',
    unit_price: i.unit_price === undefined ? '' : formatExactDecimal(i.unit_price, locale),
    discount: i.discount === undefined ? '' : formatExactDecimal(i.discount, locale),
    ...(i.category_id ? { category_id: i.category_id } : {}),
    locale,
  }));
}
// Share the first invalid field with the editor so a collapsed draft can be repaired on submit.
function readItemDraft(d: ItemDraft, scale: number): Item | string {
  if (!d.name.trim() || d.name.length > 240) return 'name';
  if (d.invalidLocaleFields?.length) return d.invalidLocaleFields[0]!;
  const amount = parseExactMoneyInput(d.amount, d.locale, scale);
  if (amount === undefined || amount.startsWith('-')) return 'amount';
  const quantity = d.quantity === '' ? undefined : parseExactMoneyInput(d.quantity, d.locale, 6);
  if (d.quantity !== '' && (quantity === undefined || quantity === '0' || quantity.startsWith('-')))
    return 'quantity';
  const price =
    d.unit_price === '' ? undefined : parseExactMoneyInput(d.unit_price, d.locale, scale);
  if (d.unit_price !== '' && (price === undefined || price.startsWith('-'))) return 'unit_price';
  const discount =
    d.discount === '' ? undefined : parseExactMoneyInput(d.discount, d.locale, scale);
  if (d.discount !== '' && (discount === undefined || discount.startsWith('-'))) return 'discount';
  return {
    name: d.name,
    amount,
    ...(d.category_id ? { category_id: d.category_id } : {}),
    ...(quantity === undefined ? {} : { quantity }),
    ...(d.unit.trim() ? { unit: d.unit } : {}),
    ...(price === undefined ? {} : { unit_price: price }),
    ...(discount === undefined ? {} : { discount }),
  };
}
export function parseItemDrafts(drafts: readonly ItemDraft[], scale: number): Item[] | undefined {
  const result: Item[] = [];
  for (const draft of drafts) {
    const item = readItemDraft(draft, scale);
    if (typeof item === 'string') return undefined;
    result.push(item);
  }
  return result;
}
export function localizeItemDraft(d: ItemDraft, locale: string, scale: number): ItemDraft {
  if (d.locale === locale) return d;
  const invalid = new Set(d.invalidLocaleFields ?? []);
  const convert = (key: 'amount' | 'quantity' | 'unit_price' | 'discount', places: number) => {
    const s = d[key];
    if (!s) return s;
    const canonical = parseExactMoneyInput(s, d.locale, places);
    if (canonical === undefined) {
      invalid.add(key);
      return s;
    }
    return formatExactDecimal(canonical, locale);
  };
  const converted = {
    ...d,
    locale,
    amount: convert('amount', scale),
    quantity: convert('quantity', 6),
    unit_price: convert('unit_price', scale),
    discount: convert('discount', scale),
  };
  return { ...converted, invalidLocaleFields: [...invalid] };
}
export const itemAtoms = (s: string, scale: number): bigint => {
  const [a = '0', b = ''] = s.split('.');
  return BigInt(a + b.padEnd(scale, '0'));
};
export const itemAmountFromAtoms = (a: bigint, scale: number): string => {
  if (!scale) return String(a);
  const s = String(a < 0n ? -a : a).padStart(scale + 1, '0');
  const fraction = s.slice(-scale).replace(/0+$/, '');
  return (a < 0n ? '-' : '') + s.slice(0, -scale) + (fraction ? '.' + fraction : '');
};
export function itemMismatch(i: Item, scale: number): boolean {
  return (
    i.quantity !== undefined &&
    i.unit_price !== undefined &&
    itemAtoms(i.quantity, 6) * itemAtoms(i.unit_price, scale) -
      itemAtoms(i.discount ?? '0', scale) * 1000000n !==
      itemAtoms(i.amount, scale) * 1000000n
  );
}
export function useItemization(): boolean {
  const preferences = useGetPreferences();
  return preferences.data?.status === 200 && preferences.data.data.transaction_itemization === true;
}
export function ItemizationPreference(): ReactNode {
  const intl = useIntl();
  const id = useId();
  const client = useQueryClient();
  const pref = useGetPreferences();
  const update = useUpdatePreferences();
  const current = pref.data?.status === 200 ? pref.data : undefined;
  const tag = current?.headers.get('etag');
  return (
    <div className={form['preferenceItem']}>
      <label className={form['preferenceChoice']}>
        <input
          type="checkbox"
          name="transaction-itemization"
          aria-describedby={id}
          checked={current?.data.transaction_itemization ?? false}
          disabled={!tag || pref.isFetching || update.isPending}
          onChange={(e) => {
            if (!tag || !current) return;
            update.mutate(
              {
                data: {
                  ui_locale: current.data.ui_locale,
                  transaction_itemization: e.target.checked,
                },
                headers: { 'if-match': tag },
              },
              {
                onSuccess: (r) => {
                  if (r.status === 200) client.setQueryData(getGetPreferencesQueryKey(), r);
                },
                onSettled: () => {
                  void client.invalidateQueries({ queryKey: getGetPreferencesQueryKey() });
                },
              },
            );
          }}
        />
        {intl.formatMessage(itemMessages.enabled)}
      </label>
      <p id={id}>{intl.formatMessage(itemMessages.hint)}</p>
      {pref.error || update.error ? (
        <FormAlert message={problemMessage(problemCodeOf(pref.error ?? update.error))} />
      ) : null}
      {update.isSuccess ? <p role="status">{intl.formatMessage(itemMessages.saved)}</p> : null}
    </div>
  );
}
function ItemCategory({ spaceId, id }: { spaceId: string; id: string }): ReactNode {
  const intl = useIntl();
  const c = useGetCategory(spaceId, id);
  return (
    <bdi>
      {c.data?.status === 200
        ? c.data.data.name
        : intl.formatMessage(itemMessages.unavailableCategory)}
    </bdi>
  );
}
// Give long localized decimals soft line breaks without changing any copied or spoken digits.
function breakableAmount(formatted: string): ReactNode {
  return formatted.match(/\p{Nd}{1,6}\P{Nd}*|\P{Nd}+/gu)?.map((part, index) => (
    <Fragment key={index}>
      {index > 0 ? <wbr /> : null}
      {part}
    </Fragment>
  ));
}
function ItemRow({
  spaceId,
  kind,
  draft,
  asset,
  expanded,
  showErrors,
  position,
  count,
  onToggle,
  onChange,
  onRemove,
  onMove,
}: {
  spaceId: string;
  kind: 'expense' | 'income';
  draft: ItemDraft;
  asset: AccountAsset;
  expanded: boolean;
  showErrors: boolean;
  position: number;
  count: number;
  onToggle: () => void;
  onChange: (d: ItemDraft) => void;
  onRemove: () => void;
  onMove: (direction: -1 | 1) => void;
}): ReactNode {
  const intl = useIntl();
  const t = (k: keyof typeof itemMessages) => intl.formatMessage(itemMessages[k]);
  const panelId = useId();
  const name = useRef<HTMLInputElement>(null);
  const category = useGetCategory(spaceId, draft.category_id ?? '', {
    query: { enabled: !!draft.category_id },
  });
  const value = category.data?.status === 200 ? category.data.data : undefined;
  const scale = asset.decimal_places;
  const item = readItemDraft(draft, scale);
  const invalidField = typeof item === 'string' ? item : undefined;
  const mismatch = typeof item !== 'string' && itemMismatch(item, scale);
  const amount =
    typeof item !== 'string'
      ? item.amount
      : parseExactMoneyInput(draft.amount, draft.locale, scale);
  const amountText =
    amount === undefined || draft.invalidLocaleFields?.includes('amount')
      ? draft.amount
      : formatExactMoney(
          amount,
          {
            code: asset.code,
            displayLabel: asset.short_designation ?? asset.display_name,
            decimalPlaces: scale,
          },
          intl.locale,
        );
  const positionText = intl.formatMessage(itemMessages.position, { position, count });
  const set = (
    key: 'name' | 'amount' | 'quantity' | 'unit' | 'unit_price' | 'discount',
    value: string,
  ) =>
    onChange({
      ...draft,
      [key]: value,
      invalidLocaleFields: draft.invalidLocaleFields?.filter((f) => f !== key) ?? [],
    });
  const invalid = (key: string) =>
    (showErrors && invalidField === key) || !!draft.invalidLocaleFields?.includes(key);
  function move(direction: -1 | 1) {
    flushSync(() => onMove(direction));
    name.current?.focus();
  }
  return (
    <li className={styles['receiptRow']}>
      <div className={expanded ? styles['itemActions'] : undefined}>
        {expanded ? (
          <>
            <span className={styles['itemPosition']}>{positionText}</span>
            {([-1, 1] as const).map((direction) => {
              const label = t(direction < 0 ? 'up' : 'down');
              return (
                <button
                  key={direction}
                  type="button"
                  aria-label={label}
                  title={label}
                  disabled={direction < 0 ? position === 1 : position === count}
                  onClick={() => move(direction)}
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    aria-hidden="true"
                  >
                    <path d={direction < 0 ? 'm6 14 6-6 6 6' : 'm6 10 6 6 6-6'} />
                  </svg>
                </button>
              );
            })}
            <button
              type="button"
              className={styles['itemRemove']}
              title={t('remove')}
              aria-label={t('remove')}
              onClick={onRemove}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" />
              </svg>
            </button>
          </>
        ) : null}
        <button
          type="button"
          className={expanded ? styles['itemDone'] : styles['itemToggle']}
          data-item-toggle
          aria-expanded={expanded}
          aria-controls={panelId}
          aria-invalid={(!expanded && showErrors && !!invalidField) || undefined}
          onClick={(event) => {
            event.currentTarget.focus();
            onToggle();
          }}
        >
          {expanded ? (
            t('done')
          ) : (
            <>
              <span className={styles['visuallyHidden']}>{positionText}</span>
              <span className={styles['itemSummaryLine']}>
                <span className={styles['itemDescription']}>
                  <bdi title={draft.name}>{draft.name.trim() || t('newItem')}</bdi>
                  {draft.category_id ? (
                    <small>
                      <bdi>{value?.name ?? t('overrideCategory')}</bdi>
                    </small>
                  ) : null}
                  {invalidField || mismatch ? (
                    <small className={styles['itemIssue']}>
                      {invalidField ? t('checkItem') : t('checkCalculation')}
                    </small>
                  ) : null}
                </span>
                <bdi className={styles['itemTotal']} title={amountText}>
                  {amountText ? breakableAmount(amountText) : null}
                </bdi>
              </span>
              <span className={styles['itemChevron']} aria-hidden="true" />
            </>
          )}
        </button>
      </div>
      <div id={panelId} hidden={!expanded}>
        {expanded ? (
          <fieldset className={styles['itemRow']}>
            <legend className={styles['visuallyHidden']}>{positionText}</legend>
            <div className={styles['itemMainFields']}>
              <label>
                {t('name')}
                <input
                  ref={name}
                  name="item-name"
                  dir="auto"
                  required
                  maxLength={240}
                  aria-invalid={invalid('name')}
                  value={draft.name}
                  onChange={(e) => set('name', e.target.value)}
                />
              </label>
              <MoneyField
                name="item-amount"
                label={intl.formatMessage(itemMessages.amount, { currency: asset.code })}
                decimalPlaces={scale}
                invalid={invalid('amount')}
                errorMessage={amount?.startsWith('-') ? t('nonnegative') : undefined}
                value={draft.amount}
                onChange={(v) => set('amount', v)}
              />
              <div className={styles['itemCategory']}>
                <EntryPicker
                  spaceId={spaceId}
                  kind={kind}
                  label={t('category')}
                  placeholder={t(draft.category_id ? 'overrideCategory' : 'inheritedCategory')}
                  selected={value}
                  onSelect={(c) => onChange({ ...draft, category_id: c.id })}
                />
                {draft.category_id ? (
                  <button
                    type="button"
                    aria-label={t('inherit')}
                    title={t('inherit')}
                    onClick={() => {
                      const d = { ...draft };
                      delete d.category_id;
                      onChange(d);
                    }}
                  >
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      aria-hidden="true"
                    >
                      <path d="m4 4 8 8m0-8-8 8" />
                    </svg>
                  </button>
                ) : null}
              </div>
            </div>
            <details className={styles['itemExtra']}>
              <summary>{t('more')}</summary>
              <div className={styles['itemExtraFields']}>
                <MoneyField
                  required={false}
                  name="item-quantity"
                  label={t('quantity')}
                  decimalPlaces={6}
                  invalid={invalid('quantity')}
                  errorMessage={
                    invalidField === 'quantity' &&
                    parseExactMoneyInput(draft.quantity, draft.locale, 6) !== undefined &&
                    !draft.invalidLocaleFields?.includes('quantity')
                      ? t('positiveQuantity')
                      : undefined
                  }
                  value={draft.quantity}
                  onChange={(v) => set('quantity', v)}
                />
                <label>
                  {t('unit')}
                  <input
                    name="item-unit"
                    dir="auto"
                    maxLength={24}
                    value={draft.unit}
                    onChange={(e) => set('unit', e.target.value)}
                  />
                </label>
                <MoneyField
                  required={false}
                  name="item-unit-price"
                  label={t('price')}
                  decimalPlaces={scale}
                  invalid={invalid('unit_price')}
                  errorMessage={
                    draft.unit_price.trim().startsWith('-') ? t('nonnegative') : undefined
                  }
                  value={draft.unit_price}
                  onChange={(v) => set('unit_price', v)}
                />
                <MoneyField
                  required={false}
                  name="item-discount"
                  label={t('discount')}
                  decimalPlaces={scale}
                  invalid={invalid('discount')}
                  errorMessage={
                    draft.discount.trim().startsWith('-') ? t('nonnegative') : undefined
                  }
                  value={draft.discount}
                  onChange={(v) => set('discount', v)}
                />
              </div>
            </details>
            {mismatch ? <p role="status">{t('mismatch')}</p> : null}
          </fieldset>
        ) : null}
      </div>
    </li>
  );
}
export function TransactionItemsEditor({
  spaceId,
  kind,
  items,
  total,
  asset,
  categoryId,
  showErrors,
  onChange,
}: {
  spaceId: string;
  categoryId: string | undefined;
  kind: 'expense' | 'income';
  items: ItemDraft[];
  total: string | undefined;
  asset: AccountAsset;
  showErrors: boolean;
  onChange: (items: ItemDraft[]) => void;
}): ReactNode {
  const intl = useIntl();
  const [activeKey, setActiveKey] = useState<string>();
  const list = useRef<HTMLOListElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const scale = asset.decimal_places;
  const parsed = parseItemDrafts(items, scale);
  const sum = parsed?.reduce((a, i) => a + itemAtoms(i.amount, scale), 0n);
  const remaining =
    sum !== undefined && total !== undefined && !total.startsWith('-')
      ? itemAtoms(total, scale) - sum
      : undefined;
  const allocation = new Map<string, bigint>();
  if (parsed && remaining !== undefined && remaining >= 0n && categoryId) {
    for (const i of parsed) {
      const id = i.category_id ?? categoryId;
      allocation.set(id, (allocation.get(id) ?? 0n) + itemAtoms(i.amount, scale));
    }
    allocation.set(categoryId, (allocation.get(categoryId) ?? 0n) + remaining);
  }
  function addItem() {
    const draft: ItemDraft = {
      key: crypto.randomUUID(),
      name: '',
      amount: '',
      quantity: '',
      unit: '',
      unit_price: '',
      discount: '',
      locale: intl.locale,
    };
    flushSync(() => {
      setActiveKey(draft.key);
      onChange([...items, draft]);
    });
    list.current?.querySelector<HTMLInputElement>('input[name="item-name"]')?.focus();
  }
  function removeItem(index: number) {
    flushSync(() => {
      setActiveKey(undefined);
      onChange(items.filter((_, i) => i !== index));
    });
    const rows = list.current?.querySelectorAll<HTMLButtonElement>('[data-item-toggle]');
    (rows?.[index] ?? rows?.[index - 1] ?? addButton.current)?.focus();
  }
  return (
    <div className={styles['itemization']}>
      {items.length ? (
        <ol ref={list} className={styles['receiptList']}>
          {items.map((d, index) => (
            <ItemRow
              key={d.key}
              spaceId={spaceId}
              kind={kind}
              draft={d}
              asset={asset}
              position={index + 1}
              count={items.length}
              expanded={activeKey === d.key}
              showErrors={showErrors}
              onToggle={() => setActiveKey(activeKey === d.key ? undefined : d.key)}
              onMove={(direction) => {
                const next = index + direction;
                if (next < 0 || next >= items.length) return;
                const reordered = [...items];
                [reordered[index], reordered[next]] = [items[next]!, d];
                onChange(reordered);
              }}
              onChange={(value) => onChange(items.map((i) => (i.key === d.key ? value : i)))}
              onRemove={() => removeItem(index)}
            />
          ))}
        </ol>
      ) : null}
      <div className={styles['itemListFooter']}>
        <button ref={addButton} type="button" disabled={items.length >= 200} onClick={addItem}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path d="M8 3v10M3 8h10" />
          </svg>
          {intl.formatMessage(itemMessages.add)}
        </button>
        {remaining === undefined ? null : remaining < 0n ? (
          <p role="alert" className={styles['itemIssue']}>
            {intl.formatMessage(itemMessages.excess)}
          </p>
        ) : (
          <p>
            {intl.formatMessage(itemMessages.remainder, {
              amount: (
                <bdi>
                  {breakableAmount(
                    formatExactDecimal(itemAmountFromAtoms(remaining, scale), intl.locale),
                  )}
                </bdi>
              ),
            })}
          </p>
        )}
      </div>
      {items.length ? (
        <CategoryAllocations
          spaceId={spaceId}
          allocations={[...allocation]
            .filter(([, a]) => a > 0n)
            .map(([id, a]) => ({ id, amount: itemAmountFromAtoms(a, scale) }))}
        />
      ) : null}
    </div>
  );
}
export function CategoryAllocations({
  spaceId,
  allocations,
  asset,
}: {
  spaceId: string;
  asset?: AccountAsset | undefined;
  allocations: readonly { id: string; amount: string }[];
}): ReactNode {
  const intl = useIntl();
  const money = useDisplayMoney();
  if (!allocations.length) return null;
  return (
    <section>
      <h4>{intl.formatMessage(itemMessages.allocation)}</h4>
      <dl>
        {allocations.map((a) => (
          <div key={a.id}>
            <dt>
              <ItemCategory spaceId={spaceId} id={a.id} />
            </dt>
            <dd>
              <bdi>
                {asset
                  ? money(a.amount.replace(/^-/u, ''), asset, intl.locale)
                  : breakableAmount(formatExactDecimal(a.amount.replace(/^-/u, ''), intl.locale))}
              </bdi>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
export function TransactionItemsView({
  spaceId,
  items,
  asset,
}: {
  spaceId: string;
  items: readonly Item[];
  asset: AccountAsset | undefined;
}): ReactNode {
  const intl = useIntl();
  const money = useDisplayMoney();
  const amount = (value: string) =>
    asset ? money(value, asset, intl.locale) : formatExactDecimal(value, intl.locale);
  if (!items.length) return null;
  return (
    <section>
      <h3>{intl.formatMessage(itemMessages.title)}</h3>
      <ul>
        {items.map((i, n) => (
          <li key={n}>
            <bdi>{i.name}</bdi>
            {
              // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Language-neutral layout spacing or separator.
              ' — '
            }
            <bdi>{amount(i.amount)}</bdi>
            {i.category_id ? (
              <>
                {' · '}
                <ItemCategory spaceId={spaceId} id={i.category_id} />
              </>
            ) : null}
            {i.quantity !== undefined ? (
              <dl>
                <dt>{intl.formatMessage(itemMessages.quantity)}</dt>
                <dd>
                  <bdi>{formatExactDecimal(i.quantity, intl.locale)}</bdi> <bdi>{i.unit}</bdi>
                </dd>
              </dl>
            ) : null}
            {i.unit_price !== undefined ? (
              <dl>
                <dt>{intl.formatMessage(itemMessages.price)}</dt>
                <dd>
                  <bdi>{amount(i.unit_price)}</bdi>
                </dd>
              </dl>
            ) : null}
            {i.discount !== undefined ? (
              <dl>
                <dt>{intl.formatMessage(itemMessages.discount)}</dt>
                <dd>
                  <bdi>{amount(i.discount)}</bdi>
                </dd>
              </dl>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
