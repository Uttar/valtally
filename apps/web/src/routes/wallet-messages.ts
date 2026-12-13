import { defineMessages } from 'react-intl';
export const walletMessages = defineMessages({
  archiveSettings: {
    defaultMessage: 'Archive settings',
    description: 'Lifecycle settings for a service, wallet, card or address.',
  },
  unavailableParent: {
    defaultMessage: 'This location is no longer available. Choose another service, wallet or None.',
    description: 'Account destination has been archived or removed during editing.',
  },
  placement: { defaultMessage: 'Service or wallet', description: 'Optional parent of an account.' },
  wallets: {
    defaultMessage: 'Wallets',
    description: 'Wallet destinations in the account placement picker.',
  },
  createAccount: {
    defaultMessage: 'Create account',
    description: 'Create a new account inside this wallet.',
  },
  attachExisting: {
    defaultMessage: 'Attach existing account',
    description: 'Choose an existing account to assign or move into this wallet.',
  },
  editService: {
    defaultMessage: 'Service settings',
    description: 'Edit the service, not a wallet within it.',
  },
  editWallet: {
    defaultMessage: 'Wallet settings',
    description: 'Edit this wallet, not its parent service.',
  },
  title: {
    defaultMessage: 'Services & wallets',
    description: 'Service and wallet management: title.',
  },
  intro: {
    defaultMessage: 'Add your banks, exchanges and wallets. Each currency has its own balance.',
    description: 'Service and wallet management: intro.',
  },
  addService: {
    defaultMessage: 'Add service',
    description: 'Service and wallet management: addService.',
  },
  addWallet: {
    defaultMessage: 'Add wallet',
    description: 'Service and wallet management: addWallet.',
  },
  search: {
    defaultMessage: 'Find a service, wallet, account or currency',
    description: 'Search the complete service and wallet hierarchy, including currencies.',
  },
  walletCount: {
    defaultMessage: '{count, plural, one {# wallet} other {# wallets}}',
    description: 'Number of wallets belonging to a service.',
  },
  accountCount: {
    defaultMessage: '{count, plural, one {# account} other {# accounts}}',
    description: 'Number of currency accounts belonging to a wallet.',
  },
  serviceCounts: {
    defaultMessage:
      '{accounts, plural, one {# account} other {# accounts}} · {wallets, plural, one {# wallet} other {# wallets}}',
    description: 'Currency account and wallet counts belonging directly to a service.',
  },
  emptyWallet: {
    defaultMessage: 'No accounts yet. Create an account or attach an existing one.',
    description: 'Empty expanded wallet, with an action in its heading.',
  },
  noMatches: {
    defaultMessage: 'No matches. Try another name or currency.',
    description: 'No service, wallet, account or reference matches the search.',
  },
  addAddress: {
    defaultMessage: 'Add address',
    description: 'Service and wallet management: addAddress.',
  },
  card: { defaultMessage: 'Card', description: 'Heading for editing a saved card reference.' },
  addCard: {
    defaultMessage: 'Add card',
    description: 'Service and wallet management: addCard.',
  },
  addAsset: {
    defaultMessage: 'Add currency or token',
    description: 'Service and wallet management: addAsset.',
  },
  services: { defaultMessage: 'Services', description: 'Service and wallet management: services.' },
  standalone: {
    defaultMessage: 'Standalone wallets',
    description: 'Service and wallet management: standalone.',
  },
  unassigned: {
    defaultMessage: 'Accounts without a service or wallet',
    description: 'Service and wallet management: unassigned.',
  },
  name: { defaultMessage: 'Name', description: 'Service and wallet management: name.' },
  provider: {
    defaultMessage: 'Service',
    description: 'Provider selection, distinct from the personal instance display name.',
  },
  instanceName: {
    defaultMessage: 'Display name',
    description: 'Editable personal name for this instance of a provider.',
  },
  providerName: {
    defaultMessage: 'Custom service name',
    description: 'Reusable provider name shared by its personal instances.',
  },
  searchProviders: {
    defaultMessage: 'Search services',
    description: 'Search provider catalog by name, alias or region.',
  },
  customProvider: {
    defaultMessage: 'Custom service',
    description: 'Provider defined in the current financial space.',
  },
  addCustomProvider: {
    defaultMessage: 'Add a custom service',
    description: 'Create a reusable provider absent from the catalog.',
  },
  customProviderHint: {
    defaultMessage: 'You can reuse this service for other accounts.',
    description: 'Explain scope and reuse of a custom provider.',
  },
  noProviders: {
    defaultMessage: 'No matching services. You can add your own.',
    description: 'Empty provider search.',
  },
  moreProviders: {
    defaultMessage: 'Show more services',
    description: 'Load the next bounded catalog page.',
  },
  service: {
    defaultMessage: 'Service',
    description: 'Service and wallet management: service.',
  },
  wallet: { defaultMessage: 'Wallet', description: 'Service and wallet management: wallet.' },
  kind: { defaultMessage: 'Type', description: 'Service and wallet management: kind.' },
  bank: { defaultMessage: 'Bank', description: 'Service and wallet management: bank.' },
  exchange: { defaultMessage: 'Exchange', description: 'Service and wallet management: exchange.' },
  fintech: { defaultMessage: 'Fintech', description: 'Service and wallet management: fintech.' },
  other: { defaultMessage: 'Other', description: 'Service and wallet management: other.' },
  custodial: {
    defaultMessage: 'Custodial wallet',
    description: 'Service and wallet management: custodial.',
  },
  self_custody: {
    defaultMessage: 'Self-custody wallet',
    description: 'Service and wallet management: self_custody.',
  },
  cash: { defaultMessage: 'Cash', description: 'Service and wallet management: cash.' },
  address: {
    defaultMessage: 'Public address',
    description: 'Service and wallet management: address.',
  },
  network: {
    defaultMessage: 'Network identifier',
    description: 'Service and wallet management: network.',
  },
  last_four: {
    defaultMessage: 'Last four digits (optional)',
    description: 'Service and wallet management: last_four.',
  },
  referenceHint: {
    defaultMessage:
      'References have no separate balance. Use public addresses only; never enter a seed phrase, private key or full card number.',
    description: 'Service and wallet management: referenceHint.',
  },
  none: { defaultMessage: 'None', description: 'Service and wallet management: none.' },
  edit: { defaultMessage: 'Edit', description: 'Service and wallet management: edit.' },
  save: { defaultMessage: 'Save', description: 'Service and wallet management: save.' },
  saveAndAddService: {
    defaultMessage: 'Save and add another service',
    description: 'Save one service instance and open a blank form for the next one.',
  },
  oneServicePerSave: {
    defaultMessage:
      'Selecting another service replaces this choice. Save it before adding another.',
    description:
      'Explain that provider choices in one service form do not create multiple services.',
  },
  cancel: { defaultMessage: 'Cancel', description: 'Service and wallet management: cancel.' },
  back: { defaultMessage: 'Back to accounts', description: 'Service and wallet management: back.' },
  backToAccount: {
    defaultMessage: 'Back to account',
    description: 'Return from related settings to the preserved account draft.',
  },
  backToWallet: {
    defaultMessage: 'Back to wallet',
    description: 'Return from related settings to the preserved wallet draft.',
  },
  backToService: {
    defaultMessage: 'Back to service',
    description: 'Return from custom provider creation to the preserved service draft.',
  },
  walletDetails: {
    defaultMessage: 'Owners, cards and addresses',
    description: 'Optional wallet settings with separately saved ownership and references.',
  },
  archived: { defaultMessage: 'Archived', description: 'Service and wallet management: archived.' },
  archiveHint: {
    defaultMessage: 'Accounts, balances and history stay when you archive.',
    description: 'Service and wallet management: archiveHint.',
  },
  attach: {
    defaultMessage: 'Move account',
    description: 'Service and wallet management: attach.',
  },
  asset: {
    defaultMessage: 'Currency or token',
    description: 'Service and wallet management: asset.',
  },
  newAsset: {
    defaultMessage: 'New currency or token',
    description: 'Service and wallet management: newAsset.',
  },
  code: {
    defaultMessage: 'Currency code',
    description: 'Service and wallet management: code.',
  },
  assetKind: {
    defaultMessage: 'Asset type',
    description: 'Service and wallet management: assetKind.',
  },
  fiat: { defaultMessage: 'Fiat currency', description: 'Service and wallet management: fiat.' },
  crypto: {
    defaultMessage: 'Cryptocurrency',
    description: 'Service and wallet management: crypto.',
  },
  decimal_places: {
    defaultMessage: 'Decimal places',
    description: 'Service and wallet management: decimal_places.',
  },
  contract_address: {
    defaultMessage: 'Token contract (empty for native coin)',
    description: 'Service and wallet management: contract_address.',
  },
  assetHint: {
    defaultMessage:
      'Verify network, contract and precision before creating an asset. Tokens on different networks need distinct codes. No exchange rate is assumed.',
    description: 'Service and wallet management: assetHint.',
  },
  role: { defaultMessage: 'Account role', description: 'Service and wallet management: role.' },
  assetRole: {
    defaultMessage: 'Funds owned',
    description: 'Service and wallet management: assetRole.',
  },
  liability: { defaultMessage: 'Debt', description: 'Service and wallet management: liability.' },
  noConnection: {
    defaultMessage: 'Manual tracking \u00b7 no external connection',
    description: 'Service and wallet management: noConnection.',
  },
  empty: {
    defaultMessage: 'No accounts or wallets yet.',
    description: 'Service and wallet management: empty.',
  },
  reload: {
    defaultMessage: 'Reload saved structure',
    description: 'Service and wallet management: reload.',
  },
  conflict: {
    defaultMessage:
      'This resource changed. Reload its saved values, review your changes and save again.',
    description: 'Service and wallet management: conflict.',
  },
  retry: {
    defaultMessage: 'Retry the same save',
    description: 'Service and wallet management: retry.',
  },
  refresh: { defaultMessage: 'Refresh', description: 'Service and wallet management: refresh.' },
  accountName: {
    defaultMessage: 'Account name',
    description: 'Service and wallet management: accountName.',
  },
});
