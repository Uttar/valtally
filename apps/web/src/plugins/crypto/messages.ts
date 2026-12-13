import { defineMessages } from 'react-intl';

export const cryptoMessages = defineMessages({
  historyDate: { defaultMessage: 'Date', description: 'Crypto history table observation date.' },
  historyType: {
    defaultMessage: 'Type / status',
    description: 'Crypto history table kind and source status.',
  },
  historyAmount: {
    defaultMessage: 'Asset / amount',
    description: 'Exact quantities in the compact crypto history table.',
  },
  historyAddresses: {
    defaultMessage: 'From / to',
    description: 'Abbreviated sender and recipient table column.',
  },
  historyActions: { defaultMessage: 'Actions', description: 'Compact crypto history row actions.' },
  historyDetails: {
    defaultMessage: 'Details',
    description: 'Expand complete source metadata and sender lookup.',
  },
  additionalTransfers: {
    defaultMessage:
      '{count, plural, one {# additional transfer in details} other {# additional transfers in details}}',
    description: 'Additional source transfer legs are preserved in expanded details.',
  },
  historyFrom: {
    defaultMessage: 'History from (UTC date)',
    description: 'Inclusive selected history interval start.',
  },
  historyTo: {
    defaultMessage: 'History through (UTC date)',
    description: 'Inclusive selected history interval end.',
  },
  importRange: {
    defaultMessage: 'Load selected history dates',
    description: 'Bounded provider history request, not journal import.',
  },
  rangeHint: {
    defaultMessage:
      'History loads in stages for the selected UTC dates. Continue import resumes that period. Later syncs add new transactions and keep earlier history.',
    description: 'Selected interval coverage and continuation semantics.',
  },
  rangeCheckpoint: {
    defaultMessage: 'Selected history interval: {from} — {to}.',
    description: 'Fixed bounds of resumable provider history.',
  },
  sourceNetwork: {
    defaultMessage: 'Source network: {network}',
    description: 'Exchange supplied transfer network.',
  },
  sourceMemo: {
    defaultMessage: 'Memo / tag: {memo}',
    description: 'Optional exchange transfer memo or destination tag.',
  },
  sourceInternal: {
    defaultMessage:
      '{internal, select, true {Internal exchange transfer} false {External exchange transfer} other {Transfer origin unavailable}}',
    description: 'Exchange internal-transfer indicator.',
  },
  sourceUpdated: {
    defaultMessage: 'Source last update: {time}',
    description: 'Provider observation modification instant.',
  },
  senderSetup: {
    defaultMessage:
      'If wallet lookup is limited, the operator can configure TronGrid or Helius access for Solana. This is separate from reviewing or importing saved history.',
    description: 'Optional chain API access cannot block local journal review or import.',
  },
  senderScope: {
    defaultMessage:
      'Sender lookup supports USDT on TRON and USDC on Solana. It sends this transaction ID to the configured chain provider and caches the result. Exchange history may not include a sender address.',
    description: 'Explicit on-demand third-party chain lookup disclosure.',
  },
  lookupSender: {
    defaultMessage: 'Look up sender wallet',
    description: 'Authenticated cached chain sender enrichment action.',
  },
  senderLoading: {
    defaultMessage: 'Looking up sender wallet…',
    description: 'Sender lookup pending status.',
  },
  senderStatus: {
    defaultMessage:
      '{status, select, resolved {Verified sender wallet:} internal {Internal exchange transfer; no on-chain sender.} unsupported {Sender lookup is not supported for this transfer.} ambiguous {Multiple or incomplete matches; sender cannot be verified.} other {Sender lookup is unavailable. The deposit is still valid. Unavailable results are cached for five minutes; retry after that.}}',
    description: 'Conservative chain sender lookup status without diagnostic prose.',
  },
  reviewImport: {
    defaultMessage: 'Review journal import',
    description: 'Open explicit review for one crypto observation.',
  },
  imported: {
    defaultMessage: 'Imported into the journal.',
    description: 'Crypto observation was imported previously.',
  },
  openJournal: {
    defaultMessage: 'Open journal',
    description: 'Navigate to imported journal entry.',
  },
  importReviewAmount: {
    defaultMessage: 'Source amount: {amount} {asset} · {network}',
    description: 'Exact amount and network in crypto review.',
  },
  noCryptoAccounts: {
    defaultMessage: 'Create a crypto account for the required asset before importing.',
    description: 'No active compatible crypto account exists.',
  },
  createAccount: {
    defaultMessage: 'Create an account',
    description: 'Link to account management.',
  },
  importAccount: {
    defaultMessage: 'Crypto account receiving or sending the funds',
    description: 'Explicit crypto source account choice.',
  },
  chooseAccount: {
    defaultMessage: 'Choose an account',
    description: 'Empty explicit account selection.',
  },
  reloadAccounts: {
    defaultMessage: 'Reload accounts and review',
    description: 'Refresh account choices and ledger version.',
  },
  importKind: {
    defaultMessage: 'How should this affect your journal?',
    description: 'Explicit journal interpretation.',
  },
  chooseKind: {
    defaultMessage: 'Choose a transaction type',
    description: 'No automatic income interpretation.',
  },
  importIncome: { defaultMessage: 'Income', description: 'Crypto funding interpreted as income.' },
  importExpense: {
    defaultMessage: 'Expense',
    description: 'Crypto withdrawal interpreted as expense.',
  },
  importTransfer: {
    defaultMessage: 'Transfer between my accounts',
    description: 'Crypto funding interpreted as own-account transfer.',
  },
  otherAccount: {
    defaultMessage: 'Other account with the same asset',
    description: 'Own transfer counterpart selection.',
  },
  importCategory: {
    defaultMessage: 'Category',
    description: 'Category selected for reviewed crypto import.',
  },
  chooseCategory: { defaultMessage: 'Choose a category', description: 'Empty category selection.' },
  importDate: {
    defaultMessage: 'Journal date',
    description: 'Space-local default date reviewed before importing.',
  },
  selectedAsset: {
    defaultMessage:
      'Selected account asset: {asset}; network: {network}; contract: {contract}; precision: {precision} decimals.',
    description: 'Show mapping identity and supported precision.',
  },
  mappingConfirmed: {
    defaultMessage:
      'I verified that the selected account asset matches this source asset and network.',
    description: 'Explicit source asset mapping acknowledgment.',
  },
  importReviewSummary: {
    defaultMessage:
      'Review: {kind}; account: {account}; counterpart or category: {other}; date: {date}.',
    description: 'Complete human-readable crypto import review.',
  },
  reviewConfirmed: {
    defaultMessage: 'I reviewed the amount, date, accounts and transaction type.',
    description: 'Required journal import confirmation.',
  },
  confirmImport: {
    defaultMessage: 'Confirm journal import',
    description: 'Apply one reviewed crypto observation.',
  },
  unsupportedImport: {
    defaultMessage:
      'You can import simple confirmed deposits and fee-free withdrawals from KuCoin. Complex transactions and fees require separate review.',
    description: 'Do not silently discard complex legs or fees.',
  },
  importLoading: {
    defaultMessage: 'Loading journal import review…',
    description: 'Crypto import pending status.',
  },
  connectionHeading: {
    defaultMessage:
      '<addressLabel>{address}</addressLabel> · <networkLabel>{network}</networkLabel>',
    description: 'Crypto connection address or exchange and selected network.',
  },
  positionHeading: {
    defaultMessage:
      '<protocolLabel>{protocol}</protocolLabel> · <positionLabel>{position}</positionLabel>',
    description: 'Protocol and position name heading.',
  },
  rewardSummary: {
    defaultMessage: '<assetLabel>{asset}</assetLabel> {amount} — {state}',
    description: 'Reward asset, exact amount and claim status.',
  },
  aggregateBalances: {
    defaultMessage: 'Balances across your connections',
    description: 'Unified source balances by wallet without merging chain or exchange identities.',
  },
  wallet: { defaultMessage: 'Wallet / exchange', description: 'Source connection table column.' },
  attribution: {
    defaultMessage: 'Data provided by CoinGecko',
    description: 'Required market data attribution link.',
  },
  rewardState: {
    defaultMessage:
      '{claimed, select, true {Claimed} false {Unclaimed} other {Claim status unavailable}}',
    description: 'Reward claim state.',
  },
  transferFrom: {
    defaultMessage: 'From: {address}',
    description: 'Source public transfer address.',
  },
  transferTo: {
    defaultMessage: 'To: {address}',
    description: 'Destination public transfer address.',
  },
  title: { defaultMessage: 'Crypto connections', description: 'Crypto provider settings title.' },
  hint: {
    defaultMessage:
      'Connect named wallets and read-only exchange accounts. Credentials are encrypted on this instance and connections are private to you.',
    description: 'Read-only integration introduction.',
  },
  scope: {
    defaultMessage:
      'Provider estimates are separate from Valtally balances. Each wallet total already includes DeFi; do not add token or position rows to that total.',
    description: 'Inclusive provider totals and double-counting caution.',
  },
  setup: {
    defaultMessage: 'Get an API key from DeBank Cloud',
    description: 'Official key setup link.',
  },
  add: {
    defaultMessage: 'Connect a wallet or exchange',
    description: 'Connection creation heading.',
  },
  name: {
    defaultMessage: 'Connection name (for example, Ledger or MetaMask)',
    description: 'Personal wallet label input.',
  },
  provider: { defaultMessage: 'Connection type', description: 'Connection provider selector.' },
  debank: { defaultMessage: 'EVM wallet — DeBank', description: 'Blockchain provider option.' },
  ccxt: { defaultMessage: 'Exchange account — CCXT', description: 'Exchange provider option.' },
  chain: { defaultMessage: 'Network', description: 'Selected blockchain network.' },
  chainHint: {
    defaultMessage: 'For an address used on several networks, add a connection for each network.',
    description: 'Local supported chain scope.',
  },
  supportedChains: {
    defaultMessage: 'DeBank network documentation',
    description: 'Official provider network documentation.',
  },
  address: {
    defaultMessage: 'Public EVM wallet address',
    description: 'Public wallet address input.',
  },
  publicOnly: {
    defaultMessage:
      'Use only a public wallet address. Never enter a seed phrase or private wallet key. Exchange keys must be read-only, with trading and withdrawals disabled.',
    description: 'Credential scope instruction.',
  },
  key: { defaultMessage: 'DeBank API key', description: 'Write-only DeBank access key.' },
  exchange: { defaultMessage: 'Exchange', description: 'Exchange identifier selection.' },
  exchangeHint: {
    defaultMessage:
      'Kraken provides a limited history of spot trades, deposits and withdrawals. KuCoin provides available deposits and withdrawals only, without spot trades. Other listed exchanges provide spot balances. Earn, margin, futures and P2P are excluded.',
    description: 'Actual exchange history and balances coverage.',
  },
  apiKey: { defaultMessage: 'Exchange API key', description: 'Write-only exchange API key.' },
  secret: { defaultMessage: 'Exchange API secret', description: 'Write-only exchange API secret.' },
  exchangePassword: {
    defaultMessage: 'Exchange API passphrase (if required)',
    description: 'Optional exchange API passphrase, not local login password.',
  },
  save: { defaultMessage: 'Save encrypted connection', description: 'Save credentials action.' },
  saved: {
    defaultMessage: 'Connection saved. Start a sync to import its portfolio and history.',
    description: 'Creation success before first sync.',
  },
  connections: {
    defaultMessage: 'Your wallets and exchanges',
    description: 'Connections heading.',
  },
  empty: { defaultMessage: 'No crypto connections yet.', description: 'Empty connections state.' },
  loading: { defaultMessage: 'Loading…', description: 'Crypto data loading state.' },
  refresh: { defaultMessage: 'Sync now', description: 'Manual bounded provider refresh.' },
  credits: {
    defaultMessage:
      'After the first sync, portfolios and history update daily. Opening this page refreshes outdated wallets once. Manual syncs use provider credits. Providers may delay or limit data.',
    description: 'Daily background and stale-on-open refresh disclosure.',
  },
  erase: {
    defaultMessage: 'Delete connection',
    description: 'Delete local connection and imported observations.',
  },
  confirm: {
    defaultMessage:
      'Delete this connection, its imported balances, history and saved credentials? Future syncs will stop. Previously imported journal entries remain. The key remains active at its provider until you revoke it there.',
    description: 'Local connection and imported data deletion confirmation.',
  },
  confirmTitle: {
    defaultMessage: 'Confirm connection action',
    description: 'Confirmation group accessible label.',
  },
  confirmErase: {
    defaultMessage: 'Confirm deletion',
    description: 'Confirm local connection deletion.',
  },
  cancel: { defaultMessage: 'Cancel', description: 'Cancel confirmation action.' },
  revoked: { defaultMessage: 'Disabled locally', description: 'Revoked connection state.' },
  erased: { defaultMessage: 'Saved credentials erased.', description: 'Local revocation success.' },
  more: { defaultMessage: 'Load more', description: 'Paginated loading action.' },
  back: { defaultMessage: 'Back to settings', description: 'Settings navigation.' },
  portfolio: {
    defaultMessage: 'Portfolio at last sync',
    description: 'Portfolio observations heading.',
  },
  total: {
    defaultMessage: 'Provider net value: {value}',
    description: 'Inclusive connection valuation.',
  },
  usd: { defaultMessage: '{value} USD', description: 'Exact USD observation.' },
  fetched: {
    defaultMessage: 'Observed {time}',
    description: 'Observation timestamp in financial space timezone.',
  },
  nextDue: {
    defaultMessage: 'Next scheduled sync: {time}',
    description: 'Scheduled background sync date.',
  },
  tokens: {
    defaultMessage: 'Wallet and spot balances',
    description: 'Normalized balances heading.',
  },
  positions: {
    defaultMessage: 'DeFi positions',
    description: 'Normalized protocol positions heading.',
  },
  token: { defaultMessage: 'Asset / network', description: 'Asset identity table column.' },
  amount: { defaultMessage: 'Total amount', description: 'Exact asset balance column.' },
  available: { defaultMessage: 'Available', description: 'Available balance column.' },
  locked: { defaultMessage: 'Locked', description: 'Locked balance column.' },
  price: { defaultMessage: 'Unit price', description: 'Unit USD price column.' },
  priceSource: {
    defaultMessage: '{provider}, {time}',
    description: 'Independent price source and observation date.',
  },
  unknown: { defaultMessage: 'Unavailable', description: 'Missing data, never zero.' },
  none: { defaultMessage: 'No data available.', description: 'Empty observations state.' },
  assets: { defaultMessage: 'Assets', description: 'DeFi position underlying assets heading.' },
  debt: { defaultMessage: 'Debts', description: 'DeFi underlying liabilities heading.' },
  rewards: { defaultMessage: 'Rewards', description: 'Underlying rewards heading.' },
  net: { defaultMessage: 'Position net value: {value}', description: 'Position valuation.' },
  updated: { defaultMessage: 'Provider update: {time}', description: 'Position source timestamp.' },
  view: {
    defaultMessage: 'View saved details',
    description: 'Select connection without an upstream request.',
  },
  continue: {
    defaultMessage: 'Continue import',
    description: 'Continue bounded checkpoint history.',
  },
  partial: {
    defaultMessage:
      'Only part of the history has loaded. You can continue without losing saved data.',
    description: 'Resumable history progress.',
  },
  rescan: {
    defaultMessage: 'Full history rescan',
    description: 'Explicit rare history restart action.',
  },
  rescanConfirm: {
    defaultMessage:
      'Restart the history import? It runs in stages and uses more provider credits. Previously loaded data stays available.',
    description: 'Rescan cost and retention confirmation.',
  },
  confirmRescan: { defaultMessage: 'Confirm rescan', description: 'Confirm full history rescan.' },
  noSnapshot: {
    defaultMessage: 'No portfolio imported yet. Sync this connection to begin.',
    description: 'Connection has no persisted snapshot.',
  },
  selectWallet: {
    defaultMessage: 'Choose a connection to view balances, DeFi and history.',
    description: 'Connection selection prompt.',
  },
  marketWarning: {
    defaultMessage:
      'Market data is unavailable or incomplete. Previously saved prices may be shown.',
    description: 'Market capability or access warning.',
  },
  noBalances: {
    defaultMessage:
      'No balances were returned in the supported account sections. Check where your funds are held and the API key permissions.',
    description: 'Empty successful provider balances response does not prove no funds exist.',
  },
  kucoinCoverage: {
    defaultMessage:
      'KuCoin Classic Funding, Trading and high-frequency Trading accounts are included. Unified Trading, Earn, margin, futures and P2P are excluded.',
    description: 'Exact KuCoin balance account coverage.',
  },
  spotWarning: {
    defaultMessage:
      'Only spot assets are included. Earn, margin, futures and P2P may require separate support.',
    description: 'Spot-only provider warning.',
  },
  identityWarning: {
    defaultMessage:
      'Assets from different exchanges stay separate until their networks are verified.',
    description: 'Explicit exchange identity warning.',
  },
  historyWarning: {
    defaultMessage:
      'The available history may be incomplete. Missing dates may still have transactions.',
    description: 'Provider history coverage warning.',
  },
  genericWarning: {
    defaultMessage:
      'Some details are missing or unsupported. Previously saved data is still available.',
    description: 'Safe fallback for unknown stable provider warning codes.',
  },
  history: {
    defaultMessage: 'Source transaction history',
    description: 'Normalized provider source history, not Ledger postings.',
  },
  changed: {
    defaultMessage: 'Source data changed · Version {revision}',
    description: 'Immutable source revision flag.',
  },
  fees: { defaultMessage: 'Fees', description: 'Normalized transaction fees heading.' },
  trade: {
    defaultMessage: 'Sold {sold} {soldAsset}; bought {bought} {boughtAsset}',
    description: 'Exact trade legs.',
  },
  priceHistory: {
    defaultMessage: 'Historical USD prices',
    description: 'Independent market history heading.',
  },
  from: { defaultMessage: 'From (UTC date)', description: 'Price range inclusive start date.' },
  to: { defaultMessage: 'To (UTC date)', description: 'Price range inclusive end date.' },
  loadPrices: {
    defaultMessage: 'Load historical prices',
    description: 'Bounded historical price request.',
  },
  priceRange: {
    defaultMessage:
      'Choose a range of up to 90 days, ending no later than today. Historical price sampling and access depend on the market data plan; requests may use provider credits.',
    description: 'History range and access disclosure.',
  },
  chooseAsset: {
    defaultMessage: 'Choose an asset',
    description: 'Price asset selection placeholder.',
  },
  date: { defaultMessage: 'Date and time', description: 'Market history timestamp column.' },
  marketCap: { defaultMessage: 'Market capitalization', description: 'USD market cap column.' },
  volume: { defaultMessage: '24h volume', description: 'USD daily market volume column.' },
  connectionStatus: {
    defaultMessage:
      '{status, select, new {Not synced yet} syncing {Syncing} complete {Sync complete} partial {Partial import} failed {Last sync failed. Saved data is still available} backoff {Waiting to retry} busy {Syncing} fresh {Up to date} other {Saved data}}',
    description: 'Safe localized per-connection synchronization status.',
  },
  progress: {
    defaultMessage:
      '{status, select, partial {Continue the import to load the remaining data.} complete {Sync complete.} failed {Sync failed. Saved data is still available.} backoff {The provider has delayed the next attempt.} busy {A sync is already running.} fresh {Data is up to date.} other {Sync result saved.}} Pages loaded {pages} · New records {inserted} · Updates {revised}',
    description: 'Bounded sync result and observation counters.',
  },
  transaction: {
    defaultMessage:
      '{kind, select, transfer {Transfer} trade {Trade} reward {Reward} fee {Fee} other {Transaction}} — {status, select, pending {pending} confirmed {confirmed} failed {failed} reversed {reversed} other {unknown status}}',
    description: 'Safe normalized transaction kind and status.',
  },
  transfer: {
    defaultMessage:
      '{direction, select, in {Received {amount} {asset}} out {Sent {amount} {asset}} self {Internal transfer {amount} {asset}} other {Transfer {amount} {asset}}}',
    description: 'Exact transfer amount and direction.',
  },
});
