import type { PersonalAccessTokenMetadata } from '../access/personal-access-tokens.js';
import type { SpaceView } from '../access/spaces.js';
import type { AccountView } from '../ledger/accounts.js';
import type { CategoryView } from '../ledger/categories.js';
import type { AccountBalance, AccountOpeningCommand, OpeningPreview } from '../ledger/openings.js';
import type {
  CurrentTransaction,
  TransactionCommand,
  TransactionPreview,
} from '../ledger/transactions.js';
import type { CurrentTransfer, TransferCommand, TransferPreview } from '../ledger/transfers.js';
import type { FinancialOverview } from '../reporting/overview.js';

export function spaceBody(space: SpaceView) {
  return {
    id: space.id,
    name: space.name,
    timezone: space.timezone,
    default_locale: space.defaultLocale,
    base_asset: {
      id: space.baseAsset.id,
      display_name: space.baseAsset.displayName ?? null,
      short_designation: space.baseAsset.shortDesignation ?? null,
      presentation_version: space.baseAsset.presentationVersion ?? 1,
      code: space.baseAsset.code,
      kind: space.baseAsset.kind,
      decimal_places: space.baseAsset.decimalPlaces,
      display_precision: space.baseAsset.displayPrecision,
      network: space.baseAsset.network,
      contract_address: space.baseAsset.contractAddress,
    },
    created_at: space.createdAt.toISOString(),
    updated_at: space.updatedAt.toISOString(),
  };
}

export function accountBody(account: AccountView) {
  return {
    archived: account.archived ?? false,
    group_name: account.groupName ?? null,
    comment: account.comment ?? null,
    account_group:
      account.accountGroup ?? (account.accountingRole === 'liability' ? 'liabilities' : 'money'),
    wallet_id: account.walletId ?? null,
    service_id: account.serviceId ?? null,
    icon_url: account.iconUrl ?? null,
    favorite: account.favorite ?? false,
    id: account.id,
    name: account.name,
    account_type: account.accountType,
    accounting_role: account.accountingRole,
    normal_balance: account.normalBalance,
    posting_sign_convention: account.postingSignConvention,
    asset_policy: {
      kind: account.assetPolicy.kind,
      asset: {
        id: account.assetPolicy.asset.id,
        display_name: account.assetPolicy.asset.displayName ?? null,
        short_designation: account.assetPolicy.asset.shortDesignation ?? null,
        presentation_version: account.assetPolicy.asset.presentationVersion ?? 1,
        code: account.assetPolicy.asset.code,
        kind: account.assetPolicy.asset.kind,
        decimal_places: account.assetPolicy.asset.decimalPlaces,
        display_precision: account.assetPolicy.asset.displayPrecision,
        network: account.assetPolicy.asset.network,
        contract_address: account.assetPolicy.asset.contractAddress,
      },
    },
    version: account.version,
  };
}

export function openingCommandBody(command: AccountOpeningCommand) {
  return {
    ...(command.expectedRevisionId ? { expected_revision_id: command.expectedRevisionId } : {}),
    amount: { asset_id: command.amount.assetId, quantity: command.amount.quantity },
    effective_date: command.effectiveDate,
  };
}

export function categoryBody(category: CategoryView) {
  return {
    icon: category.icon ?? null,
    color: category.color ?? null,
    sort_order: category.sort_order ?? 0,
    ...(category.archived === undefined ? {} : { archived: category.archived }),
    parent_id: category.parent_id ?? null,
    ...(category.depth === undefined ? {} : { depth: category.depth }),
    ...(category.has_children === undefined ? {} : { has_children: category.has_children }),
    ...(category.path === undefined ? {} : { path: category.path }),
    id: category.id,
    name: category.name,
    direction: category.direction,
    version: category.version,
  };
}

export function transactionCommandBody(command: TransactionCommand) {
  return {
    ...(command.items === undefined ? {} : { items: command.items }),
    ...(command.merchant === undefined ? {} : { merchant: command.merchant }),
    ...(command.comment === undefined ? {} : { comment: command.comment }),
    ...(command.tags === undefined ? {} : { tags: command.tags }),
    ...(command.tagIds === undefined ? {} : { tag_ids: command.tagIds }),
    ...(command.participantId === undefined ? {} : { participant_id: command.participantId }),
    ...(command.customFields === undefined ? {} : { custom_fields: command.customFields }),
    direction: command.direction,
    account_id: command.accountId,
    category_id: command.categoryId,
    amount: { asset_id: command.amount.assetId, quantity: command.amount.quantity },
    effective_date: command.effectiveDate,
  };
}

export function transactionPreviewBody(preview: TransactionPreview) {
  return {
    command: transactionCommandBody(preview.command),
    account: { id: preview.account.id, accounting_role: preview.account.accountingRole },
    category: categoryBody(preview.category),
    consequences: preview.consequences.map((consequence) =>
      consequence.leg === 'account'
        ? {
            leg: consequence.leg,
            account_id: consequence.accountId,
            quantity: consequence.quantity,
          }
        : {
            leg: consequence.leg,
            category_id: consequence.categoryId,
            quantity: consequence.quantity,
          },
    ),
    projected_balance: {
      quantity: preview.projectedBalance.quantity,
      natural_quantity: preview.projectedBalance.naturalQuantity,
    },
    receipt: preview.receipt,
    receipt_expires_at: preview.receiptExpiresAt.toISOString(),
  };
}

export function currentTransactionBody(transaction: CurrentTransaction) {
  return {
    items: transaction.items ?? [],
    merchant: transaction.merchant ?? null,
    comment: transaction.comment,
    id: transaction.id,
    revision_id: transaction.revisionId,
    kind: transaction.kind,
    effective_date: transaction.effectiveDate,
    account_id: transaction.accountId,
    category: categoryBody(transaction.category),
    asset: {
      id: transaction.asset.id,
      display_name: transaction.asset.displayName ?? null,
      short_designation: transaction.asset.shortDesignation ?? null,
      presentation_version: transaction.asset.presentationVersion ?? 1,
      code: transaction.asset.code,
      kind: transaction.asset.kind,
      decimal_places: transaction.asset.decimalPlaces,
      display_precision: transaction.asset.displayPrecision,
      network: transaction.asset.network,
      contract_address: transaction.asset.contractAddress,
    },
    quantity: transaction.quantity,
    ledger_version: transaction.ledgerVersion,
  };
}

export function assetBody(asset: CurrentTransfer['sourceAsset']) {
  return {
    id: asset.id,
    display_name: asset.displayName ?? null,
    short_designation: asset.shortDesignation ?? null,
    presentation_version: asset.presentationVersion ?? 1,
    code: asset.code,
    kind: asset.kind,
    decimal_places: asset.decimalPlaces,
    display_precision: asset.displayPrecision,
    network: asset.network,
    contract_address: asset.contractAddress,
  };
}

export function transferCommandBody(command: TransferCommand) {
  return {
    ...(command.fee === undefined ? {} : { fee: command.fee }),
    ...(command.merchant === undefined ? {} : { merchant: command.merchant }),
    ...(command.comment === undefined ? {} : { comment: command.comment }),
    ...(command.tags === undefined ? {} : { tags: command.tags }),
    ...(command.tagIds === undefined ? {} : { tag_ids: command.tagIds }),
    ...(command.participantId === undefined ? {} : { participant_id: command.participantId }),
    ...(command.customFields === undefined ? {} : { custom_fields: command.customFields }),
    source_account_id: command.sourceAccountId,
    destination_account_id: command.destinationAccountId,
    source_amount: {
      asset_id: command.sourceAmount.assetId,
      quantity: command.sourceAmount.quantity,
    },
    destination_amount: {
      asset_id: command.destinationAmount.assetId,
      quantity: command.destinationAmount.quantity,
    },
    effective_date: command.effectiveDate,
  };
}

export function transferPreviewBody(preview: TransferPreview, feeRoute = false) {
  return {
    ...(feeRoute
      ? {
          fee_category_name: preview.feeCategoryName,
          source_exchange_quantity: preview.sourceExchangeQuantity,
          source_debit_quantity: preview.sourceDebitQuantity,
        }
      : {}),
    command: transferCommandBody(preview.command),
    kind: preview.kind,
    consequences: preview.consequences.map((consequence) => ({
      leg: consequence.leg,
      ...(consequence.accountId === undefined ? {} : { account_id: consequence.accountId }),
      asset_id: consequence.assetId,
      quantity: consequence.quantity,
    })),
    projected_balances: {
      source: {
        quantity: preview.projectedBalances.source.quantity,
        natural_quantity: preview.projectedBalances.source.naturalQuantity,
      },
      destination: {
        quantity: preview.projectedBalances.destination.quantity,
        natural_quantity: preview.projectedBalances.destination.naturalQuantity,
      },
    },
    execution_rate: preview.executionRate,
    receipt: preview.receipt,
    receipt_expires_at: preview.receiptExpiresAt.toISOString(),
  };
}

export function currentTransferBody(transfer: CurrentTransfer) {
  return {
    fee: transfer.fee,
    source_exchange_quantity: transfer.sourceExchangeQuantity,
    merchant: transfer.merchant ?? null,
    comment: transfer.comment,
    id: transfer.id,
    revision_id: transfer.revisionId,
    kind: transfer.kind,
    effective_date: transfer.effectiveDate,
    source_account_id: transfer.sourceAccountId,
    destination_account_id: transfer.destinationAccountId,
    source_asset: assetBody(transfer.sourceAsset),
    destination_asset: assetBody(transfer.destinationAsset),
    source_quantity: transfer.sourceQuantity,
    destination_quantity: transfer.destinationQuantity,
    execution_rate: transfer.executionRate,
    ledger_version: transfer.ledgerVersion,
  };
}

export function overviewBody(overview: FinancialOverview) {
  const position = (value: FinancialOverview['knownSubtotal']) => ({
    asset: assetBody(value.asset),
    quantity: value.quantity,
  });
  return {
    ledger_version: overview.ledgerVersion,
    reporting_asset: assetBody(overview.reportingAsset),
    positions: overview.positions.map(position),
    known_subtotal: position(overview.knownSubtotal),
    unvalued_positions: overview.unvaluedPositions.map(position),
    valuation_complete: overview.valuationComplete,
    recent_activity: overview.recentActivity.map((activity) => ({
      id: activity.id,
      kind: activity.kind,
      effective_date: activity.effectiveDate,
      account_ids: activity.accountIds,
      ledger_version: activity.ledgerVersion,
    })),
  };
}

export function accountBalanceBody(balance: AccountBalance) {
  return {
    ...(balance.opening === undefined
      ? {}
      : {
          opening: balance.opening
            ? {
                revision_id: balance.opening.revisionId,
                quantity: balance.opening.quantity,
                effective_date: balance.opening.effectiveDate,
              }
            : null,
        }),
    account_id: balance.accountId,
    asset: {
      id: balance.asset.id,
      display_name: balance.asset.displayName ?? null,
      short_designation: balance.asset.shortDesignation ?? null,
      presentation_version: balance.asset.presentationVersion ?? 1,
      code: balance.asset.code,
      kind: balance.asset.kind,
      decimal_places: balance.asset.decimalPlaces,
      display_precision: balance.asset.displayPrecision,
      network: balance.asset.network,
      contract_address: balance.asset.contractAddress,
    },
    accounting_role: balance.accountingRole,
    quantity: balance.quantity,
    natural_quantity: balance.naturalQuantity,
    presentation: balance.presentation,
    posting_sign_convention: balance.postingSignConvention,
    ledger_version: balance.ledgerVersion,
  };
}

export function openingPreviewBody(preview: OpeningPreview) {
  return {
    command: openingCommandBody(preview.command),
    account: { id: preview.account.id, accounting_role: preview.account.accountingRole },
    ledger_quantity: preview.ledgerQuantity,
    consequences: preview.consequences.map((consequence) =>
      consequence.leg === 'account'
        ? {
            leg: consequence.leg,
            account_id: consequence.accountId,
            quantity: consequence.quantity,
          }
        : { leg: consequence.leg, quantity: consequence.quantity },
    ),
    projected_balance: {
      quantity: preview.projectedBalance.quantity,
      natural_quantity: preview.projectedBalance.naturalQuantity,
    },
    commit_required: preview.commitRequired,
    receipt: preview.receipt,
    receipt_expires_at: preview.receiptExpiresAt?.toISOString() ?? null,
  };
}

export function personalAccessTokenBody(token: PersonalAccessTokenMetadata) {
  return {
    id: token.id,
    financial_space_id: token.financialSpaceId,
    prefix: token.prefix,
    scopes: token.scopes,
    expires_at: token.expiresAt?.toISOString() ?? null,
    last_used_at: token.lastUsedAt?.toISOString() ?? null,
    revoked_at: token.revokedAt?.toISOString() ?? null,
    created_at: token.createdAt.toISOString(),
  };
}
