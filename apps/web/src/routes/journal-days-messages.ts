import { defineMessages } from 'react-intl';
export const dailyMessages = defineMessages({
  budgetAmounts: {
    defaultMessage: 'Included in budget: {amounts}',
    description: 'Budget allocation amounts in original asset units on compact journal cards.',
  },
  kindCategory: {
    defaultMessage: '{kind} · {category}',
    description: 'Compact journal operation kind and its user-defined category name.',
  },
  selectPage: {
    defaultMessage: 'Select page',
    description: 'Short mobile label to select eligible operations on the current page.',
  },
  showTable: {
    defaultMessage: 'Show full table',
    description: 'Switch the mobile journal to configurable columns.',
  },
  showCards: {
    defaultMessage: 'Show compact list',
    description: 'Switch the mobile journal to readable operation cards.',
  },
  loadFailed: {
    defaultMessage: 'Journal transactions could not be loaded. Your filters are kept; try again.',
    description:
      'Context and recovery for a failed journal read, without implying an empty result.',
  },
  closing: {
    defaultMessage: 'Balance at period end',
    description: 'Primary journal closing balance metric.',
  },
  accountCurrency: {
    defaultMessage: 'In account currency',
    description:
      'Original-currency closing balance for the single selected account, at the same period end as the valued summary.',
  },
  income: { defaultMessage: 'Income', description: 'Journal income aggregate and kind filter.' },
  expense: {
    defaultMessage: 'Expenses',
    description: 'Journal expense aggregate and kind filter.',
  },
  transfer: { defaultMessage: 'Transfers', description: 'Journal transfer kind filter.' },
  all: {
    defaultMessage: 'All',
    description: 'All journal operation types, including opening balances.',
  },
  shown: {
    defaultMessage: 'Shown {count}',
    description: 'Visible operations, not a full day or query count.',
  },
  expand: {
    defaultMessage: 'Expand {name}, {date}',
    description: 'Journal row disclosure button.',
  },
  collapse: {
    defaultMessage: 'Collapse {name}, {date}',
    description: 'Journal row disclosure button.',
  },
  moreTags: {
    defaultMessage: '+{count} tags',
    description: 'Expand the remaining tags on an operation.',
  },
  accountsScope: {
    defaultMessage: 'By accounts and period',
    description: 'Closing balance ignores category, type, search and starting date.',
  },
  filtersScope: {
    defaultMessage: 'By selected filters',
    description: 'Income and expense scope includes all journal selection filters.',
  },
  fullOperations: {
    defaultMessage: 'Full matching transactions',
    description: 'Budget drilldown totals retain the ordinary journal whole-operation semantics.',
  },
  budgetScope: {
    defaultMessage:
      'Budget category selection. Rows show the included portion separately. Summary flows and original amounts cover the full matching transactions; currency equivalents use current rates.',
    description:
      'Budget frozen category selection can contain only part of a split operation. Do not imply reconciliation with dated budget totals.',
  },
  budgetPortion: {
    defaultMessage: 'Included in budget',
    description: 'Selected expense category allocations in original asset units.',
  },
  noValue: { defaultMessage: 'Not specified', description: 'Neutral empty operation detail.' },
  emptyCell: {
    defaultMessage: '—',
    description: 'Compact placeholder for an empty journal table cell.',
  },
  reviewScope: {
    defaultMessage: 'Awaiting confirmation across this financial space',
    description: 'Scope of bank review counter independent of posted journal filters.',
  },
  selected: {
    defaultMessage: '{count} selected on this page',
    description: 'Bounded bulk selection summary.',
  },
  noMatches: {
    defaultMessage: 'No transactions match these filters.',
    description: 'Filtered empty journal with reset action.',
  },
  summaryScope: {
    defaultMessage:
      '<accountLabel>{account}</accountLabel> · {from}{hasEnd, select, true { — {to}} other {}}',
    description: 'Journal summary account scope and optional date range.',
  },
  assetScope: {
    defaultMessage: 'Summary asset',
    description: 'Select a native summary row, not a currency conversion or list filter.',
  },
});
