import { convertDisplayQuantity } from './display-conversion.js';
import { useQuery } from '@tanstack/react-query';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import {
  getValuation,
  type AccountAsset,
  type GetValuation200,
  type Space,
} from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { formatExactMoney } from '../i18n/money.js';
import styles from './display-money.module.css';
import { localToday } from './journal-period.js';

const ValuationContext = createContext<
  | { asset: AccountAsset; rates?: ReadonlyMap<string, GetValuation200['rates'][number]['quote']> }
  | undefined
>(undefined);
const messages = defineMessages({
  equivalentText: {
    defaultMessage: '{original} · ≈ {converted}',
    description: 'Original amount followed by its approximate equivalent in the primary currency.',
  },
  unavailableText: {
    defaultMessage: '{original} · rate unavailable',
    description: 'Keep the original amount when its primary-currency equivalent cannot be valued.',
  },
  equivalent: {
    defaultMessage: '≈ {converted}',
    description: 'Approximate amount in the primary currency.',
  },
  unavailable: {
    defaultMessage: 'Rate unavailable',
    description: 'Keep the original amount when its primary-currency equivalent cannot be valued.',
  },
});
/** Fit the widest monetary line without changing its exact formatted content. */
export function fitSummaryAmount(
  value: HTMLElement,
  content: HTMLElement,
  minimumFontSize: number,
): boolean {
  value.style.removeProperty('font-size');
  const width = value.clientWidth;
  if (width === 0 || content.scrollWidth <= width) return false;
  const inherited = Number.parseFloat(getComputedStyle(value).fontSize);
  let lower = Math.min(inherited, minimumFontSize);
  let upper = inherited;
  value.style.fontSize = `${lower}px`;
  if (content.scrollWidth > width) return true;
  // Browser measurements also account for grouping, currency, font and letter spacing.
  for (let step = 0; step < 10; step += 1) {
    const middle = (lower + upper) / 2;
    value.style.fontSize = `${middle}px`;
    if (content.scrollWidth <= width) lower = middle;
    else upper = middle;
  }
  value.style.fontSize = `${lower}px`;
  return false;
}

/** Preserve ordinary typography when it fits; shrink long summaries before paint. */
export function SummaryAmount({ children }: { readonly children: ReactNode }) {
  const value = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const element = value.current;
    const text = content.current;
    if (!element || !text) return;
    let active = true;
    let width = element.clientWidth;
    const measure = () => {
      if (!active) return;
      const minimum = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.75;
      setOverflow(fitSummaryAmount(element, text, minimum));
      width = element.clientWidth;
    };
    measure();
    const observer = new ResizeObserver(() => {
      // Font fitting changes height; only available-width changes require another fit.
      if (element.clientWidth !== width) measure();
    });
    observer.observe(element);
    window.addEventListener('resize', measure);
    document.fonts.addEventListener('loadingdone', measure);
    void document.fonts.ready.then(measure);
    return () => {
      active = false;
      observer.disconnect();
      window.removeEventListener('resize', measure);
      document.fonts.removeEventListener('loadingdone', measure);
    };
  }, [children]);
  return (
    <div className={styles['summary']}>
      <div
        ref={value}
        className={styles['summaryValue']}
        data-overflow={overflow || undefined}
        tabIndex={overflow ? 0 : undefined}
      >
        <span ref={content} className={styles['summaryContent']}>
          {children}
        </span>
      </div>
    </div>
  );
}
export function useSpaceValuation(space: Space) {
  return useQuery({
    queryKey: spaceQueryKey(space.id, 'valuation', space.base_asset.id, localToday(space.timezone)),
    staleTime: 3600000,
    refetchInterval: 3600000,
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await getValuation(space.id, { signal });
      if (result.status !== 200) throw new Error('valuation unavailable');
      return result.data;
    },
  });
}
export function ValuationProvider({
  space,
  children,
}: {
  readonly space: Space;
  readonly children: ReactNode;
}) {
  const { data } = useSpaceValuation(space);
  const value = useMemo(() => {
    if (!data) return { asset: { ...space.base_asset, network: null, contract_address: null } };
    const rates = new Map<string, GetValuation200['rates'][number]['quote']>();
    for (const row of data.rates) {
      if (!rates.has(row.asset.id)) rates.set(row.asset.id, row.quote);
    }
    return { asset: data.asset, rates };
  }, [data, space.base_asset]);
  return <ValuationContext value={value}>{children}</ValuationContext>;
}
export function useDisplayMoney(signDisplay: 'auto' | 'exceptZero' = 'auto') {
  const valuation = useContext(ValuationContext);
  const intl = useIntl();
  function money(quantity: string, asset: AccountAsset, locale: string): ReactElement;
  function money(quantity: string, asset: AccountAsset, locale: string, text: true): string;
  function money(quantity: string, asset: AccountAsset, locale: string, text = false) {
    const format = (value: string, unit: AccountAsset) =>
      formatExactMoney(
        value,
        {
          code: unit.code,
          displayLabel: unit.short_designation ?? unit.display_name,
          decimalPlaces: unit.decimal_places,
        },
        locale,
        signDisplay,
      );
    const original = format(quantity, asset);
    if (!valuation || asset.id === valuation.asset.id)
      return text ? original : <bdi>{original}</bdi>;
    const quote = valuation.rates?.get(asset.id);
    // Imported units can share the primary currency without sharing its asset ID.
    if (quote?.source === 'Identity') return text ? original : <bdi>{original}</bdi>;
    if (!quote)
      return text ? (
        intl.formatMessage(messages.unavailableText, { original })
      ) : (
        <span className={styles['amount']}>
          <bdi>{original}</bdi>
          <span className={styles['secondary']}>{intl.formatMessage(messages.unavailable)}</span>
        </span>
      );
    const converted = format(
      convertDisplayQuantity(quantity, asset, valuation.asset, quote),
      valuation.asset,
    );
    if (text) return intl.formatMessage(messages.equivalentText, { converted, original });
    return (
      <span className={styles['amount']}>
        <bdi>{original}</bdi>
        <bdi className={styles['secondary']}>
          {intl.formatMessage(messages.equivalent, { converted })}
        </bdi>
      </span>
    );
  }
  return money;
}
