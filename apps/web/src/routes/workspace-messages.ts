import { defineMessages } from 'react-intl';

export const messages = defineMessages({
  activeFilters: {
    defaultMessage: '{count, plural, one {# active filter} other {# active filters}}',
    description: 'Journal filter count; a date range and a custom field each count as one filter.',
  },
  clearFilters: {
    defaultMessage: 'Clear filters',
    description: 'Reset journal restrictions, keeping the chosen date sort order.',
  },
  nextCategories: {
    defaultMessage: 'Next categories',
    description: 'Load the next page of category filter choices, not journal entries.',
  },
  previousCategories: {
    defaultMessage: 'Previous categories',
    description: 'Return to the previous page of category filter choices.',
  },
  nextTags: {
    defaultMessage: 'Next tags',
    description: 'Load the next page of tag filter choices, not journal entries.',
  },
  previousTags: {
    defaultMessage: 'Previous tags',
    description: 'Return to the previous page of tag filter choices.',
  },
  balanceChange: {
    defaultMessage: 'Balance: {before} → {after} {asset}',
    description: 'Exact account balance before and after a proposed correction, in one asset.',
  },
  noCategory: {
    defaultMessage: 'No category',
    description: 'Explicit empty category in the current snapshot compared with a retained draft.',
  },
  noTags: {
    defaultMessage: 'No tags',
    description:
      'Explicit empty tag selection in the current snapshot compared with a retained draft.',
  },
  noComment: {
    defaultMessage: 'No comment',
    description: 'Explicit empty comment in the current snapshot compared with a retained draft.',
  },
  currentRevision: {
    defaultMessage: 'Current revision for comparison',
    description: 'Newest persisted snapshot shown beside a retained stale correction draft.',
  },
  edit: { defaultMessage: 'Edit entry', description: 'Edit the current journal snapshot.' },
  deleteEntry: {
    defaultMessage: 'Delete entry…',
    description: 'Begin explicit journal deletion review.',
  },
  confirmDelete: {
    defaultMessage: 'Confirm deletion',
    description: 'Commit the reviewed posting-free tombstone.',
  },
  confirmRestore: {
    defaultMessage: 'Confirm restoration',
    description: 'Commit the reviewed new restored revision.',
  },
  restore: {
    defaultMessage: 'Restore this revision…',
    description: 'Review copying this historical snapshot into a new revision.',
  },
  history: {
    defaultMessage: 'Revision history',
    description: 'Heading for immutable journal revision history.',
  },
  created: { defaultMessage: 'Created', description: 'Historical creation action.' },
  edited: { defaultMessage: 'Edited', description: 'Historical edit action.' },
  deleted: {
    defaultMessage: 'Deleted',
    description: 'Deleted journal state or historical deletion action.',
  },
  restored: { defaultMessage: 'Restored', description: 'Historical restoration action.' },
  posted: {
    defaultMessage: 'Current entries',
    description: 'Filter for current posted journal entries.',
  },
  state: {
    defaultMessage: 'Entry state',
    description: 'Label of the posted or deleted journal filter.',
  },
  loadCurrent: {
    defaultMessage: 'Load current revision for review',
    description: 'Keep the draft and load the newest revision before a fresh correction preview.',
  },
  openingCorrection: {
    defaultMessage: 'Opening corrections belong to account configuration.',
    description: 'Ordinary journal correction boundary for opening entries.',
  },
  deleteWarning: {
    defaultMessage:
      'Delete this entry from current balances? Its history stays available, and you can restore it later.',
    description: 'Explicit financial deletion confirmation.',
  },
  restoreWarning: {
    defaultMessage:
      'Restore this snapshot as a new current revision? Review the resulting balances before confirming.',
    description: 'Explicit financial restoration confirmation.',
  },
  historyRevision: {
    defaultMessage: 'Revision {number}: {action} · {date}',
    description: 'One history action with revision number and localized timestamp.',
  },
  refreshing: {
    defaultMessage: 'Refreshing journal…',
    description: 'Waiting for authoritative journal and balances after a saved correction.',
  },
  retryRefresh: {
    defaultMessage: 'Retry refresh',
    description: 'Refresh current journal after a successful correction whose read failed.',
  },
  asset: {
    defaultMessage: 'Asset',
    description: 'Asset unit column in the accounting journal totals.',
  },
  reconfirm: {
    defaultMessage: 'The transaction changed or its confirmation expired. Review it again.',
    description: 'A stale or expired quick-entry confirmation requires another review.',
  },
  amountAsset: {
    defaultMessage: 'Amount ({asset})',
    description: 'Exact entry amount label with its account asset code.',
  },
  sentAsset: {
    defaultMessage: 'Amount sent ({asset})',
    description: 'Exact transfer debit label with source asset code.',
  },
  receivedAsset: {
    defaultMessage: 'Amount received ({asset})',
    description: 'Exact transfer credit label with destination asset code.',
  },
  allTags: {
    defaultMessage: 'All tags',
    description: 'Accounting workspace tag filter without a restriction.',
  },
  journal: { defaultMessage: 'Journal', description: 'Accounting workspace: journal.' },
  add: { defaultMessage: 'Add transaction', description: 'Accounting workspace: add.' },
  accounts: { defaultMessage: 'Accounts', description: 'Accounting workspace: accounts.' },
  allAccounts: {
    defaultMessage: 'All accounts',
    description: 'Accounting workspace: allAccounts.',
  },
  setup: { defaultMessage: 'Accounts & import', description: 'Accounting workspace: setup.' },
  settings: { defaultMessage: 'Settings', description: 'Accounting workspace: settings.' },
  close: { defaultMessage: 'Close', description: 'Accounting workspace: close.' },
  details: { defaultMessage: 'Transaction details', description: 'Accounting workspace: details.' },
  date: { defaultMessage: 'Date', description: 'Accounting workspace: date.' },
  type: { defaultMessage: 'Type', description: 'Accounting workspace: type.' },
  amount: { defaultMessage: 'Amount', description: 'Accounting workspace: amount.' },
  account: { defaultMessage: 'Account', description: 'Accounting workspace: account.' },
  category: { defaultMessage: 'Category', description: 'Accounting workspace: category.' },
  tags: { defaultMessage: 'Tags', description: 'Accounting workspace: tags.' },
  merchant: { defaultMessage: 'Merchant', description: 'Seller or counterparty on an operation.' },
  comment: { defaultMessage: 'Comment', description: 'Accounting workspace: comment.' },
  expense: { defaultMessage: 'Expense', description: 'Accounting workspace: expense.' },
  income: { defaultMessage: 'Income', description: 'Accounting workspace: income.' },
  transfer: { defaultMessage: 'Transfer', description: 'Accounting workspace: transfer.' },
  opening: { defaultMessage: 'Opening balance', description: 'Accounting workspace: opening.' },
  period: { defaultMessage: 'Period', description: 'Accounting workspace: period.' },
  all: { defaultMessage: 'All dates', description: 'Accounting workspace: all.' },
  day: { defaultMessage: 'Day', description: 'Accounting workspace: day.' },
  week: { defaultMessage: 'Week', description: 'Accounting workspace: week.' },
  month: { defaultMessage: 'Month', description: 'Accounting workspace: month.' },
  quarter: { defaultMessage: 'Quarter', description: 'Accounting workspace: quarter.' },
  year: { defaultMessage: 'Year', description: 'Accounting workspace: year.' },
  custom: { defaultMessage: 'Custom dates', description: 'Accounting workspace: custom.' },
  from: { defaultMessage: 'From date', description: 'Accounting workspace: from.' },
  to: { defaultMessage: 'To date', description: 'Accounting workspace: to.' },
  previousPeriod: {
    defaultMessage: 'Previous period',
    description: 'Accounting workspace: previousPeriod.',
  },
  nextPeriod: { defaultMessage: 'Next period', description: 'Accounting workspace: nextPeriod.' },
  search: { defaultMessage: 'Search history', description: 'Accounting workspace: search.' },
  allTypes: { defaultMessage: 'All types', description: 'Accounting workspace: allTypes.' },
  allCategories: {
    defaultMessage: 'All categories',
    description: 'Accounting workspace: allCategories.',
  },
  tagFilter: { defaultMessage: 'Exact tag name', description: 'Accounting workspace: tagFilter.' },
  order: { defaultMessage: 'Date order', description: 'Accounting workspace: order.' },
  desc: { defaultMessage: 'Newest first', description: 'Accounting workspace: desc.' },
  asc: { defaultMessage: 'Oldest first', description: 'Accounting workspace: asc.' },
  previous: { defaultMessage: 'Previous page', description: 'Accounting workspace: previous.' },
  next: { defaultMessage: 'Next page', description: 'Accounting workspace: next.' },
  loading: { defaultMessage: 'Loading…', description: 'Accounting workspace: loading.' },
  retry: { defaultMessage: 'Try again', description: 'Accounting workspace: retry.' },
  empty: {
    defaultMessage: 'No matching transactions.',
    description: 'Accounting workspace: empty.',
  },
  scope: {
    defaultMessage: 'Account totals by asset · date range only',
    description: 'Accounting workspace: scope.',
  },
  balanceScope: {
    defaultMessage: 'Current account balances · all dates',
    description: 'Accounting workspace: balanceScope.',
  },
  openingTotal: {
    defaultMessage: 'Period opening',
    description: 'Accounting workspace: openingTotal.',
  },
  change: { defaultMessage: 'Period change', description: 'Accounting workspace: change.' },
  closing: { defaultMessage: 'Period closing', description: 'Accounting workspace: closing.' },
  flows: {
    defaultMessage: 'Matching flows · all filters',
    description: 'Accounting workspace: flows.',
  },
  matchingChange: {
    defaultMessage: 'Matching change',
    description: 'Accounting workspace: matchingChange.',
  },
  moreAssets: {
    defaultMessage: 'Next asset totals',
    description: 'Accounting workspace: moreAssets.',
  },
  source: { defaultMessage: 'From account', description: 'Accounting workspace: source.' },
  destination: { defaultMessage: 'To account', description: 'Accounting workspace: destination.' },
  sent: { defaultMessage: 'Amount sent', description: 'Accounting workspace: sent.' },
  received: { defaultMessage: 'Amount received', description: 'Accounting workspace: received.' },
  review: { defaultMessage: 'Review transaction', description: 'Accounting workspace: review.' },
  confirm: { defaultMessage: 'Save transaction', description: 'Accounting workspace: confirm.' },
  confirmation: {
    defaultMessage: 'Confirm these exact amounts and resulting balances.',
    description: 'Accounting workspace: confirmation.',
  },
  projected: {
    defaultMessage: 'Balance after saving',
    description: 'Accounting workspace: projected.',
  },
  saved: { defaultMessage: 'Transaction saved.', description: 'Accounting workspace: saved.' },
  refreshFailed: {
    defaultMessage: 'Transaction saved. History could not be refreshed. Try loading it again.',
    description: 'Accounting workspace: refreshFailed.',
  },
  unknown: {
    defaultMessage: 'Save response was lost. Retry this same save to resolve its result safely.',
    description: 'Accounting workspace: unknown.',
  },
  retrySave: { defaultMessage: 'Retry same save', description: 'Accounting workspace: retrySave.' },
  newCategory: {
    defaultMessage: 'New category name',
    description: 'Accounting workspace: newCategory.',
  },
  createCategory: {
    defaultMessage: 'Create category',
    description: 'Accounting workspace: createCategory.',
  },
  existingTags: {
    defaultMessage: 'Existing tags',
    description: 'Accounting workspace: select an exact existing tag.',
  },
  newTag: {
    defaultMessage: 'New tag name',
    description: 'Accounting workspace: exact new tag name input.',
  },
  addTag: {
    defaultMessage: 'Add tag',
    description: 'Accounting workspace: append one new tag name to this operation.',
  },
  removeTag: {
    defaultMessage: 'Remove tag',
    description: 'Accounting workspace: remove a selected tag from this operation.',
  },
  tagHint: {
    defaultMessage: 'Choose or add up to 16 tags. Spaces and commas stay in names.',
    description: 'Accounting workspace: tagHint.',
  },
  noAccounts: {
    defaultMessage: 'Create an account to start recording transactions.',
    description: 'Accounting workspace: noAccounts.',
  },
  select: { defaultMessage: 'Choose…', description: 'Accounting workspace: select.' },
  cancel: { defaultMessage: 'Cancel', description: 'Accounting workspace: cancel.' },
  invalid: {
    defaultMessage: 'Check the date, accounts, category and exact positive amounts.',
    description: 'Accounting workspace: invalid.',
  },
  owed: { defaultMessage: 'Amount owed', description: 'Accounting workspace: owed.' },
  identity: {
    defaultMessage: 'Transaction identifier',
    description: 'Accounting workspace: identity.',
  },
  revision: {
    defaultMessage: 'Revision identifier',
    description: 'Accounting workspace: revision.',
  },
  page: { defaultMessage: 'Page {number}', description: 'Accounting workspace: page.' },
  back: { defaultMessage: 'Back to journal', description: 'Accounting workspace: back.' },
});
