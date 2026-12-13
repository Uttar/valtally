import { defineMessages } from 'react-intl';
export const debtMessages = defineMessages({
  delete: {
    defaultMessage: 'Delete debt',
    description: 'Delete a debt card and its financial activity',
  },
  deleteConfirm: {
    defaultMessage: 'Delete debt and all transactions',
    description: 'Destructive debt deletion confirmation action',
  },
  deleteWarning: {
    defaultMessage:
      'This will delete all transactions on this debt account, including the initial amount, additional funding, repayments and any opening balance. Account balances and reports will be recalculated. The debt account will be archived; audit history is retained.',
    description: 'Complete consequences of deleting a debt including a linked existing account',
  },
  deleted: {
    defaultMessage: 'Debt and linked transactions deleted.',
    description: 'Successful atomic debt deletion',
  },
  cancelDelete: { defaultMessage: 'Cancel', description: 'Cancel debt deletion without changes' },
  reloadDelete: {
    defaultMessage: 'Reload debts and review again',
    description: 'Recover from stale debt deletion without automatically confirming new data',
  },

  findCounterparty: {
    defaultMessage: 'Find or enter a name',
    description: 'Debt plugin: findCounterparty.',
  },
  optionalDetails: {
    defaultMessage: 'Due date and note',
    description: 'Debt plugin: optionalDetails.',
  },
  allCounterparties: {
    defaultMessage: 'All counterparties',
    description: 'Debt plugin: allCounterparties.',
  },
  counterpartyDebts: {
    defaultMessage: 'Debts with this counterparty',
    description: 'Debt plugin: counterpartyDebts.',
  },
  operations: { defaultMessage: 'Transactions', description: 'Debt plugin: operations.' },
  debtCards: { defaultMessage: 'Debts', description: 'Debt plugin: debtCards.' },
  resetFilters: { defaultMessage: 'Reset filters', description: 'Debt plugin: resetFilters.' },
  noOperations: {
    defaultMessage: 'No transactions match these filters.',
    description: 'Debt plugin: noOperations.',
  },
  loadingOperations: {
    defaultMessage: 'Loading transactions…',
    description: 'Debt plugin: loadingOperations.',
  },
  moreOperations: {
    defaultMessage: 'Load more transactions',
    description: 'Debt plugin: moreOperations.',
  },
  operationAccounts: {
    defaultMessage: 'Accounts and amounts',
    description: 'Debt plugin: operationAccounts.',
  },
  filteredDebts: {
    defaultMessage: 'Showing {count, plural, one {# debt} other {# debts}}',
    description: 'Debt plugin: filteredDebts.',
  },
  counterpartyActivity: {
    defaultMessage: 'All transactions with this counterparty',
    description: 'Debt plugin: counterpartyActivity.',
  },
  title: { defaultMessage: 'Debts', description: 'Debt plugin: title.' },
  hint: {
    defaultMessage:
      'Each debt has a separate account. Repayments are transfers and do not count as income or expenses.',
    description: 'Debt plugin: hint.',
  },
  add: { defaultMessage: 'New debt', description: 'Debt plugin: add.' },
  edit: { defaultMessage: 'Edit details', description: 'Debt plugin: edit.' },
  lent: { defaultMessage: 'Owed to me', description: 'Debt plugin: lent.' },
  borrowed: { defaultMessage: 'I owe', description: 'Debt plugin: borrowed.' },
  counterparty: { defaultMessage: 'Counterparty', description: 'Debt plugin: counterparty.' },
  direction: { defaultMessage: 'Direction', description: 'Debt plugin: direction.' },
  due: { defaultMessage: 'Due date (optional)', description: 'Debt plugin: due.' },
  note: { defaultMessage: 'Note (optional)', description: 'Debt plugin: note.' },
  account: { defaultMessage: 'Debt account', description: 'Debt plugin: account.' },
  recordMode: { defaultMessage: 'How to record', description: 'Debt plugin: recordMode.' },
  newMovement: {
    defaultMessage: 'Record a transfer',
    description: 'Debt plugin: newMovement.',
  },
  alreadyRecorded: {
    defaultMessage: 'Link a debt account',
    description: 'Debt plugin: alreadyRecorded.',
  },
  lendFrom: { defaultMessage: 'Lend from account', description: 'Debt plugin: lendFrom.' },
  borrowInto: { defaultMessage: 'Receive into account', description: 'Debt plugin: borrowInto.' },
  createWithTransfer: {
    defaultMessage: 'Create debt and record transfer',
    description: 'Debt plugin: createWithTransfer.',
  },
  newAccount: {
    defaultMessage: 'Create a dedicated account',
    description: 'Debt plugin: newAccount.',
  },
  existing: { defaultMessage: 'Link an existing account', description: 'Debt plugin: existing.' },
  linkHint: {
    defaultMessage:
      'Link only an account dedicated to this debt. Its entire current history is included; no balance or money movement is added. Split shared debt accounts into dedicated accounts using transfers first.',
    description: 'Debt plugin: linkHint.',
  },
  newHint: {
    defaultMessage: 'The transfer is saved with the debt and does not count as income or spending.',
    description: 'Debt plugin: newHint.',
  },
  currency: { defaultMessage: 'Currency', description: 'Debt plugin: currency.' },
  save: { defaultMessage: 'Save', description: 'Debt plugin: save.' },
  retry: { defaultMessage: 'Retry', description: 'Debt plugin: retry.' },
  refresh: { defaultMessage: 'Refresh', description: 'Debt plugin: refresh.' },
  loading: { defaultMessage: 'Loading debts\u2026', description: 'Debt plugin: loading.' },
  saved: { defaultMessage: 'Debt saved.', description: 'Debt plugin: saved.' },
  noDebts: { defaultMessage: 'No debts yet.', description: 'No debt records without filters.' },
  empty: { defaultMessage: 'No debts match these filters.', description: 'Debt plugin: empty.' },
  all: { defaultMessage: 'All', description: 'Debt plugin: all.' },
  state: { defaultMessage: 'State', description: 'Debt plugin: state.' },
  draft: { defaultMessage: 'Awaiting amount', description: 'Debt plugin: draft.' },
  open: { defaultMessage: 'Open', description: 'Debt plugin: open.' },
  settled: { defaultMessage: 'Settled', description: 'Debt plugin: settled.' },
  overdue: { defaultMessage: 'Overdue', description: 'Debt plugin: overdue.' },
  review: { defaultMessage: 'Needs review', description: 'Debt plugin: review.' },
  reviewHint: {
    defaultMessage:
      'This account has non-principal activity or an overpayment. Review and correct its journal before recording another payment.',
    description: 'Debt plugin: reviewHint.',
  },
  principal: { defaultMessage: 'Principal recorded', description: 'Debt plugin: principal.' },
  repaid: { defaultMessage: 'Repaid', description: 'Debt plugin: repaid.' },
  remaining: { defaultMessage: 'Remaining', description: 'Debt plugin: remaining.' },
  totals: {
    defaultMessage: 'All tracked debts \u00b7 totals by currency',
    description: 'Debt plugin: totals.',
  },
  fund: { defaultMessage: 'Record lending / borrowing', description: 'Debt plugin: fund.' },
  repay: { defaultMessage: 'Record repayment', description: 'Debt plugin: repay.' },
  history: { defaultMessage: 'History and corrections', description: 'Debt plugin: history.' },
  archived: { defaultMessage: 'Account archived', description: 'Debt plugin: archived.' },
  choose: { defaultMessage: 'Choose an account', description: 'Debt plugin: choose.' },
  wallet: { defaultMessage: 'Money account', description: 'Debt plugin: wallet.' },
  date: { defaultMessage: 'Payment date', description: 'Debt plugin: date.' },
  amount: { defaultMessage: 'Amount', description: 'Debt plugin: amount.' },
  preview: { defaultMessage: 'Review transfer', description: 'Debt plugin: preview.' },
  confirm: { defaultMessage: 'Confirm transfer', description: 'Debt plugin: confirm.' },
  transferHint: {
    defaultMessage:
      'Only accounts in the same currency are shown. This records one transfer and changes the debt balance.',
    description: 'Debt plugin: transferHint.',
  },
  transferSummary: {
    defaultMessage: 'Transfer {amount} from {source} to {destination} on {date}.',
    description: 'Debt plugin: transferSummary.',
  },
  unknown: {
    defaultMessage:
      'The result is not confirmed. Retry this same request before leaving to avoid a duplicate payment.',
    description: 'Debt plugin: unknown.',
  },
  back: { defaultMessage: 'Change details', description: 'Debt plugin: back.' },
  started: { defaultMessage: 'Started {date}', description: 'Debt plugin: started.' },
  dueValue: { defaultMessage: 'Due {date}', description: 'Debt plugin: dueValue.' },
  mapping: { defaultMessage: 'Account: {name}', description: 'Debt plugin: mapping.' },
  overpayment: {
    defaultMessage: 'Repayment must be positive and no greater than the remaining debt.',
    description: 'Debt plugin: overpayment.',
  },
  createdHint: {
    defaultMessage: 'Your debt account is ready. Record lending or borrowing to set its amount.',
    description: 'Debt plugin: createdHint.',
  },
  restart: { defaultMessage: 'Reload current details', description: 'Debt plugin: restart.' },
});
