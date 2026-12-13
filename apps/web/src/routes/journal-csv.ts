import type { ListJournal200OperationsItem } from '../api/generated/valtally.js';

export const JOURNAL_CSV_HEADER =
  'entry_id,revision_id,state,kind,effective_date,category_id,category_name,tags,comment,account_id,account_name,asset_id,asset_code,quantity,custom_fields,items,merchant\r\n';
/** Every cell is literal spreadsheet text, including exact digits and formula-like input. */
const textCell = (value: string) => `"'${value.replaceAll('"', '""')}"`;
export function journalCsvRows(operations: readonly ListJournal200OperationsItem[]): string {
  return operations
    .flatMap((operation) =>
      operation.legs.map(
        (leg) =>
          [
            operation.id,
            operation.revision_id,
            operation.state,
            operation.kind,
            operation.effective_date,
            operation.category?.id ?? '',
            operation.category?.name ?? '',
            JSON.stringify(operation.tags),
            operation.comment ?? '',
            leg.account_id,
            leg.account_name,
            leg.asset.id,
            leg.asset.code,
            leg.quantity,
            JSON.stringify(operation.custom_fields ?? []),
            JSON.stringify(operation.items ?? []),
            operation.merchant ?? '',
          ]
            .map(textCell)
            .join(',') + '\r\n',
      ),
    )
    .join('');
}
