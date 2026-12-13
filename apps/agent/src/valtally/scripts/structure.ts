/** Watch-only structural commands; contains no credentials or external provider access. */
export const STRUCTURE_PATHS = {
  service: 'services',
  'custom-service-provider': 'service-providers',
  wallet: 'wallets',
  'wallet-reference': 'wallet-references',
} as const;
type Resource = keyof typeof STRUCTURE_PATHS;
export type StructureCommand =
  | { command: 'get-household' }
  | { command: 'get-account-owners' | 'get-wallet-owners'; resource_id: string }
  | {
      command: 'set-person' | 'set-transaction-field' | 'set-account-owners' | 'set-wallet-owners';
      resource_id: string;
      command_id: string;
      configuration: Record<string, unknown>;
    }
  | {
      command: 'create-wallet-account';
      resource_id: string;
      command_id: string;
      configuration: Record<string, unknown>;
    }
  | {
      command: `list-${'services' | 'wallets' | 'wallet-references' | 'service-providers'}`;
      cursor?: string;
      search?: string;
      limit?: number;
    }
  | { command: `get-${Resource}`; resource_id: string }
  | {
      command: `set-${Resource}`;
      resource_id: string;
      command_id: string;
      configuration: Record<string, unknown>;
    }
  | {
      command: 'set-account-wallet';
      resource_id: string;
      command_id: string;
      configuration: { expected_version: number; wallet_id: string | null };
    };
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 80) =>
  typeof v === 'string' &&
  v.trim().length > 0 &&
  v.length <= max &&
  !v.includes('\u0000') &&
  !/[\p{Cs}]/u.test(v);
const keys = (v: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every((k) => Object.hasOwn(v, k)) &&
  Object.keys(v).every((k) => [...required, ...optional].includes(k));
export function validAssetSelection(value: unknown): value is Record<string, unknown> {
  if (!object(value)) return false;
  const a = value;
  return keys(a, ['id'])
    ? uuid(a['id'])
    : keys(a, [
        'code',
        'kind',
        'decimal_places',
        'display_precision',
        'network',
        'contract_address',
      ]) &&
        typeof a['code'] === 'string' &&
        /^[A-Z][A-Z0-9]{2,11}$/.test(a['code']) &&
        ['fiat', 'crypto'].includes(String(a['kind'])) &&
        ['decimal_places', 'display_precision'].every(
          (k) => Number.isInteger(a[k]) && Number(a[k]) >= 0 && Number(a[k]) <= 30,
        ) &&
        (a['network'] === null || text(a['network'], 64)) &&
        (a['contract_address'] === null || text(a['contract_address'], 128));
}
export function decodeStructure(value: Record<string, unknown>): StructureCommand | null {
  const command = String(value['command']);
  if (command === 'get-household') return keys(value, ['command']) ? { command } : null;
  if (command === 'get-account-owners' || command === 'get-wallet-owners')
    return keys(value, ['command', 'resource_id']) && uuid(value['resource_id'])
      ? (value as StructureCommand)
      : null;

  if (
    ['list-services', 'list-wallets', 'list-wallet-references', 'list-service-providers'].includes(
      command,
    )
  )
    return keys(
      value,
      ['command'],
      command === 'list-service-providers' ? ['cursor', 'limit', 'search'] : ['cursor', 'limit'],
    ) &&
      (value['search'] === undefined ||
        (typeof value['search'] === 'string' &&
          value['search'].length <= 80 &&
          !value['search'].includes('\u0000') &&
          !/[\p{Cs}]/u.test(value['search']))) &&
      (value['cursor'] === undefined ||
        (command === 'list-service-providers'
          ? typeof value['cursor'] === 'string' &&
            /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value['cursor'])
          : uuid(value['cursor']))) &&
      (value['limit'] === undefined ||
        (Number.isInteger(value['limit']) &&
          Number(value['limit']) >= 1 &&
          Number(value['limit']) <= 200))
      ? (value as StructureCommand)
      : null;
  if (
    ['get-service', 'get-wallet', 'get-wallet-reference', 'get-custom-service-provider'].includes(
      command,
    )
  )
    return keys(value, ['command', 'resource_id']) && uuid(value['resource_id'])
      ? (value as StructureCommand)
      : null;
  if (command === 'create-wallet-account') {
    if (
      !keys(value, ['command', 'resource_id', 'command_id', 'configuration']) ||
      !uuid(value['resource_id']) ||
      !uuid(value['command_id']) ||
      !object(value['configuration'])
    )
      return null;
    const c = value['configuration'];
    if (
      !keys(c, ['name', 'account_type', 'accounting_role', 'asset_policy'], ['account_group']) ||
      (c['account_group'] !== undefined &&
        (typeof c['account_group'] !== 'string' ||
          !['money', 'receivables', 'liabilities', 'investments', 'property'].includes(
            c['account_group'],
          ))) ||
      !text(c['name']) ||
      !['generic', 'cash', 'bank'].includes(String(c['account_type'])) ||
      !['asset', 'liability'].includes(String(c['accounting_role'])) ||
      !object(c['asset_policy'])
    )
      return null;
    const policy = c['asset_policy'];
    if (
      !keys(policy, ['kind', 'asset']) ||
      policy['kind'] !== 'single_asset' ||
      !object(policy['asset'])
    )
      return null;
    const valid = validAssetSelection(policy['asset']);
    return valid ? (value as StructureCommand) : null;
  }
  if (
    ![
      'set-person',
      'set-transaction-field',
      'set-account-owners',
      'set-wallet-owners',
      'set-service',
      'set-wallet',
      'set-wallet-reference',
      'set-account-wallet',
      'set-custom-service-provider',
    ].includes(command) ||
    !keys(value, ['command', 'resource_id', 'command_id', 'configuration']) ||
    !uuid(value['resource_id']) ||
    !uuid(value['command_id']) ||
    !object(value['configuration'])
  )
    return null;
  const v = value['configuration'];
  if (
    !Number.isInteger(v['expected_version']) ||
    Number(v['expected_version']) < (command === 'set-account-wallet' ? 1 : 0) ||
    Number(v['expected_version']) > 2147483646
  )
    return null;
  if (command === 'set-account-wallet')
    return keys(v, ['expected_version', 'wallet_id']) &&
      (v['wallet_id'] === null || uuid(v['wallet_id']))
      ? (value as StructureCommand)
      : null;
  if (command === 'set-account-owners' || command === 'set-wallet-owners')
    return keys(v, ['expected_version', 'person_ids']) &&
      Number(v['expected_version']) >= 1 &&
      Array.isArray(v['person_ids']) &&
      v['person_ids'].length <= 16 &&
      new Set(v['person_ids']).size === v['person_ids'].length &&
      v['person_ids'].every(uuid)
      ? (value as StructureCommand)
      : null;
  if (command === 'set-person')
    return keys(v, ['expected_version', 'name', 'archived']) &&
      text(v['name']) &&
      typeof v['archived'] === 'boolean'
      ? (value as StructureCommand)
      : null;
  if (command === 'set-transaction-field')
    return keys(v, ['expected_version', 'name', 'archived', 'applies_to', 'options']) &&
      text(v['name']) &&
      typeof v['archived'] === 'boolean' &&
      Array.isArray(v['applies_to']) &&
      v['applies_to'].length > 0 &&
      v['applies_to'].length <= 3 &&
      new Set(v['applies_to']).size === v['applies_to'].length &&
      v['applies_to'].every((k) => ['expense', 'income', 'transfer'].includes(String(k))) &&
      Array.isArray(v['options']) &&
      v['options'].length > 0 &&
      v['options'].length <= 32 &&
      v['options'].every(
        (o) =>
          object(o) &&
          keys(o, ['id', 'name', 'archived']) &&
          uuid(o['id']) &&
          text(o['name']) &&
          typeof o['archived'] === 'boolean',
      )
      ? (value as StructureCommand)
      : null;
  const base = ['expected_version', 'name', 'archived', 'kind'];
  if (!text(v['name']) || typeof v['archived'] !== 'boolean') return null;
  if (command === 'set-custom-service-provider')
    return keys(v, base) && ['bank', 'exchange', 'fintech', 'other'].includes(String(v['kind']))
      ? (value as StructureCommand)
      : null;
  if (command === 'set-service')
    return keys(v, [...base, 'provider']) &&
      text(v['provider'], 64) &&
      /^[a-z0-9][a-z0-9._-]{0,63}$/.test(String(v['provider'])) &&
      ['bank', 'exchange', 'fintech', 'other'].includes(String(v['kind']))
      ? (value as StructureCommand)
      : null;
  if (command === 'set-wallet')
    return keys(v, [...base, 'service_id']) &&
      (v['service_id'] === null || uuid(v['service_id'])) &&
      ['custodial', 'self_custody', 'bank', 'cash', 'other'].includes(String(v['kind']))
      ? (value as StructureCommand)
      : null;
  if (!keys(v, [...base, 'wallet_id', 'network', 'address', 'last_four']) || !uuid(v['wallet_id']))
    return null;
  const valid =
    v['kind'] === 'address'
      ? text(v['network'], 64) &&
        /^[a-z0-9][a-z0-9._-]{0,63}$/.test(String(v['network'])) &&
        text(v['address'], 256) &&
        v['last_four'] === null
      : v['kind'] === 'card' &&
        v['network'] === null &&
        v['address'] === null &&
        (v['last_four'] === null ||
          (typeof v['last_four'] === 'string' && /^[0-9]{4}$/.test(v['last_four'])));
  return valid ? (value as StructureCommand) : null;
}
export function structureRequest(message: StructureCommand) {
  if (message.command === 'get-household')
    return { method: 'GET' as const, path: '/household', body: undefined, key: undefined };
  if (
    message.command === 'get-account-owners' ||
    message.command === 'get-wallet-owners' ||
    message.command === 'set-account-owners' ||
    message.command === 'set-wallet-owners'
  )
    return {
      method: 'configuration' in message ? ('POST' as const) : ('GET' as const),
      path: `/${message.command.includes('account') ? 'accounts' : 'wallets'}/${message.resource_id}/owners`,
      body: 'configuration' in message ? message.configuration : undefined,
      key: 'command_id' in message ? message.command_id : undefined,
    };
  if (message.command === 'set-person' || message.command === 'set-transaction-field')
    return {
      method: 'POST' as const,
      path: `/${message.command === 'set-person' ? 'people' : 'transaction-fields'}/${message.resource_id}/configuration`,
      body: message.configuration,
      key: message.command_id,
    };
  if (message.command.startsWith('list-')) {
    const list = message as Extract<StructureCommand, { command: `list-${string}` }>;
    const query = new URLSearchParams();
    if (list.search !== undefined) query.set('search', list.search);
    if (list.cursor) query.set('cursor', list.cursor);
    if (list.limit) query.set('limit', String(list.limit));
    return {
      method: 'GET' as const,
      path: `/${message.command.slice(5)}?${query.toString()}`,
      body: undefined,
      key: undefined,
    };
  }
  if (message.command === 'create-wallet-account')
    return {
      method: 'POST' as const,
      path: `/wallets/${message.resource_id}/accounts`,
      body: message.configuration,
      key: message.command_id,
    };
  if (message.command === 'set-account-wallet')
    return {
      method: 'POST' as const,
      path: `/accounts/${message.resource_id}/wallet`,
      body: message.configuration,
      key: message.command_id,
    };
  if (!('resource_id' in message)) throw new Error('invalid_structure_command');
  const resource = message.command.slice(4) as Resource;
  const path = `/${STRUCTURE_PATHS[resource]}/${message.resource_id}`;
  return 'configuration' in message
    ? {
        method: 'POST' as const,
        path: `${path}/configuration`,
        body: message.configuration,
        key: message.command_id,
      }
    : { method: 'GET' as const, path, body: undefined, key: undefined };
}
