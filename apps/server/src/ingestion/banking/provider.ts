/** Provider values never become Ledger identities or postings. */
export type BankProviderKind = 'enable_banking' | 'simplefin';
export type CredentialOwnership = 'byo' | 'managed';
export interface BankInstitution {
  readonly name: string;
  readonly country: string;
}
export interface BankConnectionIdentity {
  readonly credentialId: string;
  readonly institution: BankInstitution;
  readonly serviceId: string | null;
}
export interface BankAccount {
  readonly sourceId: string;
  readonly name: string;
  readonly currency: string;
}
export interface BankBalance {
  readonly amount: string;
  readonly currency: string;
  readonly type: string;
  readonly observedAt: string;
}
export interface BankTransaction {
  readonly sourceId: string | null;
  readonly accountSourceId: string;
  readonly amount: string;
  readonly currency: string;
  readonly status: 'pending' | 'booked' | 'cancelled';
  readonly bookingDate: string | null;
}
export interface BankDataProvider {
  readonly kind: BankProviderKind;
  readonly capabilities: Readonly<{ accounts: boolean; balances: boolean; transactions: boolean }>;
}
