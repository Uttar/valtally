import { defineMessages } from 'react-intl';

export const integrationMessages = defineMessages({
  verifyHint: {
    defaultMessage:
      'Confirm your identity to change shared integration credentials. The server may request confirmation again when your recent authentication expires.',
    description: 'Purpose of recent authentication on server integration settings.',
  },
  title: {
    defaultMessage: 'Server integrations',
    description: 'Installation-wide integration settings heading.',
  },
  pluginHint: {
    defaultMessage:
      'Manage shared API keys and integration settings. Disabling this plugin hides its administration tools; configured integrations keep running.',
    description: 'Administrative plugin scope and the effect of account activation.',
  },
  hint: {
    defaultMessage:
      'These settings apply to every account on this server. Saved credentials take effect for new requests. Existing secrets are never displayed.',
    description: 'Scope and behavior of server credentials.',
  },
  environment: {
    defaultMessage: 'Server environment',
    description: 'Integration uses deployment environment configuration.',
  },
  configured: {
    defaultMessage: 'Saved in the application',
    description: 'Integration uses encrypted saved configuration.',
  },
  disabled: {
    defaultMessage: 'Disabled',
    description: 'Integration explicitly disabled by administrator.',
  },
  missing: {
    defaultMessage: 'Not configured',
    description: 'Integration has no effective credentials.',
  },
  source: {
    defaultMessage: 'Configuration: {source}',
    description: 'Effective configuration source.',
  },
  updated: { defaultMessage: 'Last changed: {time}', description: 'Integration change timestamp.' },
  secret: {
    defaultMessage: 'A key is set. Leave this field empty to keep it.',
    description: 'Write-only secret replacement hint.',
  },
  newSecret: {
    defaultMessage: 'Enter a new secret.',
    description: 'No saved integration secret exists.',
  },
  save: { defaultMessage: 'Save and enable', description: 'Save integration configuration.' },
  disable: {
    defaultMessage: 'Disable integration',
    description: 'Prevent new external provider calls.',
  },
  reset: {
    defaultMessage: 'Use server environment',
    description: 'Delete saved credential overrides and use deployment settings.',
  },
  effects: {
    defaultMessage:
      'Disabling stops new provider requests and keeps saved settings. Using the server environment removes the saved override.',
    description: 'Effects of integration actions before choosing one.',
  },
  saved: {
    defaultMessage: 'Integration settings saved.',
    description: 'Successful integration save.',
  },
  saving: { defaultMessage: 'Saving…', description: 'Integration write in progress.' },
  loading: {
    defaultMessage: 'Loading integration settings…',
    description: 'Integration administration loading.',
  },
  refresh: {
    defaultMessage: 'Reload settings',
    description: 'Explicit reload after a concurrent change.',
  },
  conflict: {
    defaultMessage:
      'Another administrator changed these settings. Reload them before saving again.',
    description: 'Integration version conflict.',
  },
  invalid: {
    defaultMessage: 'Check the settings and credentials. The configuration was not saved.',
    description: 'Provider configuration validation failure.',
  },
  password: {
    defaultMessage: 'Current password',
    description: 'Instance-owner password for sensitive settings.',
  },
  verify: {
    defaultMessage: 'Confirm identity',
    description: 'Refresh local authentication before changing integrations.',
  },
  verified: {
    defaultMessage: 'Identity confirmed. You can save the settings.',
    description: 'Recent local authentication succeeded.',
  },
});
