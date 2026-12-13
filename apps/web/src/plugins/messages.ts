import { defineMessages } from 'react-intl';
export const pluginMessages = defineMessages({
  paused: {
    defaultMessage: 'This plugin was disabled. Keep this page open to resume your work.',
    description: 'A suspended import or property editor retains its current command in this tab.',
  },
  resume: {
    defaultMessage: 'Enable plugin and resume',
    description: 'Re-enable a suspended account plugin without leaving the current draft.',
  },
  imports: {
    defaultMessage: 'File imports',
    description: 'Plugin for importing files into a financial space.',
  },
  importsHint: {
    defaultMessage: 'Review and confirm history from files. Drafts still expire when disabled.',
    description: 'Effect of the file import switch.',
  },
  property: {
    defaultMessage: 'Property',
    description: 'Plugin for property ownership and valuations.',
  },
  propertyHint: {
    defaultMessage: 'Manage property and valuations. Recorded values stay in net worth.',
    description: 'Effect of the property switch.',
  },
  useComment: {
    defaultMessage: 'Add “{comment}”',
    description: 'Accept a plugin suggestion in a blank comment field.',
  },
  proRequired: {
    defaultMessage: 'Available with Pro',
    description: 'Plugin requires a Pro entitlement.',
  },
  title: { defaultMessage: 'Plugins', description: 'Account plugin settings heading.' },
  hint: {
    defaultMessage:
      'Enable plugins for your account. Other users are not affected. Disabling keeps your data and bank consent; requests already started may finish.',
    description: 'Scope and consequences of an account plugin switch.',
  },
  loading: { defaultMessage: 'Loading plugins…', description: 'Plugin inventory loading status.' },
  failed: {
    defaultMessage: 'Plugins could not be loaded. Try again.',
    description: 'Plugin inventory or application load failure.',
  },
  disabled: {
    defaultMessage: 'This plugin is disabled for your account.',
    description: 'Direct navigation to a disabled plugin.',
  },
  restricted: {
    defaultMessage: 'This plugin requires permission from an administrator.',
    description: 'Account is not allowed to use a restricted plugin.',
  },
  settings: { defaultMessage: 'Manage plugins', description: 'Link to account plugin settings.' },
  saved: {
    defaultMessage: 'Plugin settings saved.',
    description: 'Successful account plugin switch.',
  },
  retry: { defaultMessage: 'Retry', description: 'Retry loading plugins.' },
  open: { defaultMessage: 'Open', description: 'Open an installed plugin application.' },
  reports: { defaultMessage: 'Reports', description: 'Bundled reports plugin name.' },
  reportsHint: {
    defaultMessage: 'Income, expense and category analysis.',
    description: 'Bundled reports plugin description.',
  },
  bankingHint: {
    defaultMessage: 'Bank connections and reviewed history import.',
    description: 'Bundled Enable Banking plugin description.',
  },
});
