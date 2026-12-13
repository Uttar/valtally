import {
  isCreatePropertyObject,
  isSetPropertyValuation,
  isSetPropertyOwners,
  isOperationMetadata,
  isTransactionItems,
  isTransferFee,
} from './validators.js';
import { EASYFINANCE_LIMITS_V1 } from './easyfinance-limits.ts';
import { type SourcePageCommand } from './easyfinance.ts';
import { type MigrationProfile } from './migration.ts';
import { validAssetSelection, decodeStructure, type StructureCommand } from './structure.ts';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Itemized commands can carry 64 KiB of item JSON plus existing metadata.
export const MAX_PROTOCOL_BYTES = 131_072;

const LEGACY_PROTOCOL_BYTES = 16_384;

export const MAX_OUTPUT_BYTES = EASYFINANCE_LIMITS_V1.outputBytes;

// Server pages stay below 900 KB. Leave room for the local JSON envelope while
// keeping every response and CLI output strictly below the existing 1 MiB bound.
export const MAX_API_RESPONSE_BYTES = MAX_OUTPUT_BYTES - 4096;

export const MAX_TOKEN_BYTES = 512;

export const REQUEST_TIMEOUT_MS = 10_000;

export const SOCKET_TIMEOUT_MS = 5_000;

export const DEFAULT_IDLE_MS = 15 * 60 * 1_000;

export const MAX_SOCKET_PATH_BYTES = 80;

const MAX_OPENING_QUANTITY_BYTES = 110;

export const MAX_PREVIEW_RECEIPT_BYTES = 1100;

export const PROMOTION_TOTAL_MS = 30_000;

export const RAW_IMPORT_RECEIPT_PATTERN =
  /^vlt_import_preview_1\.[A-Za-z0-9_-]{1,1024}\.[A-Za-z0-9_-]{43}$/;

export const MAX_PREVIEW_RECEIPTS = 32;

export const MAX_PREVIEW_RECEIPT_LIFETIME_MS = 5 * 60 * 1_000;

const OPENING_QUANTITY_PATTERN = /^(?:0|-?(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9]))$/;

const RECEIPT_HANDLE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const RAW_OPENING_RECEIPT_PATTERN =
  /^vlt_opening_preview_1\.[A-Za-z0-9_-]{1,768}\.[A-Za-z0-9_-]{43}$/;

export const RAW_TRANSACTION_RECEIPT_PATTERN =
  /^vlt_transaction_preview_1\.[A-Za-z0-9_-]{1,768}\.[A-Za-z0-9_-]{43}$/;

export const RAW_TRANSFER_RECEIPT_PATTERN =
  /^vlt_transfer_preview_1\.[A-Za-z0-9_-]{1,768}\.[A-Za-z0-9_-]{43}$/;

type AccountType = 'generic' | 'cash' | 'bank';

type AccountingRole = 'asset' | 'liability';

const ACCOUNT_GROUPS = ['money', 'receivables', 'liabilities', 'investments', 'property'] as const;

type AccountGroup = (typeof ACCOUNT_GROUPS)[number];

const isAccountGroup = (value: unknown): value is AccountGroup =>
  typeof value === 'string' && ACCOUNT_GROUPS.includes(value as AccountGroup);

type CategoryDirection = 'expense' | 'income';

interface StatusCommand {
  readonly command: 'status';
}

export interface ListAccountsCommand {
  readonly account_group?: AccountGroup;
  readonly command: 'list-accounts';
  readonly search?: string;
  readonly group_name?: string;
  readonly favorite?: boolean;
  readonly state?: 'active' | 'archived';
  readonly cursor?: string;
  readonly limit?: number;
}

interface CurrencyCatalogCommand {
  readonly command: 'get-currency-catalog';
}

export interface ListAssetsCommand {
  readonly command: 'list-assets';
  readonly cursor?: string;
  readonly limit?: number;
}

interface EntryChoicesCommand {
  readonly command: 'list-entry-choices';
  readonly kind: 'tag' | 'expense' | 'income';
  readonly search?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

type HistoricalRateCommand =
  | {
      readonly command: 'record-price-observation';
      readonly command_id: string;
      readonly observation_id: string;
      readonly base_asset_id: string;
      readonly quote_asset_id: string;
      readonly rate: string;
      readonly observed_at: string;
      readonly source: string;
      readonly priority: number;
    }
  | {
      readonly command: 'list-price-observations';
      readonly base_asset_id: string;
      readonly quote_asset_id: string;
      readonly cursor?: string;
      readonly limit?: number;
    }
  | { readonly command: 'get-historical-rate-policy'; readonly asset_id: string }
  | {
      readonly command: 'set-historical-rate-policy';
      readonly command_id: string;
      readonly asset_id: string;
      readonly expected_version: number;
      readonly max_age_seconds: number | null;
    }
  | {
      readonly command: 'calculate-historical-valuation';
      readonly target_asset_id: string;
      readonly at: string | null;
      readonly effective_date: string | null;
      readonly timezone: string | null;
      readonly positions: readonly { readonly asset_id: string; readonly quantity: string }[];
    };

interface AssetRateCommand {
  readonly command: 'set-asset-rate';
  readonly command_id: string;
  readonly asset_id: string;
  readonly expected_version: number;
  readonly source: 'automatic' | 'frankfurter' | 'google' | 'coinbase' | 'manual';
  readonly quote_asset_id: string;
  readonly rate: string | null;
}

interface AssetPresentationCommand {
  readonly command: 'set-asset-presentation';
  readonly command_id: string;
  readonly asset_id: string;
  readonly expected_version: number;
  readonly display_name: string | null;
  readonly short_designation: string | null;
}

type AccountLifecycleCommand =
  | { readonly command: 'get-account-editability'; readonly account_id: string }
  | {
      readonly command: 'delete-unused-account';
      readonly account_id: string;
      readonly command_id: string;
      readonly expected_version: number;
    };

interface AccountOrganizationCommand {
  readonly service_id?: string | null;
  readonly wallet_id?: string | null;
  readonly asset_id?: string;
  readonly asset?: Record<string, unknown>;
  readonly comment?: string | null;
  readonly account_group?: AccountGroup;
  readonly command: 'set-account-organization';
  readonly command_id: string;
  readonly account_id: string;
  readonly expected_version: number;
  readonly name: string;
  readonly group_name: string | null;
  readonly favorite: boolean;
}

interface CategoryAppearanceCommand {
  readonly icon?: string | null;
  readonly color?: string | null;
  readonly sort_order?: number;
}

interface ReferenceCommand extends CategoryAppearanceCommand {
  readonly parent_id?: string | null;
  readonly command: 'set-category' | 'set-tag';
  readonly command_id: string;
  readonly resource_id: string;
  readonly expected_version: number;
  readonly name?: string;
  readonly archived: boolean;
}

interface GetReferenceCommand {
  readonly command: 'get-category' | 'get-tag';
  readonly resource_id: string;
}

interface ArchiveCommand {
  readonly command: 'set-account-archived';
  readonly command_id: string;
  readonly account_id: string;
  readonly expected_version: number;
  readonly archived: boolean;
}

export interface ListTagsCommand {
  readonly state?: 'active' | 'archived';
  readonly search?: string;
  readonly command: 'list-tags';
  readonly cursor?: string;
  readonly limit?: number;
}

export interface ListCategoriesCommand {
  readonly direction?: 'expense' | 'income';
  readonly order?: 'id' | 'manual' | 'alphabetical';
  readonly state?: 'active' | 'archived';
  readonly search?: string;
  readonly command: 'list-categories';
  readonly cursor?: string;
  readonly limit?: number;
}

interface ListJournalCommand {
  readonly account_ids?: string;
  readonly exclude_account_ids?: string;
  readonly category_ids?: string;
  readonly tag_ids?: string;
  readonly exclude_tag_ids?: string;
  readonly report_flows?: boolean;
  readonly report_tag_id?: string;
  readonly report_untagged?: boolean;
  readonly budget_id?: string;
  readonly budget_category_id?: string;
  readonly budget_year?: string;
  readonly exclude_category_ids?: string;
  readonly uncategorized?: boolean;
  readonly include_transfer_fees?: boolean;
  readonly ledger_version?: string;
  readonly selection_version?: string;
  readonly include_subcategories?: boolean;
  readonly command: 'list-journal';
  readonly asset_id?: string;
  readonly state?: 'posted' | 'deleted';
  readonly limit?: number;
  readonly cursor?: string;
  readonly account_id?: string;
  readonly from?: string;
  readonly to?: string;
  readonly kind?: 'opening' | 'expense' | 'income' | 'transfer';
  readonly category_id?: string;
  readonly person_id?: string;
  readonly field_id?: string;
  readonly option_id?: string;
  readonly tag_id?: string;
  readonly tag?: string;
  readonly search?: string;
  readonly merchant?: string;
  readonly comment?: string;
  readonly participant_id?: string;
  readonly amount_min?: string;
  readonly amount_max?: string;
  readonly order?: 'asc' | 'desc';
  readonly summary_cursor?: string;
  readonly value_summary?: boolean;
}

type ExportJournalCommand = Omit<
  ListJournalCommand,
  'command' | 'summary_cursor' | 'value_summary'
> & {
  readonly command: 'export-journal';
  readonly ledger_version?: string;
  readonly selection_version?: string;
};

interface AnalysisCommand {
  readonly account_ids?: string;
  readonly exclude_account_ids?: string;
  readonly category_ids?: string;
  readonly exclude_category_ids?: string;
  readonly tag_ids?: string;
  readonly exclude_tag_ids?: string;
  readonly compare_from?: string;
  readonly compare_to?: string;
  readonly include_subcategories?: boolean;
  readonly command: 'get-report-analysis';
  readonly asset_id?: string;
  readonly account_id?: string;
  readonly category_id?: string;
  readonly person_id?: string;
  readonly field_id?: string;
  readonly option_id?: string;
  readonly tag_id?: string;
  readonly from?: string;
  readonly to?: string;
}
type ReportTagCommand = Omit<AnalysisCommand, 'command' | 'compare_from' | 'compare_to'> & {
  readonly command: 'get-report-tag-expenses';
  readonly tag_cursor?: string;
  readonly tag_snapshot?: string;
  readonly report_valuation_snapshot?: string;
};
type ReportOperationsCommand = Omit<ListJournalCommand, 'command'> & {
  readonly command: 'get-report-operations';
  readonly report_other?: boolean;
  readonly report_other_snapshot?: string;
  readonly report_valuation_snapshot?: string;
  readonly order_by?: 'date' | 'amount';
};

interface ValuationCommand {
  readonly command: 'get-valuation' | 'get-account-group-summary';
  readonly history_months?: '1' | '6' | '12';
}

interface DebtListCommand {
  readonly command: 'list-debts';
}

interface DebtDeleteCommand {
  readonly command: 'delete-debt';
  readonly debt_id: string;
  readonly command_id: string;
  readonly expected_version: number;
  readonly expected_ledger_version: string;
}

interface DebtSetCommand {
  readonly command: 'set-debt';
  readonly debt_id: string;
  readonly command_id: string;
  readonly expected_version: number;
  readonly direction: 'lent' | 'borrowed';
  readonly counterparty: string;
  readonly due_date: string | null;
  readonly note: string;
  readonly account_id: string | null;
  readonly asset_id: string;
}

type DebtCreateCommand = Omit<DebtSetCommand, 'command' | 'expected_version' | 'account_id'> & {
  readonly command: 'create-funded-debt';
  readonly expected_version: 0;
  readonly account_id: null;
  readonly funding: {
    readonly money_account_id: string;
    readonly quantity: string;
    readonly effective_date: string;
  };
};

interface ScheduleListCommand {
  readonly view?: 'month' | 'overdue' | 'management';
  readonly active_only?: boolean;
  readonly command: 'list-schedules';
  readonly month: string;
  readonly cursor?: string;
}

interface ScheduleSetCommand {
  readonly replaces_schedule_id?: string;
  readonly expected_replaced_version?: number;
  readonly command: 'set-schedule';
  readonly schedule_id: string;
  readonly command_id: string;
  readonly expected_version: number;
  readonly archived: boolean;
  readonly mode: 'automatic' | 'confirmation';
  readonly frequency?: 'once' | 'daily' | 'weekly' | 'monthly' | 'yearly';
  readonly end_date?: string | null;
  readonly transaction?:
    | (Omit<TransactionCommandFields, 'command_id' | 'asset_id' | 'quantity'> & {
        readonly amount: { readonly asset_id: string; readonly quantity: string };
      })
    | (Omit<
        TransferCommandFields,
        | 'command_id'
        | 'source_asset_id'
        | 'source_quantity'
        | 'destination_asset_id'
        | 'destination_quantity'
      > & {
        readonly source_amount: { readonly asset_id: string; readonly quantity: string };
        readonly destination_amount: { readonly asset_id: string; readonly quantity: string };
      });
}

interface ScheduleResolveCommand {
  readonly command: 'resolve-schedule';
  readonly schedule_id: string;
  readonly command_id: string;
  readonly expected_version: number;
  readonly date: string;
  readonly action: 'post' | 'skip';
}

interface BudgetListCommand {
  readonly command: 'list-budgets';
  readonly month: string;
}

interface BudgetActivityCommand {
  readonly command: 'get-budget-activity';
  readonly budget_id: string;
  readonly cursor?: string;
  readonly ledger_version?: string;
}

interface BudgetSetCommand {
  readonly command: 'set-budget';
  readonly budget_id: string;
  readonly command_id: string;
  readonly month: string;
  readonly category_id: string;
  readonly asset_id: string;
  readonly expected_version: number;
  readonly limit: string;
  readonly archived: boolean;
}

interface PeriodReportCommand {
  readonly include_subcategories?: boolean;
  readonly command: 'get-period-report';
  readonly asset_id: string;
  readonly group: 'categories' | 'months';
  readonly account_id?: string;
  readonly category_id?: string;
  readonly person_id?: string;
  readonly field_id?: string;
  readonly option_id?: string;
  readonly tag_id?: string;
  readonly from?: string;
  readonly to?: string;
  readonly cursor?: string;
  readonly ledger_version?: string;
}

export interface ListTransactionsCommand {
  readonly command: 'list-transactions';
  readonly cursor?: string;
  readonly limit?: number;
  readonly account_id?: string;
}

export interface ListTransfersCommand {
  readonly command: 'list-transfers';
  readonly cursor?: string;
  readonly limit?: number;
  readonly account_id?: string;
}

interface GetOverviewCommand {
  readonly command: 'get-overview';
  readonly limit?: number;
}

interface GetAccountCommand {
  readonly command: 'get-account';
  readonly account_id: string;
}

interface GetAccountBalanceCommand {
  readonly command: 'get-account-balance';
  readonly account_id: string;
}

export interface CreateAccountCommand {
  readonly service_id?: string;
  readonly account_group?: AccountGroup;
  readonly command: 'create-account';
  readonly command_id: string;
  readonly name: string;
  readonly account_type: AccountType;
  readonly accounting_role: AccountingRole;
  readonly asset_id: string;
}

export interface CreateCategoryCommand extends CategoryAppearanceCommand {
  readonly parent_id?: string | null;
  readonly command: 'create-category';
  readonly command_id: string;
  readonly name: string;
  readonly direction: CategoryDirection;
}

export interface OpeningCommandFields {
  readonly expected_revision_id?: string;
  readonly command_id: string;
  readonly account_id: string;
  readonly asset_id: string;
  readonly quantity: string;
  readonly effective_date: string;
}

export interface PreviewOpeningCommand extends OpeningCommandFields {
  readonly command: 'preview-opening';
}

interface CommitOpeningCommand extends OpeningCommandFields {
  readonly command: 'commit-opening' | 'ack-opening-result';
  readonly receipt_handle: string;
}

interface TransactionItem {
  readonly name: string;
  readonly amount: string;
  readonly category_id?: string;
  readonly quantity?: string;
  readonly unit?: string;
  readonly unit_price?: string;
  readonly discount?: string;
}

export interface TransactionCommandFields {
  readonly items?: readonly TransactionItem[];
  readonly merchant?: string | null;
  readonly comment?: string;
  readonly tags?: readonly string[];
  readonly participant_id?: string | null;
  readonly custom_fields?: readonly { field_id: string; option_id: string }[];
  readonly tag_ids?: readonly string[];
  readonly command_id: string;
  readonly direction: CategoryDirection;
  readonly account_id: string;
  readonly category_id: string;
  readonly asset_id: string;
  readonly quantity: string;
  readonly effective_date: string;
}

export interface PreviewTransactionCommand extends TransactionCommandFields {
  readonly command: 'preview-transaction';
}

interface CommitTransactionCommand extends TransactionCommandFields {
  readonly command: 'commit-transaction' | 'ack-transaction-result';
  readonly receipt_handle: string;
}

export interface TransferCommandFields {
  readonly fee?: {
    readonly asset_id: string;
    readonly quantity: string;
    readonly category_id: string;
    readonly included_in_source: boolean;
  } | null;
  readonly merchant?: string | null;
  readonly comment?: string;
  readonly tags?: readonly string[];
  readonly participant_id?: string | null;
  readonly custom_fields?: readonly { field_id: string; option_id: string }[];
  readonly tag_ids?: readonly string[];
  readonly command_id: string;
  readonly source_account_id: string;
  readonly destination_account_id: string;
  readonly source_asset_id: string;
  readonly source_quantity: string;
  readonly destination_asset_id: string;
  readonly destination_quantity: string;
  readonly effective_date: string;
}

export interface PreviewTransferCommand extends TransferCommandFields {
  readonly command: 'preview-transfer';
}

interface CommitTransferCommand extends TransferCommandFields {
  readonly command: 'commit-transfer' | 'ack-transfer-result';
  readonly receipt_handle: string;
}

export interface CorrectionFields {
  readonly command_id: string;
  readonly correction: Readonly<Record<string, unknown>>;
}

type CorrectionCommand = CorrectionFields &
  (
    | { readonly command: 'preview-correction' }
    | {
        readonly command: 'commit-correction' | 'ack-correction-result';
        readonly receipt_handle: string;
      }
  );

interface HistoryCommand {
  readonly command: 'list-history';
  readonly entry_id: string;
  readonly limit?: number;
  readonly cursor?: number;
}

interface CancelPreviewCommand {
  readonly command: 'cancel-preview';
  readonly receipt_handle: string;
}

export interface StopCommand {
  readonly command: 'stop';
}

export interface ImportPromotionFields {
  readonly draft_id: string;
  readonly command_id: string;
  readonly etag: string;
  readonly promotion_deadline?: number;
}

type ImportPromotionCommand = ImportPromotionFields &
  (
    | { readonly command: 'preview-import'; readonly offset: number }
    | { readonly command: 'commit-import' | 'ack-import-result'; readonly receipt_handle: string }
  );

type ImportCommand =
  | ImportPromotionCommand
  | { readonly command: 'list-imports' }
  | { readonly command: 'create-import'; readonly command_id: string }
  | { readonly command: 'get-import'; readonly draft_id: string }
  | {
      readonly command: 'import-candidates' | 'import-proposals';
      readonly draft_id: string;
      readonly offset: number;
    }
  | {
      readonly command: 'append-import';
      readonly draft_id: string;
      readonly command_id: string;
      readonly etag: string;
      readonly offset: number;
    }
  | {
      readonly command: 'finalize-import' | 'cancel-import' | 'fail-import';
      readonly draft_id: string;
      readonly command_id: string;
      readonly etag: string;
    }
  | {
      readonly command: 'revise-import';
      readonly draft_id: string;
      readonly command_id: string;
      readonly etag: string;
      readonly proposal_id: string;
      readonly decision: Readonly<Record<string, unknown>> | null;
    };

type PropertyCommand =
  | { readonly command: 'list-property-objects' }
  | { readonly command: 'get-property-owners'; readonly object_id: string }
  | {
      readonly command: 'list-property-valuations';
      readonly object_id: string;
      readonly cursor?: string;
      readonly limit?: number;
    }
  | {
      readonly command: 'create-property-object' | 'set-property-valuation' | 'set-property-owners';
      readonly object_id: string;
      readonly command_id: string;
      readonly body: Record<string, unknown>;
    };

export type HelperCommand =
  | PropertyCommand
  | StructureCommand
  | ListAssetsCommand
  | CurrencyCatalogCommand
  | EntryChoicesCommand
  | HistoricalRateCommand
  | AssetRateCommand
  | AssetPresentationCommand
  | ArchiveCommand
  | AccountOrganizationCommand
  | AccountLifecycleCommand
  | ReferenceCommand
  | GetReferenceCommand
  | CorrectionCommand
  | HistoryCommand
  | ImportCommand
  | SourcePageCommand
  | StatusCommand
  | ListAccountsCommand
  | ListCategoriesCommand
  | ListTagsCommand
  | ListTransactionsCommand
  | ListJournalCommand
  | ExportJournalCommand
  | DebtDeleteCommand
  | DebtListCommand
  | DebtCreateCommand
  | DebtSetCommand
  | ScheduleListCommand
  | ScheduleSetCommand
  | ScheduleResolveCommand
  | BudgetListCommand
  | BudgetActivityCommand
  | BudgetSetCommand
  | PeriodReportCommand
  | AnalysisCommand
  | ReportTagCommand
  | ReportOperationsCommand
  | ValuationCommand
  | ListTransfersCommand
  | GetOverviewCommand
  | GetAccountCommand
  | GetAccountBalanceCommand
  | CreateAccountCommand
  | CreateCategoryCommand
  | PreviewOpeningCommand
  | CommitOpeningCommand
  | PreviewTransactionCommand
  | CommitTransactionCommand
  | PreviewTransferCommand
  | CommitTransferCommand
  | CancelPreviewCommand
  | StopCommand;

type DecodeResult =
  | { readonly ok: true; readonly message: HelperCommand }
  | { readonly ok: false; readonly error: { readonly code: string } };

export interface ServeOptions {
  readonly sourceProfile?: MigrationProfile;
  readonly sources: readonly string[];
  readonly baseUrl: URL;
  readonly spaceId: string;
  readonly socketPath: string;
  readonly tokenFd: number;
}

export interface ClientRequest {
  readonly socketPath: string;
  readonly message: HelperCommand;
}

export interface SecretBuffer {
  readonly buffer: Buffer;
  readonly length: number;
}

interface ObjectValue {
  readonly [key: string]: unknown;
}

export class HelperError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'HelperError';
    this.code = code;
  }
}

export function isObject(value: unknown): value is ObjectValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function hasExactKeys(
  value: ObjectValue,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(value);
  const allowed = new Set([...required, ...optional]);
  return (
    required.every((key) => Object.hasOwn(value, key)) && keys.every((key) => allowed.has(key))
  );
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function isName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 80;
}

function isAccountType(value: unknown): value is AccountType {
  return value === 'generic' || value === 'cash' || value === 'bank';
}

function isAccountingRole(value: unknown): value is AccountingRole {
  return value === 'asset' || value === 'liability';
}

export function isCategoryDirection(value: unknown): value is CategoryDirection {
  return value === 'expense' || value === 'income';
}

function validTypeRole(accountType: AccountType, accountingRole: AccountingRole): boolean {
  return accountType === 'generic' || accountingRole === 'asset';
}

function invalidProtocol(code = 'invalid_protocol'): DecodeResult {
  return { ok: false, error: { code } };
}

export function parseJsonLine(input: Buffer, maximum: number): unknown {
  if (input.length === 0 || input.length > maximum || input.at(-1) !== 0x0a) return undefined;
  if (input.subarray(0, -1).includes(0x0a)) return undefined;
  try {
    return JSON.parse(input.subarray(0, -1).toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function isListLimit(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 200;
}

const REPORT_SELECTION_FIELDS = [
  'account_ids',
  'exclude_account_ids',
  'category_ids',
  'exclude_category_ids',
  'tag_ids',
  'exclude_tag_ids',
] as const;
function validReportSelection(value: ObjectValue) {
  return REPORT_SELECTION_FIELDS.every(
    (key) =>
      value[key] === undefined ||
      (typeof value[key] === 'string' &&
        value[key].split(',').length <= 50 &&
        value[key].split(',').every(isUuid)),
  );
}

export const JOURNAL_FILTERS = [
  ...REPORT_SELECTION_FIELDS,
  'report_flows',
  'report_tag_id',
  'report_untagged',
  'value_summary',
  'budget_id',
  'budget_category_id',
  'budget_year',
  'uncategorized',
  'include_transfer_fees',
  'ledger_version',
  'selection_version',
  'include_subcategories',
  'asset_id',
  'state',
  'limit',
  'cursor',
  'account_id',
  'from',
  'to',
  'kind',
  'category_id',
  'person_id',
  'field_id',
  'option_id',
  'tag_id',
  'tag',
  'search',
  'merchant',
  'comment',
  'participant_id',
  'amount_min',
  'amount_max',
  'order',
  'summary_cursor',
] as const;

export function decodeJournalCommand(value: ObjectValue): DecodeResult {
  if (!validReportSelection(value)) return invalidProtocol();
  if (
    (value['budget_id'] !== undefined &&
      (!isUuid(value['budget_id']) ||
        value['budget_category_id'] !== undefined ||
        value['budget_year'] !== undefined)) ||
    (value['budget_category_id'] !== undefined && !isUuid(value['budget_category_id'])) ||
    (value['budget_category_id'] === undefined) !== (value['budget_year'] === undefined) ||
    (value['budget_year'] !== undefined &&
      (typeof value['budget_year'] !== 'string' || !/^(?!0000)\d{4}$/.test(value['budget_year'])))
  )
    return invalidProtocol();
  for (const key of [
    'uncategorized',
    'include_transfer_fees',
    'value_summary',
    'report_flows',
    'report_untagged',
  ])
    if (value[key] !== undefined && typeof value[key] !== 'boolean') return invalidProtocol();
  const version = value['ledger_version'];
  const selection = value['selection_version'];
  if (
    (version !== undefined &&
      (typeof version !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/.test(version))) ||
    (selection !== undefined &&
      (typeof selection !== 'string' || !/^[0-9a-f]{64}$/.test(selection))) ||
    ((value['cursor'] !== undefined || value['summary_cursor'] !== undefined) &&
      (version === undefined || selection === undefined))
  )
    return invalidProtocol();
  if (
    value['include_subcategories'] !== undefined &&
    typeof value['include_subcategories'] !== 'boolean'
  )
    return invalidProtocol();
  if (value['state'] !== undefined && value['state'] !== 'posted' && value['state'] !== 'deleted')
    return invalidProtocol();
  if (!hasExactKeys(value, ['command'], JOURNAL_FILTERS)) return invalidProtocol();
  for (const name of [
    'asset_id',
    'account_id',
    'category_id',
    'tag_id',
    'report_tag_id',
    'person_id',
    'participant_id',
    'field_id',
    'option_id',
    'summary_cursor',
  ])
    if (value[name] !== undefined && !isUuid(value[name])) return invalidProtocol();
  for (const name of ['from', 'to'])
    if (value[name] !== undefined && !isEffectiveDate(value[name])) return invalidProtocol();
  if (
    value['command'] === 'list-accounts' &&
    value['state'] !== undefined &&
    !['active', 'archived'].includes(String(value['state']))
  )
    return invalidProtocol();
  const cursor = value['cursor'];
  if (
    cursor !== undefined &&
    (typeof cursor !== 'string' ||
      !isEffectiveDate(cursor.slice(0, 10)) ||
      cursor[10] !== ':' ||
      !isUuid(cursor.slice(11)))
  )
    return invalidProtocol();
  if (value['limit'] !== undefined && !isListLimit(value['limit'])) return invalidProtocol();
  if (
    value['kind'] !== undefined &&
    (typeof value['kind'] !== 'string' ||
      !['opening', 'expense', 'income', 'transfer'].includes(value['kind']))
  )
    return invalidProtocol();
  if (
    value['order'] !== undefined &&
    (typeof value['order'] !== 'string' || !['asc', 'desc'].includes(value['order']))
  )
    return invalidProtocol();
  for (const [name, max] of [
    ['tag', 80],
    ['search', 200],
    ['merchant', 200],
    ['comment', 200],
  ] as const)
    if (value[name] !== undefined && (typeof value[name] !== 'string' || value[name].length > max))
      return invalidProtocol();
  for (const key of ['amount_min', 'amount_max']) {
    const bound = value[key];
    if (
      bound !== undefined &&
      (!isUuid(value['asset_id']) ||
        typeof bound !== 'string' ||
        bound.length > 110 ||
        !/^(?:0|[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/.test(bound))
    )
      return invalidProtocol();
  }
  return { ok: true, message: value as unknown as ListJournalCommand };
}

export function decodeReportCommand(value: ObjectValue): DecodeResult {
  if (
    value['include_subcategories'] !== undefined &&
    typeof value['include_subcategories'] !== 'boolean'
  )
    return invalidProtocol();
  if (value['command'] === 'get-account-group-summary')
    return hasExactKeys(value, ['command'], ['history_months']) &&
      (value['history_months'] === undefined ||
        ['1', '6', '12'].includes(value['history_months'] as string))
      ? { ok: true, message: value as unknown as ValuationCommand }
      : invalidProtocol();
  if (value['command'] === 'get-valuation')
    return hasExactKeys(value, ['command'])
      ? { ok: true, message: value as unknown as ValuationCommand }
      : invalidProtocol();
  if (value['command'] === 'get-report-operations') {
    if (
      !hasExactKeys(
        value,
        ['command'],
        [
          ...REPORT_SELECTION_FIELDS,
          'asset_id',
          'account_id',
          'category_id',
          'include_subcategories',
          'person_id',
          'field_id',
          'option_id',
          'tag_id',
          'from',
          'to',
          'report_tag_id',
          'report_untagged',
          'report_other',
          'report_other_snapshot',
          'report_valuation_snapshot',
          'order_by',
          'kind',
          'order',
          'limit',
          'cursor',
          'ledger_version',
          'selection_version',
        ],
      )
    )
      return invalidProtocol();
    const {
      cursor,
      report_other: reportOther,
      report_other_snapshot: otherSnapshot,
      report_valuation_snapshot: valuationSnapshot,
      order_by: orderBy,
      ...selection
    } = value;
    if (!decodeJournalCommand({ ...selection, command: 'list-journal' }).ok)
      return invalidProtocol();
    if (reportOther !== undefined && typeof reportOther !== 'boolean') return invalidProtocol();
    if (orderBy !== undefined && orderBy !== 'date' && orderBy !== 'amount')
      return invalidProtocol();
    if (
      otherSnapshot !== undefined &&
      (typeof otherSnapshot !== 'string' || !/^[0-9a-f]{64}$/.test(otherSnapshot))
    )
      return invalidProtocol();
    if (
      valuationSnapshot !== undefined &&
      (typeof valuationSnapshot !== 'string' || !/^[0-9a-f]{64}$/.test(valuationSnapshot))
    )
      return invalidProtocol();
    if (reportOther && (value['kind'] === undefined || otherSnapshot === undefined))
      return invalidProtocol();
    if (value['kind'] !== undefined && value['kind'] !== 'expense' && value['kind'] !== 'income')
      return invalidProtocol();
    if (value['limit'] !== undefined && (!isListLimit(value['limit']) || value['limit'] > 50))
      return invalidProtocol();
    if (cursor !== undefined) {
      if (typeof cursor !== 'string') return invalidProtocol();
      const dateSort = orderBy === 'date';
      if (
        dateSort
          ? !/^\d{4}-\d{2}-\d{2}:[0-9a-f-]{36}$/i.test(cursor)
          : !/^(?:u|0|[1-9]\d{0,500})~\d{4}-\d{2}-\d{2}~[0-9a-f-]{36}$/i.test(cursor)
      )
        return invalidProtocol();
      const [date, id] = dateSort ? cursor.split(':') : cursor.split('~').slice(1);
      if (
        !isEffectiveDate(date) ||
        !isUuid(id) ||
        value['ledger_version'] === undefined ||
        value['selection_version'] === undefined
      )
        return invalidProtocol();
    }
    return { ok: true, message: value as unknown as ReportOperationsCommand };
  }
  if (value['command'] === 'get-report-tag-expenses') {
    const {
      tag_cursor: cursor,
      tag_snapshot: snapshot,
      report_valuation_snapshot: valuationSnapshot,
      ...selection
    } = value;
    if (
      !decodeReportCommand({ ...selection, command: 'get-report-analysis' }).ok ||
      selection['compare_from'] !== undefined ||
      selection['compare_to'] !== undefined ||
      (cursor !== undefined && (!isUuid(cursor) || snapshot === undefined)) ||
      (valuationSnapshot !== undefined &&
        (typeof valuationSnapshot !== 'string' || !/^[0-9a-f]{64}$/.test(valuationSnapshot))) ||
      (snapshot !== undefined && (typeof snapshot !== 'string' || !/^[0-9a-f]{64}$/.test(snapshot)))
    )
      return invalidProtocol();
    return { ok: true, message: value as unknown as ReportTagCommand };
  }
  if (value['command'] === 'get-report-analysis') {
    if (!validReportSelection(value)) return invalidProtocol();
    if ((value['compare_from'] === undefined) !== (value['compare_to'] === undefined))
      return invalidProtocol();
    if (
      !hasExactKeys(
        value,
        ['command'],
        [
          ...REPORT_SELECTION_FIELDS,
          'compare_from',
          'compare_to',
          'include_subcategories',
          'asset_id',
          'account_id',
          'category_id',
          'tag_id',
          'person_id',
          'field_id',
          'option_id',
          'from',
          'to',
        ],
      )
    )
      return invalidProtocol();
    for (const field of [
      'asset_id',
      'account_id',
      'category_id',
      'tag_id',
      'person_id',
      'field_id',
      'option_id',
    ])
      if (value[field] !== undefined && !isUuid(value[field])) return invalidProtocol();
    for (const field of ['from', 'to', 'compare_from', 'compare_to'])
      if (value[field] !== undefined && !isEffectiveDate(value[field])) return invalidProtocol();
    if (
      typeof value['compare_from'] === 'string' &&
      typeof value['compare_to'] === 'string' &&
      value['compare_from'] > value['compare_to']
    )
      return invalidProtocol();
    return { ok: true, message: value as unknown as AnalysisCommand };
  }
  const version = value['ledger_version'];
  if (
    version !== undefined &&
    (typeof version !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/.test(version))
  )
    return invalidProtocol();
  if (value['cursor'] !== undefined && version === undefined) return invalidProtocol();
  if (value['command'] === 'export-journal') {
    if (
      value['limit'] !== undefined &&
      (!isListLimit(value['limit']) || Number(value['limit']) > 50)
    )
      return invalidProtocol();
    if (
      value['summary_cursor'] !== undefined ||
      value['value_summary'] !== undefined ||
      [
        'account_ids',
        'exclude_account_ids',
        'category_ids',
        'tag_ids',
        'exclude_tag_ids',
        'report_flows',
        'report_tag_id',
        'report_untagged',
      ].some((key) => value[key] !== undefined)
    )
      return invalidProtocol();
    const selectionVersion = value['selection_version'];
    if (
      (selectionVersion !== undefined &&
        (typeof selectionVersion !== 'string' || !/^[0-9a-f]{64}$/.test(selectionVersion))) ||
      (value['cursor'] !== undefined && selectionVersion === undefined)
    )
      return invalidProtocol();
    if (!decodeJournalCommand({ ...value, command: 'list-journal' }).ok) return invalidProtocol();
    return { ok: true, message: value as unknown as ExportJournalCommand };
  }
  if (
    !hasExactKeys(
      value,
      ['command', 'asset_id', 'group'],
      [
        'include_subcategories',
        'account_id',
        'category_id',
        'tag_id',
        'person_id',
        'field_id',
        'option_id',
        'from',
        'to',
        'cursor',
        'ledger_version',
      ],
    ) ||
    !isUuid(value['asset_id']) ||
    !['categories', 'months'].includes(String(value['group']))
  )
    return invalidProtocol();
  for (const field of ['account_id', 'category_id', 'tag_id', 'person_id', 'field_id', 'option_id'])
    if (value[field] !== undefined && !isUuid(value[field])) return invalidProtocol();
  for (const field of ['from', 'to'])
    if (value[field] !== undefined && !isEffectiveDate(value[field])) return invalidProtocol();
  const cursor = value['cursor'];
  if (
    cursor !== undefined &&
    (value['group'] === 'categories'
      ? !isUuid(cursor)
      : typeof cursor !== 'string' || !/^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/.test(cursor))
  )
    return invalidProtocol();
  return { ok: true, message: value as unknown as PeriodReportCommand };
}

export function validListCursor(cursor: unknown, financial: boolean): boolean {
  if (!financial) return isUuid(cursor);
  if (typeof cursor !== 'string') return false;
  const parts = /^(0|[1-9][0-9]{0,18}):(0|[1-9][0-9]{0,18})$/.exec(cursor);
  return !!parts && BigInt(parts[2]!) <= BigInt(parts[1]!);
}

export function decodeListCommand(value: ObjectValue, accountFilter = false): DecodeResult {
  if (
    !hasExactKeys(
      value,
      ['command'],
      [
        'cursor',
        'limit',
        ...(value['command'] === 'list-accounts'
          ? ['state', 'search', 'group_name', 'account_group', 'favorite']
          : []),
        ...(['list-categories', 'list-tags'].includes(String(value['command']))
          ? ['state', 'search']
          : []),
        ...(value['command'] === 'list-categories' ? ['order', 'direction'] : []),
        ...(accountFilter ? ['account_id'] : []),
      ],
    )
  ) {
    return invalidProtocol();
  }
  if (
    value['order'] !== undefined &&
    value['order'] !== 'id' &&
    value['order'] !== 'manual' &&
    value['order'] !== 'alphabetical'
  )
    return invalidProtocol();
  if (value['direction'] !== undefined && !isCategoryDirection(value['direction']))
    return invalidProtocol();
  if (value['state'] !== undefined && value['state'] !== 'active' && value['state'] !== 'archived')
    return invalidProtocol();
  if (value['command'] === 'list-accounts') {
    if (value['account_group'] !== undefined && !isAccountGroup(value['account_group']))
      return invalidProtocol();
    for (const [field, bound] of [
      ['search', 120],
      ['group_name', 80],
    ] as const) {
      const text = value[field];
      if (
        text !== undefined &&
        (typeof text !== 'string' ||
          text.length > bound ||
          (field === 'group_name' && text.length === 0))
      )
        return invalidProtocol();
    }
    if (value['favorite'] !== undefined && typeof value['favorite'] !== 'boolean')
      return invalidProtocol();
  }
  if (
    value['search'] !== undefined &&
    (typeof value['search'] !== 'string' || value['search'].length > 120)
  )
    return invalidProtocol();
  const cursor = value['cursor'];
  const limit = value['limit'];
  const accountId = value['account_id'];
  if (cursor !== undefined && !validListCursor(cursor, accountFilter)) return invalidProtocol();
  if (limit !== undefined && !isListLimit(limit)) return invalidProtocol();
  if (accountId !== undefined && !isUuid(accountId)) return invalidProtocol();
  return {
    ok: true,
    message: value as unknown as
      | ListAssetsCommand
      | ListAccountsCommand
      | ListCategoriesCommand
      | ListTagsCommand
      | ListTransactionsCommand
      | ListTransfersCommand,
  };
}

export function hasCreateAccountFields(value: ObjectValue, keys: readonly string[]): boolean {
  return (
    hasExactKeys(value, keys, ['account_group', 'service_id']) &&
    (value['service_id'] === undefined || isUuid(value['service_id'])) &&
    (value['account_group'] === undefined ||
      (isAccountGroup(value['account_group']) &&
        (value['accounting_role'] === 'liability'
          ? value['account_group'] === 'liabilities'
          : value['account_group'] !== 'liabilities'))) &&
    isUuid(value['command_id']) &&
    isName(value['name']) &&
    isAccountType(value['account_type']) &&
    isAccountingRole(value['accounting_role']) &&
    isUuid(value['asset_id']) &&
    validTypeRole(value['account_type'], value['accounting_role'])
  );
}

function decodeCreateCommand(value: ObjectValue): DecodeResult {
  const keys = ['command', 'command_id', 'name', 'account_type', 'accounting_role', 'asset_id'];
  return hasCreateAccountFields(value, keys)
    ? { ok: true, message: value as unknown as CreateAccountCommand }
    : invalidProtocol();
}

export function validCategoryAppearance(value: ObjectValue): boolean {
  return (
    (value['icon'] === undefined ||
      value['icon'] === null ||
      (typeof value['icon'] === 'string' &&
        [
          'food',
          'home',
          'transport',
          'shopping',
          'health',
          'leisure',
          'income',
          'other',
          'groceries',
          'cafe',
          'car',
          'clothing',
          'electronics',
          'tools',
          'communication',
          'subscriptions',
          'travel',
          'family',
          'pets',
          'education',
          'payments',
          'gift',
          'charity',
          'business',
        ].includes(value['icon']))) &&
    (value['color'] === undefined ||
      value['color'] === null ||
      (typeof value['color'] === 'string' && /^#[0-9a-fA-F]{6}$/.test(value['color']))) &&
    (value['sort_order'] === undefined ||
      (typeof value['sort_order'] === 'number' &&
        Number.isSafeInteger(value['sort_order']) &&
        Math.abs(value['sort_order']) <= 1000000))
  );
}

export function categoryAppearanceBody(value: CategoryAppearanceCommand) {
  return {
    ...(value.icon === undefined ? {} : { icon: value.icon }),
    ...(value.color === undefined ? {} : { color: value.color }),
    ...(value.sort_order === undefined ? {} : { sort_order: value.sort_order }),
  };
}

function decodeCreateCategoryCommand(value: ObjectValue): DecodeResult {
  return hasExactKeys(
    value,
    ['command', 'command_id', 'name', 'direction'],
    ['parent_id', 'icon', 'color', 'sort_order'],
  ) &&
    validCategoryAppearance(value) &&
    (value['parent_id'] === undefined ||
      value['parent_id'] === null ||
      isUuid(value['parent_id'])) &&
    isUuid(value['command_id']) &&
    isName(value['name']) &&
    isCategoryDirection(value['direction'])
    ? { ok: true, message: value as unknown as CreateCategoryCommand }
    : invalidProtocol();
}

function isOpeningQuantity(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Buffer.byteLength(value) <= MAX_OPENING_QUANTITY_BYTES &&
    OPENING_QUANTITY_PATTERN.test(value)
  );
}

function isEffectiveDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isReceiptHandle(value: unknown): value is string {
  return typeof value === 'string' && RECEIPT_HANDLE_PATTERN.test(value);
}

function hasOpeningFields(
  value: ObjectValue,
  required: readonly string[],
): value is ObjectValue & OpeningCommandFields {
  return (
    hasExactKeys(value, required, ['expected_revision_id']) &&
    (value['expected_revision_id'] === undefined || isUuid(value['expected_revision_id'])) &&
    isUuid(value['command_id']) &&
    isUuid(value['account_id']) &&
    isUuid(value['asset_id']) &&
    isOpeningQuantity(value['quantity']) &&
    isEffectiveDate(value['effective_date'])
  );
}

export function decodeOpeningCommand(value: ObjectValue, commit: boolean): DecodeResult {
  const required = [
    'command',
    'command_id',
    'account_id',
    'asset_id',
    'quantity',
    'effective_date',
    ...(commit ? ['receipt_handle'] : []),
  ];
  if (!hasOpeningFields(value, required) || (commit && !isReceiptHandle(value['receipt_handle']))) {
    return invalidProtocol();
  }
  return {
    ok: true,
    message: value as unknown as PreviewOpeningCommand | CommitOpeningCommand,
  };
}

function validOperationMetadata(value: ObjectValue): boolean {
  if (!isOperationMetadata(value)) return false;
  if (value['participant_id'] != null && !isUuid(value['participant_id'])) return false;
  const fields = value['custom_fields'] as readonly { field_id: string }[] | undefined;
  if (fields && new Set(fields.map((f) => f.field_id)).size !== fields.length) return false;
  const merchant = value['merchant'];
  const comment = value['comment'];
  const tags = value['tags'];
  const ids = value['tag_ids'];
  const valid = (text: string) => !text.includes('\u0000') && !/[\p{Cs}]/u.test(text);
  return (
    (merchant == null ||
      (typeof merchant === 'string' && merchant.length <= 2000 && valid(merchant))) &&
    (comment === undefined ||
      (typeof comment === 'string' && comment.length <= 2000 && valid(comment))) &&
    (ids === undefined ||
      (Array.isArray(ids) &&
        ids.length <= 16 &&
        new Set(ids).size === ids.length &&
        ids.every((id) => typeof id === 'string' && UUID_PATTERN.test(id)))) &&
    (Array.isArray(tags) ? tags.length : 0) + (Array.isArray(ids) ? ids.length : 0) <= 16 &&
    (tags === undefined ||
      (Array.isArray(tags) &&
        tags.length <= 16 &&
        new Set(tags).size === tags.length &&
        tags.every(
          (tag) =>
            typeof tag === 'string' && tag.trim().length > 0 && tag.length <= 80 && valid(tag),
        )))
  );
}

function validTransactionItems(items: unknown): boolean {
  return (
    items === undefined ||
    (isTransactionItems(items) &&
      Array.isArray(items) &&
      Buffer.byteLength(JSON.stringify(items), 'utf8') <= 64000 &&
      items.every(
        (i) =>
          isObject(i) &&
          typeof i['name'] === 'string' &&
          i['name'].trim().length > 0 &&
          i['name'].length <= 240 &&
          isOpeningQuantity(i['amount']) &&
          !i['amount'].startsWith('-') &&
          (i['category_id'] === undefined || isUuid(i['category_id'])) &&
          (i['unit'] === undefined ||
            (typeof i['unit'] === 'string' &&
              i['unit'].trim().length > 0 &&
              i['unit'].length <= 24)) &&
          (i['quantity'] === undefined ||
            (isOpeningQuantity(i['quantity']) &&
              i['quantity'].length <= 40 &&
              i['quantity'] !== '0' &&
              !i['quantity'].startsWith('-') &&
              (i['quantity'].split('.')[1]?.length ?? 0) <= 6)) &&
          [i['unit_price'], i['discount']].every(
            (v) => v === undefined || (isOpeningQuantity(v) && !v.startsWith('-')),
          ),
      ))
  );
}

function hasTransactionFields(
  value: ObjectValue,
  required: readonly string[],
): value is ObjectValue & TransactionCommandFields {
  return (
    hasExactKeys(value, required, [
      'items',
      'merchant',
      'comment',
      'tags',
      'tag_ids',
      'custom_fields',
      'participant_id',
    ]) &&
    validTransactionItems(value['items']) &&
    validOperationMetadata(value) &&
    isUuid(value['command_id']) &&
    isCategoryDirection(value['direction']) &&
    isUuid(value['account_id']) &&
    isUuid(value['category_id']) &&
    isUuid(value['asset_id']) &&
    isOpeningQuantity(value['quantity']) &&
    value['quantity'] !== '0' &&
    !value['quantity'].startsWith('-') &&
    isEffectiveDate(value['effective_date'])
  );
}

export function decodeTransactionCommand(value: ObjectValue, commit: boolean): DecodeResult {
  const required = [
    'command',
    'command_id',
    'direction',
    'account_id',
    'category_id',
    'asset_id',
    'quantity',
    'effective_date',
    ...(commit ? ['receipt_handle'] : []),
  ];
  if (
    !hasTransactionFields(value, required) ||
    (commit && !isReceiptHandle(value['receipt_handle']))
  ) {
    return invalidProtocol();
  }
  return {
    ok: true,
    message: value as unknown as PreviewTransactionCommand | CommitTransactionCommand,
  };
}

function validTransferFee(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (isObject(value) &&
      isTransferFee(value) &&
      isUuid(value['asset_id']) &&
      isUuid(value['category_id']) &&
      isOpeningQuantity(value['quantity']) &&
      value['quantity'] !== '0' &&
      !value['quantity'].startsWith('-') &&
      typeof value['included_in_source'] === 'boolean')
  );
}

export function decodeTransferCommand(value: ObjectValue, commit: boolean): DecodeResult {
  const required = [
    'command',
    'command_id',
    'source_account_id',
    'destination_account_id',
    'source_asset_id',
    'source_quantity',
    'destination_asset_id',
    'destination_quantity',
    'effective_date',
    ...(commit ? ['receipt_handle'] : []),
  ];
  const valid =
    hasExactKeys(value, required, [
      'merchant',
      'comment',
      'tags',
      'tag_ids',
      'custom_fields',
      'participant_id',
      'fee',
    ]) &&
    validTransferFee(value['fee']) &&
    validOperationMetadata(value) &&
    isUuid(value['command_id']) &&
    isUuid(value['source_account_id']) &&
    isUuid(value['destination_account_id']) &&
    isUuid(value['source_asset_id']) &&
    isOpeningQuantity(value['source_quantity']) &&
    value['source_quantity'] !== '0' &&
    !value['source_quantity'].startsWith('-') &&
    isUuid(value['destination_asset_id']) &&
    isOpeningQuantity(value['destination_quantity']) &&
    value['destination_quantity'] !== '0' &&
    !value['destination_quantity'].startsWith('-') &&
    isEffectiveDate(value['effective_date']) &&
    (!commit || isReceiptHandle(value['receipt_handle']));
  return valid
    ? {
        ok: true,
        message: value as unknown as PreviewTransferCommand | CommitTransferCommand,
      }
    : invalidProtocol();
}

export function decodeCorrection(value: ObjectValue): DecodeResult {
  const commit = value['command'] !== 'preview-correction';
  if (
    !hasExactKeys(value, [
      'command',
      'command_id',
      'correction',
      ...(commit ? ['receipt_handle'] : []),
    ]) ||
    !isUuid(value['command_id']) ||
    (commit && !isReceiptHandle(value['receipt_handle']))
  )
    return invalidProtocol();
  const c = value['correction'];
  if (!isObject(c) || !isUuid(c['entry_id']) || !isUuid(c['expected_revision_id']))
    return invalidProtocol();
  const base = {
    entry_id: c['entry_id'],
    expected_revision_id: c['expected_revision_id'],
    action: c['action'],
  };
  let correction: ObjectValue;
  if (c['action'] === 'delete' && hasExactKeys(c, ['entry_id', 'expected_revision_id', 'action']))
    correction = base;
  else if (
    c['action'] === 'restore' &&
    hasExactKeys(c, ['entry_id', 'expected_revision_id', 'action', 'restore_revision_id']) &&
    isUuid(c['restore_revision_id'])
  )
    correction = { ...base, restore_revision_id: c['restore_revision_id'] };
  else if (c['action'] === 'edit') {
    const t = c['transaction'];
    const x = c['transfer'];
    if (
      isObject(t) &&
      hasExactKeys(c, ['entry_id', 'expected_revision_id', 'action', 'transaction']) &&
      hasExactKeys(
        t,
        ['direction', 'account_id', 'category_id', 'amount', 'effective_date'],
        ['merchant', 'comment', 'tags', 'tag_ids', 'custom_fields', 'participant_id', 'items'],
      ) &&
      isObject(t['amount']) &&
      hasExactKeys(t['amount'], ['asset_id', 'quantity'])
    ) {
      const { amount, ...fields } = t;
      const a = amount;
      const decoded = decodeTransactionCommand(
        {
          ...fields,
          command: 'preview-transaction',
          command_id: value['command_id'],
          asset_id: a['asset_id'],
          quantity: a['quantity'],
        },
        false,
      );
      if (!decoded.ok || decoded.message.command !== 'preview-transaction')
        return invalidProtocol();
      correction = { ...base, transaction: transactionApiCommand(decoded.message) };
    } else if (
      isObject(x) &&
      hasExactKeys(c, ['entry_id', 'expected_revision_id', 'action', 'transfer']) &&
      hasExactKeys(
        x,
        [
          'source_account_id',
          'destination_account_id',
          'source_amount',
          'destination_amount',
          'effective_date',
        ],
        ['merchant', 'comment', 'tags', 'tag_ids', 'custom_fields', 'participant_id', 'fee'],
      ) &&
      isObject(x['source_amount']) &&
      isObject(x['destination_amount']) &&
      hasExactKeys(x['source_amount'], ['asset_id', 'quantity']) &&
      hasExactKeys(x['destination_amount'], ['asset_id', 'quantity'])
    ) {
      const { source_amount, destination_amount, ...fields } = x;
      const a = source_amount;
      const b = destination_amount;
      const decoded = decodeTransferCommand(
        {
          ...fields,
          command: 'preview-transfer',
          command_id: value['command_id'],
          source_asset_id: a['asset_id'],
          source_quantity: a['quantity'],
          destination_asset_id: b['asset_id'],
          destination_quantity: b['quantity'],
        },
        false,
      );
      if (!decoded.ok || decoded.message.command !== 'preview-transfer') return invalidProtocol();
      correction = { ...base, transfer: transferApiCommand(decoded.message) };
    } else return invalidProtocol();
  } else return invalidProtocol();
  return { ok: true, message: { ...value, correction } as unknown as CorrectionCommand };
}

export function decodeHistory(value: ObjectValue): DecodeResult {
  return hasExactKeys(value, ['command', 'entry_id'], ['limit', 'cursor']) &&
    isUuid(value['entry_id']) &&
    (value['limit'] === undefined ||
      (isListLimit(value['limit']) && Number(value['limit']) <= 20)) &&
    (value['cursor'] === undefined ||
      (Number.isSafeInteger(value['cursor']) &&
        Number(value['cursor']) >= 1 &&
        Number(value['cursor']) <= 2147483647))
    ? { ok: true, message: value as unknown as HistoryCommand }
    : invalidProtocol();
}

function decodeOpeningProtocol(value: ObjectValue): DecodeResult | undefined {
  switch (value['command']) {
    case 'delete-debt':
    case 'list-debts':
    case 'set-debt':
    case 'create-funded-debt':
      return decodeDebt(value);
    case 'list-schedules':
    case 'set-schedule':
    case 'resolve-schedule':
      return decodeSchedule(value);
    case 'list-budgets':
    case 'get-budget-activity':
    case 'set-budget':
      return decodeBudget(value);
    case 'preview-correction':
    case 'commit-correction':
    case 'ack-correction-result':
      return decodeCorrection(value);
    case 'list-history':
      return decodeHistory(value);
    case 'get-account-balance':
      return hasExactKeys(value, ['command', 'account_id']) && isUuid(value['account_id'])
        ? { ok: true, message: value as unknown as GetAccountBalanceCommand }
        : invalidProtocol();
    case 'preview-opening':
      return decodeOpeningCommand(value, false);
    case 'commit-opening':
    case 'ack-opening-result':
      return decodeOpeningCommand(value, true);
    case 'cancel-preview':
      return hasExactKeys(value, ['command', 'receipt_handle']) &&
        isReceiptHandle(value['receipt_handle'])
        ? { ok: true, message: value as unknown as CancelPreviewCommand }
        : invalidProtocol();
    case 'preview-transaction':
      return decodeTransactionCommand(value, false);
    case 'commit-transaction':
    case 'ack-transaction-result':
      return decodeTransactionCommand(value, true);
    case 'preview-transfer':
      return decodeTransferCommand(value, false);
    case 'commit-transfer':
    case 'ack-transfer-result':
      return decodeTransferCommand(value, true);
    default:
      return undefined;
  }
}

function decodeHistoricalRate(value: ObjectValue): DecodeResult {
  const command = value['command'];
  const instant = (v: unknown) =>
    typeof v === 'string' &&
    !v.startsWith('0000-') &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString() === v;
  let valid = false;
  if (command === 'record-price-observation')
    valid =
      hasExactKeys(value, [
        'command',
        'command_id',
        'observation_id',
        'base_asset_id',
        'quote_asset_id',
        'rate',
        'observed_at',
        'source',
        'priority',
      ]) &&
      isUuid(value['command_id']) &&
      isUuid(value['observation_id']) &&
      isUuid(value['base_asset_id']) &&
      isUuid(value['quote_asset_id']) &&
      value['base_asset_id'] !== value['quote_asset_id'] &&
      typeof value['rate'] === 'string' &&
      /^(?:0|[1-9][0-9]{0,47})(?:\.[0-9]{1,30})?$/.test(value['rate']) &&
      /[1-9]/.test(value['rate']) &&
      instant(value['observed_at']) &&
      typeof value['source'] === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value['source']) &&
      Number.isInteger(value['priority']) &&
      Number(value['priority']) >= 0 &&
      Number(value['priority']) <= 1000;
  if (command === 'list-price-observations')
    valid =
      hasExactKeys(value, ['command', 'base_asset_id', 'quote_asset_id'], ['cursor', 'limit']) &&
      isUuid(value['base_asset_id']) &&
      isUuid(value['quote_asset_id']) &&
      (value['cursor'] === undefined || isUuid(value['cursor'])) &&
      (value['limit'] === undefined ||
        (isListLimit(value['limit']) && Number(value['limit']) <= 100));
  if (command === 'get-historical-rate-policy')
    valid = hasExactKeys(value, ['command', 'asset_id']) && isUuid(value['asset_id']);
  if (command === 'set-historical-rate-policy')
    valid =
      hasExactKeys(value, [
        'command',
        'command_id',
        'asset_id',
        'expected_version',
        'max_age_seconds',
      ]) &&
      isUuid(value['command_id']) &&
      isUuid(value['asset_id']) &&
      Number.isSafeInteger(value['expected_version']) &&
      Number(value['expected_version']) >= 1 &&
      (value['max_age_seconds'] === null ||
        (Number.isInteger(value['max_age_seconds']) &&
          Number(value['max_age_seconds']) >= 1 &&
          Number(value['max_age_seconds']) <= 604800));
  if (command === 'calculate-historical-valuation')
    valid =
      hasExactKeys(value, [
        'command',
        'target_asset_id',
        'at',
        'effective_date',
        'timezone',
        'positions',
      ]) &&
      isUuid(value['target_asset_id']) &&
      (value['at'] !== null
        ? instant(value['at']) && value['effective_date'] === null && value['timezone'] === null
        : typeof value['effective_date'] === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(value['effective_date']) &&
          typeof value['timezone'] === 'string' &&
          value['timezone'].length > 0 &&
          value['timezone'].length <= 100) &&
      Array.isArray(value['positions']) &&
      value['positions'].length >= 1 &&
      value['positions'].length <= 100 &&
      value['positions'].every(
        (p) =>
          isObject(p) &&
          hasExactKeys(p, ['asset_id', 'quantity']) &&
          isUuid(p['asset_id']) &&
          typeof p['quantity'] === 'string' &&
          p['quantity'].length <= 110 &&
          /^(?:0|-?(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9]))$/.test(p['quantity']),
      );
  return valid
    ? { ok: true, message: value as unknown as HistoricalRateCommand }
    : invalidProtocol();
}

export function decodePersonalSetup(value: ObjectValue): DecodeResult {
  if (value['command'] === 'get-account-editability')
    return hasExactKeys(value, ['command', 'account_id']) && isUuid(value['account_id'])
      ? { ok: true, message: value as unknown as AccountLifecycleCommand }
      : invalidProtocol();
  if (value['command'] === 'delete-unused-account')
    return hasExactKeys(value, ['command', 'command_id', 'account_id', 'expected_version']) &&
      isUuid(value['account_id']) &&
      isUuid(value['command_id']) &&
      Number.isSafeInteger(value['expected_version']) &&
      Number(value['expected_version']) >= 1
      ? { ok: true, message: value as unknown as AccountLifecycleCommand }
      : invalidProtocol();
  if (
    [
      'record-price-observation',
      'list-price-observations',
      'get-historical-rate-policy',
      'set-historical-rate-policy',
      'calculate-historical-valuation',
    ].includes(String(value['command']))
  )
    return decodeHistoricalRate(value);
  if (value['command'] === 'set-asset-rate') {
    if (
      !hasExactKeys(value, [
        'command',
        'command_id',
        'asset_id',
        'expected_version',
        'source',
        'quote_asset_id',
        'rate',
      ]) ||
      !isUuid(value['command_id']) ||
      !isUuid(value['asset_id']) ||
      !isUuid(value['quote_asset_id']) ||
      !Number.isSafeInteger(value['expected_version']) ||
      Number(value['expected_version']) < 1 ||
      !['automatic', 'frankfurter', 'google', 'coinbase', 'manual'].includes(
        String(value['source']),
      ) ||
      !(
        value['rate'] === null ||
        (typeof value['rate'] === 'string' &&
          /^(?:0|[1-9][0-9]{0,47})(?:\.[0-9]{1,30})?$/.test(value['rate']))
      )
    )
      return invalidProtocol();
    return { ok: true, message: value as unknown as AssetRateCommand };
  }

  if (
    [
      'create-wallet-account',
      'list-service-providers',
      'get-custom-service-provider',
      'set-custom-service-provider',
      'list-services',
      'list-wallets',
      'list-wallet-references',
      'get-service',
      'get-wallet',
      'get-wallet-reference',
      'set-service',
      'set-wallet',
      'set-wallet-reference',
      'get-household',
      'get-account-owners',
      'get-wallet-owners',
      'set-person',
      'set-transaction-field',
      'set-account-owners',
      'set-wallet-owners',
      'set-account-wallet',
    ].includes(String(value['command']))
  ) {
    const message = decodeStructure(value);
    return message ? { ok: true, message } : invalidProtocol();
  }
  const command = value['command'];
  if (command === 'get-category' || command === 'get-tag')
    return hasExactKeys(value, ['command', 'resource_id']) && isUuid(value['resource_id'])
      ? { ok: true, message: value as unknown as GetReferenceCommand }
      : invalidProtocol();
  if (command === 'set-category' || command === 'set-tag')
    return hasExactKeys(
      value,
      ['command', 'command_id', 'resource_id', 'expected_version', 'archived'],
      ['name', ...(command === 'set-category' ? ['parent_id', 'icon', 'color', 'sort_order'] : [])],
    ) &&
      validCategoryAppearance(value) &&
      (value['parent_id'] === undefined ||
        value['parent_id'] === null ||
        isUuid(value['parent_id'])) &&
      isUuid(value['command_id']) &&
      isUuid(value['resource_id']) &&
      Number.isSafeInteger(value['expected_version']) &&
      Number(value['expected_version']) >= 1 &&
      (value['name'] === undefined || isName(value['name'])) &&
      typeof value['archived'] === 'boolean'
      ? { ok: true, message: value as unknown as ReferenceCommand }
      : invalidProtocol();
  if (command === 'list-entry-choices') {
    return hasExactKeys(value, ['command', 'kind'], ['search', 'cursor', 'limit']) &&
      ['tag', 'expense', 'income'].includes(String(value['kind'])) &&
      (value['search'] === undefined ||
        (typeof value['search'] === 'string' && value['search'].length <= 120)) &&
      (value['cursor'] === undefined || isUuid(value['cursor'])) &&
      (value['limit'] === undefined || isListLimit(value['limit']))
      ? { ok: true, message: value as unknown as EntryChoicesCommand }
      : invalidProtocol();
  }
  if (command === 'set-account-organization') {
    const validText = (text: unknown) =>
      typeof text === 'string' &&
      text.trim().length > 0 &&
      text.length <= 80 &&
      !text.includes('\u0000') &&
      !/[\p{Cs}]/u.test(text);
    return hasExactKeys(
      value,
      ['command', 'command_id', 'account_id', 'expected_version', 'name', 'group_name', 'favorite'],
      ['account_group', 'comment', 'wallet_id', 'service_id', 'asset_id', 'asset'],
    ) &&
      (value['comment'] == null ||
        (typeof value['comment'] === 'string' &&
          value['comment'].length <= 2000 &&
          !value['comment'].includes('\u0000') &&
          !/[\p{Cs}]/u.test(value['comment']))) &&
      (value['account_group'] === undefined || isAccountGroup(value['account_group'])) &&
      (value['service_id'] == null || isUuid(value['service_id'])) &&
      !(value['service_id'] && value['wallet_id']) &&
      (value['wallet_id'] === undefined ||
        value['wallet_id'] === null ||
        isUuid(value['wallet_id'])) &&
      (value['asset_id'] === undefined || isUuid(value['asset_id'])) &&
      (value['asset'] === undefined || validAssetSelection(value['asset'])) &&
      !(value['asset'] !== undefined && value['asset_id'] !== undefined) &&
      isUuid(value['command_id']) &&
      isUuid(value['account_id']) &&
      Number.isSafeInteger(value['expected_version']) &&
      Number(value['expected_version']) >= 1 &&
      validText(value['name']) &&
      (value['group_name'] === null || validText(value['group_name'])) &&
      typeof value['favorite'] === 'boolean'
      ? { ok: true, message: value as unknown as AccountOrganizationCommand }
      : invalidProtocol();
  }
  const label = command === 'set-asset-presentation';
  if (
    !hasExactKeys(value, [
      'command',
      'command_id',
      'expected_version',
      ...(label ? ['asset_id', 'display_name', 'short_designation'] : ['account_id', 'archived']),
    ]) ||
    !isUuid(value['command_id']) ||
    !isUuid(value[label ? 'asset_id' : 'account_id']) ||
    !Number.isSafeInteger(value['expected_version']) ||
    Number(value['expected_version']) < 1
  )
    return invalidProtocol();
  if (label) {
    for (const [key, bound] of [
      ['display_name', 120],
      ['short_designation', 24],
    ] as const) {
      const text = value[key];
      if (
        text !== null &&
        (typeof text !== 'string' || text.trim().length === 0 || [...text].length > bound)
      )
        return invalidProtocol();
    }
  } else if (typeof value['archived'] !== 'boolean') return invalidProtocol();
  return { ok: true, message: value as unknown as AssetPresentationCommand | ArchiveCommand };
}

export function decodeDebt(value: ObjectValue): DecodeResult {
  if (value['command'] === 'delete-debt') {
    return hasExactKeys(value, [
      'command',
      'debt_id',
      'command_id',
      'expected_version',
      'expected_ledger_version',
    ]) &&
      isUuid(value['debt_id']) &&
      isUuid(value['command_id']) &&
      Number.isSafeInteger(value['expected_version']) &&
      Number(value['expected_version']) >= 1 &&
      typeof value['expected_ledger_version'] === 'string' &&
      /^(?:0|[1-9][0-9]{0,18})$/.test(value['expected_ledger_version'])
      ? { ok: true, message: value as unknown as DebtDeleteCommand }
      : invalidProtocol();
  }

  if (value['command'] === 'create-funded-debt') {
    const { funding, ...metadata } = value;
    if (
      value['expected_version'] !== 0 ||
      value['account_id'] !== null ||
      !isObject(funding) ||
      !hasExactKeys(funding, ['money_account_id', 'quantity', 'effective_date']) ||
      !isUuid(funding['money_account_id']) ||
      !isOpeningQuantity(funding['quantity']) ||
      funding['quantity'].startsWith('-') ||
      !/[1-9]/.test(funding['quantity']) ||
      typeof funding['effective_date'] !== 'string' ||
      !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(funding['effective_date']) ||
      !decodeDebt({ ...metadata, command: 'set-debt' }).ok
    )
      return invalidProtocol();
    return { ok: true, message: value as unknown as DebtCreateCommand };
  }
  if (value['command'] === 'list-debts' && hasExactKeys(value, ['command']))
    return { ok: true, message: value as unknown as DebtListCommand };
  if (
    value['command'] === 'set-debt' &&
    hasExactKeys(value, [
      'command',
      'debt_id',
      'command_id',
      'expected_version',
      'direction',
      'counterparty',
      'due_date',
      'note',
      'account_id',
      'asset_id',
    ]) &&
    ['debt_id', 'command_id', 'asset_id'].every((k) => isUuid(value[k])) &&
    (value['account_id'] === null || isUuid(value['account_id'])) &&
    Number.isSafeInteger(value['expected_version']) &&
    Number(value['expected_version']) >= 0 &&
    ['lent', 'borrowed'].includes(String(value['direction'])) &&
    typeof value['counterparty'] === 'string' &&
    value['counterparty'].trim().length > 0 &&
    [...value['counterparty']].length <= 80 &&
    typeof value['note'] === 'string' &&
    [...value['note']].length <= 2000 &&
    (value['due_date'] === null ||
      (typeof value['due_date'] === 'string' &&
        /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value['due_date'])))
  )
    return { ok: true, message: value as unknown as DebtSetCommand };
  return invalidProtocol();
}

export function decodeSchedule(value: ObjectValue): DecodeResult {
  if (
    value['command'] === 'list-schedules' &&
    hasExactKeys(value, ['command', 'month'], ['cursor', 'active_only', 'view']) &&
    (value['view'] === undefined ||
      (typeof value['view'] === 'string' &&
        ['month', 'overdue', 'management'].includes(value['view']))) &&
    (value['active_only'] === undefined || typeof value['active_only'] === 'boolean') &&
    typeof value['month'] === 'string' &&
    /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value['month']) &&
    (value['cursor'] === undefined || isUuid(value['cursor']))
  )
    return { ok: true, message: value as unknown as ScheduleListCommand };
  if (
    !isUuid(value['schedule_id']) ||
    !isUuid(value['command_id']) ||
    !Number.isSafeInteger(value['expected_version']) ||
    Number(value['expected_version']) < 0
  )
    return invalidProtocol();
  if (
    value['command'] === 'resolve-schedule' &&
    hasExactKeys(value, [
      'command',
      'schedule_id',
      'command_id',
      'expected_version',
      'date',
      'action',
    ]) &&
    Number(value['expected_version']) > 0 &&
    isEffectiveDate(value['date']) &&
    ['post', 'skip'].includes(String(value['action']))
  )
    return { ok: true, message: value as unknown as ScheduleResolveCommand };
  if (
    value['command'] !== 'set-schedule' ||
    !hasExactKeys(
      value,
      ['command', 'schedule_id', 'command_id', 'expected_version', 'mode', 'archived'],
      ['transaction', 'frequency', 'end_date', 'replaces_schedule_id', 'expected_replaced_version'],
    ) ||
    typeof value['archived'] !== 'boolean' ||
    !['automatic', 'confirmation'].includes(String(value['mode'])) ||
    (value['frequency'] !== undefined &&
      (typeof value['frequency'] !== 'string' ||
        !['once', 'daily', 'weekly', 'monthly', 'yearly'].includes(value['frequency']))) ||
    (value['end_date'] !== undefined &&
      value['end_date'] !== null &&
      !isEffectiveDate(value['end_date']))
  )
    return invalidProtocol();
  const replacing = value['replaces_schedule_id'] !== undefined;
  if (
    replacing !== (value['expected_replaced_version'] !== undefined) ||
    (replacing &&
      (!isUuid(value['replaces_schedule_id']) ||
        value['replaces_schedule_id'] === value['schedule_id'] ||
        value['expected_version'] !== 0 ||
        typeof value['expected_replaced_version'] !== 'number' ||
        !Number.isSafeInteger(value['expected_replaced_version']) ||
        value['expected_replaced_version'] < 1))
  )
    return invalidProtocol();
  const tx = value['transaction'];
  if (isObject(tx) && 'source_account_id' in tx) {
    if (
      !hasExactKeys(
        tx,
        [
          'source_account_id',
          'destination_account_id',
          'source_amount',
          'destination_amount',
          'effective_date',
        ],
        ['merchant', 'comment', 'tags', 'tag_ids', 'participant_id', 'custom_fields', 'fee'],
      ) ||
      !isObject(tx['source_amount']) ||
      !isObject(tx['destination_amount']) ||
      !hasExactKeys(tx['source_amount'], ['asset_id', 'quantity']) ||
      !hasExactKeys(tx['destination_amount'], ['asset_id', 'quantity'])
    )
      return invalidProtocol();
    const fields = { ...tx };
    delete fields['source_amount'];
    delete fields['destination_amount'];
    if (
      !decodeTransferCommand(
        {
          ...fields,
          command: 'preview-transfer',
          command_id: value['command_id'],
          source_asset_id: tx['source_amount']['asset_id'],
          source_quantity: tx['source_amount']['quantity'],
          destination_asset_id: tx['destination_amount']['asset_id'],
          destination_quantity: tx['destination_amount']['quantity'],
        },
        false,
      ).ok
    )
      return invalidProtocol();
  } else if (tx !== undefined) {
    if (
      !isObject(tx) ||
      !isObject(tx['amount']) ||
      !hasExactKeys(tx['amount'], ['asset_id', 'quantity'])
    )
      return invalidProtocol();
    const fields = { ...tx };
    delete fields['amount'];
    if (
      !hasTransactionFields(
        {
          ...fields,
          command_id: value['command_id'],
          asset_id: tx['amount']['asset_id'],
          quantity: tx['amount']['quantity'],
        },
        [
          'command_id',
          'direction',
          'account_id',
          'category_id',
          'asset_id',
          'quantity',
          'effective_date',
        ],
      ) ||
      tx['items'] !== undefined
    )
      return invalidProtocol();
  }
  if (Number(value['expected_version']) === 0 && (!tx || !value['frequency'] || value['archived']))
    return invalidProtocol();
  return { ok: true, message: value as unknown as ScheduleSetCommand };
}

export function decodeBudget(value: ObjectValue): DecodeResult {
  const command = value['command'];
  const month = (v: unknown) => typeof v === 'string' && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(v);
  if (
    command === 'list-budgets' &&
    hasExactKeys(value, ['command', 'month']) &&
    month(value['month'])
  )
    return { ok: true, message: value as unknown as BudgetListCommand };
  if (
    command === 'get-budget-activity' &&
    hasExactKeys(value, ['command', 'budget_id'], ['cursor', 'ledger_version']) &&
    isUuid(value['budget_id']) &&
    (value['cursor'] === undefined || isUuid(value['cursor'])) &&
    (value['ledger_version'] === undefined ||
      (typeof value['ledger_version'] === 'string' && /^[0-9]+$/.test(value['ledger_version'])))
  )
    return { ok: true, message: value as unknown as BudgetActivityCommand };
  if (
    command === 'set-budget' &&
    hasExactKeys(value, [
      'command',
      'budget_id',
      'command_id',
      'month',
      'category_id',
      'asset_id',
      'expected_version',
      'limit',
      'archived',
    ]) &&
    ['budget_id', 'command_id', 'category_id', 'asset_id'].every((k) => isUuid(value[k])) &&
    month(value['month']) &&
    Number.isSafeInteger(value['expected_version']) &&
    Number(value['expected_version']) >= 0 &&
    isOpeningQuantity(value['limit']) &&
    typeof value['archived'] === 'boolean'
  )
    return { ok: true, message: value as unknown as BudgetSetCommand };
  return invalidProtocol();
}

export function decodeProperty(value: ObjectValue): DecodeResult {
  switch (value['command']) {
    case 'list-property-objects':
      return hasExactKeys(value, ['command'])
        ? { ok: true, message: { command: 'list-property-objects' } }
        : invalidProtocol();
    case 'get-property-owners':
      return hasExactKeys(value, ['command', 'object_id']) && isUuid(value['object_id'])
        ? { ok: true, message: { command: 'get-property-owners', object_id: value['object_id'] } }
        : invalidProtocol();
    case 'list-property-valuations':
      return hasExactKeys(value, ['command', 'object_id'], ['cursor', 'limit']) &&
        isUuid(value['object_id']) &&
        (value['cursor'] === undefined || isEffectiveDate(value['cursor'])) &&
        (value['limit'] === undefined ||
          (Number.isInteger(value['limit']) &&
            Number(value['limit']) >= 1 &&
            Number(value['limit']) <= 100))
        ? { ok: true, message: value as unknown as PropertyCommand }
        : invalidProtocol();
    case 'create-property-object':
    case 'set-property-owners':
    case 'set-property-valuation':
      return hasExactKeys(value, ['command', 'object_id', 'command_id', 'body']) &&
        isUuid(value['object_id']) &&
        isUuid(value['command_id']) &&
        (value['command'] === 'create-property-object'
          ? isCreatePropertyObject(value['body'])
          : value['command'] === 'set-property-valuation'
            ? isSetPropertyValuation(value['body'])
            : isSetPropertyOwners(value['body']))
        ? { ok: true, message: value as unknown as PropertyCommand }
        : invalidProtocol();
    default:
      return invalidProtocol();
  }
}

function decodeAccountProtocol(value: ObjectValue): DecodeResult {
  switch (value['command']) {
    case 'list-property-objects':
    case 'list-property-valuations':
    case 'create-property-object':
    case 'set-property-owners':
    case 'set-property-valuation':
    case 'get-property-owners':
      return decodeProperty(value);
    case 'create-wallet-account':
    case 'list-service-providers':
    case 'get-custom-service-provider':
    case 'set-custom-service-provider':
    case 'list-services':
    case 'list-wallets':
    case 'list-wallet-references':
    case 'get-service':
    case 'get-wallet':
    case 'get-wallet-reference':
    case 'set-service':
    case 'set-wallet':
    case 'set-wallet-reference':
    case 'get-household':
    case 'get-account-owners':
    case 'get-wallet-owners':
    case 'set-person':
    case 'set-transaction-field':
    case 'set-account-owners':
    case 'set-wallet-owners':
    case 'set-account-wallet':
      return decodePersonalSetup(value);
    case 'list-entry-choices':
      return decodePersonalSetup(value);
    case 'record-price-observation':
    case 'list-price-observations':
    case 'get-historical-rate-policy':
    case 'set-historical-rate-policy':
    case 'calculate-historical-valuation':
      return decodeHistoricalRate(value);
    case 'set-asset-rate':
    case 'set-asset-presentation':
    case 'set-account-archived':
    case 'get-account-editability':
    case 'delete-unused-account':
    case 'set-account-organization':
    case 'get-category':
    case 'get-tag':
    case 'set-category':
    case 'set-tag':
      return decodePersonalSetup(value);
    case 'get-currency-catalog':
    case 'status':
    case 'stop':
      return hasExactKeys(value, ['command'])
        ? {
            ok: true,
            message: value as unknown as StatusCommand | StopCommand | CurrencyCatalogCommand,
          }
        : invalidProtocol();
    case 'list-journal':
      return decodeJournalCommand(value);
    case 'get-report-analysis':
    case 'get-report-tag-expenses':
    case 'get-report-operations':
    case 'get-account-group-summary':
    case 'get-valuation':
    case 'get-period-report':
    case 'export-journal':
      return decodeReportCommand(value);
    case 'list-assets':
    case 'list-accounts':
    case 'list-categories':
    case 'list-tags':
      return decodeListCommand(value);
    case 'list-transactions':
    case 'list-transfers':
      return decodeListCommand(value, true);
    case 'get-overview':
      return hasExactKeys(value, ['command'], ['limit']) &&
        (value['limit'] === undefined || isListLimit(value['limit']))
        ? { ok: true, message: value as unknown as GetOverviewCommand }
        : invalidProtocol();
    case 'get-account':
      return hasExactKeys(value, ['command', 'account_id']) && isUuid(value['account_id'])
        ? { ok: true, message: value as unknown as GetAccountCommand }
        : invalidProtocol();
    case 'create-account':
      return decodeCreateCommand(value);
    case 'create-category':
      return decodeCreateCategoryCommand(value);
    default:
      return invalidProtocol('unknown_command');
  }
}

function importDecision(value: unknown): value is Readonly<Record<string, unknown>> | null {
  if (value === null) return true;
  if (
    !isObject(value) ||
    typeof value['kind'] !== 'string' ||
    typeof value['confirm_warnings'] !== 'boolean'
  )
    return false;
  const kind = value['kind'];
  const common = ['kind', 'confirm_warnings'];
  if (kind === 'existing_asset' || kind === 'existing_category' || kind === 'existing_tag')
    return hasExactKeys(value, [...common, 'id']) && isUuid(value['id']);
  if (kind === 'new_tag')
    return (
      hasExactKeys(value, [...common, 'name']) &&
      typeof value['name'] === 'string' &&
      value['name'].trim().length > 0 &&
      [...value['name']].length <= 160
    );
  if (kind === 'new_category')
    return hasExactKeys(value, [...common, 'name']) && isName(value['name']);
  if (kind === 'new_asset') {
    const definition = value['definition'];
    return (
      hasExactKeys(value, [...common, 'definition']) &&
      isObject(definition) &&
      hasExactKeys(definition, [
        'code',
        'kind',
        'decimalPlaces',
        'displayPrecision',
        'network',
        'contractAddress',
      ]) &&
      typeof definition['code'] === 'string' &&
      /^[A-Z][A-Z0-9]{2,11}$/.test(definition['code']) &&
      ['fiat', 'crypto'].includes(String(definition['kind'])) &&
      Number.isInteger(definition['decimalPlaces']) &&
      Number(definition['decimalPlaces']) >= 0 &&
      Number(definition['decimalPlaces']) <= 30 &&
      Number.isInteger(definition['displayPrecision']) &&
      Number(definition['displayPrecision']) >= 0 &&
      Number(definition['displayPrecision']) <= 30 &&
      (definition['network'] === null ||
        (typeof definition['network'] === 'string' && definition['network'].length <= 64)) &&
      (definition['contractAddress'] === null ||
        (typeof definition['contractAddress'] === 'string' &&
          definition['contractAddress'].length <= 128))
    );
  }
  if (kind !== 'new_account' && kind !== 'existing_account') return false;
  const opening = value['opening'];
  if (
    !isObject(opening) ||
    !(
      (opening['mode'] === 'none' && hasExactKeys(opening, ['mode'])) ||
      (opening['mode'] === 'amount' &&
        hasExactKeys(opening, ['mode', 'quantity', 'effective_date']) &&
        typeof opening['quantity'] === 'string' &&
        opening['quantity'].length <= 110 &&
        OPENING_QUANTITY_PATTERN.test(opening['quantity']) &&
        typeof opening['effective_date'] === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(opening['effective_date']))
    )
  )
    return false;
  return kind === 'existing_account'
    ? hasExactKeys(value, [...common, 'id', 'opening']) && isUuid(value['id'])
    : hasExactKeys(value, [...common, 'name', 'role', 'opening']) &&
        isName(value['name']) &&
        (value['role'] === 'asset' || value['role'] === 'liability');
}

function decodeImport(value: ObjectValue): DecodeResult | null {
  const command = value['command'];
  if (command === 'list-imports')
    return hasExactKeys(value, ['command'])
      ? { ok: true, message: { command } }
      : invalidProtocol();
  if (command === 'create-import')
    return hasExactKeys(value, ['command', 'command_id']) && isUuid(value['command_id'])
      ? { ok: true, message: { command, command_id: value['command_id'] } }
      : invalidProtocol();
  if (
    ![
      'preview-import',
      'commit-import',
      'ack-import-result',
      'get-import',
      'import-candidates',
      'import-proposals',
      'append-import',
      'finalize-import',
      'cancel-import',
      'fail-import',
      'revise-import',
    ].includes(String(command))
  )
    return null;
  const draft_id = value['draft_id'];
  if (!isUuid(draft_id)) return invalidProtocol();
  if (command === 'get-import')
    return hasExactKeys(value, ['command', 'draft_id'])
      ? { ok: true, message: { command, draft_id } }
      : invalidProtocol();
  const offset = value['offset'];
  if (command === 'import-candidates' || command === 'import-proposals')
    return hasExactKeys(value, ['command', 'draft_id', 'offset']) &&
      typeof offset === 'number' &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      offset <= 100000
      ? { ok: true, message: { command, draft_id, offset } }
      : invalidProtocol();
  const command_id = value['command_id'],
    etag = value['etag'];
  if (
    !isUuid(command_id) ||
    typeof etag !== 'string' ||
    !/^"import-[0-9a-f-]{36}-[1-9][0-9]{0,9}"$/.test(etag) ||
    !etag.startsWith(`"import-${draft_id}-`)
  )
    return invalidProtocol();
  const keys = ['command', 'draft_id', 'command_id', 'etag'];
  if (
    command === 'preview-import' ||
    command === 'commit-import' ||
    command === 'ack-import-result'
  ) {
    const deadline = value['promotion_deadline'];
    const extra = deadline === undefined ? [] : ['promotion_deadline'];
    if (deadline !== undefined && (typeof deadline !== 'number' || !Number.isSafeInteger(deadline)))
      return invalidProtocol();
    const common = {
      draft_id,
      command_id,
      etag,
      ...(deadline === undefined ? {} : { promotion_deadline: deadline }),
    };
    if (command === 'preview-import')
      return hasExactKeys(value, [...keys, 'offset', ...extra]) &&
        typeof offset === 'number' &&
        Number.isSafeInteger(offset) &&
        offset >= 0 &&
        offset <= 100000
        ? { ok: true, message: { command, ...common, offset } }
        : invalidProtocol();
    return hasExactKeys(value, [...keys, 'receipt_handle', ...extra]) &&
      isReceiptHandle(value['receipt_handle'])
      ? { ok: true, message: { command, ...common, receipt_handle: value['receipt_handle'] } }
      : invalidProtocol();
  }

  if (command === 'append-import')
    return hasExactKeys(value, [...keys, 'offset']) &&
      typeof offset === 'number' &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      offset < 100000
      ? { ok: true, message: { command, draft_id, command_id, etag, offset } }
      : invalidProtocol();
  if (command === 'revise-import') {
    const proposal_id = value['proposal_id'],
      decision = value['decision'];
    return hasExactKeys(value, [...keys, 'proposal_id', 'decision']) &&
      isUuid(proposal_id) &&
      importDecision(decision)
      ? { ok: true, message: { command, draft_id, command_id, etag, proposal_id, decision } }
      : invalidProtocol();
  }
  return (command === 'finalize-import' ||
    command === 'cancel-import' ||
    command === 'fail-import') &&
    hasExactKeys(value, keys)
    ? { ok: true, message: { command, draft_id, command_id, etag } }
    : invalidProtocol();
}

export function decodeProtocol(input: Buffer): DecodeResult {
  const value = parseJsonLine(input, MAX_PROTOCOL_BYTES);
  if (!isObject(value) || typeof value['command'] !== 'string') return invalidProtocol();
  if (
    input.byteLength > LEGACY_PROTOCOL_BYTES &&
    ![
      'preview-transaction',
      'commit-transaction',
      'ack-transaction-result',
      'preview-correction',
      'commit-correction',
      'ack-correction-result',
    ].includes(value['command'])
  )
    return invalidProtocol();
  if (value['command'] === 'source-analysis' || value['command'] === 'source-candidates') {
    const candidates = value['command'] === 'source-candidates';
    if (
      !hasExactKeys(value, [
        'command',
        'offset',
        'limit',
        ...(candidates ? ['file_handle'] : []),
      ]) ||
      !Number.isSafeInteger(value['offset']) ||
      Number(value['offset']) < 0 ||
      !isListLimit(value['limit']) ||
      (candidates &&
        (typeof value['file_handle'] !== 'string' ||
          !/^f(?:[1-9]|1[0-6])$/.test(value['file_handle'])))
    )
      return invalidProtocol();
    return { ok: true, message: value as unknown as SourcePageCommand };
  }
  return decodeImport(value) ?? decodeOpeningProtocol(value) ?? decodeAccountProtocol(value);
}

export function transactionApiCommand(
  message: TransactionCommandFields,
): Readonly<Record<string, unknown>> {
  return {
    ...(message.items === undefined ? {} : { items: message.items }),
    ...(message.merchant === undefined ? {} : { merchant: message.merchant }),
    ...(message.comment === undefined ? {} : { comment: message.comment }),
    ...(message.tags === undefined ? {} : { tags: message.tags }),
    ...(message.tag_ids === undefined ? {} : { tag_ids: message.tag_ids }),
    ...(message.participant_id === undefined ? {} : { participant_id: message.participant_id }),
    ...(message.custom_fields === undefined ? {} : { custom_fields: message.custom_fields }),
    direction: message.direction,
    account_id: message.account_id,
    category_id: message.category_id,
    amount: { asset_id: message.asset_id, quantity: message.quantity },
    effective_date: message.effective_date,
  };
}

export function transferApiCommand(
  message: TransferCommandFields,
): Readonly<Record<string, unknown>> {
  return {
    ...(message.fee === undefined ? {} : { fee: message.fee }),
    ...(message.merchant === undefined ? {} : { merchant: message.merchant }),
    ...(message.comment === undefined ? {} : { comment: message.comment }),
    ...(message.tags === undefined ? {} : { tags: message.tags }),
    ...(message.tag_ids === undefined ? {} : { tag_ids: message.tag_ids }),
    ...(message.participant_id === undefined ? {} : { participant_id: message.participant_id }),
    ...(message.custom_fields === undefined ? {} : { custom_fields: message.custom_fields }),
    source_account_id: message.source_account_id,
    destination_account_id: message.destination_account_id,
    source_amount: { asset_id: message.source_asset_id, quantity: message.source_quantity },
    destination_amount: {
      asset_id: message.destination_asset_id,
      quantity: message.destination_quantity,
    },
    effective_date: message.effective_date,
  };
}
