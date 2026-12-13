import type { PatScope } from '../access/personal-access-token.js';
import type { CorrectionFailure, JournalCorrectionCommand } from '../ledger/corrections.js';
import type {
  JournalCorrectionBody,
  TransactionCommandRequest,
  TransferCommandRequest,
} from './schemas.js';

export function correctionScopes(commands: readonly JournalCorrectionCommand[]): PatScope[] {
  const scopes: PatScope[] = ['transactions:read', 'transactions:write'];
  if (
    commands.some((command) => command.transaction?.tags?.length || command.transfer?.tags?.length)
  )
    scopes.push('configuration:write');
  return scopes;
}

export function correctionFailureStatus(failure: CorrectionFailure) {
  if (failure.kind === 'not_found') return 404;
  if (failure.kind === 'validation_failed') return 422;
  return 409;
}

export function correctionCommand(body: JournalCorrectionBody): JournalCorrectionCommand {
  const t = 'transaction' in body ? body.transaction : undefined;
  const x = 'transfer' in body ? body.transfer : undefined;
  const metadata = (v: TransactionCommandRequest | TransferCommandRequest) => ({
    ...('merchant' in v ? { merchant: v.merchant } : {}),
    ...('comment' in v ? { comment: v.comment } : {}),
    ...('tags' in v ? { tags: v.tags } : {}),
    ...('tag_ids' in v ? { tagIds: v.tag_ids } : {}),
    ...('items' in v ? { items: v.items } : {}),
    ...('fee' in v ? { fee: v.fee } : {}),
    ...('participant_id' in v ? { participantId: v.participant_id } : {}),
    ...('custom_fields' in v ? { customFields: v.custom_fields } : {}),
  });
  return {
    entryId: body.entry_id,
    expectedRevisionId: body.expected_revision_id,
    action: body.action,
    ...(t
      ? {
          transaction: {
            direction: t.direction,
            accountId: t.account_id,
            categoryId: t.category_id,
            amount: { assetId: t.amount.asset_id, quantity: t.amount.quantity },
            effectiveDate: t.effective_date,
            ...metadata(t),
          },
        }
      : {}),
    ...(x
      ? {
          transfer: {
            sourceAccountId: x.source_account_id,
            destinationAccountId: x.destination_account_id,
            sourceAmount: { assetId: x.source_amount.asset_id, quantity: x.source_amount.quantity },
            destinationAmount: {
              assetId: x.destination_amount.asset_id,
              quantity: x.destination_amount.quantity,
            },
            effectiveDate: x.effective_date,
            ...metadata(x),
          },
        }
      : {}),
    ...('restore_revision_id' in body ? { restoreRevisionId: body.restore_revision_id } : {}),
  };
}
