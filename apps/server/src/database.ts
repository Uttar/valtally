import type { StagedCandidate, ImportProposal } from './ingestion/candidate.js';
import type { TransactionCommand } from './ledger/transactions.js';
import type { ImportFile, ImportDecision, ImportMetadata } from './ingestion/contracts.js';
import { Kysely, PostgresDialect, type ColumnType, type Generated } from 'kysely';
import pg from 'pg';
import type { MarketSeries } from './assets/market-model.js';
import type { StatisticsCounts } from './access/operator-statistics.js';
import { safeErrorType } from './logging.js';
import { createReadConnection, type ReadConnectionProvider } from './read-connection.js';
import type { PoolObserver } from './metrics.js';
import { runtimeQueryPool } from './runtime-query-pool.js';

export interface SchemaMigrationsTable {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
  readonly applied_at: ColumnType<Date, never, never>;
}

export interface MarketInstrumentsTable {
  id: string;
  kind: 'fiat' | 'crypto';
  code: string;
  chain: string | null;
  contract: string | null;
  coin_id: string | null;
}
export interface MarketObservationsTable {
  market_cap: string | null;
  volume_24h: string | null;
  instrument_id: string;
  series: MarketSeries;
  day: ColumnType<string, string, never>;
  rate_atoms: string;
  rate_scale: number;
  inverse: boolean;
  observed_at: Date;
  fetched_at: Date;
  source: string;
}
export interface MarketRefreshJobsTable {
  instrument_id: string;
  series: MarketSeries;
  cursor_day: ColumnType<string, string, string>;
  next_attempt_at: Date;
  lease_token: string | null;
  lease_until: Date | null;
  failed: boolean;
}

/**
 * The instance owner. Actor-scoped: a row belongs to one actor and not to one
 * financial space, so it carries no `financial_space_id`.
 */
export interface UsersTable {
  readonly deleted_at: ColumnType<Date | null, never, never>;
  readonly deleted_identity_digest: ColumnType<string | null, never, never>;
  readonly id: ColumnType<string, never, never>;
  readonly username: string;
  readonly password_hash: string | null;
  readonly identity_issuer: ColumnType<string | null, string | null | undefined, never>;
  readonly identity_subject: ColumnType<string | null, string | null | undefined, never>;
  readonly is_owner: boolean;
  readonly created_at: ColumnType<Date, never, never>;
}

/** A browser session. Only digests of the bearer values are stored. */
export interface SessionsTable {
  readonly verified_email: ColumnType<string | null, string | null | undefined, never>;
  readonly id: ColumnType<string, never, never>;
  readonly user_id: string;
  readonly token_hash: string;
  readonly csrf_token_hash: string;
  readonly created_at: ColumnType<Date, never, never>;
  readonly last_seen_at: ColumnType<Date, never, Date>;
  readonly recent_password_authenticated_at: ColumnType<Date | null, Date | null | undefined, Date>;
  readonly identity_issuer: ColumnType<string | null, string | undefined, never>;
  readonly identity_session_id: ColumnType<string | null, string | undefined, never>;
  readonly identity_authenticated_at: ColumnType<Date | null, Date | undefined, never>;
  readonly recent_identity_authenticated_at: ColumnType<Date | null, Date | null | undefined, Date>;
  readonly absolute_expires_at: ColumnType<Date, Date, never>;
  readonly revoked_at: ColumnType<Date | null, never, Date | null>;
}

/** The single one-time setup secret, held only as a digest. */
export interface SetupSecretsTable {
  readonly id: ColumnType<boolean, boolean | undefined, never>;
  readonly secret_hash: string;
  readonly created_at: ColumnType<Date, never, Date>;
}

/** Login failure counters, keyed by a digest of the account name or client address. */
export interface LoginThrottleTable {
  readonly scope: 'account' | 'address';
  readonly subject_hash: string;
  readonly failure_count: number;
  readonly window_started_at: ColumnType<Date, Date, Date>;
  readonly locked_until: ColumnType<Date | null, Date | null, Date | null>;
}

/**
 * The one financial space. Space-owned rows point at it, and its row-level policy
 * compares this primary key against the transaction-local space context.
 */
export interface FinancialSpacesTable {
  readonly id: ColumnType<string, string, never>;
  readonly name: string;
  readonly base_asset_id: string;
  readonly base_asset_kind: ColumnType<
    'fiat' | 'crypto',
    'fiat' | 'crypto' | undefined,
    'fiat' | 'crypto'
  >;
  readonly timezone: string;
  readonly default_locale: string;
  readonly archived_at: ColumnType<Date | null, never, never>;
  readonly created_at: ColumnType<Date, never, never>;
  readonly updated_at: ColumnType<Date, never, Date>;
  readonly version: ColumnType<number, never, number>;
}

/** An asset identity, owned by the Assets module. Space-owned. */
export interface AssetsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly code: string;
  readonly kind: ColumnType<'fiat' | 'crypto', 'fiat' | 'crypto', never>;
  readonly decimal_places: number;
  readonly display_precision: number;
  readonly network: string | null;
  readonly contract_address: string | null;
  readonly display_name: ColumnType<string | null, string | null | undefined, string | null>;
  readonly short_designation: ColumnType<string | null, string | null | undefined, string | null>;
  readonly presentation_version: ColumnType<number, never, number>;
  readonly rate_source: ColumnType<
    'automatic' | 'frankfurter' | 'google' | 'coinbase' | 'manual',
    never,
    'automatic' | 'frankfurter' | 'google' | 'coinbase' | 'manual'
  >;
  readonly rate_version: ColumnType<number, never, number>;
  readonly manual_quote_asset_id: ColumnType<string | null, never, string | null>;
  readonly manual_rate_atoms: ColumnType<string | null, never, string | null>;
  readonly manual_rate_scale: ColumnType<number | null, never, number | null>;
  readonly historical_max_age_seconds: ColumnType<number | null, never, number | null>;
  readonly historical_policy_version: ColumnType<number, never, number>;
  readonly manual_rate_at: ColumnType<Date | null, never, Date | null>;
  readonly created_at: ColumnType<Date, never, never>;
}

/** A Ledger-owned truthful single-asset user account. */
export interface AccountsTable {
  readonly deleted_at: ColumnType<Date | null, never, Date | null>;
  readonly account_group: ColumnType<
    import('./ledger/account-groups.js').AccountGroup | null,
    import('./ledger/account-groups.js').AccountGroup | null | undefined,
    import('./ledger/account-groups.js').AccountGroup | null
  >;
  readonly service_id: ColumnType<string | null, string | null | undefined, string | null>;
  readonly wallet_id: ColumnType<string | null, string | null | undefined, string | null>;
  readonly group_name: ColumnType<string | null, string | null | undefined, string | null>;
  readonly comment: ColumnType<string | null, string | null | undefined, string | null>;
  readonly favorite: ColumnType<boolean, boolean | undefined, boolean>;
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly name: string;
  readonly account_type: 'generic' | 'cash' | 'bank' | 'system';
  readonly accounting_role: ColumnType<
    'asset' | 'liability' | 'equity' | 'income' | 'expense',
    'asset' | 'liability' | 'equity' | 'income' | 'expense',
    never
  >;
  readonly asset_policy: ColumnType<'single_asset', 'single_asset', never>;
  readonly asset_id: string;
  readonly visibility: ColumnType<'user' | 'system', 'user' | 'system' | undefined, never>;
  readonly system_asset_id: ColumnType<string | null, never, never>;
  readonly system_purpose: ColumnType<
    'opening_equity' | 'category' | 'trading' | null,
    'opening_equity' | 'category' | 'trading' | null | undefined,
    never
  >;
  readonly opening_equity_asset_id: ColumnType<string | null, never, never>;
  readonly trading_asset_id: ColumnType<string | null, never, never>;
  readonly archived_at: ColumnType<Date | null, never, Date | null>;
  readonly version: ColumnType<number, never, number>;
  readonly created_at: ColumnType<Date, never, never>;
  readonly updated_at: ColumnType<Date, never, Date>;
}

/** A replay-safe command reservation and its stable resource result. Space-owned. */
export interface MutationResultsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly actor_id: string;
  readonly operation_id: ColumnType<
    | 'createBankHistory'
    | 'fetchBankHistoryPage'
    | 'applyBankHistory'
    | 'startBankAuthorization'
    | 'completeBankAuthorization'
    | 'refreshBankBalances'
    | 'setBankAccountSettings'
    | 'setCryptoReviewSettings'
    | 'applyCryptoReview'
    | 'createCryptoConnection'
    | 'revokeCryptoConnection'
    | 'createBankProviderCredential'
    | 'revokeBankProviderCredential'
    | 'updateSpaceSettings'
    | 'setAssetRate'
    | 'createPriceObservation'
    | 'setHistoricalRatePolicy'
    | 'setAssetPresentation'
    | 'setAccountArchived'
    | 'setAccountOrganization'
    | 'deleteUnusedAccount'
    | 'setAccountWallet'
    | 'setService'
    | 'setCustomServiceProvider'
    | 'setWallet'
    | 'setWalletReference'
    | 'setDebt'
    | 'deleteDebt'
    | 'setSchedule'
    | 'resolveSchedule'
    | 'setBudget'
    | 'setCategory'
    | 'createPropertyObject'
    | 'setPropertyValuation'
    | 'setPropertyOwners'
    | 'setPerson'
    | 'setTransactionField'
    | 'setAccountOwners'
    | 'setWalletOwners'
    | 'setTag'
    | 'createAccount'
    | 'createWalletAccount'
    | 'createOpening'
    | 'createCategory'
    | 'createTransaction'
    | 'createTransfer'
    | 'correctJournalEntry'
    | 'applyImport',
    | 'createBankHistory'
    | 'fetchBankHistoryPage'
    | 'applyBankHistory'
    | 'startBankAuthorization'
    | 'completeBankAuthorization'
    | 'refreshBankBalances'
    | 'setBankAccountSettings'
    | 'setCryptoReviewSettings'
    | 'applyCryptoReview'
    | 'createCryptoConnection'
    | 'revokeCryptoConnection'
    | 'createBankProviderCredential'
    | 'revokeBankProviderCredential'
    | 'updateSpaceSettings'
    | 'setAssetRate'
    | 'createPriceObservation'
    | 'setHistoricalRatePolicy'
    | 'setAssetPresentation'
    | 'setAccountArchived'
    | 'setAccountOrganization'
    | 'deleteUnusedAccount'
    | 'setAccountWallet'
    | 'setService'
    | 'setCustomServiceProvider'
    | 'setWallet'
    | 'setWalletReference'
    | 'setDebt'
    | 'deleteDebt'
    | 'setSchedule'
    | 'resolveSchedule'
    | 'setBudget'
    | 'setCategory'
    | 'createPropertyObject'
    | 'setPropertyValuation'
    | 'setPropertyOwners'
    | 'setPerson'
    | 'setTransactionField'
    | 'setAccountOwners'
    | 'setWalletOwners'
    | 'setTag'
    | 'createAccount'
    | 'createWalletAccount'
    | 'createOpening'
    | 'createCategory'
    | 'createTransaction'
    | 'createTransfer'
    | 'correctJournalEntry'
    | 'applyImport',
    never
  >;
  readonly idempotency_key_hash: string;
  readonly request_digest: string;
  readonly result_resource_type: ColumnType<
    | 'bank_history'
    | 'bank_connection'
    | 'bank_authorization'
    | 'crypto_connection'
    | 'bank_provider_credential'
    | 'financial_space'
    | 'service'
    | 'service_provider'
    | 'wallet'
    | 'property_object'
    | 'person'
    | 'transaction_field'
    | 'wallet_reference'
    | 'asset'
    | 'price_observation'
    | 'account'
    | 'debt'
    | 'schedule'
    | 'budget'
    | 'category'
    | 'tag'
    | 'journal_entry'
    | 'import_result',
    | 'bank_history'
    | 'bank_connection'
    | 'bank_authorization'
    | 'crypto_connection'
    | 'bank_provider_credential'
    | 'financial_space'
    | 'service'
    | 'service_provider'
    | 'wallet'
    | 'property_object'
    | 'person'
    | 'transaction_field'
    | 'wallet_reference'
    | 'asset'
    | 'price_observation'
    | 'account'
    | 'debt'
    | 'schedule'
    | 'budget'
    | 'category'
    | 'tag'
    | 'journal_entry'
    | 'import_result',
    never
  >;
  readonly result_resource_id: string;
  readonly property_object_result_id: ColumnType<string | null, never, never>;
  readonly account_result_id: ColumnType<string | null, never, never>;
  readonly journal_entry_result_id: ColumnType<string | null, never, never>;
  readonly category_result_id: ColumnType<string | null, never, never>;
  readonly created_at: ColumnType<Date, never, never>;
}

/** A privacy-minimized reference recording who changed which resource. Space-owned. */
export interface AuditEventsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly actor_type: 'user';
  readonly actor_id: string;
  readonly action: ColumnType<
    | 'bank_authorization.created'
    | 'bank_connection.configured'
    | 'bank_connection.history_updated'
    | 'bank_connection.created'
    | 'bank_connection.balances_updated'
    | 'bank_connection.updated'
    | 'crypto_connection.configured'
    | 'crypto_connection.reviewed'
    | 'crypto_connection.created'
    | 'crypto_connection.revoked'
    | 'bank_provider_credential.created'
    | 'bank_provider_credential.revoked'
    | 'space.reporting_currency_updated'
    | 'asset.rate_updated'
    | 'price_observation.created'
    | 'asset.historical_policy_updated'
    | 'asset.presentation_updated'
    | 'account.archived'
    | 'account.organization_updated'
    | 'account.wallet_updated'
    | 'service.updated'
    | 'service_provider.updated'
    | 'property_object.created'
    | 'property_object.valued'
    | 'property_object.owners_updated'
    | 'person.updated'
    | 'transaction_field.updated'
    | 'wallet.updated'
    | 'wallet_reference.updated'
    | 'account.unarchived'
    | 'account.created'
    | 'account.deleted'
    | 'category.created'
    | 'debt.updated'
    | 'debt.deleted'
    | 'schedule.updated'
    | 'budget.updated'
    | 'category.updated'
    | 'tag.created'
    | 'tag.updated'
    | 'journal_entry.created'
    | 'journal_entry.edited'
    | 'journal_entry.deleted'
    | 'journal_entry.restored'
    | 'personal_access_token.issued'
    | 'personal_access_token.revoked',
    | 'bank_authorization.created'
    | 'bank_connection.configured'
    | 'bank_connection.history_updated'
    | 'bank_connection.created'
    | 'bank_connection.balances_updated'
    | 'bank_connection.updated'
    | 'crypto_connection.configured'
    | 'crypto_connection.reviewed'
    | 'crypto_connection.created'
    | 'crypto_connection.revoked'
    | 'bank_provider_credential.created'
    | 'bank_provider_credential.revoked'
    | 'space.reporting_currency_updated'
    | 'asset.rate_updated'
    | 'price_observation.created'
    | 'asset.historical_policy_updated'
    | 'asset.presentation_updated'
    | 'account.archived'
    | 'account.organization_updated'
    | 'account.wallet_updated'
    | 'service.updated'
    | 'service_provider.updated'
    | 'property_object.created'
    | 'property_object.valued'
    | 'property_object.owners_updated'
    | 'person.updated'
    | 'transaction_field.updated'
    | 'wallet.updated'
    | 'wallet_reference.updated'
    | 'account.unarchived'
    | 'account.created'
    | 'account.deleted'
    | 'category.created'
    | 'debt.updated'
    | 'debt.deleted'
    | 'schedule.updated'
    | 'budget.updated'
    | 'category.updated'
    | 'tag.created'
    | 'tag.updated'
    | 'journal_entry.created'
    | 'journal_entry.edited'
    | 'journal_entry.deleted'
    | 'journal_entry.restored'
    | 'personal_access_token.issued'
    | 'personal_access_token.revoked',
    never
  >;
  readonly target_type: ColumnType<
    | 'bank_history'
    | 'bank_connection'
    | 'bank_authorization'
    | 'crypto_connection'
    | 'bank_provider_credential'
    | 'financial_space'
    | 'service'
    | 'service_provider'
    | 'wallet'
    | 'property_object'
    | 'person'
    | 'transaction_field'
    | 'wallet_reference'
    | 'asset'
    | 'price_observation'
    | 'account'
    | 'debt'
    | 'schedule'
    | 'budget'
    | 'category'
    | 'tag'
    | 'journal_entry'
    | 'personal_access_token',
    | 'bank_history'
    | 'bank_connection'
    | 'bank_authorization'
    | 'crypto_connection'
    | 'bank_provider_credential'
    | 'financial_space'
    | 'service'
    | 'service_provider'
    | 'wallet'
    | 'property_object'
    | 'person'
    | 'transaction_field'
    | 'wallet_reference'
    | 'asset'
    | 'price_observation'
    | 'account'
    | 'debt'
    | 'schedule'
    | 'budget'
    | 'category'
    | 'tag'
    | 'journal_entry'
    | 'personal_access_token',
    never
  >;
  readonly target_id: string;
  readonly source: 'api' | 'local_console';
  readonly correlation_id: string;
  readonly safe_metadata: ColumnType<Readonly<{ version: 1 }>, Readonly<{ version: 1 }>, never>;
  readonly occurred_at: ColumnType<Date, Date | undefined, never>;
  readonly authentication_mechanism: ColumnType<
    'oauth_connection' | 'scheduled' | 'owner_session' | 'personal_access_token' | 'local_console',
    | 'oauth_connection'
    | 'scheduled'
    | 'owner_session'
    | 'personal_access_token'
    | 'local_console'
    | undefined,
    never
  >;
  readonly authentication_ai_connection_id: ColumnType<
    string | null,
    string | null | undefined,
    never
  >;
  readonly authentication_personal_access_token_id: ColumnType<
    string | null,
    string | null | undefined,
    never
  >;
  readonly property_object_target_id: ColumnType<string | null, never, never>;
  readonly account_target_id: ColumnType<string | null, never, never>;
  readonly personal_access_token_target_id: ColumnType<string | null, never, never>;
  readonly journal_entry_target_id: ColumnType<string | null, never, never>;
  readonly category_target_id: ColumnType<string | null, never, never>;
  readonly command_correlation_id: ColumnType<string | null, never, never>;
}

/** Access-owned metadata for one space-bound personal access token. */
export interface PersonalAccessTokensTable {
  readonly local_agent: ColumnType<boolean, boolean | undefined, never>;
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly public_prefix: string;
  readonly token_digest: Buffer;
  readonly scopes: readonly string[];
  readonly expires_at: Date | null;
  readonly last_used_at: ColumnType<Date | null, Date | null | undefined, Date>;
  readonly revoked_at: ColumnType<Date | null, Date | null | undefined, Date>;
  readonly created_by: string;
  readonly created_at: ColumnType<Date, Date | undefined, never>;
  readonly updated_at: ColumnType<Date, Date | undefined, Date>;
}

export interface AiConnectionsTable {
  readonly personal_access_token_id: ColumnType<string | null, string | null | undefined, never>;
  readonly id: Generated<string>;
  readonly financial_space_id: string;
  readonly actor_id: string;
  readonly client_id: string;
  readonly issuer: string;
  readonly can_write: boolean;
  readonly account_settings_write: Generated<boolean>;
  readonly created_at: Generated<Date>;
  readonly expires_at: ColumnType<Date | null, Date | null | undefined, never>;
  readonly last_used_at: ColumnType<Date | null, never, Date>;
  readonly revoked_at: ColumnType<Date | null, never, Date>;
}
export interface AiConnectionEventsTable {
  readonly id: Generated<string>;
  readonly financial_space_id: string;
  readonly connection_id: string;
  readonly actor_id: string;
  readonly action: 'connected' | 'revoked';
  readonly correlation_id: string;
  readonly created_at: Generated<Date>;
}
export interface McpApiPreviewsTable {
  readonly completed_at: ColumnType<Date | null, never, Date>;
  readonly id: string;
  readonly financial_space_id: string;
  readonly connection_id: string;
  readonly credential_id: Generated<string | null>;
  readonly operation_id: string;
  readonly request: ColumnType<Record<string, unknown>, string, never>;
  readonly receipt: string;
  readonly next_offset: number | null;
  readonly last_offset: Generated<number>;
  readonly created_at: Generated<Date>;
}
export interface McpTransactionPreviewsTable {
  readonly completed_at: ColumnType<Date | null, never, Date>;
  readonly id: string;
  readonly financial_space_id: string;
  readonly connection_id: string;
  readonly credential_id: Generated<string | null>;
  readonly command_id: string;
  readonly command: ColumnType<TransactionCommand, string, never>;
  readonly receipt: string;
  readonly expires_at: Date;
  readonly created_at: Generated<Date>;
}

/** The latest sequence allocated inside one space. Space-owned. */
export interface SpaceEventSequencesTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly last_sequence: ColumnType<string, string, string>;
  readonly updated_at: ColumnType<Date, Date | undefined, Date>;
}

/** A minimized domain notification committed beside its producer. Space-owned. */
export interface OutboxEventsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly event_type: ColumnType<
    | 'bank_authorization.created'
    | 'bank_connection.history_updated'
    | 'bank_connection.created'
    | 'bank_connection.balances_updated'
    | 'bank_connection.updated'
    | 'crypto_connection.updated'
    | 'crypto_connection.created'
    | 'crypto_connection.revoked'
    | 'bank_provider_credential.created'
    | 'bank_provider_credential.revoked'
    | 'space.updated'
    | 'asset.updated'
    | 'rate.updated'
    | 'debt.updated'
    | 'debt.deleted'
    | 'schedule.updated'
    | 'budget.updated'
    | 'category.updated'
    | 'tag.updated'
    | 'account.updated'
    | 'account.deleted'
    | 'service.updated'
    | 'service_provider.updated'
    | 'property_object.created'
    | 'property_object.valued'
    | 'property_object.owners_updated'
    | 'person.updated'
    | 'transaction_field.updated'
    | 'wallet.updated'
    | 'wallet_reference.updated'
    | 'journal_entry.created'
    | 'journal_entry.deleted'
    | 'journal_entry.updated',
    | 'bank_authorization.created'
    | 'bank_connection.history_updated'
    | 'bank_connection.created'
    | 'bank_connection.balances_updated'
    | 'bank_connection.updated'
    | 'crypto_connection.updated'
    | 'crypto_connection.created'
    | 'crypto_connection.revoked'
    | 'bank_provider_credential.created'
    | 'bank_provider_credential.revoked'
    | 'space.updated'
    | 'asset.updated'
    | 'rate.updated'
    | 'debt.updated'
    | 'debt.deleted'
    | 'schedule.updated'
    | 'budget.updated'
    | 'category.updated'
    | 'tag.updated'
    | 'account.updated'
    | 'account.deleted'
    | 'service.updated'
    | 'service_provider.updated'
    | 'property_object.created'
    | 'property_object.valued'
    | 'property_object.owners_updated'
    | 'person.updated'
    | 'transaction_field.updated'
    | 'wallet.updated'
    | 'wallet_reference.updated'
    | 'journal_entry.created'
    | 'journal_entry.deleted'
    | 'journal_entry.updated',
    never
  >;
  readonly schema_version: ColumnType<1, 1, never>;
  readonly sequence: string;
  readonly actor_id: string;
  readonly correlation_id: string;
  readonly resource_type: ColumnType<
    | 'bank_history'
    | 'bank_connection'
    | 'bank_authorization'
    | 'crypto_connection'
    | 'bank_provider_credential'
    | 'financial_space'
    | 'service'
    | 'service_provider'
    | 'wallet'
    | 'property_object'
    | 'person'
    | 'transaction_field'
    | 'wallet_reference'
    | 'asset'
    | 'price_observation'
    | 'account'
    | 'debt'
    | 'schedule'
    | 'budget'
    | 'category'
    | 'tag'
    | 'journal_entry',
    | 'bank_history'
    | 'bank_connection'
    | 'bank_authorization'
    | 'crypto_connection'
    | 'bank_provider_credential'
    | 'financial_space'
    | 'service'
    | 'service_provider'
    | 'wallet'
    | 'property_object'
    | 'person'
    | 'transaction_field'
    | 'wallet_reference'
    | 'asset'
    | 'price_observation'
    | 'account'
    | 'debt'
    | 'schedule'
    | 'budget'
    | 'category'
    | 'tag'
    | 'journal_entry',
    never
  >;
  readonly resource_id: string;
  readonly payload: ColumnType<
    Readonly<
      | { state: 'active' | 'archived' | 'posted' | 'deleted' | 'revoked'; version: 1 }
      | { version: 1; rate_version: string }
    >,
    Readonly<
      | { state: 'active' | 'archived' | 'posted' | 'deleted' | 'revoked'; version: 1 }
      | { version: 1; rate_version: string }
    >,
    never
  >;
  readonly occurred_at: ColumnType<Date, Date | undefined, never>;
  readonly property_object_resource_id: ColumnType<string | null, never, never>;
  readonly account_resource_id: ColumnType<string | null, never, never>;
  readonly journal_entry_resource_id: ColumnType<string | null, never, never>;
}

/** The current monotonic posted-ledger version for one space. */
export interface PriceObservationsTable {
  readonly id: ColumnType<string, string, never>;
  readonly financial_space_id: string;
  readonly base_asset_id: ColumnType<string, string, never>;
  readonly quote_asset_id: ColumnType<string, string, never>;
  readonly rate_atoms: ColumnType<string, string, never>;
  readonly rate_scale: ColumnType<number, number, never>;
  readonly observed_at: ColumnType<Date, Date, never>;
  readonly source: ColumnType<string, string, never>;
  readonly priority: ColumnType<number, number, never>;
  readonly rate_version: ColumnType<string, string, never>;
}
export interface SequenceVersionsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly version: ColumnType<string, string, string>;
  readonly updated_at: ColumnType<Date, Date | undefined, Date>;
}

/** Disposable derived state; immutable journal revisions remain authoritative. */
export interface LedgerReadStateTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly format_version: number;
  readonly financial_version: string;
  readonly operation_count: string;
}
export interface LedgerAccountDayTotalsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly account_id: string;
  readonly asset_id: string;
  readonly effective_date: string;
  readonly quantity: string;
  readonly income: string;
  readonly expense: string;
  readonly row_count: string;
}
export interface LedgerFlowDayTotalsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly account_id: string;
  readonly asset_id: string;
  readonly effective_date: string;
  readonly category_id: string | null;
  readonly flow_kind: 'opening' | 'expense' | 'income' | 'transfer' | 'transfer_fee';
  readonly quantity: string;
  readonly row_count: string;
}

/** Stable identity for the one opening entry a user account may own. */
/** Public generation minus configuration_version is the financial generation. */
export interface LedgerVersionsTable extends SequenceVersionsTable {
  readonly configuration_version: ColumnType<string, string | undefined, string>;
}

export interface JournalEntriesTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly origin: 'manual' | 'api' | 'import';
  readonly entry_kind: 'opening' | 'expense' | 'income' | 'transfer';
  readonly opening_account_id: string | null;
  readonly opening_account_visibility: ColumnType<'user' | null, never, never>;
  readonly current_revision_id: string;
  readonly created_at: ColumnType<Date, Date | undefined, never>;
}

/** One reusable flat direction/name pair, independent of asset identity. */
export interface CategoriesTable {
  readonly template_code: ColumnType<string | null, string | null | undefined, string | null>;
  readonly icon: ColumnType<string | null, string | null | undefined, string | null>;
  readonly color: ColumnType<string | null, string | null | undefined, string | null>;
  readonly sort_order: ColumnType<number, number | undefined, number>;
  readonly parent_id: ColumnType<string | null, string | null | undefined, string | null>;
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly name: string;
  readonly direction: 'expense' | 'income';
  readonly version: ColumnType<number, number | undefined, number>;
  readonly created_at: ColumnType<Date, Date | undefined, never>;
  readonly archived_at: ColumnType<Date | null, never, Date | null>;
}

/** The hidden per-asset Ledger account that realizes one directional category. */
export interface CategoryBackingAccountsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly category_id: string;
  readonly category_direction: 'expense' | 'income';
  readonly asset_id: string;
  readonly account_id: string;
  readonly account_visibility: ColumnType<'system', never, never>;
  readonly created_at: ColumnType<Date, Date | undefined, never>;
}

/** The hidden per-asset Ledger account used only to balance FX transfer legs. */
export interface TradingAccountsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly asset_id: string;
  readonly account_id: string;
  readonly account_visibility: ColumnType<'system', never, never>;
  readonly account_system_purpose: ColumnType<'trading', never, never>;
  readonly created_at: ColumnType<Date, Date | undefined, never>;
}

/** An immutable revision of a stable journal entry; only the current posted row affects finance. */
export interface JournalEntryRevisionsTable {
  readonly fee_quantity: ColumnType<string | null, string | null | undefined, never>;
  readonly fee_asset_id: ColumnType<string | null, string | null | undefined, never>;
  readonly fee_category_id: ColumnType<string | null, string | null | undefined, never>;
  readonly fee_included_in_source: ColumnType<boolean | null, boolean | null | undefined, never>;
  readonly fee_category_direction: ColumnType<'expense' | null, never, never>;
  readonly participant_id: ColumnType<string | null, string | null | undefined, never>;
  readonly merchant: ColumnType<string | null, string | null | undefined, never>;
  readonly comment: ColumnType<string | null, string | null | undefined, never>;
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly journal_entry_id: string;
  readonly revision_number: number;
  readonly operation: 'create' | 'edit' | 'delete' | 'restore';
  readonly state: 'posted' | 'deleted';
  readonly previous_revision_id: ColumnType<string | null, string | null | undefined, never>;
  readonly entry_kind: ColumnType<
    'opening' | 'expense' | 'income' | 'transfer',
    'opening' | 'expense' | 'income' | 'transfer',
    never
  >;
  readonly opening_account_id: ColumnType<string | null, string | null | undefined, never>;
  readonly transaction_category_id: ColumnType<string | null, string | null | undefined, never>;
  readonly transfer_source_account_id: ColumnType<string | null, string | null | undefined, never>;
  readonly transfer_destination_account_id: ColumnType<
    string | null,
    string | null | undefined,
    never
  >;
  readonly category_direction: ColumnType<'expense' | 'income' | null, never, never>;
  readonly user_account_visibility: ColumnType<'user', never, never>;
  readonly effective_date: string;
  readonly timezone: string;
  readonly actor_id: string;
  readonly correlation_id: string;
  readonly committed_at: Date;
  readonly ledger_version: string;
  readonly execution_source_asset_id: ColumnType<string | null, string | null | undefined, never>;
  readonly execution_source_quantity: ColumnType<string | null, string | null | undefined, never>;
  readonly execution_destination_asset_id: ColumnType<
    string | null,
    string | null | undefined,
    never
  >;
  readonly execution_destination_quantity: ColumnType<
    string | null,
    string | null | undefined,
    never
  >;
  readonly execution_rate_numerator: ColumnType<string | null, string | null | undefined, never>;
  readonly execution_rate_denominator: ColumnType<string | null, string | null | undefined, never>;
}

/** One immutable exact-atomic leg of a posted revision. */
export interface PostingsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly journal_entry_id: string;
  readonly revision_id: string;
  readonly posting_index: number;
  readonly account_id: string;
  readonly asset_id: string;
  readonly quantity: string;
  readonly reconciliation_line_id: string | null;
  readonly reconciliation_account_visibility: ColumnType<'user' | null, never, never>;
}

/** Who belongs to a space. Space-owned, and the only way an actor finds their space. */
export interface FinancialSpaceMembersTable {
  readonly access_id: ColumnType<string, never, never>;
  readonly departed_at: ColumnType<Date | null, never, never>;
  readonly role: ColumnType<'owner' | 'editor', 'owner' | 'editor' | undefined, never>;
  readonly id: ColumnType<string, never, never>;
  readonly financial_space_id: string;
  readonly user_id: string;
  readonly created_at: ColumnType<Date, never, never>;
}

/**
 * One person's interface preference. Actor-scoped: the row belongs to an actor and not
 * to a space, so it carries no `financial_space_id`. An absent row means no stated
 * preference, which is what lets the device and the browser decide instead.
 */
export interface UserPreferencesTable {
  readonly space_displays: ColumnType<
    Record<string, import('./access/display-preferences.js').SpaceDisplay>,
    string | undefined,
    string
  >;
  readonly budget_baseline: ColumnType<
    'even' | 'payments' | null,
    'even' | 'payments' | null | undefined,
    'even' | 'payments' | null
  >;
  readonly appearance: ColumnType<
    import('./access/preferences.js').AccountAppearance | null,
    string | null | undefined,
    string | null
  >;
  readonly report_presets: ColumnType<
    readonly import('./access/preferences.js').ReportPreset[],
    string | undefined,
    string
  >;
  readonly fx_fees: ColumnType<boolean, boolean | undefined, boolean>;
  readonly historical_rates: ColumnType<boolean, boolean | undefined, boolean>;
  readonly category_appearance: ColumnType<boolean, boolean | undefined, boolean>;
  readonly quick_undo: ColumnType<boolean, boolean | undefined, boolean>;
  readonly journal_url_state: ColumnType<boolean, boolean | undefined, boolean>;

  readonly transaction_itemization: ColumnType<boolean, boolean | undefined, boolean>;
  readonly user_id: string;
  readonly ui_locale: string | null;
  readonly created_at: ColumnType<Date, never, never>;
  readonly updated_at: ColumnType<Date, never, Date>;
  readonly version: ColumnType<number, never, number>;
}

export interface ImportResultsTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly adapter_version: string;
  readonly source_set_identity: string;
  readonly plan_digest: string;
  readonly file_manifest: import('./ingestion/identity.js').ImportManifest;
  readonly entry_count: number;
}
export interface ImportResourceMappingsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly source_identity: string;
  readonly assumption_digest: string;
  readonly resource_kind: 'asset' | 'account' | 'category' | 'tag';
  readonly resource_id: string;
}
export interface CsvImportIdentityKeysTable {
  readonly financial_space_id: string;
  readonly adapter_version: string;
  readonly envelope: string;
}
export interface BankImportIdentityKeysTable {
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly provider: string;
  readonly application_id: string;
  readonly identification_hash: string;
  readonly envelope: string;
}
export interface ImportSourceLinksTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly import_result_id: string;
  readonly source_identity: string;
  readonly file_identity: string | null;
  readonly source_ordinal: number | null;
  readonly journal_entry_id: string;
  readonly revision_id: string;
}
export interface TagsTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly name: string;
  readonly archived_at: ColumnType<Date | null, never, Date | null>;
  readonly version: ColumnType<number, number | undefined, number>;
}
export interface JournalRevisionTagsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly revision_id: string;
  readonly tag_id: string;
}

export interface ImportSessionsTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly actor_id: string;
  readonly key_hash: string;
  readonly request_digest: string;
  readonly plan: ColumnType<import('./ingestion/contracts.js').ImportSessionPlan, string, never>;
  readonly expires_at: ColumnType<Date, never, never>;
}
export interface ImportDraftsTable {
  readonly session_id: ColumnType<string | null, string | null | undefined, never>;
  readonly created_at: ColumnType<Date, never, never>;
  readonly created_via: ColumnType<
    'web' | 'mcp' | 'api' | 'unknown',
    'web' | 'mcp' | 'api' | 'unknown' | undefined,
    never
  >;
  readonly id: string;
  readonly financial_space_id: string;
  readonly version: ColumnType<number, number | undefined, number>;
  readonly status: ColumnType<
    ImportMetadata['status'],
    ImportMetadata['status'] | undefined,
    ImportMetadata['status']
  >;
  readonly files: ColumnType<readonly ImportFile[], string, string>;
  readonly candidate_count: number;
  readonly received_count: ColumnType<number, number | undefined, number>;
  readonly retained_bytes: ColumnType<number, number | undefined, number>;
  readonly proposal_count: ColumnType<number, number | undefined, number>;
  readonly resolved_count: ColumnType<number, number | undefined, number>;
  readonly expires_at: ColumnType<Date, never, never>;
}
export interface ImportCandidatesTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly draft_id: string;
  readonly ordinal: number;
  readonly candidate: ColumnType<StagedCandidate, string, never>;
}
export interface ImportProposalsTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly draft_id: string;
  readonly ordinal: number;
  readonly source: ColumnType<ImportProposal, string, never>;
  readonly decision: ColumnType<ImportDecision | null, string | null, string | null>;
}
export interface ImportDraftCommandsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly draft_id: string;
  readonly actor_id: string;
  readonly key_hash: string;
  readonly request_digest: string;
  readonly result: ColumnType<ImportMetadata, string, never>;
}
export interface StructureRow {
  readonly id: string;
  readonly financial_space_id: string;
  readonly name: string;
  readonly archived: boolean;
  readonly version: number;
}
export interface ServiceProvidersTable extends StructureRow {
  readonly kind: 'bank' | 'exchange' | 'fintech' | 'other';
}
export interface FinancialServicesTable extends StructureRow {
  readonly custom_provider_id: Generated<string | null>;
  readonly provider: string;
  readonly kind: 'bank' | 'exchange' | 'fintech' | 'other';
}
export interface WalletsTable extends StructureRow {
  readonly service_id: string | null;
  readonly kind: 'custodial' | 'self_custody' | 'bank' | 'cash' | 'other';
}
export interface WalletReferencesTable extends StructureRow {
  readonly wallet_id: string;
  readonly kind: 'address' | 'card';
  readonly network: string | null;
  readonly address: string | null;
  readonly last_four: string | null;
}
export interface JournalRevisionItemsTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly revision_id: string;
  readonly item_index: number;
  readonly asset_id: string;
  readonly name: string;
  readonly amount_atoms: string;
  readonly category_id: string | null;
  readonly quantity: string | null;
  readonly unit: string | null;
  readonly unit_price_atoms: string | null;
  readonly discount_atoms: string | null;
}
export interface CryptoConnectionsTable {
  readonly sync_interval_hours: ColumnType<number | null, number | null | undefined, number | null>;
  readonly review_version: ColumnType<number, number | undefined, number>;
  readonly id: string;
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly provider: 'debank' | 'ccxt';
  readonly kind: 'blockchain' | 'exchange';
  readonly chain: string;
  readonly name: string;
  readonly address: string | null;
  readonly exchange: string | null;
  readonly account_identity: string;
  readonly secret_envelope: string | null;
  readonly snapshot: ColumnType<
    import('./ingestion/crypto/model.js').CryptoSnapshot | null,
    string | null | undefined,
    string | null
  >;
  readonly synced_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  readonly next_sync_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  readonly sync_state: ColumnType<
    import('./ingestion/crypto/sync.js').CryptoCheckpoint,
    string | undefined,
    string
  >;
  readonly lease_id: string | null;
  readonly lease_until: ColumnType<Date | null, Date | null | undefined, Date | null>;
  readonly last_error: string | null;
  readonly revoked_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  readonly created_at: ColumnType<Date, Date | undefined, never>;
}
export interface CryptoAccountBindingsTable {
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly connection_id: string;
  readonly source_asset_id: string;
  readonly account_id: string;
}
export interface CryptoReviewDecisionsTable {
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly source_identity: string;
  readonly connection_id: string;
  readonly transaction_id: string;
  readonly source_revision: number;
  readonly payload_digest: string;
  readonly disposition: 'imported' | 'linked' | 'skipped';
  readonly command_id: string;
}
export interface CryptoReviewEntriesTable {
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly source_identity: string;
  readonly component_id: string;
  readonly journal_entry_id: string;
  readonly revision_id: string;
}
export interface CryptoAssetsTable {
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly connection_id: string;
  readonly asset_id: string;
  readonly observation: ColumnType<
    import('./ingestion/crypto/model.js').CryptoAsset,
    string,
    string
  >;
}
export interface CryptoPricesTable {
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly connection_id: string;
  readonly asset_id: string;
  readonly observed_at: ColumnType<Date, Date, never>;
  readonly provider: string;
  readonly observation: ColumnType<
    import('./ingestion/crypto/model.js').CryptoPricePoint,
    string,
    string
  >;
}
export interface CryptoHistoryTable {
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly connection_id: string;
  readonly transaction_id: string;
  readonly revision: number;
  readonly observation: ColumnType<
    import('./ingestion/crypto/model.js').CryptoTransaction,
    string,
    never
  >;
  readonly changed: boolean;
  readonly observed_at: ColumnType<Date, Date | undefined, never>;
}

export interface BankProviderCredentialsTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly provider: 'enable_banking' | 'simplefin';
  readonly ownership: 'byo';
  readonly name: string;
  readonly application_id: string | null;
  readonly secret_envelope: string | null;
  readonly revoked_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  readonly created_at: ColumnType<Date, Date | undefined, never>;
}

export interface BankConnectionsTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly credential_id: string;
  readonly institution_name: string;
  readonly institution_country: string;
  readonly service_id: string | null;
  readonly status: 'connected' | 'needs_reauthorization' | 'expired' | 'disconnected' | 'error';
  readonly session_envelope: string;
  readonly valid_until: Date;
  readonly balances_observed_at: Date | null;
  readonly created_at: ColumnType<Date, Date | undefined, never>;
}
export interface BankAuthorizationsTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly credential_id: string;
  readonly institution_name: string;
  readonly institution_country: string;
  readonly session_digest: string;
  readonly state_digest: string;
  readonly redirect_url: string;
  readonly url_envelope: string;
  readonly expires_at: Date;
  readonly connection_id: string | null;
}
export interface BankAccountLinksTable {
  readonly sync_interval_hours: Generated<number | null>;
  readonly settings_version: Generated<number>;
  readonly next_sync_at: Generated<Date | null>;
  readonly last_synced_at: Generated<Date | null>;
  readonly sync_failed: Generated<boolean>;
  readonly sync_run_id: Generated<string | null>;
  readonly sync_history_from: Generated<string | null>;
  readonly id: string;
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly connection_id: string;
  readonly source_id: string;
  readonly account_id: string | null;
  readonly identification_hash: string;
  readonly available: boolean;
  readonly name: string;
  readonly currency: string;
}
export interface BankBalancesTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly account_link_id: string;
  readonly amount_atoms: string;
  readonly decimal_places: number;
  readonly currency: string;
  readonly balance_type: string;
  readonly observed_at: Date;
  readonly source_time: Date | null;
  readonly reference_date: string | null;
}
export interface BankHistoryRunsTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly account_link_id: string;
  readonly date_from: string | null;
  readonly page: number;
  readonly row_count: number;
  readonly state: 'loading' | 'ready' | 'error' | 'limited';
  readonly cursor_envelope: string | null;
  readonly cursor_hashes: ColumnType<string[], string, string>;
  readonly earliest_date: string | null;
  readonly latest_date: string | null;
  readonly created_at: Generated<Date>;
}
export interface BankHistoryRowsTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly run_id: string;
  readonly ordinal: number;
  readonly source_identity: string;
  readonly identity_base: string;
  readonly payload_digest: string;
  readonly fallback_identity: boolean;
  readonly payload: ColumnType<
    import('./ingestion/banking/history.js').BankHistoryPayload,
    string,
    never
  >;
}
export interface BankHistoryLinksTable {
  readonly financial_space_id: string;
  readonly owner_user_id: string;
  readonly source_identity: string;
  readonly payload_digest: string;
  readonly row_id: string;
  readonly account_id: string;
  readonly disposition: 'imported' | 'linked' | 'skipped';
  readonly journal_entry_id: string | null;
  readonly revision_id: string | null;
}
export interface UserPluginsTable {
  readonly user_id: string;
  readonly plugin_id: string;
  readonly enabled: boolean;
  readonly version: Generated<number>;
}
export interface UserPluginEventsTable {
  readonly user_id: string;
  readonly plugin_id: string;
  readonly enabled: boolean;
  readonly version: number;
  readonly created_at: Generated<Date>;
}

export interface BudgetAllocationsTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly category_id: string;
  readonly asset_id: string;
  readonly start_date: ColumnType<string, string, never>;
  readonly end_date: ColumnType<string, string, never>;
  readonly timezone: string;
  readonly limit_atoms: string;
  readonly version: ColumnType<number, number | undefined, number>;
  readonly archived: ColumnType<boolean, boolean | undefined, boolean>;
}
export interface BudgetMembersTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly budget_id: string;
  readonly category_id: string;
}
export interface DebtsTable {
  readonly deleted_at: ColumnType<Date | null, never, Date | null>;
  readonly id: string;
  readonly financial_space_id: string;
  readonly account_id: string;
  readonly direction: 'lent' | 'borrowed';
  readonly counterparty: string;
  readonly due_date: string | null;
  readonly note: string;
  readonly version: ColumnType<number, number | undefined, number>;
}
export interface SchedulesTable {
  readonly id: string;
  readonly financial_space_id: string;
  readonly actor_id: string;
  readonly account_id: string;
  readonly category_id: string | null;
  readonly destination_account_id: string | null;
  readonly asset_id: string;
  readonly amount_atoms: string;
  readonly decimal_places: number;
  readonly template:
    | Omit<import('./ledger/transactions.js').TransactionCommand, 'amount' | 'items'>
    | Omit<import('./ledger/transfers.js').TransferCommand, 'sourceAmount'>;
  readonly start_date: string;
  readonly end_date: string | null;
  readonly frequency: import('./plugins/calendar/dates.js').Frequency;
  readonly mode: 'automatic' | 'confirmation';
  readonly next_index: number;
  readonly next_date: string | null;
  readonly archived: boolean;
  readonly version: number;
}
export interface ScheduleOccurrencesTable {
  readonly id: ColumnType<string, string | undefined, never>;
  readonly financial_space_id: string;
  readonly schedule_id: string;
  readonly effective_date: string;
  readonly status: 'posted' | 'skipped' | 'blocked';
  readonly blocked_reason: Generated<'operation_limit_reached' | null>;
  readonly blocked_until: Generated<Date | null>;
  readonly journal_entry_id: string | null;
}
export interface AccountBillingTable {
  readonly user_id: string;
  readonly price_id: string;
  readonly customer_attempt: Generated<string>;
  readonly created_at: Generated<Date>;
  readonly customer_id: ColumnType<string | null, string | null | undefined, string | null>;
  readonly checkout_attempt: ColumnType<string | null, string | null | undefined, string | null>;
  readonly checkout_started_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  readonly checkout_id: ColumnType<string | null, string | null | undefined, string | null>;
  readonly checkout_locale: ColumnType<
    'en' | 'ru' | 'fr' | null,
    'en' | 'ru' | 'fr' | null | undefined,
    'en' | 'ru' | 'fr' | null
  >;
  readonly subscription_id: ColumnType<string | null, string | null | undefined, string | null>;
  readonly status: Generated<string>;
  readonly paid_until: ColumnType<Date | null, Date | null | undefined, Date | null>;
  readonly cancel_at_period_end: Generated<boolean>;
  readonly updated_at: Generated<Date>;
}
export interface OperationQuotaPolicyTable {
  readonly id: boolean;
  readonly activated_at: Generated<Date>;
  readonly legacy_subscription_count: Generated<string>;
  readonly legacy_grant_count: Generated<string>;
}
export interface SpacePlansTable {
  readonly id: Generated<string>;
  readonly financial_space_id: string;
  readonly trial_started_at: Date;
  readonly trial_ends_at: Date;
  readonly complimentary_pro: Generated<boolean>;
  readonly complimentary_until: Generated<Date | null>;
  readonly version: Generated<number>;
}
export interface SpaceBillingTable {
  readonly id: Generated<string>;
  readonly financial_space_id: string;
  readonly payer_id: string;
  readonly customer_attempt: Generated<string>;
  readonly created_at: Generated<Date>;
  readonly customer_id: Generated<string | null>;
  readonly subscription_id: Generated<string | null>;
  readonly checkout_attempt: Generated<string | null>;
  readonly checkout_started_at: Generated<Date | null>;
  readonly checkout_id: Generated<string | null>;
  readonly checkout_locale: Generated<'en' | 'ru' | 'fr' | null>;
  readonly offer_key: Generated<'monthly' | 'yearly' | null>;
  readonly offer_price_id: Generated<string | null>;
  readonly offer_amount: Generated<string | null>;
  readonly offer_currency: Generated<string | null>;
  readonly offer_interval: Generated<'month' | 'year' | null>;
  readonly mode: 'test' | 'live';
  readonly status: Generated<string>;
  readonly paid_from: Generated<Date | null>;
  readonly paid_until: Generated<Date | null>;
  readonly entitlement_state: Generated<'none' | 'confirmed' | 'suspended' | 'revoked'>;
  readonly current_interval: Generated<'month' | 'year' | null>;
  readonly next_interval: Generated<'month' | 'year' | null>;
  readonly cancel_at_period_end: Generated<boolean>;
  readonly action_attempt: Generated<string | null>;
  readonly action_kind: Generated<string | null>;
  readonly action_started_at: Generated<Date | null>;
  readonly updated_at: Generated<Date>;
}
export interface SpaceBillingEventsTable {
  readonly id: Generated<string>;
  readonly financial_space_id: string;
  readonly event_id: string;
  readonly actor_id: string;
  readonly action: string;
  readonly created_at: Generated<Date>;
}
export interface AccountBillingMappingsTable {
  readonly user_id: string;
  readonly kind: 'subscription' | 'complimentary';
  readonly target_space_id: string;
  readonly attempt: Generated<string>;
  readonly completed_at: Generated<Date | null>;
}
export interface SpaceInvitationsTable {
  readonly financial_space_id: string;
  readonly id: string;
  readonly recipient_email: string;
  readonly created_by: string;
  readonly created_at: ColumnType<Date, never, never>;
  readonly expires_at: ColumnType<Date, never, never>;
  readonly revoked_at: ColumnType<Date | null, never, Date>;
  readonly accepted_by: ColumnType<string | null, never, string>;
  readonly accepted_at: ColumnType<Date | null, never, Date>;
  readonly last_sent_at: ColumnType<Date, Date | undefined, Date>;
  readonly send_count: ColumnType<number, number | undefined, number>;
  readonly delivery: ColumnType<
    'pending' | 'sent' | 'failed',
    'pending' | undefined,
    'pending' | 'sent' | 'failed'
  >;
}
export interface SpaceAccessEventsTable {
  readonly financial_space_id: string;
  readonly id: ColumnType<string, never, never>;
  readonly invitation_id: string | null;
  readonly target_user_id: ColumnType<string | null, never, never>;
  readonly access_id: ColumnType<string | null, never, never>;
  readonly actor_id: string;
  readonly kind: 'invited' | 'accepted' | 'revoked' | 'resent' | 'member_revoked';
  readonly created_at: ColumnType<Date, never, never>;
}
export interface DatabaseSchema {
  readonly space_plan_events: {
    financial_space_id: string;
    id: Generated<string>;
    actor_id: string;
    action: string;
    enabled: boolean;
    expires_at: Generated<Date | null>;
    created_at: Generated<Date>;
  };
  readonly payer_billing_history: {
    user_id: string;
    space_reference: string;
    customer_id: string | null;
    subscription_id: string | null;
    mode: 'test' | 'live';
    status: string;
    paid_until: Date | null;
    current_interval: 'month' | 'year' | null;
    next_interval: 'month' | 'year' | null;
    cancel_at_period_end: boolean;
  };
  readonly operation_quota_policy: OperationQuotaPolicyTable;
  readonly space_plans: SpacePlansTable;
  readonly space_billing: SpaceBillingTable;
  readonly space_billing_events: SpaceBillingEventsTable;
  readonly account_billing_mappings: AccountBillingMappingsTable;
  readonly market_instruments: MarketInstrumentsTable;
  readonly market_observations: MarketObservationsTable;
  readonly market_refresh_jobs: MarketRefreshJobsTable;
  readonly server_integrations: {
    integration_id: string;
    mode: 'environment' | 'configured' | 'disabled';
    ciphertext: string | null;
    version: number;
    updated_at: Generated<Date>;
  };
  readonly server_integration_events: {
    id: Generated<string>;
    actor_id: string;
    integration_id: string;
    mode: 'environment' | 'configured' | 'disabled';
    version: number;
    changed_fields: string[];
    created_at: Generated<Date>;
  };
  readonly mcp_oauth_clients: {
    id: string;
    name: string;
    redirect_uris: readonly string[];
    grant_client_id: string;
    created_at: Generated<Date>;
    approved_at: Generated<Date | null>;
  };
  readonly mcp_oauth_codes: {
    id: string;
    financial_space_id: string;
    code_hash: string;
    connection_id: string;
    client_id: string;
    redirect_uri: string;
    challenge: string;
    scopes: readonly string[];
    expires_at: Date;
  };
  readonly mcp_oauth_tokens: {
    id: string;
    financial_space_id: string;
    connection_id: string;
    client_id: string;
    access_hash: string;
    refresh_hash: string;
    scopes: readonly string[];
    issued_at: Date;
    access_expires_at: Date;
    refresh_expires_at: Date;
  };
  readonly space_invitations: SpaceInvitationsTable;
  readonly space_access_events: SpaceAccessEventsTable;
  readonly account_billing: AccountBillingTable;
  readonly account_pro_grants: {
    user_id: string;
    enabled: boolean;
    expires_at: Generated<Date | null>;
    version: Generated<number>;
  };
  readonly plugin_access_policies: {
    plugin_id: string;
    requires_pro: boolean;
    restricted: boolean;
    version: Generated<number>;
  };
  readonly account_plugin_grants: {
    user_id: string;
    plugin_id: string;
    allowed: boolean;
    version: Generated<number>;
  };
  readonly operator_access_audit: {
    id: Generated<string>;
    operator_user_id: string;
    target_user_id: string | null;
    plugin_id: string | null;
    action: 'pro.changed' | 'policy.changed' | 'grant.changed' | 'account.read' | 'policies.read';
    version: number | null;
    enabled: boolean | null;
    requires_pro: boolean | null;
    restricted: boolean | null;
    expires_at: Generated<Date | null>;
    created_at: Generated<Date>;
  };
  readonly account_billing_events: {
    readonly user_id: string;
    readonly event_id: string;
    readonly event_type: string;
    readonly schema_version: Generated<number>;
    readonly status: string;
    readonly paid_until: Date | null;
    readonly created_at: Generated<Date>;
  };
  readonly ai_connections: AiConnectionsTable;
  readonly ai_connection_events: AiConnectionEventsTable;
  readonly mcp_api_previews: McpApiPreviewsTable;
  readonly mcp_transaction_previews: McpTransactionPreviewsTable;
  readonly payment_schedules: SchedulesTable;
  readonly payment_occurrences: ScheduleOccurrencesTable;
  readonly debts: DebtsTable;
  readonly budget_allocations: BudgetAllocationsTable;
  readonly budget_members: BudgetMembersTable;
  readonly user_plugins: UserPluginsTable;
  readonly user_plugin_events: UserPluginEventsTable;
  readonly bank_history_runs: BankHistoryRunsTable;
  readonly bank_history_rows: BankHistoryRowsTable;
  readonly bank_history_links: BankHistoryLinksTable;
  readonly bank_connections: BankConnectionsTable;
  readonly bank_authorizations: BankAuthorizationsTable;
  readonly bank_account_links: BankAccountLinksTable;
  readonly bank_balances: BankBalancesTable;

  readonly retail_receipt_links: {
    financial_space_id: string;
    source: 'carrefour.fr';
    source_id: string;
    input_digest: string;
    journal_entry_id: string;
    revision_id: string;
    created_at: Generated<Date>;
  };
  readonly crypto_connections: CryptoConnectionsTable;
  readonly crypto_source_aliases: {
    readonly financial_space_id: string;
    readonly owner_user_id: string;
    readonly key_identity: string;
    readonly account_identity: string;
  };
  readonly crypto_account_bindings: CryptoAccountBindingsTable;
  readonly crypto_review_decisions: CryptoReviewDecisionsTable;
  readonly crypto_review_entries: CryptoReviewEntriesTable;
  readonly crypto_assets: CryptoAssetsTable;
  readonly crypto_history: CryptoHistoryTable;
  readonly crypto_sender_lookups: {
    readonly financial_space_id: string;
    readonly owner_user_id: string;
    readonly connection_id: string;
    readonly transaction_id: string;
    readonly revision: number;
    readonly observation: ColumnType<
      import('./ingestion/crypto/sender.js').SenderLookup,
      string,
      string
    >;
    readonly expires_at: ColumnType<Date, Date, Date>;
  };
  readonly crypto_prices: CryptoPricesTable;
  readonly bank_provider_credentials: BankProviderCredentialsTable;

  readonly journal_revision_items: JournalRevisionItemsTable;
  readonly property_owners: {
    readonly financial_space_id: string;
    readonly id: Generated<string>;
    readonly object_id: string;
    readonly person_id: string;
  };
  readonly property_objects: {
    readonly financial_space_id: string;
    readonly id: string;
    readonly name: string;
    readonly category: string;
    readonly icon: 'house' | 'building' | 'car' | 'sailboat' | 'gem' | 'coins' | 'watch' | 'box';
    readonly asset_id: string;
    readonly version: number;
  };
  readonly property_valuations: {
    readonly financial_space_id: string;
    readonly id: Generated<string>;
    readonly object_id: string;
    readonly effective_date: string;
    readonly quantity: string;
  };
  readonly household_people: StructureRow;
  readonly transaction_fields: StructureRow & {
    kind: 'single_choice';
    applies_to: ('expense' | 'income' | 'transfer')[];
  };
  readonly transaction_field_options: {
    id: string;
    financial_space_id: string;
    field_id: string;
    name: string;
    archived: boolean;
  };
  readonly journal_revision_fields: {
    financial_space_id: string;
    revision_id: string;
    field_id: string;
    option_id: string;
  };
  readonly account_owners: { financial_space_id: string; account_id: string; person_id: string };
  readonly wallet_owners: { financial_space_id: string; wallet_id: string; person_id: string };
  readonly service_providers: ServiceProvidersTable;
  readonly financial_services: FinancialServicesTable;
  readonly wallets: WalletsTable;
  readonly wallet_references: WalletReferencesTable;
  readonly import_sessions: ImportSessionsTable;
  readonly import_drafts: ImportDraftsTable;
  readonly import_candidates: ImportCandidatesTable;
  readonly import_proposals: ImportProposalsTable;
  readonly import_draft_commands: ImportDraftCommandsTable;
  readonly import_results: ImportResultsTable;
  readonly csv_import_identity_keys: CsvImportIdentityKeysTable;
  readonly bank_import_identity_keys: BankImportIdentityKeysTable;
  readonly import_resource_mappings: ImportResourceMappingsTable;
  readonly import_source_links: ImportSourceLinksTable;
  readonly tags: TagsTable;
  readonly journal_revision_tags: JournalRevisionTagsTable;
  readonly schema_migrations: SchemaMigrationsTable;
  readonly identity_logout_events: {
    issuer: string;
    event_hash: string;
    subject: string | null;
    provider_session_id: string | null;
    issued_at: Date;
    received_at: ColumnType<Date, never, never>;
  };
  readonly operator_read_audit: {
    id: ColumnType<string, never, never>;
    operator_user_id: string;
    action: 'directory.read' | 'statistics.read' | 'statistics.refresh';
    returned_count: number;
    created_at: ColumnType<Date, never, never>;
  };
  readonly operator_statistics: {
    identity_issuer: string;
    counts: ColumnType<StatisticsCounts, string, string>;
    started_at: Date;
    observed_at: Date;
  };
  readonly identity_audit_events: {
    id: ColumnType<string, never, never>;
    user_id: string;
    action:
      | 'account.created'
      | 'account.deleted'
      | 'session.created'
      | 'session.reauthenticated'
      | 'account.erasure_completed'
      | 'space.ownership_transferred';
    created_at: ColumnType<Date, never, never>;
  };
  readonly account_deletion_jobs: {
    user_id: string;
    issuer: string | null;
    subject: string | null;
    customer_id: string | null;
    billing_customers: Generated<string[]>;
    requested_at: ColumnType<Date, never, never>;
    completed_at: ColumnType<Date | null, never, Date>;
  };
  readonly users: UsersTable;
  readonly sessions: SessionsTable;
  readonly setup_secrets: SetupSecretsTable;
  readonly login_throttle: LoginThrottleTable;
  readonly financial_spaces: FinancialSpacesTable;
  readonly assets: AssetsTable;
  readonly price_observations: PriceObservationsTable;
  readonly rate_versions: SequenceVersionsTable;
  readonly accounts: AccountsTable;
  readonly categories: CategoriesTable;
  readonly category_backing_accounts: CategoryBackingAccountsTable;
  readonly trading_accounts: TradingAccountsTable;
  readonly ledger_versions: LedgerVersionsTable;
  readonly ledger_read_state: LedgerReadStateTable;
  readonly ledger_account_day_totals: LedgerAccountDayTotalsTable;
  readonly ledger_flow_day_totals: LedgerFlowDayTotalsTable;
  readonly journal_entries: JournalEntriesTable;
  readonly journal_entry_revisions: JournalEntryRevisionsTable;
  readonly postings: PostingsTable;
  readonly mutation_results: MutationResultsTable;
  readonly audit_events: AuditEventsTable;
  readonly personal_access_tokens: PersonalAccessTokensTable;
  readonly space_event_sequences: SpaceEventSequencesTable;
  readonly outbox_events: OutboxEventsTable;
  readonly financial_space_members: FinancialSpaceMembersTable;
  readonly user_preferences: UserPreferencesTable;
}

/**
 * The SQLSTATE class of a database failure, or `unknown`. A stable code is enough for
 * an operator to act on and, unlike exception text, cannot quote the values or the
 * connection that produced it.
 */
export function sqlstateOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return code;
    }
  }
  return 'unknown';
}

export interface DatabaseErrorReporter {
  error(
    fields: {
      readonly event: 'database_connection_failed' | 'idle_database_connection_failed';
      readonly type: string;
      readonly sqlstate: string;
    },
    message: string,
  ): void;
}

export interface Database {
  readonly db: Kysely<DatabaseSchema>;
  close(): Promise<void>;
}

function createPool(
  config: pg.PoolConfig,
  reporter: DatabaseErrorReporter,
  metrics?: PoolObserver,
  name: 'runtime' | 'read' = 'runtime',
): pg.Pool {
  const pool = new pg.Pool(config);
  if (metrics) {
    metrics.register(name, () => ({
      total: pool.totalCount,
      idle: pool.idleCount,
      waiting: pool.waitingCount,
    }));
    const connect = pool.connect.bind(pool);
    pool.connect = ((
      callback?: (
        error: Error | undefined,
        client: pg.PoolClient | undefined,
        release: (error?: Error | boolean) => void,
      ) => void,
    ) => {
      const started = performance.now();
      if (callback)
        return connect((error, client, release) => {
          metrics.acquired(name, (performance.now() - started) / 1000, !error);
          callback(error, client, release);
        });
      return connect().then(
        (client) => {
          metrics.acquired(name, (performance.now() - started) / 1000, true);
          return client;
        },
        (error: unknown) => {
          metrics.acquired(name, (performance.now() - started) / 1000, false);
          throw error;
        },
      );
    }) as pg.Pool['connect'];
  }
  // pg-pool's error listener covers idle clients only. A transaction timeout
  // also emits a later socket error after the checked-out query has rejected.
  // Keep that event safe throughout the client's lifetime; query rejection is
  // still propagated to the unit of work and the dead client is discarded.
  pool.on('connect', (client) => {
    client.on('error', (error: unknown) => {
      reporter.error(
        {
          event: 'database_connection_failed',
          type: safeErrorType(error),
          sqlstate: sqlstateOf(error),
        },
        'database connection failed',
      );
    });
  });
  pool.on('error', (error) => {
    reporter.error(
      {
        event: 'idle_database_connection_failed',
        type: safeErrorType(error),
        sqlstate: sqlstateOf(error),
      },
      'idle database connection failed',
    );
  });
  return pool;
}

function createDatabase(
  config: pg.PoolConfig,
  reporter: DatabaseErrorReporter,
  metrics?: PoolObserver,
  reusePlans = false,
): Database {
  const pool = createPool(config, reporter, metrics);
  const db = new Kysely<DatabaseSchema>({
    dialect: new PostgresDialect({ pool: reusePlans ? runtimeQueryPool(pool) : pool }),
  });
  return {
    db,
    close: async () => {
      await db.destroy();
    },
  };
}

/**
 * The serving process connects only as the runtime role, which holds no DDL
 * privilege, so it cannot migrate even if asked to.
 */
export function createRuntimeDatabase(
  connectionString: string,
  reporter: DatabaseErrorReporter,
  metrics?: PoolObserver,
  poolSize = 10,
): Database {
  if (!Number.isSafeInteger(poolSize) || poolSize < 1 || poolSize > 32)
    throw new Error('invalid_database_pool_size');
  return createDatabase(
    {
      connectionString,
      application_name: 'valtally-server',
      max: poolSize,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 30_000,
    },
    reporter,
    metrics,
    true,
  );
}

/** Optional hot-standby pool. Each routed snapshot additionally uses READ ONLY. */
export function createReadDatabase(
  connectionString: string,
  reporter: DatabaseErrorReporter,
  metrics?: PoolObserver,
  poolSize = 10,
): Pick<Database, 'close'> & ReadConnectionProvider {
  if (!Number.isSafeInteger(poolSize) || poolSize < 1 || poolSize > 32)
    throw new Error('invalid_database_pool_size');
  const pool = createPool(
    {
      connectionString,
      application_name: 'valtally-reader',
      pipeline: false,
      max: poolSize,
      connectionTimeoutMillis: 1_000,
      statement_timeout: 5_000,
      idle_in_transaction_session_timeout: 15_000,
      options: '-c default_transaction_read_only=on -c transaction_timeout=20000',
    },
    reporter,
    metrics,
    'read',
  );
  let closing: Promise<void> | undefined;
  return {
    readConnection: createReadConnection(pool),
    close: () => (closing ??= pool.end()),
  };
}

/**
 * The migration role owns the schema. `application_name` identifies the session that
 * holds the migration advisory lock when an operator inspects a stalled start.
 */
export function createMigrationDatabase(
  connectionString: string,
  reporter: DatabaseErrorReporter,
): Database {
  return createDatabase({ connectionString, application_name: 'valtally-migrate' }, reporter);
}
