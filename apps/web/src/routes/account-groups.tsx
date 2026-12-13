import { useSpaceDisplay } from './use-space-display.js';
import { FormAlert } from './credential-form.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { useQuery } from '@tanstack/react-query';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import {
  getAccountGroupSummary,
  type Account,
  type AccountAsset,
  type GetAccountGroupSummary200,
  type Space,
} from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { SummaryAmount } from './display-money.js';
import { formatExactDecimal, formatExactMoney } from '../i18n/money.js';
import styles from './account-groups.module.css';

export const accountGroups = [
  'money',
  'receivables',
  'liabilities',
  'investments',
  'property',
] as const;
export type AccountGroup = (typeof accountGroups)[number];
export const accountGroupMessages = defineMessages({
  money: { defaultMessage: 'Money', description: 'Account group for cash and everyday funds.' },
  receivables: {
    defaultMessage: 'Owed to me',
    description: 'Account group for money others owe the owner.',
  },
  liabilities: { defaultMessage: 'I owe', description: 'Account group for owner liabilities.' },
  investments: {
    defaultMessage: 'Investments',
    description: 'Account group for investment holdings.',
  },
  property: {
    defaultMessage: 'Property',
    description: 'Account group for recorded property values.',
  },
  groupCount: {
    defaultMessage: '{group} · {count}',
    description: 'Account group heading with the complete account count when totals are available.',
  },
  group: {
    defaultMessage: 'Account group',
    description: 'Fixed financial account classification selector.',
  },
  moneyHint: {
    defaultMessage: 'Cash, debit cards and liquid savings.',
    description: 'Examples of money accounts.',
  },
  receivablesHint: {
    defaultMessage: 'Loans you made and amounts due back to you.',
    description: 'Examples of receivable accounts.',
  },
  liabilitiesHint: {
    defaultMessage: 'Credit cards, loans and mortgages.',
    description: 'Examples of liability accounts.',
  },
  investmentsHint: {
    defaultMessage:
      'Brokerage accounts and long-term holdings. Recorded value, not a market appraisal.',
    description: 'Explain investment classification without promising market prices.',
  },
  propertyHint: {
    defaultMessage:
      'Homes, vehicles and other tracked property. Recorded value, not a market appraisal.',
    description: 'Explain property classification without promising market prices.',
  },
  immutableRole: {
    defaultMessage:
      'Changing the group preserves balances and history. The financial role cannot change here.',
    description: 'Boundary of account reclassification.',
  },
  capital: {
    defaultMessage: 'Capital',
    description: 'Signed assets minus liabilities across all user accounts.',
  },
  scope: {
    defaultMessage:
      'Totals include all active and archived accounts. Net worth also includes separately valued property objects.',
    description: 'Full scope of account group financial summary.',
  },
  cashScope: {
    defaultMessage: 'Money accounts only; credit limits are excluded.',
    description: 'Money subtotal is not available credit or an affordability estimate.',
  },
  missingRates: {
    defaultMessage: 'No reference rates: {assets}',
    description: 'Currencies excluded from incomplete account totals.',
  },
  partial: {
    defaultMessage: 'Partially valued',
    description: 'Some nonzero positions have no usable reference quote.',
  },
  recorded: {
    defaultMessage: 'Investments and property use recorded values.',
    description: 'Classification does not add automatic market appraisals.',
  },
  loading: {
    defaultMessage: 'Loading account totals…',
    description: 'Account group summary loading state.',
  },
  retry: {
    defaultMessage: 'Reload account totals',
    description: 'Retry a failed account group summary request.',
  },
  failed: {
    defaultMessage: 'Account totals could not be loaded.',
    description: 'Account group summary unavailable, without stale success.',
  },
  overpayment: {
    defaultMessage: 'Overpayment',
    description: 'A liability has a debit-positive balance rather than an amount owed.',
  },
  returnOverpayment: {
    defaultMessage: 'Overpayment to return',
    description: 'A receivable has a negative balance.',
  },
  owedToMe: {
    defaultMessage: 'Due back to you',
    description: 'Natural positive receivable balance label.',
  },
  owed: { defaultMessage: 'Amount owed', description: 'Natural positive liability balance label.' },
  bookValue: {
    defaultMessage: 'Recorded value',
    description: 'Balance of an investment or property account is not a live market value.',
  },
  organize: {
    defaultMessage: 'Assign groups',
    description: 'Open bulk account classification controls.',
  },
  selected: {
    defaultMessage: '{count, plural, one {# account selected} other {# accounts selected}}',
    description: 'Number of accounts selected for group assignment.',
  },
  apply: {
    defaultMessage: 'Move selected accounts',
    description: 'Apply the displayed group to the explicitly selected accounts.',
  },
  select: {
    defaultMessage: 'Select {name}',
    description: 'Accessible label of an account classification checkbox.',
  },
  done: {
    defaultMessage: 'Accounts updated.',
    description: 'Successful account metadata changes and refreshed financial views.',
  },
  batchHint: {
    defaultMessage:
      'Select accounts and a destination group. Each account is saved separately; already saved changes remain if a later save fails.',
    description: 'Explain sequential bulk classification and partial failure behavior.',
  },
});
export function groupOf(account: Pick<Account, 'account_group' | 'accounting_role'>): AccountGroup {
  return (
    account.account_group ?? (account.accounting_role === 'liability' ? 'liabilities' : 'money')
  );
}
export function naturalGroupQuantity(group: AccountGroup, quantity: string): string {
  return group === 'liabilities' && !/^0(?:\.0+)?$/.test(quantity)
    ? quantity.startsWith('-')
      ? quantity.slice(1)
      : `-${quantity}`
    : quantity;
}
export function accountGroupHeading(
  total: GetAccountGroupSummary200['groups'][number] | undefined,
  visibleCount: number,
  filtered: boolean,
) {
  return {
    count: filtered ? String(visibleCount) : (total?.account_count ?? String(visibleCount)),
    total: filtered ? undefined : total,
  };
}
export function AccountGroupField({
  value,
  onChange,
  role,
  disabled,
  compact = false,
}: {
  value: AccountGroup;
  onChange: (value: AccountGroup) => void;
  role?: Account['accounting_role'];
  disabled?: boolean;
  compact?: boolean;
}) {
  const intl = useIntl();
  const id = useId();
  return (
    <div className={styles['field']}>
      <label htmlFor={id}>{intl.formatMessage(accountGroupMessages.group)}</label>
      <select
        id={id}
        name="account_group"
        aria-describedby={compact ? undefined : `${id}-hint`}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as AccountGroup)}
      >
        {accountGroups.map((group) => (
          <option
            key={group}
            value={group}
            disabled={role !== undefined && (role === 'liability') !== (group === 'liabilities')}
          >
            {intl.formatMessage(accountGroupMessages[group])}
          </option>
        ))}
      </select>
      {!compact ? (
        <small id={`${id}-hint`}>{intl.formatMessage(accountGroupMessages[`${value}Hint`])}</small>
      ) : null}
      {role && !compact ? (
        <small>{intl.formatMessage(accountGroupMessages.immutableRole)}</small>
      ) : null}
    </div>
  );
}
export function AccountGroupContext({ account, quantity }: { account: Account; quantity: string }) {
  const intl = useIntl();
  const group = groupOf(account);
  const key =
    group === 'liabilities'
      ? quantity.startsWith('-') || /^0(?:\.0+)?$/.test(quantity)
        ? 'owed'
        : 'overpayment'
      : group === 'receivables'
        ? quantity.startsWith('-')
          ? 'returnOverpayment'
          : 'owedToMe'
        : group === 'investments' || group === 'property'
          ? 'bookValue'
          : undefined;
  return key ? <small>{intl.formatMessage(accountGroupMessages[key])}</small> : null;
}
export function GroupSection({
  group,
  spaceId,
  reveal = false,
  children,
  total,
  count,
}: {
  group: AccountGroup;
  spaceId: string;
  reveal?: boolean;
  children: ReactNode;
  total?: ReactNode;
  count?: string;
}) {
  const intl = useIntl();
  const key = `valtally.account-group.${spaceId}.${group}`;
  const display = useSpaceDisplay(spaceId);
  const legacy = useMemo(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved === null ? group === 'money' : saved === 'true';
    } catch {
      return group === 'money';
    }
  }, [key, group]);
  const [demo, setDemo] = useState<{ key: string; value: boolean }>();
  const open =
    display.data?.account_groups?.[group] ??
    (display.demo && demo?.key === key ? demo.value : legacy);
  return (
    <>
      {display.error ? <FormAlert message={problemMessage(problemCodeOf(display.error))} /> : null}
      <details className={styles['group']} open={reveal || open}>
        <summary
          aria-disabled={reveal || display.pending || (!display.demo && !display.data)}
          onClick={(event) => {
            event.preventDefault();
            if (reveal || display.pending || (!display.demo && !display.data)) return;
            if (display.demo) setDemo({ key, value: !open });
            else if (display.data) display.save({ account_groups: { [group]: !open } });
          }}
        >
          <span>
            {count === undefined
              ? intl.formatMessage(accountGroupMessages[group])
              : intl.formatMessage(accountGroupMessages.groupCount, {
                  group: intl.formatMessage(accountGroupMessages[group]),
                  count: formatExactDecimal(count, intl.locale),
                })}
          </span>
          {total}
        </summary>
        {children}
      </details>
    </>
  );
}
export function useAccountGroupSummary(space: Space) {
  return useQuery({
    queryKey: spaceQueryKey(space.id, 'account-group-summary', space.base_asset.id),
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await getAccountGroupSummary(space.id, undefined, { signal });
      if (result.status !== 200) throw new Error('account group summary unavailable');
      return result.data;
    },
  });
}
export function groupMoney(quantity: string, asset: AccountAsset, locale: string) {
  return formatExactMoney(
    quantity,
    {
      code: asset.code,
      decimalPlaces: asset.decimal_places,
      displayLabel: asset.short_designation ?? asset.display_name,
    },
    locale,
  );
}
export function AccountGroupTotals({ data }: { data: GetAccountGroupSummary200 }) {
  const intl = useIntl();
  const t = (key: keyof typeof accountGroupMessages) =>
    intl.formatMessage(accountGroupMessages[key]);
  const money = data.groups.find((group) => group.account_group === 'money');
  const missing = [
    ...new Set([
      ...(data.property?.missing_assets ?? []),
      ...data.groups.flatMap((group) =>
        group.positions
          .filter((position) => !position.quote && /[1-9]/.test(position.quantity))
          .map((position) => position.asset.code),
      ),
    ]),
  ];
  return (
    <section className={styles['totals']}>
      <div className={styles['metrics']}>
        <div>
          <span>{t('money')}</span>
          <div className={styles['metricAmount']}>
            <SummaryAmount>
              <bdi>{groupMoney(money?.subtotal ?? '0', data.asset, intl.locale)}</bdi>
            </SummaryAmount>
          </div>
          {money?.valuation_complete === false ? <small>{t('partial')}</small> : null}
          <small>{t('cashScope')}</small>
        </div>
        <div>
          <span>{t('capital')}</span>
          <div className={styles['metricAmount']}>
            <SummaryAmount>
              <bdi>{groupMoney(data.capital, data.asset, intl.locale)}</bdi>
            </SummaryAmount>
          </div>
          {!data.valuation_complete ? <small>{t('partial')}</small> : null}
          <small>{t('recorded')}</small>
          {data.property && data.property.count !== '0' ? (
            <small>
              {intl.formatMessage(
                {
                  defaultMessage: 'Property objects: {subtotal}',
                  description: 'Contribution of separately valued property objects to net worth.',
                },
                { subtotal: groupMoney(data.property.subtotal, data.asset, intl.locale) },
              )}
            </small>
          ) : null}
        </div>
      </div>
      <p className={styles['hint']}>{t('scope')}</p>
      {missing.length ? (
        <p className={styles['hint']}>
          {intl.formatMessage(accountGroupMessages.missingRates, { assets: missing.join(', ') })}
        </p>
      ) : null}
    </section>
  );
}
