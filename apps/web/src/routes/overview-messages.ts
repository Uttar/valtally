import { defineMessages } from 'react-intl';

export const overviewMessages = defineMessages({
  historyDetails: {
    defaultMessage: 'Capital history',
    description: 'Expand detailed capital chart and date selection.',
  },
  overview: { defaultMessage: 'Overview', description: 'Overview: overview label or explanation.' },
  capital: {
    defaultMessage: 'Net worth · today',
    description: 'Overview: capital label or explanation.',
  },
  cash: {
    defaultMessage: 'Money in accounts: {amount}',
    description: 'Overview: cash label or explanation.',
  },
  historyTitle: {
    defaultMessage: 'Capital history',
    description: 'Name the failed capital-history block.',
  },
  history: {
    defaultMessage: 'History is not available yet',
    description: 'Overview: history label or explanation.',
  },
  range: { defaultMessage: '{from} – {to}', description: 'Overview: range label or explanation.' },
  period: {
    defaultMessage: 'Capital history period',
    description: 'Overview: period label or explanation.',
  },
  oneMonth: { defaultMessage: '1M', description: 'Overview: oneMonth label or explanation.' },
  sixMonths: { defaultMessage: '6M', description: 'Overview: sixMonths label or explanation.' },
  oneYear: { defaultMessage: '1Y', description: 'Overview: oneYear label or explanation.' },
  accounts: {
    defaultMessage: 'View accounts',
    description: 'Overview: accounts label or explanation.',
  },
  unassignedError: {
    defaultMessage: 'Could not check transactions without a category',
    description: 'Name the failed Overview attention check.',
  },
  bankError: {
    defaultMessage: 'Could not check bank connections',
    description: 'Name the failed Overview attention check.',
  },
  importError: {
    defaultMessage: 'Could not check import status',
    description: 'Name the failed Overview attention check.',
  },
  partialAmount: {
    defaultMessage: 'Partial total',
    description: 'Overview: partialAmount label or explanation.',
  },
  missingRates: {
    defaultMessage: 'Missing rates or valuations: {currencies}',
    description: 'Overview: missingRates label or explanation.',
  },
  month: { defaultMessage: 'Month summary', description: 'Overview: month label or explanation.' },
  monthChoice: {
    defaultMessage: 'Selected month',
    description: 'Overview: monthChoice label or explanation.',
  },
  previousMonth: {
    defaultMessage: 'Previous month',
    description: 'Overview: previousMonth label or explanation.',
  },
  nextMonth: {
    defaultMessage: 'Next month',
    description: 'Overview: nextMonth label or explanation.',
  },
  income: { defaultMessage: 'Income', description: 'Overview: income label or explanation.' },
  expense: { defaultMessage: 'Expenses', description: 'Overview: expense label or explanation.' },
  net: { defaultMessage: 'Income − expenses', description: 'Overview: net label or explanation.' },
  comparison: {
    defaultMessage: 'Spending changed by {change} compared with {from} – {to}.',
    description: 'Overview: comparison label or explanation.',
  },
  comparisonPercent: {
    defaultMessage: 'Spending changed by {change} ({percent}) compared with {from} – {to}.',
    description: 'Overview: comparisonPercent label or explanation.',
  },
  comparisonUnavailable: {
    defaultMessage: 'Not enough recorded history or valuation for comparison: {from} – {to}',
    description: 'Overview: comparisonUnavailable label or explanation.',
  },
  categories: {
    defaultMessage: 'Spending by category',
    description: 'Overview: categories label or explanation.',
  },
  other: { defaultMessage: 'Other', description: 'Overview: other label or explanation.' },
  uncategorized: {
    defaultMessage: 'Uncategorized',
    description: 'Overview: uncategorized label or explanation.',
  },
  refund: { defaultMessage: 'Refund', description: 'Overview: refund label or explanation.' },
  noExpense: {
    defaultMessage: 'No expenses in this period',
    description: 'Overview: noExpense label or explanation.',
  },
  upcoming: {
    defaultMessage: 'Upcoming payments',
    description: 'Overview: upcoming label or explanation.',
  },
  noPayments: {
    defaultMessage: 'No payments in the next 7 days',
    description: 'Overview: noPayments label or explanation.',
  },
  calendar: {
    defaultMessage: 'Open calendar',
    description: 'Overview: calendar label or explanation.',
  },
  paymentTotal: {
    defaultMessage: 'Total for 7 days',
    description: 'Overview: paymentTotal label or explanation.',
  },
  morePayments: {
    defaultMessage: '{count, plural, one {# more payment} other {# more payments}}',
    description: 'Overview: morePayments label or explanation.',
  },
  bankExpired: {
    defaultMessage: 'A bank connection has expired. Renew access to resume imports.',
    description: 'Overview: bankExpired label or explanation.',
  },
  bankSettings: {
    defaultMessage: 'Review bank connections',
    description: 'Overview: bankSettings label or explanation.',
  },
  importFailed: {
    defaultMessage: 'A recent import failed and needs review.',
    description: 'Overview: importFailed label or explanation.',
  },
  reviewImport: {
    defaultMessage: 'Review imports',
    description: 'Overview: reviewImport label or explanation.',
  },
  attention: {
    defaultMessage: 'Needs attention',
    description: 'Overview: attention label or explanation.',
  },
  uncategorizedNotice: {
    defaultMessage: 'There are uncategorized transactions across this financial space.',
    description: 'Overview: uncategorizedNotice label or explanation.',
  },
  categorize: {
    defaultMessage: 'Assign categories',
    description: 'Overview: categorize label or explanation.',
  },
  overdue: {
    defaultMessage:
      '{count, plural, one {# payment schedule is overdue since {date}} other {# payment schedules are overdue; earliest {date}}}',
    description: 'Overview: overdue label or explanation.',
  },
  reviewPayments: {
    defaultMessage: 'Review overdue payments',
    description: 'Overview: reviewPayments label or explanation.',
  },
  recent: {
    defaultMessage: 'Latest transactions',
    description: 'Overview: recent label or explanation.',
  },
  journal: {
    defaultMessage: 'Full journal',
    description: 'Overview: journal label or explanation.',
  },
  add: { defaultMessage: 'Add transaction', description: 'Overview: add label or explanation.' },
  noOperations: {
    defaultMessage: 'No posted transactions yet',
    description: 'Overview: noOperations label or explanation.',
  },
  noAccounts: {
    defaultMessage: 'Start with an account',
    description: 'Overview: noAccounts label or explanation.',
  },
  noAccountsHint: {
    defaultMessage: 'Add an account or import your history to see your finances here.',
    description: 'Overview: noAccountsHint label or explanation.',
  },
  addAccount: {
    defaultMessage: 'Add account',
    description: 'Overview: addAccount label or explanation.',
  },
  import: {
    defaultMessage: 'Import history',
    description: 'Overview: import label or explanation.',
  },
  loading: { defaultMessage: 'Loading', description: 'Overview: loading label or explanation.' },
  error: {
    defaultMessage: 'Could not load this section',
    description: 'Overview: error label or explanation.',
  },
  retry: { defaultMessage: 'Try again', description: 'Overview: retry label or explanation.' },
  journalSelection: {
    defaultMessage: 'Overview selection',
    description: 'Overview: journalSelection label or explanation.',
  },
  feesIncluded: {
    defaultMessage: 'Includes transfer fees',
    description: 'Overview: feesIncluded label or explanation.',
  },
  otherSelection: {
    defaultMessage: 'Other category branches',
    description: 'Overview: otherSelection label or explanation.',
  },
});
