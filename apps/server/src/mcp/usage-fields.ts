/** Closed operational dimensions, shared by the logger and offline usage report. */
export const MCP_USAGE_METHODS = [
  'initialize',
  'ping',
  'tools/list',
  'tools/call',
  'batch',
  'notifications/initialized',
  'notifications/cancelled',
  'unknown',
] as const;
export const MCP_USAGE_CLIENTS = ['chatgpt', 'claude', 'cli', 'other', 'unknown'] as const;
export const MCP_USAGE_OUTCOMES = [
  'success',
  'notification',
  'authentication_required',
  'origin_not_allowed',
  'protocol_error',
  'tool_error',
  'server_error',
  'http_error',
  'unknown',
] as const;
export const MCP_BUILTIN_TOOL_NAMES = [
  'valtally_connection',
  'valtally_accounts',
  'valtally_categories',
  'valtally_balances',
  'valtally_transactions',
  'valtally_preview_transaction',
  'valtally_commit_transaction',
] as const;
