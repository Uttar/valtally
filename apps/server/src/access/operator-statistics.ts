import { addUsageCount, type OperatorUsage } from './operator-usage.js';

export interface RegistrationSummary {
  registered: number;
  verified: number;
  new_7_days: number;
  new_30_days: number;
  admitted: number;
  unknown_registration: number;
}
export const emptyRegistration: RegistrationSummary = {
  registered: 0,
  verified: 0,
  new_7_days: 0,
  new_30_days: 0,
  admitted: 0,
  unknown_registration: 0,
};
export interface StatisticsCounts extends RegistrationSummary {
  active_spaces: number;
  operations: number;
  accounts: number;
  financial_services: number;
  enabled_modules: number;
  bank_connections: number;
}
export function emptyStatistics(): StatisticsCounts {
  return {
    ...emptyRegistration,
    active_spaces: 0,
    operations: 0,
    accounts: 0,
    financial_services: 0,
    enabled_modules: 0,
    bank_connections: 0,
  };
}
export function addAccountUsage(counts: StatisticsCounts, usage: OperatorUsage) {
  for (const [target, source] of [
    ['active_spaces', 'owned_spaces'],
    ['operations', 'owned_operations'],
    ['accounts', 'owned_accounts'],
    ['financial_services', 'owned_financial_services'],
    ['enabled_modules', 'enabled_modules'],
    ['bank_connections', 'bank_connections'],
  ] as const)
    counts[target] = addUsageCount(counts[target], String(usage[source]));
}
