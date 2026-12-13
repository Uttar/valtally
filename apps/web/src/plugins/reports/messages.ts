import { defineMessages } from 'react-intl';
export const reportMessages = defineMessages({
  emptyAmount: {
    defaultMessage: '—',
    description: 'Unavailable report amount; this dash is not a numeric zero.',
  },
  selectedPeriod: {
    defaultMessage: 'Selected period',
    description: 'Heading for the main report period.',
  },
  comparisonPeriod: {
    defaultMessage: 'Comparison period',
    description: 'Heading for the mirrored comparison report.',
  },
  matrix: { defaultMessage: 'Categories by month', description: 'Report matrix presentation.' },
  compare: { defaultMessage: 'Compare with', description: 'Select the report comparison period.' },
  off: { defaultMessage: 'No comparison', description: 'Disable report comparison.' },
  previous: {
    defaultMessage: 'Previous period',
    description: 'Compare with the preceding calendar or equal-length period.',
  },
  compareYear: {
    defaultMessage: 'Same period last year',
    description: 'Compare with the same dates one year earlier.',
  },
  compareFrom: {
    defaultMessage: 'Comparison from',
    description: 'First date of a custom comparison.',
  },
  compareTo: { defaultMessage: 'Comparison to', description: 'Last date of a custom comparison.' },
  elapsed: {
    defaultMessage: 'Compare through today for the current period',
    description: 'Clamp a current period to elapsed days and align its comparison.',
  },
  comparisonDates: {
    defaultMessage: 'Comparison: {from} – {to}',
    description: 'Explicit comparison date range.',
  },
  invalidComparison: {
    defaultMessage: 'Choose complete, valid date ranges for both periods.',
    description: 'Comparison needs bounded dates and cannot precede year one.',
  },
  include: {
    defaultMessage: 'Include: {dimension}',
    description: 'Included account/category/tag selection label.',
  },
  exclude: {
    defaultMessage: 'Exclude: {dimension}',
    description: 'Excluded account/category/tag selection label.',
  },
  excluded: {
    defaultMessage: 'Exclusions ({count})',
    description: 'Reveal excluded choices and their active count.',
  },
  selectedFilters: {
    defaultMessage: '{dimension}: {included} included, {excluded} excluded',
    description: 'Active multi-value restriction summary; activate to clear this dimension.',
  },
  interval: {
    defaultMessage: 'Chart interval',
    description: 'Calendar grouping step independent of the report data range.',
  },
  intervalMonth: {
    defaultMessage: 'Month',
    description: 'Group report elements by calendar month.',
  },
  intervalQuarter: {
    defaultMessage: 'Quarter',
    description: 'Group report elements by calendar quarter.',
  },
  intervalYear: { defaultMessage: 'Year', description: 'Group report elements by calendar year.' },
  day: { defaultMessage: 'Day', description: 'Group report elements by calendar day.' },
  week: {
    defaultMessage: 'Week',
    description: 'Group report elements by Monday-based calendar week.',
  },
  quarterLabel: {
    defaultMessage: 'Q{quarter} {year}',
    description: 'Report calendar quarter and year.',
  },
  filterValue: {
    defaultMessage: '{field}: {value}',
    description: 'Active report custom field and selected option.',
  },

  lastMonth: { defaultMessage: 'Last month', description: 'Previous complete calendar month.' },
  lastYear: { defaultMessage: 'Last year', description: 'Previous complete calendar year.' },
  last12: {
    defaultMessage: 'Last 12 months',
    description: 'Eleven complete months and this month through today.',
  },
  since: { defaultMessage: 'From {date}', description: 'Report with only a start date.' },
  until: { defaultMessage: 'Through {date}', description: 'Report with only an end date.' },
  visualization: { defaultMessage: 'Display', description: 'Choose report chart or exact table.' },
  chart: { defaultMessage: 'Chart', description: 'Show the report as an interactive chart.' },
  table: { defaultMessage: 'Table', description: 'Show all report rows in an exact table.' },
  dateRange: { defaultMessage: '{from} — {to}', description: 'Inclusive report date range.' },
  metadata: {
    defaultMessage: '{date} · {accounts}',
    description: 'Operation date and account names.',
  },
  title: { defaultMessage: 'Reports', description: 'Financial report page title.' },
  categories: {
    defaultMessage: 'Expenses by category',
    description: 'Category spending chart heading.',
  },
  unitsHint: {
    defaultMessage: 'Explore your income, spending and cash flow.',
    description: 'Home shortcut to interactive reports.',
  },
  expense: { defaultMessage: 'Spending', description: 'Report mode for expenses.' },
  income: { defaultMessage: 'Income', description: 'Report mode for earnings.' },
  cashflow: { defaultMessage: 'Cash flow', description: 'Report mode for income minus expenses.' },
  flow: {
    defaultMessage: 'Flow diagram',
    description: 'Show income sources and spending as a Sankey chart.',
  },
  flowTotal: {
    defaultMessage: 'Total flow',
    description: 'Total amount flowing from sources to spending and savings.',
  },
  saved: { defaultMessage: 'Savings', description: 'Positive remainder after period spending.' },
  deficit: {
    defaultMessage: 'Deficit',
    description: 'Additional source balancing spending above period income.',
  },
  deficitHint: {
    defaultMessage:
      'Spending exceeds income. The deficit shows the amount needed to cover the difference.',
    description:
      'Explain a deficit in the cash-flow diagram without implying a particular funding account.',
  },
  flowHelp: {
    defaultMessage:
      'Income → spending and savings. Select a category to explore its transactions; percentages show its share of the total flow.',
    description: 'Cash-flow Sankey interaction and percentage denominator.',
  },
  flowValue: {
    defaultMessage: '{name}: {amount} ({share})',
    description: 'Cash-flow node name, exact amount and share of the total flow.',
  },
  net: { defaultMessage: 'Net cash flow', description: 'Selected income minus expenses.' },
  savings: { defaultMessage: 'Savings rate', description: 'Net cash flow divided by income.' },
  filters: {
    defaultMessage: 'Filters',
    description: 'Expand account category and tag report filters.',
  },
  clear: { defaultMessage: 'Clear filters', description: 'Remove all reference filters.' },
  currency: { defaultMessage: 'Currency', description: 'Report original-unit filter.' },
  allCurrencies: {
    defaultMessage: 'All currencies',
    description: 'Combine all original currencies in the shared base currency.',
  },
  converted: {
    defaultMessage: 'In {currency} · today’s rates',
    description: 'Report display currency and today-based valuation policy.',
  },
  period: {
    defaultMessage: 'Reporting period',
    description: 'Select dates for report transactions.',
  },
  month: { defaultMessage: 'This month', description: 'Current calendar month date preset.' },
  quarter: { defaultMessage: 'This quarter', description: 'Current calendar quarter date preset.' },
  year: { defaultMessage: 'This year', description: 'Current calendar year date preset.' },
  all: { defaultMessage: 'All time', description: 'All operation dates.' },
  custom: { defaultMessage: 'Custom dates', description: 'Choose an arbitrary report date range.' },
  breakdown: { defaultMessage: 'By category', description: 'Switch to category chart.' },
  tagBreakdown: {
    defaultMessage: 'Spending by tag',
    description: 'Expense report grouped by tag.',
  },
  byTag: { defaultMessage: 'By tag', description: 'Switch to the expense tag breakdown.' },
  tagColumn: { defaultMessage: 'Tag', description: 'Tag column in the spending breakdown.' },
  tagOrder: {
    defaultMessage: 'Tags are listed alphabetically.',
    description: 'Ordering of paginated tag report rows.',
  },
  tagPartial: {
    defaultMessage: 'Subtotal; some rates unavailable',
    description: 'A tag has both valued and unvalued expenses.',
  },
  tagUnknown: {
    defaultMessage: 'Amount unavailable: missing rate',
    description: 'All expenses for a tag are missing valuation rates.',
  },
  untagged: { defaultMessage: 'Without tags', description: 'Expenses with no tags attached.' },
  tagHelp: {
    defaultMessage:
      'Select a tag to see its transactions. An expense with several tags appears under each one; tag amounts can overlap and rounding can differ from the total.',
    description: 'Explain tag drilldown, overlapping sums and independent valuation rounding.',
  },
  operationComment: {
    defaultMessage: 'Comment: {comment}',
    description: 'Report transaction comment shown separately from its category.',
  },
  operationTags: { defaultMessage: 'Tags', description: 'Label for a report transaction’s tags.' },
  operationSort: {
    defaultMessage: 'Sort transactions',
    description: 'Choose report transaction ordering.',
  },
  sortDate: { defaultMessage: 'Newest first', description: 'Order report transactions by date.' },
  sortAmountDescending: {
    defaultMessage: 'Largest amount first',
    description:
      'Order all matching transactions by the amount included in the report, largest first.',
  },
  sortAmountAscending: {
    defaultMessage: 'Smallest amount first',
    description:
      'Order all matching transactions by the amount included in the report, smallest first.',
  },
  reportAmount: {
    defaultMessage: 'In report: {amount}',
    description: 'The transaction contribution used to order report operations.',
  },
  reportAmountMissing: {
    defaultMessage: 'Report amount unavailable: missing rate',
    description: 'Unknown transaction valuation is sorted after valued transactions.',
  },
  trend: { defaultMessage: 'Over time', description: 'Switch to monthly chart.' },
  other: {
    defaultMessage: 'Everything else',
    description: 'Combined remaining small category chart segments.',
  },
  chartHelp: {
    defaultMessage: 'Select a category to explore its transactions.',
    description: 'Chart interaction hint.',
  },
  trendHelp: {
    defaultMessage: 'Select a period to see its transactions.',
    description: 'Time chart interaction hint for the independently chosen interval.',
  },
  showAllCategories: {
    defaultMessage: 'Show all categories',
    description:
      'Checkbox that expands the grouped remainder in spending and income category charts.',
  },
  transactions: {
    defaultMessage: 'Transactions',
    description: 'Operation list behind the report.',
  },
  clearSelection: {
    defaultMessage: 'Clear selection',
    description: 'Remove the selected chart category or month.',
  },
  empty: {
    defaultMessage: 'Nothing to show for these filters',
    description: 'Empty report heading.',
  },
  emptyHint: {
    defaultMessage: 'Try a different period or clear your filters.',
    description: 'Actionable report empty state.',
  },
  missing: {
    defaultMessage: 'Subtotal only: rates unavailable for {currencies}.',
    description: 'Explicit partial valuation warning listing original currency codes.',
  },
  original: {
    defaultMessage: 'Original amounts',
    description: 'Single-currency mode has no conversion.',
  },
  invalidDates: {
    defaultMessage: 'The start date must be on or before the end date.',
    description: 'Invalid report date range.',
  },
});
