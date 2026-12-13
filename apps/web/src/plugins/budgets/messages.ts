import { defineMessages } from 'react-intl';
export const budgetMessages = defineMessages({
  title: { defaultMessage: 'Budgets', description: 'Budget plugin navigation and heading.' },
  hint: {
    defaultMessage: 'Plan monthly income and expenses and track actual amounts.',
    description: 'Budget workspace introduction.',
  },
  month: { defaultMessage: 'Month', description: 'Choose the budget calendar month.' },
  add: { defaultMessage: 'Add budget', description: 'Open a category budget form.' },
  direction: {
    defaultMessage: 'Budget type',
    description: 'Choose between an expense limit and an income target.',
  },
  expense: { defaultMessage: 'Expenses', description: 'Budget type for planned spending.' },
  income: { defaultMessage: 'Income', description: 'Budget type for expected receipts.' },
  target: {
    defaultMessage: 'Expected income',
    description: 'Monthly amount expected for an income category.',
  },
  received: {
    defaultMessage: 'Received',
    description: 'Actual income in the selected budget categories.',
  },
  editIncome: {
    defaultMessage: 'Edit income target',
    description: 'Change a saved monthly income plan.',
  },
  viewIncome: {
    defaultMessage: 'View income',
    description: 'See transactions in the selected income categories.',
  },
  noIncome: {
    defaultMessage: 'No income received in this budget yet.',
    description: 'No current posted receipts in the archived budget.',
  },
  category: {
    defaultMessage: 'Category',
    description: 'Budget category, including its frozen subcategories.',
  },
  currency: { defaultMessage: 'Currency', description: 'Choose the immutable budget asset.' },
  limit: { defaultMessage: 'Planned', description: 'Expense budget limit.' },
  actual: { defaultMessage: 'Spent', description: 'Actual expense budget spending.' },
  remaining: { defaultMessage: 'Remaining', description: 'Budget limit minus actual spending.' },
  save: { defaultMessage: 'Save budget', description: 'Confirm budget configuration.' },
  cancel: { defaultMessage: 'Cancel', description: 'Discard the unsaved budget form.' },
  edit: {
    defaultMessage: 'Edit limit',
    description: 'Change a budget limit without changing its membership.',
  },
  archive: {
    defaultMessage: 'Archive budget',
    description: 'Remove this allocation from the active monthly plan while keeping history.',
  },
  archived: {
    defaultMessage: 'Show archived budgets',
    description: 'Include archived monthly allocations.',
  },
  restore: {
    defaultMessage: 'Restore budget',
    description: 'Reactivate an archived non-overlapping allocation.',
  },
  members: {
    defaultMessage: 'Included categories',
    description: 'Disclosure of the frozen budget category membership.',
  },
  membershipHint: {
    defaultMessage:
      'The budget keeps the category and its subcategories as they are when you save it.',
    description: 'Explain frozen budget membership before creation.',
  },

  empty: {
    defaultMessage: 'No budgets for this period.',
    description: 'Useful empty state for the selected monthly or annual budget period.',
  },
  copy: {
    defaultMessage: 'Reuse last month',
    description: 'Show prior-month allocations to copy into this month.',
  },
  reuse: {
    defaultMessage: 'Use this plan',
    description: 'Prefill a new allocation with the previous month limit.',
  },
  nothingToCopy: {
    defaultMessage: 'No active budgets last month.',
    description: 'Prior month has no active allocations to reuse.',
  },
  copyHint: {
    defaultMessage:
      'Review the amount before saving. The new budget will include the current subcategories.',
    description: 'Explain reviewed previous-month copying.',
  },
  activity: {
    defaultMessage: 'View spending',
    description: 'Read operations matching the frozen budget membership.',
  },
  activityHint: {
    defaultMessage: 'Amounts show only the category portions included in this budget.',
    description: 'Explain split transaction budget drill-down amounts.',
  },
  on_track: {
    defaultMessage: 'Within budget',
    description: 'Spending below the warning threshold.',
  },
  warning: {
    defaultMessage: 'Almost spent',
    description: 'Budget spending reached eighty percent.',
  },
  over: { defaultMessage: 'Limit reached', description: 'Budget is exhausted or overspent.' },
  incomplete: {
    defaultMessage: 'Incomplete valuation',
    description: 'Foreign-currency expenses have neither historical nor current rates.',
  },
  incompleteHint: {
    defaultMessage:
      'Some expenses use another currency. Neither historical nor current rates are available; the displayed spending is a subtotal and the remaining budget is unknown.',
    description: 'Do not misrepresent missing foreign-currency valuation as a complete budget.',
  },
  percent: {
    defaultMessage: '{value}% spent',
    description: 'Exact integer budget progress percentage.',
  },
  retry: { defaultMessage: 'Retry', description: 'Retry the same budget command or read.' },
  loading: { defaultMessage: 'Loading budgets…', description: 'Budget read in progress.' },
  saved: { defaultMessage: 'Budget saved.', description: 'Successful budget command and refresh.' },
  conflict: {
    defaultMessage: 'This budget changed. Cancel and reopen it to review the latest version.',
    description: 'Budget optimistic concurrency conflict recovery.',
  },
  invalid: {
    defaultMessage:
      'Check the amount and category. A category cannot be included in two active budgets for the same month.',
    description: 'Budget amount or frozen membership validation failure.',
  },
  previous: { defaultMessage: 'Previous', description: 'Previous budget month or operation page.' },
  next: { defaultMessage: 'Next', description: 'Next budget month or operation page.' },
  date: { defaultMessage: 'Date', description: 'Budget spending operation date.' },
  refresh: {
    defaultMessage: 'Refresh',
    description: 'Reload budget actuals after journal changes.',
  },
  noActivity: {
    defaultMessage: 'No spending in this budget yet.',
    description: 'No current posted matching budget operations.',
  },
});
