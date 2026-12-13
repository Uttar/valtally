import { defineMessages } from 'react-intl';
export const integrationMessages = defineMessages({
  mapAsset: {
    defaultMessage: 'Map {asset}',
    description: 'Open source account mapping with this exact asset selected.',
  },
  clearChoices: {
    defaultMessage: 'Clear choices',
    description: 'Discard unsaved integration mapping and schedule choices.',
  },
  connectionMode: {
    defaultMessage: 'Connection',
    description: 'Choose new crypto connection or replace credentials on the same source.',
  },
  replaceKeys: {
    defaultMessage: 'Replace keys: {name}',
    description: 'Replace credentials while retaining source history and mappings.',
  },
  sameAccount: {
    defaultMessage:
      'These read-only keys belong to the same wallet or exchange account, including the same subaccount.',
    description: 'Explicit source continuity confirmation for key replacement.',
  },
  cancelKeys: {
    defaultMessage: 'Clear credential draft',
    description: 'Discard crypto credentials entered but not saved.',
  },
  newFee: {
    defaultMessage: 'Create this fee expense',
    description: 'Default fee action when linking the principal to an existing transaction.',
  },
  title: {
    defaultMessage: 'Integrations',
    description: 'Shared bank, exchange and blockchain settings title.',
  },
  source: {
    defaultMessage: 'Source',
    description: 'Select an integration source in journal review.',
  },
  review: {
    defaultMessage: 'Awaiting confirmation',
    description: 'Journal tab for all integration review queues.',
  },
  empty: {
    defaultMessage: 'Connect a source in Settings to load transactions for review.',
    description: 'Empty integration review queue.',
  },
  banks: { defaultMessage: 'Banks', description: 'Bank integration settings section.' },
  crypto: {
    defaultMessage: 'Wallets and exchanges',
    description: 'Crypto integration settings section.',
  },
  mappings: {
    defaultMessage: 'Accounts and loading',
    description: 'Source account mappings and refresh settings.',
  },
  mapping: {
    defaultMessage: 'I checked the asset, network and account mapping.',
    description:
      'Explicit source asset mapping confirmation; symbols alone do not establish identity.',
  },
  unmapped: {
    defaultMessage:
      'Link every source asset to an account in integration settings before confirming.',
    description: 'Missing or incompatible crypto account binding.',
  },
  mappingAction: {
    defaultMessage: 'Map source assets to accounts',
    description: 'Actionable prerequisite for crypto journal confirmation.',
  },
  openMapping: {
    defaultMessage: 'Open account mappings',
    description: 'Open the existing settings owner for this source.',
  },
  mappingHelp: {
    defaultMessage:
      'Check the account mappings for {assets}. Every asset must have a compatible active account before import.',
    description: 'Source-specific mapping prerequisite with readable asset labels.',
  },
  unmappedAsset: {
    defaultMessage: '{asset}: no compatible active account mapped.',
    description: 'Account mapping is a settings prerequisite, not an inactive account picker.',
  },
  clearBeforeSetup: {
    defaultMessage:
      'Confirm or clear your choices before refreshing, changing pages or opening source settings.',
    description: 'Source links preserve local and uncertain review commands.',
  },
  reloadReview: {
    defaultMessage: 'Refresh saved list',
    description: 'Reload cached source review without contacting the external provider.',
  },
  loadSource: {
    defaultMessage: 'Load or continue history',
    description:
      'Load source history, continuing a pending checkpoint and its saved range when present.',
  },
  continueHistory: {
    defaultMessage: 'Open saved history loads',
    description:
      'Open the source settings owner to continue saved loads or choose a narrower range.',
  },
  incompleteReview: {
    defaultMessage:
      'Part of this source history is incomplete. Open its settings to continue the saved load or choose a narrower date range.',
    description: 'Actionable crypto history coverage limitation.',
  },
  searchReview: {
    defaultMessage: 'Search references, dates and assets on this page',
    description: 'Explicitly local crypto queue search scope.',
  },
  operationType: {
    defaultMessage:
      '{kind, select, income {Receipt} expense {Withdrawal} swap {Asset exchange} other {Source transaction}}',
    description: 'Readable source operation type instead of a hash as the primary title.',
  },
  originalAmounts: {
    defaultMessage: 'Original source amounts',
    description: 'Amounts before interpreting how the source included a fee.',
  },
  originalAmountsHelp: {
    defaultMessage:
      'Check how the fee affects the original amount to see the proposed journal entries.',
    description: 'Original amounts alone do not prepare or authorize any posting.',
  },
  sourceFactsHelp: {
    defaultMessage:
      'These amounts come from the source. Proposed journal amounts are shown separately.',
    description:
      'Original source facts do not require a fee interpretation when the source is unambiguous.',
  },
  accountReviewRequired: {
    defaultMessage: 'Check accounts and exact amounts before import.',
    description:
      'A missing, inactive or precision-incompatible account is a prerequisite, not an inactive selector.',
  },
  unusableAccounts: {
    defaultMessage:
      'Check the mapped accounts and exact source amounts for {assets}. An account is inactive or cannot represent its amount exactly.',
    description: 'Distinguish unusable existing mappings from missing asset bindings.',
  },
  reviewAmounts: {
    defaultMessage: 'Amounts after fee interpretation',
    description: 'Server-calculated review components after an explicit fee basis choice.',
  },
  sourceFactsUnavailable: {
    defaultMessage: 'Amounts require source clarification',
    description: 'Do not invent amounts for unsupported source shapes or older servers.',
  },
  save: { defaultMessage: 'Save', description: 'Save integration source settings.' },
  saved: { defaultMessage: 'Settings saved.', description: 'Source settings write succeeded.' },
  more: { defaultMessage: 'Load more', description: 'Load the next bounded source asset page.' },
  reload: { defaultMessage: 'Reload', description: 'Reload saved integration review data.' },
  load: {
    defaultMessage: 'Load transactions',
    description: 'Fetch or continue crypto source history; never posts finance.',
  },
  next: {
    defaultMessage: 'Next page',
    description: 'Read the next page of saved source observations.',
  },
  previous: {
    defaultMessage: 'Previous page',
    description: 'Read the previous page of saved source observations.',
  },
  basis: {
    defaultMessage: 'How is the fee reflected in the source amount?',
    description: 'Mandatory interpretation for ambiguous exchange funding amounts.',
  },
  separate: {
    defaultMessage: 'The amount is before fees; account for the fee separately',
    description: 'Source principal excludes the fee effect.',
  },
  included: {
    defaultMessage: 'The amount already reflects the fee debit',
    description: 'Outgoing source amount is total debit; incoming source amount is net credit.',
  },
  feeCategory: {
    defaultMessage: 'Fee category',
    description: 'Expense category for all actual fees in one source operation.',
  },
  component: {
    defaultMessage:
      '{kind, select, swap {Exchange} fee {Fee} income {Received} other {Sent}}: {amount} {asset}',
    description: 'Exact component of a grouped crypto operation.',
  },
  destination: {
    defaultMessage: 'Receive {amount} {asset} in {account}',
    description: 'Exact second leg of a crypto exchange.',
  },
  account: {
    defaultMessage: 'Account: {account}',
    description: 'Mapped account for a crypto review component.',
  },
  reason: {
    defaultMessage:
      '{reason, select, not_confirmed {The source has not confirmed this transaction.} fee_basis_required {Choose how the source amount includes the fee.} fee_evidence_required {Actual fee evidence is missing. Reload history with ledger-reading permission.} other {This transaction has unsupported or ambiguous movements. It has not been posted.}}',
    description: 'Why a normalized source transaction cannot yet be confirmed.',
  },
  state: {
    defaultMessage:
      '{state, select, imported {Imported} linked {Linked to existing entries} skipped {Excluded} changed {Source changed after review; reconcile it before posting again.} legacy_imported {Already handled by the earlier import workflow.} other {Needs confirmation}}',
    description: 'Durable crypto review disposition.',
  },
  completed: {
    defaultMessage: 'Selected transactions confirmed.',
    description: 'Atomic integration review command succeeded.',
  },
  uncertain: {
    defaultMessage: 'The result is not known yet. Confirm again to retry the identical request.',
    description: 'Uncertain integration write retains its exact body and idempotency key.',
  },
  balanceOnly: {
    defaultMessage: 'This connection only provides balances. Transaction history is unavailable.',
    description: 'Explicit history capability limitation.',
  },
  group: {
    defaultMessage: 'Review the main transaction and every fee below. They are confirmed together.',
    description: 'Atomic crypto source group confirmation explanation.',
  },
});
