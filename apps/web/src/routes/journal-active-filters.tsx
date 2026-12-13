import { defineMessages } from 'react-intl';
import { formatExactDecimal } from '../i18n/money.js';
import { SummaryAmount } from './display-money.js';
import { columnMessages, useJournalFilterAssets } from './journal-column-filters.js';
import { dailyMessages } from './journal-days-messages.js';
import {
  activeJournalFilters,
  clearJournalFilter,
  journalAccountBalance,
  type JournalFilterGroup,
} from './journal-filter-state.js';
import { householdMessages, useHousehold } from './household-fields.js';
import { displayDate } from './journal-period.js';
import { messages } from './workspace-messages.js';
import { money, type useJournalWorkspace } from './use-journal-workspace.js';
import styles from './workspace.module.css';

const filterMessages = defineMessages({
  value: {
    defaultMessage: '{label}: {value}',
    description: 'An applied journal filter and its selected value.',
  },
  remove: {
    defaultMessage: 'Remove filter: {filter}',
    description: 'Remove this applied journal restriction only.',
  },
  clearAll: {
    defaultMessage: 'Clear all',
    description: 'Remove every journal filter while keeping date sort order.',
  },
  range: { defaultMessage: '{from} – {to}', description: 'Inclusive journal date interval.' },
  from: {
    defaultMessage: 'From {date}',
    description: 'Applied journal start date without an end date.',
  },
  to: {
    defaultMessage: 'Until {date}',
    description: 'Applied journal end date without a start date.',
  },
  minimum: {
    defaultMessage: 'At least {amount}',
    description: 'Inclusive lower journal amount bound.',
  },
  maximum: {
    defaultMessage: 'At most {amount}',
    description: 'Inclusive upper journal amount bound.',
  },
  amountRange: {
    defaultMessage: '{minimum} – {maximum}',
    description: 'Inclusive exact journal amount bounds.',
  },
  amount: {
    defaultMessage: '{amount} {currency}',
    description: 'An exact journal amount restriction in its original currency.',
  },
  excluded: {
    defaultMessage: 'Excluded categories: {categories}',
    description: 'Applied category exclusions, including their descendants.',
  },
  categorized: {
    defaultMessage: 'With a category',
    description: 'Only transactions with a category allocation.',
  },
  fees: {
    defaultMessage: 'Include transfer fees',
    description: 'Applied journal transfer-fee inclusion.',
  },
  budget: {
    defaultMessage: 'Budget: {category}{hasYear, select, true { · {year}} other {}}',
    description: 'Applied frozen budget scope and optional year.',
  },
});

/** The visible summary shares its grouping with the workspace filter count. */
export function JournalActiveFilters({ model }: { model: ReturnType<typeof useJournalWorkspace> }) {
  const { filters, intl, t } = model;
  const household = useHousehold(
    model.space.id,
    !!(filters.participant_id || filters.person_id || filters.field_id),
  );
  const groups = activeJournalFilters(filters);
  const balance = journalAccountBalance(filters, model.query.isSuccess ? model.journal : undefined);
  const balanceId = `${model.controlId}-account-balance`;
  const { assets } = useJournalFilterAssets(model, !!filters.asset_id);
  const value = (label: string, selected: string) =>
    intl.formatMessage(filterMessages.value, { label, value: selected });
  const categoryName = (id: string) =>
    model.categoryOptions.find((option) => option.id === id)?.name ?? id;
  const personName = (id: string) =>
    household.data?.people.find((person) => person.id === id)?.name ?? id;
  const date = (day: string) => displayDate(day, intl.locale);
  const label = (group: JournalFilterGroup): string => {
    switch (group) {
      case 'date':
        return value(
          t('period'),
          filters.from && filters.to
            ? intl.formatMessage(filterMessages.range, {
                from: date(filters.from),
                to: date(filters.to),
              })
            : intl.formatMessage(filters.from ? filterMessages.from : filterMessages.to, {
                date: date((filters.from ?? filters.to)!),
              }),
        );
      case 'search':
        return value(t('search'), filters.search!);
      case 'category':
        return value(t('category'), categoryName(filters.category_id!));
      case 'excludedCategories':
        return intl.formatMessage(filterMessages.excluded, {
          categories: intl.formatList(filters.exclude_category_ids!.split(',').map(categoryName)),
        });
      case 'uncategorized':
        return filters.uncategorized
          ? t('noCategory')
          : intl.formatMessage(filterMessages.categorized);
      case 'transferFees':
        return intl.formatMessage(filterMessages.fees);
      case 'type':
        return value(t('type'), t(filters.kind!));
      case 'merchant':
        return value(t('merchant'), filters.merchant!);
      case 'comment':
        return value(t('comment'), filters.comment!);
      case 'participant':
        return value(
          intl.formatMessage(householdMessages.participant),
          personName(filters.participant_id!),
        );
      case 'accounts':
        return value(t('account'), model.accountLabel ?? filters.account_id!);
      case 'amount': {
        const currency =
          assets.find((asset) => asset.id === filters.asset_id)?.code ?? filters.asset_id!;
        const exact = (amount: string) => formatExactDecimal(amount, intl.locale);
        const minimum = filters.amount_min,
          maximum = filters.amount_max;
        if (minimum === undefined && maximum === undefined)
          return value(intl.formatMessage(columnMessages.currency), currency);
        const amount =
          minimum !== undefined && maximum !== undefined
            ? intl.formatMessage(filterMessages.amountRange, {
                minimum: exact(minimum),
                maximum: exact(maximum),
              })
            : intl.formatMessage(
                minimum !== undefined ? filterMessages.minimum : filterMessages.maximum,
                { amount: exact((minimum ?? maximum)!) },
              );
        return value(t('amount'), intl.formatMessage(filterMessages.amount, { amount, currency }));
      }
      case 'tags':
        return value(
          t('tags'),
          filters.tag_id
            ? (model.tagOptions.find((tag) => tag.id === filters.tag_id)?.name ?? filters.tag_id)
            : filters.tag!,
        );
      case 'owner':
        return value(intl.formatMessage(householdMessages.owner), personName(filters.person_id!));
      case 'field': {
        const field = household.data?.fields.find((field) => field.id === filters.field_id);
        return value(
          field?.name ?? filters.field_id!,
          field?.options.find((option) => option.id === filters.option_id)?.name ??
            filters.option_id ??
            intl.formatMessage(householdMessages.anyOption),
        );
      }
      case 'budget':
        return intl.formatMessage(filterMessages.budget, {
          category: filters.budget_category_id
            ? categoryName(filters.budget_category_id)
            : filters.budget_id!,
          hasYear: String(!!filters.budget_year),
          year: filters.budget_year ?? '',
        });
      case 'state':
        return value(t('state'), t('deleted'));
    }
  };
  return (
    <div className={styles['activeFilters']} data-active-filters>
      <span className={styles['srOnly']}>
        {intl.formatMessage(messages.activeFilters, { count: groups.length })}
      </span>
      <ul className={styles['filterChips']}>
        {groups.map((group) => {
          const text = label(group);
          const accountBalance = group === 'accounts' ? balance : undefined;
          return (
            <li key={group} className={accountBalance ? styles['accountFilter'] : undefined}>
              <button
                type="button"
                className={styles['filterChip']}
                data-filter-chip={group}
                title={text}
                aria-label={intl.formatMessage(filterMessages.remove, { filter: text })}
                aria-describedby={accountBalance ? balanceId : undefined}
                onClick={(event) => {
                  const buttons = Array.from(
                    event.currentTarget
                      .closest('ul')!
                      .querySelectorAll<HTMLButtonElement>('button'),
                  );
                  const index = buttons.indexOf(event.currentTarget);
                  (
                    buttons[index + 1] ??
                    buttons[index - 1] ??
                    model.filterToggleRef.current
                  )?.focus({ preventScroll: true });
                  const next = clearJournalFilter(filters, model.period, group);
                  model.setFilters(next.filters, next.period);
                  model.setCursors([]);
                }}
              >
                <bdi>{text}</bdi>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  <path d="m6 6 12 12M6 18 18 6" />
                </svg>
              </button>
              {accountBalance ? (
                <div id={balanceId} className={styles['filterBalance']} data-filter-balance>
                  <span>
                    {accountBalance.to
                      ? intl.formatMessage(dailyMessages.closing)
                      : model.at('currentBalance')}
                  </span>
                  <SummaryAmount>
                    <bdi>{money(accountBalance.closing, accountBalance.asset, intl.locale)}</bdi>
                  </SummaryAmount>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <button type="button" className={styles['clearAllFilters']} onClick={model.clearFilters}>
        {intl.formatMessage(filterMessages.clearAll)}
      </button>
    </div>
  );
}
