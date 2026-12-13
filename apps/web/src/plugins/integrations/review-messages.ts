import { defineMessages } from 'react-intl';
export const reviewMessages = defineMessages({
  queueSummary: {
    defaultMessage:
      'Ready to review: {ready, number}. Account mapping needed: {mapping, number}. Needs clarification: {attention, number}.',
    description: 'Visible summary of preparation states on the current source page.',
  },
  statusFilter: { defaultMessage: 'Status', description: 'Review queue status filter and column.' },
  queueFilter: {
    defaultMessage:
      '{kind, select, pending {Awaiting review} ready {Ready to review} mapping {Account mapping needed} attention {Needs clarification} excluded {Excluded} processed {Previously reviewed} other {All records}} ({count, number})',
    description: 'Status counts for the loaded source page, not the entire source history.',
  },
  queueStatus: {
    defaultMessage:
      '{kind, select, ready {Ready to review} mapping {Map accounts} attention {Clarify details} excluded {Excluded} other {Previously reviewed}}',
    description: 'Text status of a source record, independent of color.',
  },
  pageScope: {
    defaultMessage:
      '{count, plural, one {# record on this page. Counts and filters apply to this page only.} other {# records on this page. Counts and filters apply to this page only.}}',
    description: 'Explicit bounded source review scope.',
  },
  selectionEligibility: {
    defaultMessage:
      '{count, plural, one {# visible transaction can be selected together. Unreviewed blocked transactions need clarification or can be individually selected for exclusion.} other {# visible transactions can be selected together. Unreviewed blocked transactions need clarification or can be individually selected for exclusion.}}',
    description:
      'Explain why the bulk checkbox omits blocked rows without automatically excluding them.',
  },
  hiddenSelected: {
    defaultMessage:
      '{count, plural, one {# selected transaction is hidden by the current filters and remains in the confirmation.} other {# selected transactions are hidden by the current filters and remain in the confirmation.}}',
    description: 'Search and status filters never silently clear selections.',
  },
  transactions: {
    defaultMessage: 'Transactions for review',
    description: 'Accessible name of the compact integration review table.',
  },
  selectionColumn: { defaultMessage: 'Selection', description: 'Review table checkbox column.' },
  dateColumn: { defaultMessage: 'Date', description: 'Review table source effective date.' },
  transactionColumn: {
    defaultMessage: 'Transaction',
    description: 'Review table readable transaction type.',
  },
  amountColumn: {
    defaultMessage: 'Amount and fees',
    description: 'Exact principal and fee quantities.',
  },
  detailsColumn: {
    defaultMessage: 'Details',
    description: 'Expand a source record without changing it.',
  },
  reviewRow: {
    defaultMessage: 'Review',
    description: 'Expand the existing review fields for a source transaction.',
  },
  reference: {
    defaultMessage: 'Source reference:',
    description: 'Full stable source identity in expanded details.',
  },
  balanceHelp: {
    defaultMessage:
      'The opening balance stays unchanged. The journal balance may differ from the source balance.',
    description: 'Balance explanation separate from the explicit review checkbox.',
  },
  batchAction: {
    defaultMessage: 'Action for selected transactions',
    description: 'Apply one disposition to every selected bank row, including hidden rows.',
  },
  batchActionHelp: {
    defaultMessage:
      'Link and transfer actions require a transaction or counterpart amount for each transaction below.',
    description: 'Bulk actions never guess transaction matches or transfer quantities.',
  },
  tags: { defaultMessage: 'Tags', description: 'Existing tags for new imported journal entries.' },
  batchTags: {
    defaultMessage: 'Tags for selected imports',
    description: 'Tags assigned to selected new journal entries.',
  },
  applyTags: {
    defaultMessage: 'Apply tags',
    description: 'Replace tags on selected imports and transfers.',
  },
  tagsHelp: {
    defaultMessage:
      'Applying replaces the tags on selected imports and transfers, including rows hidden by search. Links and exclusions are unchanged.',
    description: 'Explicit bulk tag replacement scope.',
  },
  removeTag: {
    defaultMessage: 'Remove tag {name}',
    description: 'Remove an existing tag from a local bank import choice.',
  },
  choicesApplied: {
    defaultMessage: 'Choices updated. Review the transactions below, then confirm.',
    description: 'Local bulk bank changes have no financial effect before confirmation.',
  },
  noPending: {
    defaultMessage:
      'No transactions need review in the loaded history. Fetch new history or check older loads.',
    description: 'Completed bank loads disappear from confirmation without deleting history.',
  },
  reviewStepMapped: {
    defaultMessage: '2. Review transactions',
    description: 'Bank review step when the account is already mapped.',
  },
  confirmationSummary: {
    defaultMessage:
      '{imports, number} to import, {links, number} to link, {excluded, number} to exclude.',
    description: 'Summarize selected bank dispositions before applying them.',
  },
  inspectTags: {
    defaultMessage: 'Details and tags',
    description: 'Expand bank details and optional tag choices.',
  },
  suggested: {
    defaultMessage:
      '{source, select, history {Suggested from your transactions} other {Suggested from the merchant dictionary}}',
    description: 'Explain bank category suggestion.',
  },
  older: { defaultMessage: 'Older loads', description: 'Read older saved bank history pages.' },

  noMatchingAccount: {
    defaultMessage:
      'No compatible active account found for {currency}. Reload the account list or check the account currency in Accounts.',
    description: 'Explain an empty destination selector without implying a failed account read.',
  },
  zero: {
    defaultMessage:
      'Zero-value record. You can exclude it; it does not create a journal transaction.',
    description: 'Zero bank observation cannot create Ledger postings.',
  },
  loadStep: { defaultMessage: '1. Load history', description: 'First bank import step.' },
  accountStep: { defaultMessage: '2. Match your account', description: 'Second bank import step.' },
  reviewStep: { defaultMessage: '3. Review transactions', description: 'Third bank import step.' },
  reviewSelection: {
    defaultMessage: 'Review and confirm',
    description: 'Jump from bulk bank import controls to explicit confirmation below the list.',
  },
  search: {
    defaultMessage: 'Search descriptions on this page',
    description: 'Filter only the currently loaded page of bank operations.',
  },
  noMatches: {
    defaultMessage: 'No matching transactions on this page.',
    description: 'Empty local bank operation search result.',
  },
  selectRow: {
    defaultMessage: 'Select transaction {number}',
    description: 'Checkbox for one numbered bank operation on the current page.',
  },
  selectVisible: {
    defaultMessage: 'Select visible transactions',
    description: 'Select or deselect visible unreviewed nonzero booked operations only.',
  },
  batchHelp: {
    defaultMessage:
      'Select transactions, choose an action, categories and tags, then confirm below. Bulk choices include selected transactions hidden by search; you can adjust each transaction individually.',
    description: 'Explicit bulk assignment scope and separation of income, expense and transfers.',
  },
  applyCategory: {
    defaultMessage: 'Apply to {count, plural, one {# transaction} other {# transactions}}',
    description: 'Apply a category to the currently selected expense or income imports.',
  },
  categoryApplied: {
    defaultMessage:
      'Category assigned to {count, plural, one {# transaction} other {# transactions}}. Review and confirm to import.',
    description: 'Bulk category assignment changes local choices only.',
  },
  chooseCategory: {
    defaultMessage: 'Choose category',
    description: 'Unassigned category in a compact bank import row.',
  },
  clear: {
    defaultMessage: 'Clear choices',
    description: 'Discard current page choices without changing the journal.',
  },

  rejectHelp: {
    defaultMessage:
      'Rejecting excludes all selected transactions from import, including those hidden by search. Existing journal entries and balances stay unchanged.',
    description: 'Explain the scope and financial effect of bulk bank rejection.',
  },
  selected: {
    defaultMessage: '{count, plural, one {# transaction selected} other {# transactions selected}}',
    description: 'Current bank import selection count.',
  },
  pagingHelp: {
    defaultMessage: 'Confirm or clear your choices before changing pages or loading other history.',
    description: 'Prevent silently losing import review work.',
  },

  empty: {
    defaultMessage: 'No transactions in this history load.',
    description: 'Empty bank history result.',
  },
  title: {
    defaultMessage: 'Import history',
    description: 'Open initial bank history import.',
  },
  help: {
    defaultMessage:
      'Fetch the longest history available from the bank, review it, then confirm the selected transactions. Fetching alone does not change your journal.',
    description: 'Bank history workflow explanation.',
  },
  since: {
    defaultMessage: 'Starting date (optional)',
    description: 'Optional earliest requested history date.',
  },
  fetch: {
    defaultMessage: 'Fetch available history',
    description: 'Start a persisted bank history run.',
  },
  resume: {
    defaultMessage: 'Continue loading',
    description: 'Resume bank history from its saved page.',
  },
  stop: {
    defaultMessage: 'Stop after this page',
    description: 'Stop browser-driven fetching without discarding progress.',
  },
  runs: {
    defaultMessage: 'Saved history loads',
    description: 'Choose persisted history after restart.',
  },
  run: {
    defaultMessage: 'Load {number}: {count, number} records',
    description: 'Label for one saved history run.',
  },
  choose: { defaultMessage: 'Choose…', description: 'Empty mapping or review choice.' },
  coverage: {
    defaultMessage:
      'Fetched {count, number} records in {pages, number} pages. Observed dates: {from} — {to}. The bank may limit earlier history; this is not a claim of full lifetime coverage.',
    description: 'Truthful bank history coverage summary.',
  },
  unknown: { defaultMessage: 'Unknown', description: 'Missing observed history date.' },
  state: {
    defaultMessage:
      '{state, select, loading {History is partially loaded.} ready {All history returned by the bank has loaded.} error {Loading stopped. Retry to continue from the saved data.} limited {Loading reached its limit or the bank stopped returning new results. You cannot import incomplete history. Try a shorter period.} other {}}',
    description: 'Saved bank history fetch status.',
  },
  account: { defaultMessage: 'Valtally account', description: 'Target financial account mapping.' },
  setup: {
    defaultMessage: 'Create an account or set its opening balance',
    description: 'Link to existing account management in a separate tab.',
  },
  setupHelp: {
    defaultMessage:
      'Use an existing account in the same currency, or create one in Accounts and reload the choices. An opening balance is never inferred from incomplete bank history.',
    description: 'Account and opening ownership explanation.',
  },
  reload: {
    defaultMessage: 'Reload account and category choices',
    description: 'Refresh existing financial metadata choices.',
  },
  expense: {
    defaultMessage: 'Expense category for selected transactions',
    description: 'Explicit owner choice for batch expense classification.',
  },
  income: {
    defaultMessage: 'Income category for selected transactions',
    description: 'Explicit owner choice for batch income classification.',
  },
  rowAction: { defaultMessage: 'Action', description: 'Per-bank-operation import disposition.' },
  import: { defaultMessage: 'Import', description: 'Import one booked bank operation.' },
  skip: {
    defaultMessage: 'Exclude from import',
    description: 'Persist a deliberate exclusion from bank import.',
  },
  link: {
    defaultMessage: 'Link to an existing transaction',
    description: 'Associate a bank source row with a journal revision without a new posting.',
  },
  linkHelp: {
    defaultMessage:
      'Choose the transaction this bank record describes. Linking changes no amounts, categories or comments. Leave unresolved records unselected to review later.',
    description: 'Explain explicit bank provenance matching and deferral.',
  },
  linkTarget: {
    defaultMessage: 'Existing transaction',
    description: 'Choose one exact bank-history overlap candidate; no default is selected.',
  },
  match: {
    defaultMessage:
      '{kind, select, expense {Expense} income {Income} other {Transfer}} · {comment} · {id}',
    description:
      'Candidate kind, bounded comment excerpt and stable identity distinguish equal-value transactions.',
  },
  noCandidates: {
    defaultMessage:
      'No current transaction matches this account, currency, date and signed amount. Check the journal; matching values alone do not prove a duplicate.',
    description: 'Exact matching absence is not proof that a source has never been imported.',
  },
  moreMatches: {
    defaultMessage: 'Load more matching transactions',
    description: 'Continue bounded candidate pagination for this one bank row.',
  },
  changedMatches: {
    defaultMessage:
      'The journal changed. Choices were cleared; review the updated transactions before confirming.',
    description: 'Discard stale bank matching choices after a concurrent financial change.',
  },
  transfer: {
    defaultMessage: 'Transfer between my accounts',
    description: 'Import an existing bank transfer record, not initiate a payment.',
  },
  counterpart: {
    defaultMessage: 'Other account',
    description: 'Counterpart of an existing bank transfer.',
  },
  counterpartAmount: {
    defaultMessage: 'Amount on the other account',
    description: 'Explicit exact amount for a bank transfer counterpart.',
  },
  category: {
    defaultMessage: 'Category',
    description: 'Explicit category choice for a bank history row.',
  },
  pending: {
    defaultMessage:
      '{status}. This transaction does not affect your journal and cannot be imported at this step.',
    description: 'Non-booked bank observation explanation.',
  },
  handled: {
    defaultMessage:
      '{decision, select, imported {Already imported.} linked {Linked to an existing transaction. No new journal entry was created.} skipped {Previously excluded.} changed {The bank changed a previously reviewed transaction. Reconciliation is required; it cannot be imported again here.} other {}}',
    description: 'Durable source decision status.',
  },
  overlap: {
    defaultMessage:
      'A current journal entry has the same date and amount. Review the candidates before linking or importing this transaction. Matching values alone do not prove a duplicate.',
    description: 'Potential overlap warning.',
  },
  fallback: {
    defaultMessage:
      'No stable bank reference. Identity uses the transaction details and occurrence count; review repeated purchases carefully.',
    description: 'Fallback identity limitation.',
  },
  journal: {
    defaultMessage: 'Open journal',
    description: 'Open existing journal to review overlaps.',
  },
  reviewed: {
    defaultMessage:
      'I checked the selected transactions, possible duplicates, links, categories and transfer accounts.',
    description: 'Explicit bank history financial confirmation.',
  },
  apply: {
    defaultMessage: 'Confirm selected transactions',
    description: 'Commit reviewed bank operations to Ledger.',
  },
  done: {
    defaultMessage:
      'Processed: {created, number} created, {linked, number} linked, {excluded, number} excluded. Unselected records remain for later review.',
    description: 'Bank history batch success notice.',
  },
  prev: { defaultMessage: 'Previous page', description: 'Bank history review pagination.' },
  next: { defaultMessage: 'Next page', description: 'Bank history review pagination.' },
  page: {
    defaultMessage: 'Reviewing records {from, number}–{to, number} of {total, number}',
    description: 'Bank history review bounds.',
  },
  error: {
    defaultMessage: 'Error reference: {id}',
    description: 'Safe bank history failure correlation ID.',
  },
  required: {
    defaultMessage:
      'Choose an action and its category, existing transaction, or transfer account and amount for every selected transaction.',
    description: 'Incomplete history review choices.',
  },
});
