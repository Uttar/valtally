import { defineMessages } from 'react-intl';
export const calendarMessages = defineMessages({
  nextPaymentDate: {
    defaultMessage: 'Next payment: {date}',
    description: 'Saved schedule next payment date or no further payment status.',
  },
  endDateValue: {
    defaultMessage: 'Last date (optional): {date}',
    description: 'Saved schedule inclusive end date.',
  },
  stopPaymentDetails: {
    defaultMessage: '{title} · {account} · {amount}',
    description: 'Schedule title, account and exact amount in stop confirmation.',
  },
  stopNextPayment: {
    defaultMessage: 'Next payment: {date} · {frequency}',
    description: 'Next payment date and recurrence in stop confirmation.',
  },
  searchSchedules: {
    defaultMessage: 'Search schedules by name, account or date',
    description: 'Filter the active schedules loaded for the calendar.',
  },
  noNextPayment: {
    defaultMessage: 'No further payment',
    description: 'Schedule has no unprocessed next occurrence.',
  },
  noPlannedIncome: {
    defaultMessage: 'No planned income',
    description: 'Settled calendar month without planned income.',
  },
  noPlannedExpenses: {
    defaultMessage: 'No planned expenses',
    description: 'Settled calendar month without planned expenses.',
  },
  transfer: {
    defaultMessage: 'Transfer',
    description: 'Scheduled transfer without a custom comment.',
  },
  transferAccounts: {
    defaultMessage: '{source} → {destination}',
    description: 'Scheduled transfer source and destination account names.',
  },
  transferAmounts: {
    defaultMessage: '{source} → {destination}',
    description: 'Exact scheduled transfer source and destination amounts with their currencies.',
  },
  accountCategory: {
    defaultMessage: '{account} · {category}',
    description: 'Payment account and category labels.',
  },
  occurrenceDetails: {
    defaultMessage: '{date} · {frequency} · {status}',
    description: 'Payment date, recurrence and current status.',
  },
  scheduleDetails: {
    defaultMessage: '{account} · {frequency}',
    description: 'Scheduled payment account and recurrence.',
  },
  loading: {
    defaultMessage: 'Loading payments…',
    description: 'Loading the complete payment calendar.',
  },
  loadingOverdue: {
    defaultMessage: 'Loading overdue payments…',
    description: 'Status while the calendar loads the list of overdue payments.',
  },
  retryUpdate: {
    defaultMessage: 'Retry payment update',
    description:
      'Replay the unchanged calendar action after an unknown response or failed refresh.',
  },
  title: { defaultMessage: 'Calendar', description: 'Payment calendar navigation and heading.' },
  subtitle: {
    defaultMessage: 'Plan ahead. Confirm payments when they are due.',
    description: 'Payment calendar introduction.',
  },
  schedule: {
    defaultMessage: 'Schedule payment',
    description: 'Save a future payment without posting it.',
  },
  scheduled: {
    defaultMessage: 'Payment scheduled. Your balance has not changed.',
    description: 'Successful schedule creation.',
  },
  editSchedule: {
    defaultMessage: 'Edit schedule',
    description: 'Open the saved scheduled payment fields and recurrence settings for editing.',
  },
  saveSchedule: {
    defaultMessage: 'Save schedule',
    description: 'Atomically save future schedule changes while retaining processed history.',
  },
  nextPayment: {
    defaultMessage: 'Next payment',
    description:
      'Next unprocessed payment date when editing an existing schedule, including overdue dates.',
  },
  editHint: {
    defaultMessage:
      'Changes apply to unprocessed scheduled payments. Recorded transactions and skipped payments stay unchanged. Saving does not record a payment.',
    description: 'Explain future-only schedule editing and that saving never posts a payment.',
  },
  editConflict: {
    defaultMessage:
      'This schedule changed. Close this editor and reopen the schedule to load its current version. Your draft is kept until you close.',
    description:
      'Explain explicit schedule-version conflict recovery without overwriting the current draft.',
  },
  editRecurrenceHint: {
    defaultMessage:
      'Keep the next date and repeat setting to preserve the original recurrence. Changing either starts a new series on the chosen date.',
    description: 'Explain how editing a next date or frequency affects the recurrence anchor.',
  },
  repeat: {
    defaultMessage: 'Make recurring',
    description: 'Create a recurring schedule from a current transaction.',
  },
  enabled: {
    defaultMessage: 'Future or recurring payment',
    description: 'Switch the entry form to payment planning.',
  },
  once: { defaultMessage: 'Once', description: 'One-off payment frequency.' },
  daily: { defaultMessage: 'Every day', description: 'Daily payment frequency.' },
  weekly: { defaultMessage: 'Every week', description: 'Weekly payment frequency.' },
  monthly: { defaultMessage: 'Every month', description: 'Monthly payment frequency.' },
  yearly: { defaultMessage: 'Every year', description: 'Yearly payment frequency.' },
  frequency: { defaultMessage: 'Repeat', description: 'Payment recurrence selector.' },
  mode: {
    defaultMessage: 'Posting',
    description: 'Choose how a scheduled payment enters the ledger.',
  },
  automatic: {
    defaultMessage: 'Automatically',
    description: 'Post due payments automatically on the server.',
  },
  confirmation: {
    defaultMessage: 'After my confirmation',
    description: 'Require a user to confirm each occurrence.',
  },
  firstDate: { defaultMessage: 'First payment', description: 'First date of a payment schedule.' },
  endDate: {
    defaultMessage: 'Last date (optional)',
    description: 'Inclusive recurrence end date.',
  },
  month: { defaultMessage: 'Month', description: 'Select the payment calendar month.' },
  previous: { defaultMessage: 'Previous month', description: 'Go to the previous calendar month.' },
  next: { defaultMessage: 'Next month', description: 'Go to the next calendar month.' },
  today: { defaultMessage: 'Today', description: 'Return to today in the payment calendar.' },
  allDays: {
    defaultMessage: 'Whole month',
    description: 'Show every scheduled occurrence in this month.',
  },
  overdue: { defaultMessage: 'Overdue', description: 'Unresolved payments before today.' },
  confirmAll: {
    defaultMessage: 'Confirm all ({count})',
    description:
      'Button confirming only the currently displayed overdue occurrence from each schedule; count is the finite number of payments.',
  },
  confirmAllHint: {
    defaultMessage:
      'Only the displayed overdue payments are confirmed. Newly revealed missed payments need a separate confirmation.',
    description:
      'Explain that one bulk confirmation freezes the visible overdue list and does not process a recurring backlog.',
  },
  retryBatch: {
    defaultMessage: 'Retry remaining confirmations',
    description:
      'Resume the frozen overdue payment batch, retrying the unchanged uncertain command before the remaining items.',
  },
  batchProgress: {
    defaultMessage: 'Confirmed {completed} of {count} displayed overdue payments.',
    description:
      'Progress and partial result of a finite overdue batch; completed counts definite successful responses only.',
  },
  batchPosting: {
    defaultMessage: 'Confirming displayed overdue payments…',
    description: 'Status while the frozen overdue payment batch is being confirmed sequentially.',
  },
  batchPaused: {
    defaultMessage: 'Confirmation paused. Retry resumes with the same payment before continuing.',
    description:
      'Status after a failed or uncertain overdue confirmation; the exact command and key are retained.',
  },
  batchRefreshing: {
    defaultMessage: 'Refreshing calendar…',
    description:
      'Read-only financial data refresh after successful confirmations or a terminal batch rejection.',
  },
  batchRefreshFailed: {
    defaultMessage:
      'Refresh to update the calendar. Confirmed payments will not be submitted again.',
    description:
      'Read refresh failed after successful confirmations or a terminal batch rejection; retry performs reads only.',
  },
  batchStopped: {
    defaultMessage:
      'Confirmation stopped. Review the refreshed overdue list before confirming again.',
    description:
      'Batch halted after a definite rejection; completed payments remain confirmed and the stale batch is discarded.',
  },
  batchDone: {
    defaultMessage:
      'Displayed overdue payments confirmed. Any newly revealed missed payments need a separate confirmation.',
    description:
      'Successful finite overdue batch result with a reminder that later recurring occurrences were excluded.',
  },
  overdueHint: {
    defaultMessage:
      'The earliest unresolved payment from each schedule is shown here. Confirm or skip it to reveal the next missed payment.',
    description: 'Explain bounded overdue catch-up list.',
  },
  empty: {
    defaultMessage: 'No payments scheduled. You can also make a journal entry recurring.',
    description: 'Empty payment calendar.',
  },
  noDay: {
    defaultMessage: 'No payments for this selection.',
    description: 'Empty selected day or month.',
  },
  confirm: {
    defaultMessage: 'Confirm payment',
    description: 'Post this exact due payment to the ledger.',
  },
  skip: {
    defaultMessage: 'Skip payment',
    description: 'Resolve an occurrence without changing balances.',
  },
  stop: {
    defaultMessage: 'Stop schedule',
    description: 'Cancel all unresolved future occurrences.',
  },
  stopConfirm: {
    defaultMessage: 'Stop this schedule? Posted transactions will remain in your journal.',
    description: 'Confirm cancellation of a payment schedule.',
  },
  planned: { defaultMessage: 'Planned', description: 'Unposted scheduled occurrence.' },
  posted: {
    defaultMessage: 'Recorded',
    description: 'Occurrence has a linked journal transaction.',
  },
  blocked: {
    defaultMessage: 'Operation limit reached — free capacity or update the space plan to retry.',
    description: 'A due schedule is retained pending a space operation entitlement change.',
  },
  skipped: { defaultMessage: 'Skipped', description: 'Occurrence resolved without posting.' },
  stopped: { defaultMessage: 'Stopped', description: 'Cancelled payment schedule.' },
  manage: {
    defaultMessage: 'Manage schedules',
    description: 'Expand the full list including schedules outside this month.',
  },
  openJournal: {
    defaultMessage: 'View in journal',
    description: 'Open the journal for a recorded occurrence.',
  },
  expenses: {
    defaultMessage: 'Planned expenses',
    description: 'Unposted selected-month expense totals per asset.',
  },
  income: {
    defaultMessage: 'Planned income',
    description: 'Unposted selected-month income totals per asset.',
  },
  day: {
    defaultMessage: '{date}: {count, plural, one {# payment} other {# payments}}',
    description: 'Accessible calendar day with date and payment count.',
  },
  refresh: {
    defaultMessage: 'Refresh',
    description: 'Retry loading the complete payment calendar.',
  },
  saved: {
    defaultMessage: 'Payment updated.',
    description: 'Successful payment or schedule action.',
  },
  cancel: { defaultMessage: 'Cancel', description: 'Cancel schedule cancellation.' },
});
