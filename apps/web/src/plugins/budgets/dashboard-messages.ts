import { defineMessages } from 'react-intl';
export const dashboardMessages = defineMessages({
  month: { defaultMessage: 'Month', description: 'Budget view mode.' },
  year: { defaultMessage: 'Year', description: 'Budget view mode.' },
  currency: {
    defaultMessage: '{currency} · primary currency',
    description: 'Budget presentation currency from space settings.',
  },
  plannedIncome: {
    defaultMessage: 'Planned income',
    description: 'Total expected receipts in categories with a saved income plan.',
  },
  plannedExpenses: {
    defaultMessage: 'Planned expenses',
    description: 'Total of saved spending limits.',
  },
  plannedNet: {
    defaultMessage: 'Planned income minus expenses',
    description: 'Difference between the two plans in the selected period.',
  },
  netHint: {
    defaultMessage:
      'Only budget categories count toward the difference between income and expenses.',
    description: 'Clarify the scope of planned and posted net amounts.',
  },
  receivedTotal: {
    defaultMessage: 'Received {amount}',
    description: 'Posted income through the cutoff in budget categories.',
  },
  spentTotal: {
    defaultMessage: 'Spent {amount}',
    description: 'Posted spending through the cutoff in budget categories.',
  },
  actualNet: {
    defaultMessage: 'Actual difference {amount}',
    description: 'Posted income less expenses in budget categories through the cutoff.',
  },
  difference: {
    defaultMessage: '{label} · {amount}',
    description: 'Budget difference labelled as remaining, above target or over budget.',
  },
  aboveTarget: {
    defaultMessage: 'Above target',
    description: 'Extra income received beyond the planned amount.',
  },
  met: { defaultMessage: 'Target reached', description: 'Income received equals the target.' },
  targetDifference: {
    defaultMessage: 'Difference from target',
    description: 'Amount still due or received above target.',
  },
  toReceive: {
    defaultMessage: 'Left to receive',
    description: 'Planned income still outstanding.',
  },
  progress: {
    defaultMessage: 'Progress',
    description: 'Share of expected income already received.',
  },
  zeroTarget: {
    defaultMessage: 'Zero target',
    description: 'No percentage is calculated for zero planned receipts.',
  },
  receivedPercent: {
    defaultMessage: '{percent} of planned income received',
    description: 'Percentage of expected receipts, possibly above 100%.',
  },
  scheduledIncome: {
    defaultMessage: 'Scheduled income on {date} · {amount}',
    description: 'Calendar amount shown separately from posted income.',
  },
  uncoveredIncome: {
    defaultMessage: 'Income without a monthly plan: {amount}',
    description: 'Receipts in tracked categories with no plan for that month.',
  },
  expenseCharts: {
    defaultMessage: 'Expense charts and pace',
    description: 'Disclosure of expense-only budget graphs.',
  },
  incomeChart: {
    defaultMessage: 'Income by month',
    description: 'Annual comparison of planned and posted receipts.',
  },
  selectedIncome: {
    defaultMessage: '{month} · planned {plan} · received {actual}',
    description: 'Selected month amounts in the annual income chart.',
  },
  plannedMonth: {
    defaultMessage: 'Monthly plan',
    description: 'Total saved monthly budget limits.',
  },
  plannedYear: {
    defaultMessage: 'Annual plan',
    description: 'Sum of saved monthly plans, not a multiplied current limit.',
  },
  spent: {
    defaultMessage: 'Spent in budget categories',
    description: 'Posted budget actual through cutoff, not all expenses.',
  },
  chartDetails: {
    defaultMessage: 'Budget charts and pace',
    description: 'Expand optional budget graphs before the compact list.',
  },
  remaining: {
    defaultMessage: 'Remaining in the plan',
    description: 'Budget plan minus actual, not account balance.',
  },
  over: { defaultMessage: 'Over budget', description: 'Actual exceeds saved plan.' },
  used: { defaultMessage: 'Limit used', description: 'Actual equals saved limit exactly.' },
  count: {
    defaultMessage: '{count, plural, one {# budget} other {# budgets}}',
    description: 'Number of active budgets in summary.',
  },
  cutoff: {
    defaultMessage: 'As of {date}',
    description: 'Exact snapshot instant in user financial timezone.',
  },
  future: {
    defaultMessage: 'Future period · no accumulated actual yet',
    description: 'Do not present future actual as a confirmed zero.',
  },
  futureIncluded: {
    defaultMessage: 'Including future months',
    description: 'Annual plan remainder includes saved future limits.',
  },
  missingPlan: {
    defaultMessage: 'Plan not set',
    description: 'Missing allocation is distinct from a zero limit.',
  },
  coverage: {
    defaultMessage: 'Plan set for {count} of 12 months',
    description: 'Annual saved-plan coverage.',
  },
  uncovered: {
    defaultMessage: 'Expenses without a monthly plan: {amount}',
    description:
      'Actual in selected yearly category scope that lacks an active plan for its month.',
  },
  summary: {
    defaultMessage: 'Budget summary',
    description: 'Accessible name for budget totals.',
  },
  error: {
    defaultMessage: 'Could not calculate the budgets. No usable exchange rate: {assets}',
    description: 'Both historical and current exchange rates are unavailable for a budget amount.',
  },
  retry: { defaultMessage: 'Retry', description: 'Retry budget calculation.' },
  chart: {
    defaultMessage: 'How the budget is spent',
    description: 'Monthly burn-down chart heading.',
  },
  chartHint: {
    defaultMessage: 'Budget remaining throughout the month',
    description: 'Monthly chart axis meaning.',
  },
  baseline: {
    defaultMessage: 'Guide',
    description: 'Select a deterministic budget pace baseline.',
  },
  even: { defaultMessage: 'Even spending', description: 'Linear calendar pace baseline.' },
  payments: {
    defaultMessage: 'Payment dates',
    description: 'Known payments plus evenly distributed residual limit.',
  },
  evenHint: {
    defaultMessage: 'The even guide does not account for the dates of large payments.',
    description: 'Meaning of even baseline.',
  },
  calendarUnavailable: {
    defaultMessage: 'Calendar is unavailable. The guide is evenly distributed.',
    description: 'Do not imply no scheduled events when calendar access is unavailable.',
  },
  noPayments: {
    defaultMessage: 'No linked scheduled payments. The guide is evenly distributed.',
    description: 'Honest fallback when schedule scope is empty.',
  },
  paymentHint: {
    defaultMessage:
      'Scheduled payments retain their planned dates after payment. The rest of the limit is evenly distributed.',
    description: 'Payment guide includes posted scheduled occurrences.',
  },
  conflict: {
    defaultMessage: 'Scheduled payments exceed the monthly plan.',
    description: 'Fixed payments exceed plan; variable share clamps at zero.',
  },
  zeroPlan: {
    defaultMessage: 'Zero limit',
    description: 'An explicitly saved zero plan has no percentage denominator.',
  },
  remainingTime: {
    defaultMessage: '{percent} of the month remaining',
    description: 'Calendar fraction remaining in selected month.',
  },
  paceDifference: {
    defaultMessage: '{points} percentage points versus the guide',
    description: 'Actual share minus expected share; signed, only for a positive plan.',
  },
  partial: {
    defaultMessage: 'Through {date}',
    description: 'Current partial month on annual chart.',
  },
  time: {
    defaultMessage: '{percent} of the month elapsed',
    description: 'Calendar fraction at snapshot cutoff.',
  },
  consumed: {
    defaultMessage: '{percent} of the plan spent',
    description: 'Actual share, which can exceed one hundred percent.',
  },
  ahead: {
    defaultMessage: '{amount} above the selected guide',
    description: 'Ahead of pace is distinct from over monthly budget.',
  },
  reserve: {
    defaultMessage: 'Within the plan · {amount} below the guide',
    description: 'Positive reserve relative to selected pace baseline.',
  },
  guideLegend: { defaultMessage: 'Guide', description: 'Planned remaining line legend.' },
  actualLegend: {
    defaultMessage: 'Actual remaining',
    description: 'Real posted balance of budget line legend.',
  },
  startOfMonth: {
    defaultMessage: 'Start of month',
    description: 'Origin point before the first day expense or scheduled payment.',
  },
  day: {
    defaultMessage: 'Chart date',
    description: 'Accessible chart date selector for touch and keyboard.',
  },
  chartValue: {
    defaultMessage: '{date}: actual remaining {actual}; guide {guide}',
    description: 'Monthly chart visible and accessible point values.',
  },
  noActual: {
    defaultMessage: 'Not available for a future date',
    description: 'Future chart has planned guide only.',
  },
  scale: {
    defaultMessage: 'Scale: {minimum} – {maximum}',
    description: 'Exact chart monetary vertical extent.',
  },
  yearChart: {
    defaultMessage: 'Plan and actual by month',
    description: 'Annual grouped-bar chart heading.',
  },
  openMonth: {
    defaultMessage: 'Open this month',
    description: 'Open selected annual-chart month.',
  },
  selected: {
    defaultMessage: '{month}: plan {plan}; spent {actual}; {remainderLabel} {remaining}',
    description: 'Annual selected-month full values.',
  },
  list: { defaultMessage: 'Budgets', description: 'Compact budget list heading.' },
  budget: { defaultMessage: 'Budget', description: 'Budget name column.' },
  outOf: { defaultMessage: 'of {amount}', description: 'Saved limit below actual expense.' },
  pace: {
    defaultMessage: 'Spending pace',
    description: 'Monthly list scale with expected marker.',
  },
  share: {
    defaultMessage: 'Share of annual plan',
    description: 'Annual list progress is not current monthly pace.',
  },
  marker: {
    defaultMessage: 'Expected by this cutoff: {amount}',
    description: 'Accessible explanation of expected pace marker.',
  },
  categories: {
    defaultMessage: 'Included categories',
    description: 'Budget frozen category membership.',
  },
  edit: { defaultMessage: 'Edit limit', description: 'Open existing monthly budget editor.' },
  expenses: { defaultMessage: 'View expenses', description: 'Open real journal budget scope.' },
  setPlan: { defaultMessage: 'Set a plan', description: 'Create a saved monthly allocation.' },
  archiveHint: {
    defaultMessage:
      'Archived monthly plans are preserved separately and do not contribute to the active summary.',
    description: 'Owner-approved archived budget behavior.',
  },
  monthEdit: {
    defaultMessage: 'Choose a saved month to edit',
    description: 'Annual mode never rewrites all months implicitly.',
  },
  paymentDate: {
    defaultMessage: '{date}: {amount}',
    description: 'Real planned event date and amount in budget details.',
  },
});
