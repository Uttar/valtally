/** Human-readable identity only; the full original comment remains in details. */
export function operationTitle(
  operation: {
    kind: string;
    merchant?: string | null;
    comment?: string | null;
    category?: { name: string } | null;
    legs: readonly { account_name: string }[];
  },
  fallback: string,
): string {
  if (operation.kind === 'transfer' && operation.legs.length > 1)
    return operation.legs.map((leg) => leg.account_name).join(' → ');
  return (
    operation.merchant?.trim() || operation.category?.name || operation.comment?.trim() || fallback
  );
}
